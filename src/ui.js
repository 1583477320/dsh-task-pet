window.__ModuleLoader__.load({
  id: 'dsh-task-pet',
  factory(require) {
    'use strict'

    // 样式与立绘在构建时内联（build.mjs），插件运行时不额外请求任何文件。
    const CSS = __CSS_JSON__
    const SPRITES = __SPRITES_JSON__

    const STYLE_ID = 'dsh-task-pet/pet.css'
    const STYLE_SELECTOR = 'style[data-plugin-css="' + STYLE_ID + '"]'
    const SOUND_KEY = 'dsh-task-pet:sound'

    /** 与 host 半边约定的本地端口；谁先应答就记住谁。 */
    const BRIDGE_PORTS = [47831, 47832, 47833]
    const AUTO_HIDE_MS = 13000

    // 原画里 idle / blink 朝左，其余朝右；统一翻成面向卡片。
    const POSES = {
      idle: { src: SPRITES.idle, flip: true },
      blink: { src: SPRITES.blink, flip: true },
      happy: { src: SPRITES.happy, flip: false },
      sad: { src: SPRITES.sad, flip: false },
      think: { src: SPRITES.think, flip: false },
      love: { src: SPRITES.love, flip: false },
    }

    const COPY = {
      success: {
        badge: '任务完成',
        dot: '✓',
        tail: '跑完啦',
        fallback: '这一轮已经收工，点开看看结果。',
        primary: '打开会话',
        ghost: '知道了',
        sound: 'success',
      },
      fail: {
        badge: '任务出错',
        dot: '!',
        tail: '出错了',
        fallback: '打开会话看看是哪一步出的问题。',
        primary: '查看会话',
        ghost: '知道了',
        sound: 'fail',
      },
      aborted: {
        badge: '已中止',
        dot: '·',
        tail: '停下了',
        fallback: '这一轮被中断了，需要的话重新跑一次。',
        primary: '打开会话',
        ghost: '知道了',
        sound: 'fail',
      },
    }

    const prefersReduced = (() => {
      try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches
      } catch {
        return false
      }
    })()

    const ui = {
      root: null,
      pet: null,
      sprite: null,
      badge: null,
      dot: null,
      title: null,
      desc: null,
      meta: null,
      time: null,
      dur: null,
      primary: null,
      ghost: null,
      confetti: null,
      hearts: null,
      mute: null,
      mode: 'success',
      pose: 'idle',
      basePose: 'idle',
      sessionId: null,
      timer: 0,
      poseTimer: 0,
      blinkTimer: 0,
      hover: false,
      pendingHide: false,
    }

    let ctxRef = null
    let audio = null
    let soundOn = readSoundPref()
    let listRef = null
    const seen = new Map()
    const pending = new Map()
    let lastNotifyAt = 0

    // ------------------------------------------------------------ 小工具

    function readSoundPref() {
      try {
        return window.localStorage.getItem(SOUND_KEY) !== 'off'
      } catch {
        return true
      }
    }

    function writeSoundPref(on) {
      try {
        window.localStorage.setItem(SOUND_KEY, on ? 'on' : 'off')
      } catch {
        /* 隐私模式下写不进去，忽略 */
      }
    }

    function el(tag, className, text) {
      const node = document.createElement(tag)
      if (className) node.className = className
      if (text !== undefined && text !== null) node.textContent = text
      return node
    }

    function svg(markup) {
      const wrap = document.createElement('span')
      wrap.style.display = 'contents'
      wrap.innerHTML = markup
      return wrap.firstElementChild
    }

    function clip(text, max) {
      const value = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
      if (value.length <= max) return value
      return value.slice(0, max - 1) + '…'
    }

    function titleOf(row) {
      const raw = (row && (row.title || row.displayTitle)) || ''
      const value = String(raw).replace(/\s+/g, ' ').trim()
      return value === '' ? '' : clip(value, 22)
    }

    function durationText(ms) {
      const value = Number(ms)
      if (!Number.isFinite(value) || value <= 0) return ''
      const total = Math.round(value / 1000)
      if (total < 60) return '用时 ' + total + ' 秒'
      const minutes = Math.floor(total / 60)
      const seconds = total % 60
      return '用时 ' + minutes + ' 分' + (seconds > 0 ? ' ' + seconds + ' 秒' : '')
    }

    // ------------------------------------------------------------ 声音

    function beep(kind) {
      if (!soundOn) return
      try {
        const Ctor = window.AudioContext || window.webkitAudioContext
        if (!Ctor) return
        if (!audio) audio = new Ctor()
        if (audio.state === 'suspended') {
          const resumed = audio.resume()
          if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {})
        }
        const now = audio.currentTime
        const notes = kind === 'fail' ? [392, 311.13] : [659.25, 880]
        notes.forEach((freq, index) => {
          const osc = audio.createOscillator()
          const gain = audio.createGain()
          const at = now + index * 0.12
          osc.type = 'sine'
          osc.frequency.value = freq
          gain.gain.setValueAtTime(0.0001, at)
          gain.gain.linearRampToValueAtTime(0.06, at + 0.02)
          gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.5)
          osc.connect(gain)
          gain.connect(audio.destination)
          osc.start(at)
          osc.stop(at + 0.55)
        })
      } catch {
        /* 自动播放被拦截时静默失败 */
      }
    }

    // ------------------------------------------------------------ 系统通知

    // ------------------------------------------------------------ 界面

    function ensureStyles() {
      if (document.querySelector(STYLE_SELECTOR)) return
      const style = document.createElement('style')
      style.dataset.pluginCss = STYLE_ID
      style.textContent = CSS
      document.head.appendChild(style)
    }

    function buildOverlay() {
      const root = el('div', 'dtp')
      root.setAttribute('role', 'status')
      root.setAttribute('aria-live', 'polite')
      root.dataset.mode = 'success'
      if (typeof root.showPopover === 'function') root.setAttribute('popover', 'manual')
      // popover 的 UA 样式带 inset:0 / margin:auto，一旦有哪层样式没盖住就会跑到屏幕正中。
      // 这里用内联样式把位置钉死在右下角，优先级高于任何样式表（除非 !important）。
      root.style.position = 'fixed'
      root.style.left = 'auto'
      root.style.top = 'auto'
      root.style.right = '24px'
      root.style.bottom = '22px'
      root.style.margin = '0'

      // 桌宠
      const pet = el('div', 'dtp-pet')
      pet.tabIndex = 0
      pet.setAttribute('role', 'button')
      pet.setAttribute('aria-label', '摸摸大肥鱼')
      const bob = el('div', 'dtp-bob')
      const sprite = document.createElement('img')
      sprite.className = 'dtp-sprite flip'
      sprite.alt = ''
      sprite.draggable = false
      sprite.src = POSES.idle.src
      bob.appendChild(sprite)
      pet.appendChild(bob)

      // 卡片
      const card = el('div', 'dtp-card')
      const top = el('div', 'dtp-top')
      const badge = el('span', 'dtp-badge')
      const dot = el('span', 'dtp-dot', COPY.success.dot)
      const badgeText = el('span', 'dtp-badge-text', COPY.success.badge)
      badge.append(dot, badgeText)

      const spacer = el('span', 'dtp-spacer')
      const mute = el('button', 'dtp-icon-btn dtp-mute')
      mute.type = 'button'
      mute.dataset.on = soundOn ? 'true' : 'false'
      mute.setAttribute('aria-label', '提示音开关')
      mute.title = '提示音开关'
      mute.append(
        svg('<svg class="dtp-mute-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6.5 9H3v6h3.5L11 19z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 6a9 9 0 0 1 0 12"/></svg>'),
        svg('<svg class="dtp-mute-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6.5 9H3v6h3.5L11 19z"/><path d="m16 10 4 4"/><path d="m20 10-4 4"/></svg>'),
      )

      const close = el('button', 'dtp-icon-btn dtp-close')
      close.type = 'button'
      close.setAttribute('aria-label', '关闭')
      close.title = '关闭'
      close.append(
        svg('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="m6 6 12 12"/><path d="m18 6-12 12"/></svg>'),
      )

      top.append(badge, spacer, mute, close)

      const title = el('h3', 'dtp-title')
      const desc = el('p', 'dtp-desc')
      const meta = el('div', 'dtp-meta')
      const time = el('span', 'dtp-time', '刚刚')
      const sep = el('span', 'dtp-sep')
      const dur = el('span', 'dtp-dur')
      meta.append(time, sep, dur)
      dur.style.display = 'none'
      sep.style.display = 'none'

      const actions = el('div', 'dtp-actions')
      const primary = el('button', 'dtp-primary', COPY.success.primary)
      primary.type = 'button'
      const ghost = el('button', 'dtp-ghost', COPY.success.ghost)
      ghost.type = 'button'
      actions.append(primary, ghost)

      card.append(top, title, desc, meta, actions)

      const confetti = el('div', 'dtp-confetti')
      const hearts = el('div', 'dtp-hearts')

      root.append(pet, card, confetti, hearts)

      pet.addEventListener('click', () => boop())
      pet.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          boop()
        }
      })

      close.addEventListener('click', () => hide())
      ghost.addEventListener('click', () => hide())
      primary.addEventListener('click', () => {
        if (ui.sessionId) {
          try {
            const workspace = ctxRef && ctxRef.uiWorkspace
            if (workspace && typeof workspace.openSession === 'function') {
              workspace.openSession(ui.sessionId)
            } else {
              console.warn('[dsh-task-pet] uiWorkspace.openSession is unavailable')
            }
          } catch (error) {
            console.error('[dsh-task-pet] open session failed', error)
          }
        }
        hide()
      })

      mute.addEventListener('click', () => {
        soundOn = !soundOn
        mute.dataset.on = soundOn ? 'true' : 'false'
        writeSoundPref(soundOn)
        if (soundOn) beep('success')
      })

      root.addEventListener('mouseenter', () => {
        ui.hover = true
        window.clearTimeout(ui.timer)
      })
      root.addEventListener('mouseleave', () => {
        ui.hover = false
        scheduleHide()
      })

      Object.assign(ui, {
        root,
        pet,
        sprite,
        badge: badgeText,
        dot,
        title,
        desc,
        meta,
        time,
        dur,
        primary,
        ghost,
        confetti,
        hearts,
        mute,
      })

      return root
    }

    function ensureOverlay() {
      if (ui.root && ui.root.isConnected) return ui.root
      const root = buildOverlay()
      document.body.appendChild(root)
      startBlink()
      return root
    }

    function setPose(name) {
      const pose = POSES[name] || POSES.idle
      ui.pose = POSES[name] ? name : 'idle'
      if (ui.sprite.getAttribute('src') !== pose.src) ui.sprite.src = pose.src
      ui.sprite.classList.toggle('flip', pose.flip)
    }

    function startBlink() {
      window.clearTimeout(ui.blinkTimer)
      ui.blinkTimer = window.setTimeout(() => {
        if (ui.root && ui.root.classList.contains('is-on') && ui.pose === 'idle' && !prefersReduced) {
          setPose('blink')
          window.setTimeout(() => {
            if (ui.pose === 'blink') setPose('idle')
          }, 150)
        }
        startBlink()
      }, 3200 + Math.random() * 2600)
    }

    function burst() {
      if (!ui.root || prefersReduced) return
      const colors = ['#4d6bfe', '#ff9f7a', '#ffc85a', '#6fcfb6', '#ff7a9c']
      const wrap = ui.confetti
      for (let i = 0; i < 16; i += 1) {
        const chip = document.createElement('i')
        chip.style.background = colors[i % colors.length]
        chip.style.setProperty('--x', (Math.random() * 190 - 95).toFixed(1) + 'px')
        chip.style.setProperty('--y', (-60 - Math.random() * 90).toFixed(1) + 'px')
        chip.style.setProperty('--r', (Math.random() * 360 - 180).toFixed(0) + 'deg')
        chip.style.setProperty('--s', (0.7 + Math.random() * 0.8).toFixed(2))
        chip.style.animationDelay = (Math.random() * 110).toFixed(0) + 'ms'
        wrap.appendChild(chip)
        window.setTimeout(() => chip.remove(), 1300)
      }
    }

    function hearts() {
      if (!ui.root || prefersReduced) return
      for (let i = 0; i < 5; i += 1) {
        const heart = document.createElement('i')
        heart.textContent = '♥'
        heart.style.color = i % 2 ? '#ff7a9c' : '#ff9f7a'
        heart.style.setProperty('--hx', (Math.random() * 46 - 23).toFixed(0) + 'px')
        heart.style.setProperty('--hr', (Math.random() * 40 - 20).toFixed(0) + 'deg')
        heart.style.animationDelay = (i * 60).toFixed(0) + 'ms'
        ui.hearts.appendChild(heart)
        window.setTimeout(() => heart.remove(), 1300)
      }
    }

    function boop() {
      if (!ui.root) return
      ui.pet.classList.remove('booped')
      void ui.pet.offsetWidth
      ui.pet.classList.add('booped')
      hearts()
      beep('success')
      setPose('love')
      window.clearTimeout(ui.poseTimer)
      ui.poseTimer = window.setTimeout(() => {
        setPose(ui.basePose)
        ui.pet.classList.remove('booped')
      }, 1500)
    }

    function isBackground() {
      try {
        return document.visibilityState === 'hidden'
      } catch {
        return false
      }
    }

    function isForeground() {
      try {
        return document.visibilityState === 'visible' && document.hasFocus()
      } catch {
        return true
      }
    }

    // ------------------------------------------------------------ 收起桌面卡

    /** 已经应答过的端口，避免每回都挨个试一遍。 */
    let bridgePort = 0
    let bridgeAt = 0

    /**
     * 告诉 host「DSH 页面已经在前面了」，让它收起桌面右上角那张卡。
     *
     * 桌面版靠窗口标题猜前台并不可靠（浏览器里开的 DSH 根本没有那个标题），
     * 所以由页面自己发信号：无论你点任务栏、点托盘、还是从浏览器切回这个
     * 标签页，只要页面重新拿到焦点就会通知一次。
     */
    function retireDesktopCard() {
      if (typeof fetch !== 'function') return
      const now = Date.now()
      if (now - bridgeAt < 600) return
      bridgeAt = now

      const ask = (port) =>
        fetch('http://127.0.0.1:' + port + '/hide', {
          mode: 'no-cors',
          cache: 'no-store',
          keepalive: true,
        })

      if (bridgePort > 0) {
        ask(bridgePort).catch(() => {
          bridgePort = 0
        })
        return
      }

      const walk = (index) => {
        if (index >= BRIDGE_PORTS.length) return
        ask(BRIDGE_PORTS[index])
          .then(() => {
            bridgePort = BRIDGE_PORTS[index]
          })
          .catch(() => walk(index + 1))
      }
      walk(0)
    }

    /**
     * 询问 host：这一轮结束时，桌面卡片到底有没有弹出来。
     *
     * 桌面卡片由 host 直接拉起（DSH 在后台时也来得及），页面这边的会话订阅
     * 可能会晚一些才跑到这里。如果那 1 秒里用户已经切回 DSH，只看
     * document.hasFocus() 会误判，于是又弹一张窗口内的卡——这就是「点回来
     * 又弹一次」的来源。host 在桌面卡真正显示 / 决定不显示后会写一份状态，
     * 这里拿到结果再决定要不要画窗口内的卡。
     *
     * 返回 true（桌面已展示）、false（桌面跳过了，应在窗口内展示）或 null
     * （没有 bridge 或结果未知，退回看当前焦点）。
     */
    let desktopStatusPort = 0

    async function desktopOutcome(sessionId, endedAt) {
      if (!sessionId || !endedAt || typeof fetch !== 'function') return null
      const url = (port) =>
        'http://127.0.0.1:' + port + '/desktop-status?sessionId=' + encodeURIComponent(sessionId) + '&endedAt=' + encodeURIComponent(String(endedAt))

      for (let attempt = 0; attempt < 14; attempt += 1) {
        let reachable = false
        const ports = desktopStatusPort
          ? [desktopStatusPort].concat(BRIDGE_PORTS.filter((port) => port !== desktopStatusPort))
          : BRIDGE_PORTS

        for (const port of ports) {
          try {
            const response = await fetch(url(port), { cache: 'no-store' })
            if (!response.ok) continue
            const data = await response.json()
            if (!data || data.ok !== true) continue
            desktopStatusPort = port
            reachable = true
            if (data.ready) return data.shown === true
            break
          } catch {
            if (desktopStatusPort === port) desktopStatusPort = 0
          }
        }

        if (!reachable) return null
        await new Promise((resolve) => window.setTimeout(resolve, 120))
      }
      return null
    }

    function scheduleHide(delay) {
      window.clearTimeout(ui.timer)
      if (!ui.root || ui.hover) return
      // 窗口不可见（最小化/被别的窗口盖住）时不收：等用户真的看到它，再从头计时。
      if (isBackground()) {
        ui.pendingHide = true
        return
      }
      ui.pendingHide = false
      ui.timer = window.setTimeout(() => hide(), delay || AUTO_HIDE_MS)
    }

    function show(payload) {
      const root = ensureOverlay()
      const mode = payload && payload.mode === 'fail' ? 'fail' : payload && payload.mode === 'aborted' ? 'aborted' : 'success'
      const copy = COPY[mode]

      ui.mode = mode
      ui.sessionId = (payload && payload.sessionId) || null
      root.dataset.mode = mode === 'aborted' ? 'remind' : mode

      ui.dot.textContent = copy.dot
      ui.badge.textContent = copy.badge

      const name = (payload && payload.title) || ''
      ui.title.textContent = name ? '「' + name + '」' + copy.tail : '这个会话' + copy.tail

      const text = payload && payload.text ? String(payload.text) : ''
      const error = payload && payload.error ? String(payload.error) : ''
      ui.desc.textContent =
        mode === 'fail' ? (error ? clip('错误：' + error, 110) : copy.fallback) : text ? clip(text, 110) : copy.fallback

      ui.time.textContent = '刚刚'
      const duration = durationText(payload && payload.duration)
      ui.dur.textContent = duration
      ui.dur.style.display = duration ? '' : 'none'
      ui.dur.previousElementSibling.style.display = duration ? '' : 'none'

      ui.primary.textContent = copy.primary
      ui.ghost.textContent = copy.ghost
      ui.primary.style.display = ''

      ui.basePose = mode === 'fail' ? 'sad' : mode === 'aborted' ? 'think' : 'happy'
      window.clearTimeout(ui.poseTimer)
      setPose(ui.basePose)

      root.classList.remove('is-on', 'is-out')
      // 有 Popover API 就放进 top layer：不会被任何祖先的 transform / overflow / z-index 挡住
      try {
        if (typeof root.showPopover === 'function' && !root.matches(':popover-open')) root.showPopover()
      } catch {
        /* 已经打开或环境不支持，退回普通浮层 */
      }
      void root.offsetWidth
      root.classList.add('is-on')
      try {
        root.style.visibility = 'visible'
        root.style.opacity = '1'
        root.style.pointerEvents = 'auto'
      } catch {
        /* 忽略 */
      }

      if (mode === 'success') burst()
      beep(copy.sound)
      scheduleHide()
    }

    function hide() {
      if (!ui.root || !ui.root.classList.contains('is-on')) return
      window.clearTimeout(ui.timer)
      ui.pendingHide = false
      ui.root.classList.remove('is-on')
      ui.root.classList.add('is-out')
      window.setTimeout(() => {
        if (ui.root && ui.root.classList.contains('is-out')) {
          ui.root.classList.remove('is-out')
          try {
            ui.root.style.visibility = ''
            ui.root.style.opacity = ''
            ui.root.style.pointerEvents = ''
          } catch {
            /* 忽略 */
          }
          try {
            if (ui.root.hidePopover && ui.root.matches(':popover-open')) ui.root.hidePopover()
          } catch {
            /* 已经关了 */
          }
        }
      }, 280)
    }

    // ------------------------------------------------------------ 会话监听

    function projectionOf(snapshot, id) {
      const bySession = snapshot.projectionsBySession && snapshot.projectionsBySession[id]
      const direct = bySession && bySession.values && bySession.values.taskPet
      if (direct && typeof direct === 'object') return direct
      const row = snapshot.byId && snapshot.byId[id]
      const mirrored = row && row.projectionValues && row.projectionValues.taskPet
      return mirrored && typeof mirrored === 'object' ? mirrored : null
    }

    let deliverySeq = 0

    async function deliver(snapshot, id, row) {
      const seq = ++deliverySeq
      const pv = projectionOf(snapshot, id)
      const endedAt = pv && typeof pv.endedAt === 'number' ? pv.endedAt : 0
      const fresh = endedAt > 0 && Math.abs(Date.now() - endedAt) < 20000
      const kind = fresh && typeof pv.endKind === 'string' ? pv.endKind : 'completed'

      const mode = kind === 'error' ? 'fail' : kind === 'aborted' || kind === 'interrupted' ? 'aborted' : 'success'
      const payload = {
        mode,
        sessionId: id,
        title: titleOf(row),
        text: fresh ? pv.lastText : '',
        error: fresh ? pv.error : '',
        duration: fresh ? pv.duration : 0,
      }

      // host 可能已经用桌面卡片展示过同一轮；若是，就不要再画窗口内的卡。
      const desktopShown = fresh ? await desktopOutcome(id, endedAt) : null
      if (seq !== deliverySeq) return

      if (desktopShown === true) {
        hide()
        beep(COPY[mode].sound)
        return
      }

      if (desktopShown === null && !isForeground()) {
        // 没有 bridge 可问时的兜底：DSH 不在前面，桌面卡片负责这次提醒。
        hide()
        beep(COPY[mode].sound)
        return
      }

      show(payload)
    }

    function check() {
      const list = listRef
      if (!list || typeof list.getSnapshot !== 'function') return
      let snapshot = null
      try {
        snapshot = list.getSnapshot()
      } catch {
        return
      }
      if (!snapshot || !Array.isArray(snapshot.ids)) return

      const live = new Set()
      for (const id of snapshot.ids) {
        live.add(id)
        const row = snapshot.byId && snapshot.byId[id]
        if (!row) continue
        const running = row.running === true
        const wasRunning = seen.get(id)
        seen.set(id, running)
        if (wasRunning !== true || running) continue
        if (row.blank || row.parentId || row.origin === 'subagent') continue
        // 可能是「等审批/等回答」的短暂停顿，压一秒再确认一次，真的停住才弹。
        schedule(id)
      }

      for (const id of Array.from(seen.keys())) if (!live.has(id)) seen.delete(id)
    }

    function schedule(id) {
      window.clearTimeout(pending.get(id))
      pending.set(
        id,
        window.setTimeout(() => {
          pending.delete(id)
          fire(id)
        }, 1100),
      )
    }

    function fire(id) {
      const list = listRef
      if (!list) return
      let snapshot = null
      try {
        snapshot = list.getSnapshot()
      } catch {
        return
      }
      const row = snapshot && snapshot.byId && snapshot.byId[id]
      if (!row || row.running === true) return
      if (Date.now() - lastNotifyAt < 1200) return
      lastNotifyAt = Date.now()
      deliver(snapshot, id, row).catch((error) => {
        console.error('[dsh-task-pet] notify failed', error)
      })
    }

    // ------------------------------------------------------------ 插件入口

    function apply(ctx) {
      ctxRef = ctx

      ctx.effect(() => {
        ensureStyles()
        ensureOverlay()
        const onKey = (event) => {
          if (event.key === 'Escape') hide()
        }
        // 回到窗口时：桌面那张让位，窗口里这张重新给一段阅读时间
        const onVisibility = () => {
          if (isBackground()) return
          retireDesktopCard()
          if (ui.root && ui.root.classList.contains('is-on')) scheduleHide(12000)
        }
        const onFocus = () => retireDesktopCard()

        document.addEventListener('keydown', onKey)
        document.addEventListener('visibilitychange', onVisibility)
        window.addEventListener('focus', onFocus)
        // 页面刚加载完也可能有张卡留在屏幕上（比如刷新过）
        retireDesktopCard()
        return () => {
          document.removeEventListener('keydown', onKey)
          document.removeEventListener('visibilitychange', onVisibility)
          window.removeEventListener('focus', onFocus)
          window.clearTimeout(ui.timer)
          window.clearTimeout(ui.poseTimer)
          window.clearTimeout(ui.blinkTimer)
          if (ui.root) {
            ui.root.remove()
            ui.root = null
          }
        }
      }, 'task-pet: overlay')

      ctx.effect(() => {
        const sessions = ctx.sessions
        const list = sessions && sessions.list
        if (!list || typeof list.subscribe !== 'function') {
          console.warn('[dsh-task-pet] sessions.list is not observable; notifications disabled')
          return () => {}
        }
        listRef = list
        seen.clear()
        check()
        const off = list.subscribe(() => {
          try {
            check()
          } catch (error) {
            console.error('[dsh-task-pet] session check failed', error)
          }
        })
        return () => {
          if (typeof off === 'function') off()
          for (const timer of pending.values()) window.clearTimeout(timer)
          pending.clear()
          listRef = null
          seen.clear()
        }
      }, 'task-pet: sessions')

      // 调试 / 手动预览入口：window.__DSH_TASK_PET__.show({...})
      window.__DSH_TASK_PET__ = {
        show,
        hide,
        diag() {
          const root = ui.root
          if (!root) return { mounted: false }
          const rect = root.getBoundingClientRect()
          const style = window.getComputedStyle(root)
          let topLayer = false
          try {
            topLayer = root.matches(':popover-open')
          } catch {
            topLayer = false
          }
          return {
            mounted: true,
            on: root.classList.contains('is-on'),
            rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
            visibility: style.visibility,
            opacity: style.opacity,
            display: style.display,
            zIndex: style.zIndex,
            topLayer,
            viewport: { w: window.innerWidth, h: window.innerHeight },
            docHidden: document.visibilityState,
            focused: document.hasFocus(),
            styleTag: Boolean(document.querySelector(STYLE_SELECTOR)),
            parent: root.parentElement ? root.parentElement.tagName : null,
          }
        },
        preview(mode) {
          show({
            mode: mode || 'success',
            title: '周报生成',
            text: '已经把本周的提交记录整理成了周报，附件在同一个目录里。',
            duration: 72000,
          })
        },
      }
    }

    return {
      name: 'dsh-task-pet',
      inject: ['sessions', 'uiWorkspace'],
      apply,
    }
  },
})

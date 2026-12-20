/**
 * Host half of dsh-task-pet.
 *
 * Two jobs:
 *
 *   1. Register the client-visible session projection `taskPet`, which folds the
 *      committed event log into the small summary the in-window reminder card
 *      needs (turn, start/end time, end kind, error text, last sentence, duration).
 *   2. Put a reminder on the **desktop** when a turn ends: write a small JSON
 *      payload and let `pet-window.ps1` draw a borderless, always-on-top WPF card
 *      that looks like the plugin's card. It shows up over any application, so
 *      the reminder still arrives while the user is in WeChat or a browser.
 */

import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Projection key, also the `values.taskPet` field the Client reads. */
const KEY = 'taskPet'

/** Cordis service dependency: registration requires the projection registry. */
export const inject = ['sessionProjections']

/** Version of the state/view contract; bump when fields or fold rules change. */
const STATE_VERSION = 1

/** Accept any JSON value; the registry calls `.parse` on both schemas. */
const passthrough = { parse: (value) => value }

/** Where the desktop window and its payload live. */
const WORK_DIR = join(tmpdir(), 'dsh-task-pet')
const PAYLOAD_FILE = join(WORK_DIR, 'payload.json')
const STATUS_FILE = join(WORK_DIR, 'status.json')

/** The WPF renderer, shipped next to this file. */
const WINDOW_SCRIPT = fileURLToPath(new URL('pet-window.ps1', import.meta.url))

/** Pose per outcome. */
const POSE = { success: 'happy', fail: 'sad', aborted: 'think' }

/** Label of the running turn, taken from the user's message. */
const turnLabel = new Map()

/** Last assistant sentence per session. */
const lastText = new Map()

/** Turn start time per session. */
const turnStarted = new Map()

/** The window currently on screen, so a newer reminder replaces it. */
let lastWindow = null

/** Cheap de-duplication for a burst of turn ends. */
let lastAt = 0

/**
 * Ports the focus bridge may listen on.
 *
 * The Client half pets these in order; the first one that answers becomes the
 * one it keeps using. A fixed small list keeps both halves free of handshakes.
 */
const BRIDGE_PORTS = [47831, 47832, 47833]

/** The bridge server once it is listening. */
let bridge = null

/**
 * Register the projection unit and the turn-end hook.
 *
 * @param ctx - Host plugin context; `sessionProjections` is guaranteed by inject.
 * @param config - row config; `{ enabled: false }` keeps the plugin dormant.
 */
export function apply(ctx, config) {
  const options = config && typeof config === 'object' ? config : {}
  if (options.enabled === false) return

  ctx.sessionProjections.register({
    key: KEY,
    stateVersion: STATE_VERSION,
    stateSchema: passthrough,
    init: () => initialState(),
    apply: fold,
    wire: {
      viewSchema: passthrough,
      view: viewOf,
    },
  })

  if (process.platform !== 'win32') return

  ctx.on('session/event', (session, event) => {
    try {
      handleEvent(session, event)
    } catch (error) {
      console.error('[dsh-task-pet] desktop reminder failed', error)
    }
  })

  // 页面自己说「我在前面了」——比猜窗口标题可靠，浏览器版和桌面版都适用
  ctx.effect(() => startBridge(), 'task-pet: focus bridge')
}

/**
 * Listen on a loopback port so the Client can retire the desktop card the
 * moment the DSH page regains focus.
 *
 * `GET /hide` closes the window currently on screen. The server is bound to
 * 127.0.0.1 only and lives on the plugin's fiber, so unloading the plugin
 * releases the port.
 *
 * @returns disposer that stops the server.
 */
function startBridge() {
  let index = 0

  const listen = () => {
    if (index >= BRIDGE_PORTS.length) {
      console.warn('[dsh-task-pet] focus bridge unavailable; relying on window title polling')
      return
    }
    const port = BRIDGE_PORTS[index]

    const server = createServer((req, res) => {
      // 页面可能来自 dsh-app:// 或 http://127.0.0.1:xxxx，跨域要放行
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', '*')
      res.setHeader('Access-Control-Max-Age', '600')
      res.setHeader('Cache-Control', 'no-store')

      if (req.method === 'OPTIONS') {
        res.writeHead(204)
        res.end()
        return
      }

      const path = (req.url || '/').split('?')[0]
      const query = new URL(req.url || '/', 'http://127.0.0.1').searchParams
      if (path === '/hide') {
        hideWindow()
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('ok')
        return
      }
      if (path === '/desktop-status') {
        const wantedSession = query.get('sessionId') || ''
        const wantedEndedAt = Number(query.get('endedAt'))
        let ready = false
        let shown = false
        try {
          const status = JSON.parse(readFileSync(STATUS_FILE, 'utf8'))
          if (
            status &&
            status.sessionId === wantedSession &&
            Math.abs(Number(status.endedAt) - wantedEndedAt) <= 2
          ) {
            ready = true
            shown = status.shown === true
          }
        } catch {
          /* 桌面脚本还没写状态，Client 会稍后重试 */
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: true, ready, shown }))
        return
      }
      if (path === '/ping') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('dsh-task-pet')
        return
      }

      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
    })

    server.on('error', () => {
      index += 1
      listen()
    })

    server.listen(port, '127.0.0.1', () => {
      bridge = server
    })
  }

  listen()

  return () => {
    if (bridge !== null) {
      try {
        bridge.close()
      } catch {
        /* 已经关了 */
      }
      bridge = null
    }
  }
}

/** Close the desktop card that is currently on screen, if any. */
function hideWindow() {
  if (lastWindow === null) return
  const child = lastWindow
  lastWindow = null
  try {
    child.kill()
  } catch {
    /* 已经退出了 */
  }
}

/**
 * Track the running turn and raise a desktop reminder when it ends.
 *
 * @param session - Session that emitted the event.
 * @param event - committed session event.
 */
function handleEvent(session, event) {
  if (!session || !event) return
  const id = session.id
  if (typeof id !== 'string' || id === '') return

  if (event.type === 'user/message') {
    const text = assistantText(event.data && event.data.message)
    if (text !== null) turnLabel.set(id, text)
    return
  }

  if (event.type === 'assistant/message') {
    const text = assistantText(event.data && event.data.message)
    if (text !== null) lastText.set(id, text)
    return
  }

  if (event.type === 'turn/start') {
    turnStarted.set(id, Number(event.time) || Date.now())
    return
  }

  if (event.type !== 'turn/end') return

  // 恢复会话时会重放旧事件，只认刚刚发生的这一条
  const time = Number(event.time)
  if (!Number.isFinite(time) || Math.abs(Date.now() - time) > 30000) return

  // 子代理的轮次不打扰
  if (session.header && session.header.parentSessionId) return

  const now = Date.now()
  if (now - lastAt < 1500) return
  lastAt = now

  const reason = (event.data && event.data.reason) || {}
  const kind = text(reason.kind)
  const mode = kind === 'error' ? 'fail' : kind === 'aborted' || kind === 'interrupted' ? 'aborted' : 'success'

  const label = turnLabel.get(id) || ''
  const startedAt = turnStarted.get(id) || 0
  const duration = startedAt > 0 && time > startedAt ? time - startedAt : 0

  showWindow({
    mode,
    sessionId: id,
    endedAt: time,
    title: label ? '「' + clip(label, 18) + '」' + tailOf(mode) : '这一轮' + tailOf(mode),
    body: lastText.get(id) || fallbackOf(mode),
    meta: durationText(duration),
    pet: posePath(POSE[mode]),
  })

  turnLabel.delete(id)
}

/** Copy for each outcome. */
function tailOf(mode) {
  return mode === 'fail' ? '出错了' : mode === 'aborted' ? '停下了' : '跑完啦'
}

/** Copy when the assistant said nothing useful. */
function fallbackOf(mode) {
  if (mode === 'fail') return '打开 DSH 看看是哪一步出的问题。'
  if (mode === 'aborted') return '这一轮被中断了，需要的话重新跑一次。'
  return '这一轮已经收工，点开 DSH 看看结果。'
}

/** "刚刚 · 用时 1 分 12 秒" */
function durationText(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '刚刚'
  const total = Math.round(ms / 1000)
  if (total < 60) return '刚刚 · 用时 ' + total + ' 秒'
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return '刚刚 · 用时 ' + minutes + ' 分' + (seconds > 0 ? ' ' + seconds + ' 秒' : '')
}

/** Absolute path of a pose PNG (WPF cannot decode WebP). */
function posePath(pose) {
  return fileURLToPath(new URL('assets/' + pose + '.png', import.meta.url))
}

/**
 * Draw the reminder on the desktop.
 *
 * @param payload - `{ mode, title, body, meta, pet }`.
 */
function showWindow(payload) {
  try {
    mkdirSync(WORK_DIR, { recursive: true })
    writeFileSync(PAYLOAD_FILE, JSON.stringify(payload), 'utf8')
  } catch (error) {
    console.error('[dsh-task-pet] cannot write reminder payload', error)
    return
  }

  try {
    hideWindow()
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', WINDOW_SCRIPT, PAYLOAD_FILE],
      { windowsHide: true, stdio: 'ignore' },
    )
    lastWindow = child
    child.on('exit', () => {
      if (lastWindow === child) lastWindow = null
    })
    child.on('error', () => {})
    child.unref()
  } catch {
    /* 系统策略不允许时静默失败 */
  }
}

/** The fold's starting point: nothing observed yet. */
function initialState() {
  return {
    turn: 0,
    active: false,
    startedAt: null,
    endedAt: null,
    endKind: null,
    error: null,
    lastText: null,
    duration: 0,
    tools: 0,
  }
}

/**
 * Fold one committed event into the reminder state.
 *
 * Non-relevant events return the same state reference so the registry can gate
 * publication with `Object.is`.
 *
 * @param state - previous state.
 * @param event - committed session event.
 * @returns next state, or `state` unchanged.
 */
function fold(state, event) {
  switch (event.type) {
    case 'turn/start': {
      const data = event.data || {}
      return {
        ...state,
        turn: number(data.turn) || state.turn + 1,
        active: true,
        startedAt: event.time,
        endedAt: null,
        endKind: null,
        error: null,
        duration: 0,
        tools: 0,
      }
    }

    case 'assistant/message': {
      const text = assistantText(event.data && event.data.message)
      if (text === null) return state
      return { ...state, lastText: text }
    }

    case 'tool/call':
      return { ...state, tools: state.tools + 1 }

    case 'turn/end': {
      const data = event.data || {}
      const reason = data.reason || {}
      const kind = text(reason.kind)
      const failure = reason.error || null
      const startedAt = number(state.startedAt)
      const endedAt = number(event.time)
      return {
        ...state,
        active: false,
        endedAt,
        endKind: kind,
        error: failure && text(failure.message) !== null ? clip(text(failure.message), 160) : null,
        duration: startedAt > 0 && endedAt > startedAt ? endedAt - startedAt : 0,
      }
    }

    default:
      return state
  }
}

/** Convert the internal state into the client-visible JSON value. */
function viewOf(state) {
  return {
    turn: state.turn,
    active: state.active,
    startedAt: state.startedAt,
    endedAt: state.endedAt,
    endKind: state.endKind,
    error: state.error,
    lastText: state.lastText,
    duration: state.duration,
    tools: state.tools,
  }
}

/** Clip a message string and collapse whitespace so the card stays tidy. */
function assistantText(message) {
  if (message === null || message === undefined) return null
  const content = message.content
  if (typeof content === 'string') return clip(content.replace(/\s+/g, ' '), 160)
  if (!Array.isArray(content)) return null
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  if (parts.length === 0) return null
  return clip(parts.join(' ').replace(/\s+/g, ' '), 160)
}

/** Coerce a value to a finite number, or 0. */
function number(value) {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : 0
}

/** Coerce a value to a non-empty trimmed string, or null. */
function text(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/** Clip a string to `max` characters. */
function clip(value, max) {
  if (typeof value !== 'string') return null
  return value.length <= max ? value : value.slice(0, max - 1) + '…'
}

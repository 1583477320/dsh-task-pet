# dsh-task-pet · 任务完成桌宠提醒

[![npm](https://img.shields.io/npm/v/dsh-task-pet?color=4d6bfe)](https://www.npmjs.com/package/dsh-task-pet)
[![license](https://img.shields.io/npm/l/dsh-task-pet?color=4d6bfe)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-Windows-4d6bfe)](#)

一轮任务跑完时，**大肥鱼**会从屏幕右下角跳出来，递上一张手写风的提醒卡片。

![桌面上的提醒](https://raw.githubusercontent.com/1583477320/dsh-task-pet/main/docs/desktop.png)

- **窗口内卡片**：DSH 里任何一个会话从「运行中」变成「空闲」，卡片从窗口右下角弹出来，带她的小动作
- **桌面上也有**：每一轮结束时，host 半边用一个无边框、置顶、不抢焦点的窗口在**屏幕右下角**画同一张卡——徽章、标题、正文、用时、两个按钮、右上角关闭，布局和窗口里那张一致；点卡片空白处不会关，只有按钮起作用
- **三种表情**：正常完成 → 开心；本轮报错 → 难过（还会把错误摘要带上来）；被中止 → 歪头思考
- **会眨眼**：待机时每 3–7 秒随机眨一次眼，用的是原画的独立眨眼帧
- **能摸**：点她一下会抖一下、冒出爱心、换成比心表情
- **不打扰**：13 秒后自己收起来；鼠标停在卡片上时不会自动收；弹的时候窗口不在前台，就等你回来再开始计时
- **安静**：一条提示音（可点卡片上的喇叭关掉，开关记在 localStorage）

窗口里那张卡长这样：

![窗口内卡片](https://raw.githubusercontent.com/1583477320/dsh-task-pet/main/docs/inapp.png)

角色形象来自开源桌宠 **[大肥鱼 Dafeiyu](https://github.com/bauerelizabeth07139/dsh-pet-dafeiyu)**（MIT），立绘按原画等比缩放后内联在 `client.js` 里，插件运行时**不请求任何外部资源**。

## 安装

这是一个标准的 DSH bundle，`package.json` 里声明了 `dsh.bundle.patch` 与 `dsh.client`。

**从 npm 装（推荐）**

```bash
# 在 DSH 的 profile 目录里（%USERPROFILE%\.dsh\profiles\desktop）
pnpm add dsh-task-pet
```

然后把 `dsh-task-pet` 加进 profile `package.json` 的 `dsh.profile.bundles` 数组，重启 DSH。

**在应用里装**：*插件 → 添加插件*，粘贴本仓库地址。

**本地开发**：把下面这行加进 profile 的 `package.json` 依赖，再列进 `dsh.profile.bundles`，`pnpm install` 后重启：

```json
"dsh-task-pet": "link:D:/dsh插件/dsh-task-pet"
```

> 桌面那张卡走 PowerShell + WPF，目前只支持 Windows。

## 它怎么知道任务完成了

两半配合：

- **Host 半边**（`index.js`）注册一个会话投影 `taskPet`，把事件日志折成
  `{ turn, active, startedAt, endedAt, endKind, error, lastText, duration }`。
- **Client 半边**（`client.js`）订阅 `ctx.sessions.list`，盯着每个会话的 `running`：
  **true → false** 就是「这一轮结束了」，此时再去读 `taskPet` 判断是完成还是出错。
  投影读不到也不会影响弹出，只是会退化成「完成」。

子代理会话和空白会话不弹，避免刷屏。

## 桌面上的那张卡怎么来的

host 半边在 `turn/end` 时把 `{ mode, title, body, meta, pet }` 写进
`%TEMP%\dsh-task-pet\payload.json`，然后拉起 `pet-window.ps1`：一个 PowerShell + WPF 的
无边框窗口，`Topmost`、`ShowInTaskbar=False`、`ShowActivated=False`（不抢焦点），
放在主屏工作区右下角，15 秒淡出。

因为它是真正的顶层窗口，所以 DSH 最小化、你在微信里打字时，它仍然会出现在屏幕右下角。
`LastWindow` 会被记住：紧接着来第二条时，旧窗口先关掉，屏幕上永远只有一张。

**两张不会同时留着**：

- 弹出那一刻 DSH 已经在前台（桌面端窗口，或浏览器里的 DSH 标签页）→ 桌面脚本写 `shown:false` 跳过桌面卡，只留窗口里那张
- 桌面卡片真正显示后，脚本写 `shown:true` 到 `%TEMP%\dsh-task-pet\status.json`；Client 在画窗口内卡片前先通过
  `GET /desktop-status?sessionId=…&endedAt=…` 问 host 这一轮的结果
  - 已经用桌面卡提醒过 → 窗口内不再重复弹；即使页面的会话通知晚到、你已经切回 DSH，也不会再「重新弹一次」
  - 桌面卡被跳过（DSH 本来就在前面）→ 正常弹窗口内那张
- 卡片在桌面上时，**只要 DSH 回到前台就自动收起**，不需要手动关：
  - 点任务栏/托盘的 DSH 图标、用 Alt+Tab 切回来、从别的浏览器标签切回 DSH 标签页，都算
  - 页面侧走一条本地回环信号：`fetch('http://127.0.0.1:47831/hide')`，host 收到就把窗口杀掉；
    浏览器里开的 DSH 没有桌面版的窗口标题，靠标题猜不出来，所以必须由页面自己说一声
  - 标题/进程名轮询（每 400 毫秒）作为兜底，桌面版即使信号没发出去也会关
- 点卡片上的「打开会话」→ 把 DSH 提到最前，然后立刻收起自己；窗口内不会再弹一次
- 每一轮结束都写一行日志到 `%TEMP%\dsh-task-pet\window.log`（含当时的前台窗口标题），排查时就靠它

桌面这张卡的交互和窗口里那张对齐：只有**右上角 ×**、**知道了**、**打开会话**会响应，点卡片空白处什么都不发生；
点桌宠会压一下并冒爱心。唯一没有复刻的是喇叭按钮——这张卡本身不发声，提示音是 DSH 里那张卡放的。
「打开会话」在桌面环境里只能把 DSH 窗口提到最前，没法直接跳到某个会话（那是窗口内部的导航）。

## 配置

在 profile 的 `cordis.patch.yml` 里给这一行加 `config`：

```yaml
- id: dsh-task-pet
  name: 'dsh-task-pet'
  config:
    enabled: false   # 临时关掉插件
```

## 调试

页面控制台里：

```js
window.__DSH_TASK_PET__.preview('success')  // 直接看卡片
window.__DSH_TASK_PET__.preview('fail')
window.__DSH_TASK_PET__.hide()

// 提示音开关存在 localStorage 里：
localStorage.setItem('dsh-task-pet:sound', 'off')
```

## 开发

```bash
node build.mjs     # src/ → client.js（样式和立绘内联）
```

`test/harness.html` 是一个不依赖 DSH 的假宿主页面，用 `?capture&mode=fail` 打开就能离线预览三种状态。

## 许可

代码 MIT（见 `LICENSE`）。角色立绘 © bauerelizabeth07139，同样以 MIT 授权，原仓库：
<https://github.com/bauerelizabeth07139/dsh-pet-dafeiyu>

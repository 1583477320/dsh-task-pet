// 把 src/ui.js + src/style.css + assets/*.webp 打包成单文件 client.js。
// 立绘用 data: URL 内联，插件运行时不需要任何额外的静态资源请求。
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const POSES = ['idle', 'blink', 'happy', 'sad', 'think', 'love']

const css = readFileSync(path.join(root, 'src', 'style.css'), 'utf8')
const sprites = {}
for (const pose of POSES) {
  const file = path.join(root, 'assets', pose + '.webp')
  sprites[pose] = 'data:image/webp;base64,' + readFileSync(file).toString('base64')
}

let source = readFileSync(path.join(root, 'src', 'ui.js'), 'utf8')
source = source.replace('__CSS_JSON__', JSON.stringify(css))
source = source.replace('__SPRITES_JSON__', JSON.stringify(sprites))

const banner =
  '/* dsh-task-pet — 由 build.mjs 从 src/ 生成，请勿直接编辑。\n' +
  '   角色立绘：大肥鱼 (Dafeiyu)，MIT，github.com/bauerelizabeth07139/dsh-pet-dafeiyu */\n'

writeFileSync(path.join(root, 'client.js'), banner + source, 'utf8')
console.log('client.js', (Buffer.byteLength(banner + source) / 1024).toFixed(1), 'KB')

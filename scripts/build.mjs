import { build } from 'esbuild'
import { mkdir, copyFile, writeFile, lstat, readdir, unlink } from 'node:fs/promises'
import { PNG } from 'pngjs'
await mkdir('dist', { recursive: true })
if ((await lstat('dist')).isSymbolicLink()) throw new Error('构建目录不能是链接')
const result = await build({
  write: false,
  entryPoints: {
    worker: 'src/background/index.ts',
    panel: 'src/panel/index.ts',
    audio: 'src/audio.ts',
    content: 'src/content/index.ts'
  },
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'chrome120',
  charset: 'utf8',
  outdir: 'dist',
  legalComments: 'none',
  logLevel: 'info'
})
// 只清理构建目录中的静态文件，拒绝意外目录或链接。
for (const entry of await readdir('dist', { withFileTypes: true })) {
  if (!entry.isFile() || !/^[-.\w]+\.(?:js|map|json|html|css|png)$/.test(entry.name))
    throw new Error('请检查 dist 内的非构建文件')
  await unlink('dist/' + entry.name)
}
for (const file of result.outputFiles) await writeFile(file.path, file.contents)
for (const [from, to] of [
  ['manifest.json', 'manifest.json'],
  ['src/panel/panel.html', 'panel.html'],
  ['src/panel/panel.css', 'panel.css']
])
  await copyFile(from, 'dist/' + to)
await writeFile(
  'dist/audio.html',
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>本地提醒</title><script src="audio.js"></script></html>'
)
// 小尺寸标志使用分层的白色芯片图形。
for (const size of [16, 48, 128]) {
  const png = new PNG({ width: size, height: size })
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = (size * y + x) * 4
      const u = (x + 0.5) / size,
        v = (y + 0.5) / size,
        dx = Math.abs(u - 0.5),
        dy = Math.abs(v - 0.5)
      const a = Math.hypot(Math.max(dx - 0.27, 0), Math.max(dy - 0.27, 0)) < 0.22
      const layer =
        (dx < 0.32 && Math.abs(v - 0.37) + dx * 0.5 < 0.16) ||
        [0.53, 0.67].some((h) => dx < 0.31 && Math.abs(v - h - dx * 0.48) < 0.04)
      png.data.set(layer ? [255, 255, 255, 255] : [112 - 45 * v, 90 - 40 * v, 229 - 38 * v, a ? 255 : 0], i)
    }
  await writeFile('dist/icon' + size + '.png', PNG.sync.write(png))
}

import { build } from 'esbuild'
import { mkdir, mkdtemp, readFile, writeFile, lstat, readdir, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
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
const files = new Map(result.outputFiles.map((file) => [basename(file.path), file.contents]))
for (const [from, to] of [
  ['manifest.json', 'manifest.json'],
  ['src/panel/panel.html', 'panel.html'],
  ['src/panel/panel.css', 'panel.css']
])
  files.set(to, await readFile(from))
files.set(
  'audio.html',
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
  files.set('icon' + size + '.png', PNG.sync.write(png))
}

// 完成构建后逐个替换产物，最后发布清单。遇到用户文件或链接时保持原目录不动。
for (const entry of await readdir('dist', { withFileTypes: true })) {
  if (!entry.isFile() || !files.has(entry.name)) throw new Error('dist 含非构建文件，请先移出 ' + entry.name)
}
const stage = await mkdtemp('.watch-build-')
try {
  for (const [name, data] of files) await writeFile(join(stage, name), data)
  for (const name of files.keys())
    if (name !== 'manifest.json') await rename(join(stage, name), join('dist', name))
  await rename(join(stage, 'manifest.json'), 'dist/manifest.json')
} finally {
  await rm(stage, { recursive: true, force: true })
}

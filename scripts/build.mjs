import { build } from 'esbuild'
import { mkdir, mkdtemp, readFile, writeFile, lstat, readdir, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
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
  // 压缩语法与空白，保留函数名用于堆栈定位和独立发行验收。
  minifySyntax: true,
  minifyWhitespace: true,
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
  ['LICENSE', 'LICENSE'],
  ['src/github.svg', 'github.svg'],
  ['src/panel/panel.html', 'panel.html'],
  ['src/panel/panel.css', 'panel.css']
])
  files.set(to, await readFile(from))
files.set(
  'audio.html',
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>AutoDL Watch · 本地提醒</title><script src="audio.js"></script></html>'
)
for (const size of [16, 32, 48, 128]) {
  const file = 'icon' + size + '.png'
  files.set(file, await readFile(join('src', file)))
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

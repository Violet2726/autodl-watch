import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const stage = resolve(process.argv[2])
const extension = join(stage, 'edge')
const manifest = JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'))
const edge = ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA']
  .map((key) => join(process.env[key] ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
  .find(existsSync)
assert.ok(edge, '未找到 Microsoft Edge')
// Windows Chromium 以解压目录的 UTF-16 路径派生开发扩展 ID。
const id = createHash('sha256')
  .update(extension, 'utf16le')
  .digest('hex')
  .slice(0, 32)
  .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)))
const run = spawnSync(
  edge,
  [
    '--headless',
    '--edge-skip-compat-layer-relaunch', // 避免 Edge 二次启动后丢失 --dump-dom 输出。
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--host-resolver-rules=MAP api.github.com ~NOTFOUND',
    '--user-data-dir=' + join(stage, 'profile'),
    '--load-extension=' + extension,
    '--dump-dom',
    'chrome-extension://' + id + '/panel.html'
  ],
  { encoding: 'utf8', timeout: 45000, windowsHide: true }
)
if (run.error) throw run.error
assert.equal(run.status, 0, 'Edge 无法启动测试配置')
assert.ok(run.stdout.includes('<strong>' + manifest.name + '</strong>'), '扩展名称与侧栏不一致')
assert.equal(
  run.stdout.match(/<button id="version"[^>]*>v([^<]+)<\/button>/)?.[1],
  manifest.version_name ?? manifest.version,
  '扩展未加载或面板版本不符'
)
assert.ok(run.stdout.includes('data-mode="simulate" class="active"'), '初次运行未选中模拟模式')
assert.ok(run.stdout.includes('id="start" disabled'), '未绑定页面时启动操作应不可用')
console.log('Edge 已加载 ZIP 解压目录并运行侧栏页面，版本 ' + (manifest.version_name ?? manifest.version))

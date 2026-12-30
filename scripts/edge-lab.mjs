// 仅用于发行验收和性能实验。浏览器实例、用户目录和回环站点均为本次测试独占。
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

function launchPanel() {
  chrome.runtime.onInstalled.addListener(() => {
    void chrome.tabs.create({ url: chrome.runtime.getURL('panel.html'), active: true })
  })
}

export async function runEdgeTrial(dist, { serve, prepare, timeout, flags = [] }) {
  const edge = ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA']
    .map((k) => join(process.env[k] ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    .find(existsSync)
  assert.ok(edge, '未找到 Microsoft Edge')
  const root = mkdtempSync(join(tmpdir(), 'watch-trial-'))
  const dir = join(root, 'edge')
  const result = Promise.withResolvers()
  const server = createServer({ maxHeaderSize: 128 * 1024 }, (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    res.setHeader('Cache-Control', 'no-store')
    if (u.pathname === '/done') {
      res.end()
      result.resolve(u.searchParams.get('out') ?? '')
      return
    }
    serve(u, res, req)
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const site = 'http://127.0.0.1:' + server.address().port
    cpSync(resolve(dist), dir, { recursive: true })
    const read = (name) => readFileSync(join(dir, name), 'utf8')
    const write = (name, data) => writeFileSync(join(dir, name), data)
    const manifest = JSON.parse(read('manifest.json'))
    manifest.host_permissions = manifest.content_scripts[0].matches = ['http://127.0.0.1/*']
    manifest.content_security_policy.extension_pages += "; img-src 'self' " + site
    const header = prepare({ site, read, write, manifest })
    write('manifest.json', JSON.stringify(manifest))
    // 未完成的图片会让 Edge 整场持续加载。改用安装事件开页，完成时才向回环站点交付结果。
    write('worker.js', read('worker.js') + '\n;(' + launchPanel + ')();')
    const child = spawn(
      edge,
      [
        ...flags,
        '--headless',
        '--edge-skip-compat-layer-relaunch',
        '--mute-audio',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--user-data-dir=' + join(root, 'profile'),
        '--load-extension=' + dir,
        'about:blank'
      ],
      { timeout, windowsHide: true, stdio: 'ignore' }
    )
    const closed = once(child, 'close')
    try {
      if (header) console.log(JSON.stringify({ version: manifest.version, pid: child.pid, ...header }))
      const output = await Promise.race([
        result.promise,
        closed.then(([code, signal]) => {
          throw Error('隔离 Edge 未返回结果，退出状态 ' + (signal ?? code))
        })
      ])
      return { output, version: manifest.version }
    } finally {
      // 只终止当前脚本创建的子进程，等待其退出后再清理本次目录。
      if (child.exitCode === null && child.signalCode === null) child.kill()
      await closed
    }
  } finally {
    server.close()
    server.closeAllConnections()
    if (resolve(root, '..') === resolve(tmpdir()) && root.startsWith(join(tmpdir(), 'watch-trial-')))
      rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 })
  }
}

// 仅用于发行验收和性能实验。浏览器实例、用户目录和回环站点均为本次测试独占。
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

// 两个包的数字版本相同。只对已知基线使用旧测试授权，不根据版本显示名猜测。
export const betaOne = folder =>
  createHash('sha256').update(readFileSync(join(folder, 'worker.js'))).digest('hex') ===
    '590354b152b04c000d08824f15ee636fafa11f3d88cfdf3695545bf2ce721237'

function launchPanel(checkUpdates) {
  chrome.runtime.onInstalled.addListener(async () => {
    if (!checkUpdates) await chrome.storage.local.set({ updates: { auto: false } })
    void chrome.tabs.create({ url: chrome.runtime.getURL('panel.html'), active: true })
  })
}

// 仅给隔离副本计数，不记录请求参数、状态内容或凭据。
function monitorWorker() {
  const local = chrome.storage.local
  const get = local.get.bind(local),
    set = local.set.bind(local)
  const events = {
    reads: 0,
    draftWrites: 0,
    writes: 0,
    mailReads: [],
    mailWrites: [],
    results: [],
    requests: [],
    alarms: 0,
    timers: 0,
    tabMessages: 0
  }
  local.get = (key) => {
    if (key === 'email' || key === 'emailKey' || (Array.isArray(key) && key.includes('email')))
      events.mailReads.push(performance.now())
    if (key === 'state') events.reads++
    return get(key)
  }
  local.set = async (record) => {
    if (record.lastDraft) events.draftWrites++
    if (record.email) events.mailWrites.push(performance.now())
    if (record.state) events.writes++
    await set(record)
    if (['READY', 'VERIFYING'].includes(record.state?.job?.phase)) events.results.push(performance.now())
  }
  // 落盘和派发在同一个工作进程按序计数，不能用本机服务端的墙钟倒推调用顺序。
  const originalFetch = self.fetch.bind(self)
  self.fetch = (...args) => {
    events.requests.push([events.results.length, performance.now()])
    return originalFetch(...args)
  }
  const alarm = chrome.alarms.create.bind(chrome.alarms)
  chrome.alarms.create = (...args) => {
    events.alarms++
    return alarm(...args)
  }
  const later = self.setTimeout
  self.setTimeout = (...args) => {
    events.timers++
    return later(...args)
  }
  const send = chrome.tabs.sendMessage.bind(chrome.tabs)
  chrome.tabs.sendMessage = (...args) => {
    events.tabMessages++
    return send(...args)
  }
  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    if (m.collectMailStats) reply(events)
  })
}
function monitorPanel(site, mode, count) {
  const enabled = mode !== 'off'
  let complete,
    started = 0
  const done = new Promise((resolve) => {
    complete = resolve
  })
  globalThis.prepareMail = async () => {
    if (!enabled) return
    await chrome.storage.local.set({
      email: { enabled: true, service: 'service_mock', template: 'template_mock', result: 'ready' },
      emailKey: crypto.randomUUID()
    })
    chrome.storage.onChanged.addListener((changes, area) => {
      const result = changes.email?.newValue?.result
      if (area !== 'local') return
      if (result === 'unknown') started++
      const expected = mode === 'ok' ? 'accepted' : mode === 'error' ? 'server' : 'timeout'
      if (started === count && result === expected) complete()
    })
  }
  globalThis.collectMail = async () => {
    const end = Date.now()
    const settled =
      !enabled ||
      (await Promise.race([done.then(() => true), new Promise((r) => setTimeout(() => r(false), 11000))]))
    const sample = await chrome.runtime.sendMessage({ collectMailStats: true })
    await new Promise((resolve) => {
      const img = new Image()
      img.onload = img.onerror = resolve
      img.src =
        site +
        '/counts?stats=' +
        encodeURIComponent(JSON.stringify({ ...sample, end, finish: Date.now(), settled }))
    })
  }
}

export async function runEdgeTrial(dist, { serve, prepare, timeout, flags = [], checkUpdates = false }) {
  const edge = ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA']
    .map((k) => join(process.env[k] ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    .find(existsSync)
  assert.ok(edge, '未找到 Microsoft Edge')
  const root = mkdtempSync(join(tmpdir(), 'watch-trial-'))
  const dir = join(root, 'edge')
  const result = Promise.withResolvers()
  const mode = process.env.WATCH_MAIL
  const receipts = [],
    cancelled = []
  let stats
  if (mode) assert.ok(['off', 'ok', 'timeout', 'error'].includes(mode))
  const server = createServer({ maxHeaderSize: 128 * 1024 }, (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    res.setHeader('Cache-Control', 'no-store')
    if (mode && u.pathname === '/counts') {
      stats = JSON.parse(u.searchParams.get('stats'))
      return res.end()
    }
    if (mode && u.pathname === '/send') {
      receipts.push(Date.now())
      req.resume()
      if (mode === 'timeout') {
        res.on('close', () => cancelled.push(Date.now()))
        return
      }
      res.setHeader('Content-Type', 'text/plain')
      if (mode === 'error') {
        res.statusCode = 503
        return res.end('Unavailable')
      }
      return res.end('OK')
    }
    if (u.pathname === '/done') {
      res.end()
      result.resolve(u.searchParams.get('out') ?? '')
      return
    }
    serve(u, res, req, join(root, 'profile'))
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
    // 所有测试副本只能连接本机模拟服务，不接收真实配置。
    const relay = site.replace('127.0.0.1', 'localhost')
    if (manifest.optional_host_permissions) {
      const endpoint = 'https://api.emailjs.com/api/v1.0/email/send'
      manifest.optional_host_permissions = ['http://localhost/*']
      manifest.content_security_policy.extension_pages =
        manifest.content_security_policy.extension_pages.replace(endpoint, relay + '/send')
      assert.ok(manifest.content_security_policy.extension_pages.includes('connect-src ' + relay + '/send'))
      for (const file of ['worker.js', 'panel.js']) {
        const local = read(file)
          .replaceAll('https://api.emailjs.com/*', 'http://localhost/*')
          .replaceAll(endpoint, relay + '/send')
        assert.ok(!local.includes('api.emailjs.com'))
        write(file, local)
      }
    }
    // 回环验收与性能实验不访问真实 GitHub，即使合成偏好意外开启也由 CSP 阻止。
    manifest.content_security_policy.extension_pages =
      manifest.content_security_policy.extension_pages.replace(
        ' https://api.github.com/repos/Violet2726/autodl-watch/releases/latest',
        ''
      )
    const header = prepare({ site, relay, read, write, manifest })
    if (mode) {
      // 授权流程另行验证。吞吐量测量只改变临时副本的本机授权与模拟服务行为。
      if (mode !== 'off') {
        manifest.host_permissions = [...manifest.host_permissions, ...manifest.optional_host_permissions]
        delete manifest.optional_host_permissions
      }
      const file = header ? 'probe.js' : 'test.js'
      const count = header ? Number(process.argv[4]) : 1
      const bench = read(file)
        .replace(
          'const n = sizes[(k + i) % sizes.length]',
          'if(i||k)await new Promise(ok=>setTimeout(ok,1200));$&'
        )
        .replace(
          header ? "await loaded('/console/instance/list', false)" : "set('models', model)\n    if (dormant)",
          'await prepareMail();$&'
        )
        .replace('observer.disconnect()\n    ', 'observer.disconnect();await collectMail();\n    ')
      assert.ok(bench.includes('await prepareMail();') && bench.includes('await collectMail();'))
      write(
        file,
        '(' +
          monitorPanel +
          ')(' +
          JSON.stringify(site) +
          ',' +
          JSON.stringify(mode) +
          ',' +
          count +
          ');\n' +
          bench
      )
      write('worker.js', '(' + monitorWorker + ')();\n' + read('worker.js'))
    }
    write('manifest.json', JSON.stringify(manifest))
    // 未完成的图片会让 Edge 整场持续加载。改用安装事件开页，完成时才向回环站点交付结果。
    write('worker.js', read('worker.js') + '\n;(' + launchPanel + ')(' + checkUpdates + ');')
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
      if (header) console.log(JSON.stringify({ version: manifest.version_name ?? manifest.version, pid: child.pid, ...header }))
      const output = await Promise.race([
        result.promise,
        closed.then(([code, signal]) => {
          throw Error('隔离 Edge 未返回结果，退出状态 ' + (signal ?? code))
        })
      ])
      if (mode) {
        assert.ok(stats, output.slice(0, 100))
        console.log(JSON.stringify({ mode, stats, receipts, cancelled }))
        assert.ok(stats.settled, '未收到对应邮件状态')
        const expected = mode !== 'off' ? (header ? Number(process.argv[4]) : 1) : 0
        assert.equal(receipts.length, expected)
        assert.equal(cancelled.length, mode === 'timeout' ? expected : 0)
        assert.ok(!stats.mailReads.length || stats.mailReads[0] >= stats.results[0])
        assert.equal(stats.requests.length, expected)
        assert.ok(
          stats.requests.every(([, t], i) => i === 0 || t - stats.requests[i - 1][1] >= 1000),
          '派发间隔小于 1 秒'
        )
        assert.ok(stats.requests.every(([n, t], i) => n === i + 1 && t >= stats.results[i]))
      }
      return { output, version: manifest.version_name ?? manifest.version }
    } finally {
      // 只终止当前脚本创建的子进程，等待其退出后再清理本次目录。
      if (child.exitCode === null && child.signalCode === null) child.kill()
      await closed
    }
  } finally {
    server.close()
    server.closeAllConnections()
    // Windows 上 Edge 子进程释放临时文件可能稍晚。清理只作用于本次创建的目录。
    assert.equal(resolve(root, '..'), resolve(tmpdir()))
    assert.ok(root.startsWith(join(tmpdir(), 'watch-trial-')))
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  }
}

// 只连接当前测试进程新建的回环调试端口。
export async function wait(fn, label, ms = 12000) {
  const end = performance.now() + ms
  do {
    const value = await fn()
    if (value) return value
    await delay(60)
  } while (performance.now() < end)
  throw Error('等待失败：' + label)
}
export async function connect(target, port, online = true) {
  assert.ok(target.webSocketDebuggerUrl.startsWith('ws://127.0.0.1:' + port + '/devtools/page/'))
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await once(socket, 'open')
  let id = 0,
    confirmed = false,
    permitReload = false,
    prompts = 0
  function send(method, params = {}) {
    const n = ++id
    return new Promise((resolve, reject) => {
      const receive = ({ data }) => {
        const msg = JSON.parse(data)
        if (msg.id !== n) return
        clearTimeout(timer)
        socket.removeEventListener('message', receive)
        if (msg.error) reject(Error(method + ' ' + msg.error.message))
        else resolve(msg.result)
      }
      const timer = setTimeout(() => {
        socket.removeEventListener('message', receive)
        reject(Error(method + ' timed out'))
      }, 6000)
      socket.addEventListener('message', receive)
      socket.send(JSON.stringify({ id: n, method, params }))
    })
  }
  socket.addEventListener('message', ({ data }) => {
    const e = JSON.parse(data)
    if (e.method !== 'Page.javascriptDialogOpening') return
    const recognized =
      !online &&
      e.params.type === 'confirm' &&
      e.params.message.startsWith('确认已将新版文件完整覆盖到原扩展目录')
    if (recognized) prompts++
    confirmed = recognized && permitReload
    socket.send(
      JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: confirmed } })
    )
  })
  await send('Page.enable')
  const read = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? '页面执行失败')
    return r.result.value
  }
  async function click(name) {
    const point = await read(
      '(()=>{const e=document.getElementById(' +
        JSON.stringify(name) +
        ");if(!e||e.disabled||!e.offsetWidth)return;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return e.contains(document.elementFromPoint(x,y))?{x,y}:null})()"
    )
    assert.ok(point, '按钮不可用：' + name)
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...point })
    }
  }
  return {
    send,
    read,
    click,
    confirmed: () => confirmed,
    prompts: () => prompts,
    allowReload: () => {
      permitReload = true
    },
    close: () => socket.close()
  }
}

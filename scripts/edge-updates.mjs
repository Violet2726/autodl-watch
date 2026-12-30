// 只控制本脚本新建的临时 Edge。发行验收只访问回环服务，显式 --github 模式才查公开仓库。
// --github-download 只校验下载摘要；网络下载物永不解压或执行。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, readdirSync, copyFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { runEdgeTrial } from './edge-lab.mjs'

const [folder, mode] = process.argv.slice(2)
assert.ok(folder && mode, '请传入扩展目录和本机安装包，或指定 --github / --github-download')
const online = mode === '--github' || mode === '--github-download'
const installer = 'AutoDL-Watch-edge.zip'
const api = 'https://api.github.com/repos/Violet2726/autodl-watch/releases/latest'
const releases = 'https://github.com/Violet2726/autodl-watch/releases'
const source = resolve(folder)
const actual = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8'))
const localZip = online ? undefined : readFileSync(mode)
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
let site,
  started = false,
  checks = 0,
  downloads = 0

async function wait(fn, label, ms = 12000) {
  const end = performance.now() + ms
  do {
    const value = await fn()
    if (value) return value
    await delay(60)
  } while (performance.now() < end)
  throw Error('等待失败：' + label)
}
async function connect(target, port) {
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

// 此路径仅处理同一次构建且逐文件验证一致的本机安装包。覆盖的是测试目录。
function replaceFiles(download, profile) {
  assert.ok(!online && localZip)
  assert.equal(sha(readFileSync(download)), sha(localZip))
  const root = dirname(profile)
  const unpack = join(root, 'unpacked')
  const ext = join(root, 'edge')
  assert.ok(root.includes('watch-trial-') && !existsSync(unpack))
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:WATCH_CHECK_FILE,$env:WATCH_CHECK_DIR)"
    ],
    {
      env: { ...process.env, WATCH_CHECK_FILE: download, WATCH_CHECK_DIR: unpack },
      windowsHide: true,
      timeout: 20000
    }
  )
  const names = readdirSync(source).sort()
  assert.equal(names.length, 14)
  assert.deepEqual(readdirSync(unpack).sort(), names)
  for (const n of names)
    assert.equal(sha(readFileSync(join(unpack, n))), sha(readFileSync(join(source, n))), n)
  for (const n of names) copyFileSync(join(unpack, n), join(ext, n))
}

async function verify(profile) {
  const port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0])
  assert.ok(port > 0 && port < 65536)
  const addr = 'http://127.0.0.1:' + port
  const targets = () => fetch(addr + '/json/list').then((r) => r.json())
  const current = await wait(
    async () =>
      (await targets()).find(
        (t) => t.type === 'page' && /^chrome-extension:\/\/[a-p]{32}\/panel\.html$/.test(t.url)
      ),
    '侧栏'
  )
  const tab = await connect(current, port)
  const downloadDir = join(dirname(profile), 'downloads')
  const file = join(downloadDir, installer)
  mkdirSync(downloadDir)
  const get = 'chrome.storage.local.get("updates").then(v=>v.updates)'
  const info = { mode: online ? mode.slice(2) : 'loopback', build: actual.version }
  try {
    await tab.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })
    await wait(
      () =>
        tab.read('document.getElementById("version")?.getAttribute("aria-label")?.startsWith("当前版本")'),
      '打开'
    )
    assert.equal(await tab.read('chrome.permissions.contains({origins:["https://api.github.com/*"]})'), false)
    await tab.click('version')
    assert.equal(await tab.read('document.getElementById("autoUpdate").checked'), false)
    assert.equal(await tab.read(get), undefined)
    assert.equal(checks, 0)
    await tab.click(online ? 'checkUpdate' : 'autoUpdate')
    await wait(() => tab.read('!document.getElementById("checkUpdate").disabled'), '收到回执')
    const data = await tab.read(get)
    assert.ok(data?.version, '未能取得版本：' + (data?.error || '无回执'))
    assert.equal(data.auto, !online)
    info.latest = data.version
    info.available = await tab.read('!document.getElementById("downloadUpdate").hidden')
    if (online && mode === '--github') return info
    assert.equal(info.available, true)
    if (!online) {
      assert.equal(checks, 1)
      assert.equal(data.version, actual.version)
      assert.equal(await tab.read('document.querySelectorAll("#releaseNotes li").length'), 2)
      assert.equal(await tab.read('document.querySelectorAll("#releaseNotes img").length'), 0)
      assert.ok(
        await tab.read(
          'chrome.runtime.sendMessage({channel:"watch-panel",op:"settings",revision:0,input:{interval:2,minutes:65,failures:4}}).then(r=>r.ok)'
        )
      )
      // 在同一进程中真正重开面板。只更改临时配置的上次检查时刻，不更改机器时钟。
      for (const expired of [false, true]) {
        if (expired)
          await tab.read(
            'chrome.storage.local.set({updates:{auto:true,at:Date.now()-86401000,version:"1.0.0"}})'
          )
        const before = await tab.read('performance.timeOrigin')
        await tab.send('Page.reload')
        await wait(async () => {
          try {
            return await tab.read(
              'performance.timeOrigin!== ' + before + ' && !!document.querySelector("#version[data-new]")'
            )
          } catch {
            return false
          }
        }, '重开并恢复角标')
        assert.equal(checks, expired ? 2 : 1)
      }
      await tab.click('version')
      await wait(() => tab.read('!document.getElementById("downloadUpdate").disabled'), '可下载')
    }
    await tab.click('downloadUpdate')
    await wait(() => existsSync(file) && readFileSync(file).length > 0, '接收安装包', 30000)
    info.sha256 = sha(readFileSync(file))
    if (online) {
      const response = await fetch(api, { redirect: 'error', signal: AbortSignal.timeout(10000) })
      assert.equal(response.status, 200)
      const release = await response.json()
      assert.equal(release.tag_name, 'v' + data.version)
      assert.equal(release.assets.find((f) => f.name === installer)?.digest, 'sha256:' + info.sha256)
      return info
    }
    assert.equal(downloads, 1)
    assert.equal(checks, 2)
    assert.equal(await tab.read('document.getElementById("updateHow").open'), true)
    await tab.send('Page.bringToFront')
    await tab.read('chrome.storage.session.set({beforeReload:true})')
    const old = (await targets()).find(
      (t) => t.type === 'service_worker' && t.url === current.url.replace('panel.html', 'worker.js')
    )
    assert.ok(old)
    // 第一次取消确认。侧栏与后台仍应存活，不能因为下载完成就重载。
    await tab.click('reloadUpdate')
    await wait(() => tab.prompts() === 1, '第一次重载确认')
    assert.equal(tab.confirmed(), false)
    assert.equal(await tab.read('chrome.storage.session.get("beforeReload").then(r=>r.beforeReload)'), true)
    assert.ok((await targets()).some((t) => t.id === old.id))
    replaceFiles(file, profile)
    tab.allowReload()
    await tab.click('reloadUpdate').catch((e) => {
      if (!tab.confirmed()) throw e
    })
    await wait(() => tab.confirmed() && tab.prompts() === 2, '确认重载')
    await wait(async () => !(await targets()).some((t) => t.id === old.id), '原工作进程退出')
    const next = await fetch(addr + '/json/new?' + encodeURIComponent(current.url), { method: 'PUT' })
    assert.equal(next.status, 200)
    const fresh = await connect(await next.json(), port)
    try {
      await wait(
        () =>
          fresh.read(
            "document.getElementById('version')?.textContent==='v" +
              actual.version +
              "' && document.getElementById('minutes')?.value==='65'"
          ),
        '同目录新版本恢复设置'
      )
      assert.equal(
        await fresh.read('chrome.storage.session.get("beforeReload").then(r=>!!r.beforeReload)'),
        false
      )
      assert.equal((await fresh.read(get)).auto, true)
      assert.equal(await fresh.read('document.getElementById("version").hasAttribute("data-new")'), false)
      assert.equal(await fresh.read('document.getElementById("payConsent").checked'), false)
      assert.equal(await fresh.read('chrome.runtime.getManifest().version'), actual.version)
      return { ...info, checks, downloads, cancelledFirst: true, reloaded: true, restored: true }
    } finally {
      fresh.close()
    }
  } finally {
    tab.close()
  }
}
const { output } = await runEdgeTrial(source, {
  timeout: 80000,
  flags: ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'],
  prepare({ site: root, manifest, read, write }) {
    site = root
    const endpoint = online ? api : site + '/latest'
    manifest.version = online ? (mode === '--github' ? actual.version : '0.0.1') : '1.6.2'
    delete manifest.content_scripts
    delete manifest.optional_host_permissions
    delete manifest.host_permissions
    manifest.content_security_policy.extension_pages =
      "default-src 'self';script-src 'self';object-src 'none';connect-src " +
      endpoint +
      ";img-src 'self' " +
      site
    if (!online)
      write(
        'worker.js',
        read('worker.js')
          .replace(api, endpoint)
          .replaceAll(releases, site + '/releases')
      )
    write('panel.js', read('panel.js') + '\n;new Image().src=' + JSON.stringify(site + '/start') + ';')
  },
  serve(u, res, req, profile) {
    if (u.pathname === '/start' && !started) {
      started = true
      verify(profile)
        .then(
          (info) => JSON.stringify(info),
          (error) => 'failed ' + error.stack
        )
        .then((out) => fetch(site + '/done?out=' + encodeURIComponent(out)))
    }
    if (!online && u.pathname === '/latest') {
      checks++
      assert.equal(req.method, 'GET')
      assert.ok(!u.search && !req.headers.cookie && !req.headers.authorization && !req.headers.referer)
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Access-Control-Allow-Origin', '*')
      return res.end(
        JSON.stringify({
          tag_name: 'v' + actual.version,
          html_url: site + '/releases/tag/v' + actual.version,
          draft: false,
          prerelease: false,
          assets: [
            {
              state: 'uploaded',
              name: installer,
              size: localZip.length,
              browser_download_url: site + '/releases/download/v' + actual.version + '/' + installer
            }
          ],
          body: '## 新版\n- 版本检查\n- <img src=x> 应显示原文\n## 安装\n- 另有说明'
        })
      )
    }
    if (!online && u.pathname === '/releases/download/v' + actual.version + '/' + installer) {
      downloads++
      res.setHeader('Content-Type', 'application/zip')
      res.setHeader('Content-Disposition', 'attachment; filename="' + installer + '"')
      return res.end(localZip)
    }
    res.end()
  }
})
assert.ok(output?.startsWith('{'), output)
console.log(output)

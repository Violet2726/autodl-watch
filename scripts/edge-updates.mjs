// 只控制本脚本新建的临时 Edge。发行验收只访问回环服务，显式 --github 模式才查公开仓库。
// --github-download 只校验下载摘要；网络下载物永不解压或执行。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, copyFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { connect, wait, runEdgeTrial } from './edge-lab.mjs'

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
  const tab = await connect(current, port, online)
  const downloadDir = join(dirname(profile), 'downloads')
  const file = join(downloadDir, installer)
  mkdirSync(downloadDir)
  const get = 'chrome.storage.local.get("updates").then(v=>v.updates)'
  // 静态 HTML 就有 aria-label，必须等扩展恢复设置后写入实际版本。
  const ready = 'document.getElementById("version")?.getAttribute("aria-label")?.startsWith("当前版本")'
  const enabled = 'document.getElementById("updates")?.open && !document.getElementById("checkUpdate").disabled'
  const info = { mode: online ? mode.slice(2) : 'loopback', build: actual.version }
  try {
    await tab.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })
    await wait(() => tab.read(ready), '打开')
    assert.equal(await tab.read('chrome.permissions.contains({origins:["https://api.github.com/*"]})'), false)
    await tab.click('version')
    await wait(() => tab.read(enabled), '收到回执')
    assert.equal(await tab.read('document.getElementById("autoUpdate").checked'), true)
    const data = await tab.read(get)
    assert.ok(data?.version, '未能取得版本：' + (data?.error || '无回执'))
    assert.equal(data.auto, true)
    info.latest = data.version
    info.available = await tab.read('!document.getElementById("downloadUpdate").hidden')
    if (online && mode === '--github') return info
    assert.equal(info.available, true)
    if (!online) {
      assert.equal(checks, 1)
      assert.equal(data.version, actual.version)
      assert.equal(await tab.read('document.querySelectorAll("#releaseNotes li").length'), 2)
      assert.equal(await tab.read('document.querySelectorAll("#releaseNotes img").length'), 0)
      // 主动关闭后，即使记录已过期，重开也保持静默。手动查一次不能暗中重开订阅。
      await tab.click('autoUpdate')
      await wait(async () => (await tab.read(get))?.auto === false, '关闭自动检查')
      await tab.read('chrome.storage.local.set({updates:{auto:false,at:Date.now()-86401000,version:"1.0.0"}})')
      const previous = await tab.read('performance.timeOrigin')
      await tab.send('Page.reload')
      await wait(async () => {
        try {
          return await tab.read('performance.timeOrigin!==' + previous + ' && ' + ready)
        } catch { return false }
      }, '关闭后重开')
      await tab.click('version')
      await wait(() => tab.read(enabled), '重开后可以手动检查')
      assert.equal(await tab.read('document.getElementById("autoUpdate").checked'), false)
      assert.equal(checks, 1)
      await tab.click('checkUpdate')
      await wait(async () => (await tab.read(get))?.version === actual.version &&
        await tab.read(enabled), '手动检查')
      assert.equal((await tab.read(get)).auto, false)
      assert.equal(checks, 2)
      await tab.click('autoUpdate')
      await wait(async () => (await tab.read(get))?.auto === true, '重新启用')
      assert.equal(checks, 2)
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
        assert.equal(checks, expired ? 3 : 2)
      }
      await tab.click('version')
      await wait(() => tab.read(enabled + ' && !document.getElementById("downloadUpdate").hidden && !document.getElementById("downloadUpdate").disabled'), '可下载')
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
    assert.equal(checks, 3)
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
              (actual.version_name ?? actual.version) +
              "' && document.getElementById('minutes')?.value==='65'"
          ),
        '同目录新版本恢复设置'
      )
      assert.equal(
        await fresh.read('chrome.storage.session.get("beforeReload").then(r=>!!r.beforeReload)'),
        false
      )
      const saved = await fresh.read(get)
      assert.equal(saved.auto, true)
      assert.equal(saved.version, actual.version)
      // 回环接口返回同号正式版。刚装的是 Beta 时仍应提示正式版，旧正式版则不应提示。
      const badge = 'document.getElementById("version").hasAttribute("data-new")'
      const beta = !!actual.version_name?.includes(' β')
      assert.equal(await fresh.read(badge), beta)
      if (beta) {
        await fresh.read('chrome.storage.local.set({updates:{auto:true,at:Date.now(),version:"1.0.0"}})')
        await wait(async () => !(await fresh.read(badge)), '旧正式版不显示更新角标')
      }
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
  checkUpdates: true,
  flags: ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'],
  prepare({ site: root, manifest, read, write }) {
    site = root
    const endpoint = online ? api : site + '/latest'
    manifest.version = online ? (mode === '--github' ? actual.version : '0.0.1') : '1.9.1'
    delete manifest.version_name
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

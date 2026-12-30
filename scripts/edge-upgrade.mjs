// 可选升级验收。只接收发行目录，使用一次性 Edge 配置和本机合成记录。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, readFileSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { list, plan, source, host } from '../tests/fixture.ts'
import { scope } from '../src/authorization.ts'

const [before, after] = process.argv.slice(2)
assert.ok(before && after, '依次传入已验证的基线扩展和当前扩展目录')
const edge = ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA']
  .map((k) => join(process.env[k] ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
  .find(existsSync)
assert.ok(edge)
const root = mkdtempSync(join(tmpdir(), 'watch-upgrade-')),
  ext = join(root, 'edge')
const id = createHash('sha256')
  .update(ext, 'utf16le')
  .digest('hex')
  .slice(0, 32)
  .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)))
const key = randomUUID()
async function probe({ setup, list, plan, source, host, scope, site, key, version }) {
  let step = 'boot'
  const $ = (id) => document.getElementById(id)
  const local = chrome.storage.local
  const wait = async (fn) => {
    const until = performance.now() + 6500
    while (performance.now() < until) {
      if (await fn()) return
      await new Promise((r) => setTimeout(r, 35))
    }
    throw Error()
  }
  const check = (result) => {
    if (!result) throw Error()
  }
  try {
    await wait(async () => (await chrome.storage.session.get('active')).active)
    step = 'manifest'
    check(chrome.runtime.getManifest().version === version)
    const marks = await chrome.storage.session.get(['testBuild', 'firstStage'])
    step = 'session'
    check(!marks.firstStage)
    step = 'worker'
    // 仅复制文件并重新启动，解压版仍可能短暂使用上个已注册的 worker。
    // 模拟扩展管理页重新加载，仅允许一次。第三次启动不得依赖手动重载。
    if (!setup && !(await local.get('reloadRequested')).reloadRequested) {
      await local.set({
        reloadRequested: true,
        cachedBuild: marks.testBuild === version ? 'current' : 'prior'
      })
      chrome.runtime.reload()
      return
    }
    check(marks.testBuild === version)
    step = 'unique test panel'
    check(
      (await chrome.tabs.query({})).filter((t) => t.url === chrome.runtime.getURL('panel.html')).length === 1
    )
    const now = Date.now()
    if (setup) {
      await chrome.storage.session.set({ firstStage: true })
      step = 'seed'
      const state = {
        revision: 0,
        logs: [],
        presets: [{ name: '测试', plan }],
        bind: { tab: 91, page: list, at: now },
        settings: { minutes: 60, interval: 2, failures: 4 }
      }
      await local.set({ state })
      await wait(() => $('source').value === source.id)
      const enter = (k, v) => {
        $(k).value = v
        for (const type of ['input', 'change']) $(k).dispatchEvent(new Event(type, { bubbles: true }))
      }
      enter('count', '4')
      $('copy').click()
      await wait(async () => {
        const saved = (await local.get('lastDraft')).lastDraft
        return saved?.plan.count === 4 && !saved.plan.copy
      })
      step = 'order'
      const started = now - 4000
      Object.assign(host, { at: now - 1500 })
      state.revision++
      state.job = {
        id: 'test-order',
        mode: 'once',
        phase: 'VERIFYING',
        sourceId: source.id,
        account: list.account,
        source,
        plan,
        listTab: 91,
        tab: 92,
        baseline: [source.id],
        baselineComplete: true,
        started,
        until: started + plan.minutes * 60000,
        last: now - 1000,
        checks: 1,
        next: 0,
        errors: 0,
        attempted: now - 500,
        waitForStock: false,
        reason: '待核对',
        lastError: '',
        picked: host,
        hosts: [host],
        authorization: {
          scope,
          issued: started,
          task: 'test-order',
          platformAllowed: true,
          acceptPlatformRate: true
        }
      }
      await local.set({
        state,
        email: {
          enabled: true,
          service: 'service_mock',
          template: 'template_mock',
          result: 'accepted',
          at: now,
          ...(version === '1.5.1' ? { next: now + 1100 } : { stamp: 'saved-config' })
        },
        ...(version !== '1.5.1' ? { emailLimit: { until: now + 1100, delay: 1100 } } : {}),
        emailKey: key
      })
      await wait(() => $('phase').textContent.includes('核对'))
    } else {
      step = 'restore'
      const { state, email, emailKey, lastDraft } = await local.get([
        'state',
        'email',
        'emailKey',
        'lastDraft'
      ])
      step = 'state'
      check(state)
      step = 'binding'
      check(!state.bind)
      step = 'waiting'
      check(state.job?.phase === 'VERIFYING' && state.job?.picked?.id === host.id)
      step = 'email'
      check(email?.enabled && emailKey === key)
      if (email.stamp)
        check(email.stamp === 'saved-config' && (await local.get('emailLimit')).emailLimit?.delay === 1100)
      step = 'draft'
      check(lastDraft?.plan.count === 4)
      step = 'defaults'
      check(state.settings.minutes === 60 && state.presets[0].name === '测试')
      step = 'selection'
      const peer = { ...source, id: 'bbbbbbbbbb-87654321', machine: 'T8机' }
      state.bind = { tab: 91, page: { ...list, sources: [peer, source] }, at: now, reviewFor: 'test-order' }
      await local.set({ state })
      await wait(() => $('source').value === source.id && $('count').value === '4')
      check(!$('copy').checked && !$('permission').checked && !$('payConsent').checked)
      check(document.querySelector('#modes .active').dataset.mode === 'simulate' && !$('tracking').hidden)
      $('emailButton').click()
      check(!$('emailKey').value && $('emailService').value === 'service_mock' && !$('emailTest').disabled)
      $('emailClose').click()
      step = 'protected updates'
      const previousUpdate = (await local.get('updates')).updates
      $('version').click()
      check(
        $('updates').open && !$('updateGuard').hidden && $('checkUpdate').disabled && $('autoUpdate').checked && !$('autoUpdate').disabled
      )
      $('updates').close()
      for (const op of ['check', 'automatic', 'enable', 'download', 'reload']) {
        const denied = await chrome.runtime.sendMessage({
          channel: 'watch-update',
          op,
          revision: state.revision,
          ...((op === 'download' || op === 'reload') && { version: '9.0.0' })
        })
        check(denied?.ok === false && denied.message.includes('订单'))
      }
      check(JSON.stringify((await local.get('updates')).updates) === JSON.stringify(previousUpdate))
      step = 'protect'
      const reply = await chrome.runtime.sendMessage({
        channel: 'watch-panel',
        op: 'forget',
        revision: state.revision
      })
      check(reply.ok === false && (await local.get('state')).state.job.attempted === state.job.attempted)
    }
    step = 'ok'
  } catch {}
  const cached = (await local.get('cachedBuild')).cachedBuild
  if (!setup && step === 'ok') await local.remove('cachedBuild')
  new Image().src = site + '/finish?step=' + step + '&worker=' + (cached || 'initial')
}

async function run(folder, setup) {
  const read = (n) => readFileSync(join(folder, n), 'utf8')
  const manifest = JSON.parse(read('manifest.json'))
  assert.equal(manifest.name, 'AutoDL Watch')
  if (setup) {
    const sha = {
      '1.5.1': '3ef53ea568984c33ea181f07a0246d03e8498e9f46c2d346ce2aee1e38a20959',
      '1.6.1': '2a1ec7d62251fe9aa15f7edb33eeae145ac8aafa789f3d126f86c832fb229b8a',
      '1.6.2': 'e52888aea4dd0f578df0dd9f972940bb29f41bc54b28427bd33d042e2339d446',
      '1.7.0': '1fa0be3531ad6d0686b75cabd594614f7d93c936b16be7383ac30eb0a95763ee',
      '1.8.0': '9b07ccd78a41056fc70f0a2b406e14f4ab415eb8ce64b572e4bc7b75fc64a7b6',
      '1.8.1': 'f5224b08781aff06e086c637a9d34eb712fd08eb9a0848fe6b89c63e12ab116e',
      '1.8.2': 'a67a17ccb7357b1a951fa6242ea1f7c9871bca0ca2b933e9642305f556085e67',
      '1.8.3': '92654d593d9970a110c933bf1a707008b28450663de94e54dfb4ce10a3d03fe7'
    }[manifest.version]
    assert.equal(createHash('sha256').update(read('worker.js')).digest('hex'), sha)
  } else assert.equal(manifest.version, JSON.parse(readFileSync('manifest.json', 'utf8')).version)
  const result = Promise.withResolvers()
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    res.end()
    if (url.pathname === '/finish')
      result.resolve([url.searchParams.get('step'), url.searchParams.get('worker')])
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const site = 'http://127.0.0.1:' + server.address().port
    manifest.host_permissions = []
    delete manifest.content_scripts
    delete manifest.optional_host_permissions
    manifest.content_security_policy.extension_pages =
      "default-src 'self'; object-src 'none'; script-src 'self'; connect-src 'none'; img-src 'self' " + site
    const bundle = read('panel.js').replace('chrome.tabs?.onActivated', 'false')
    assert.ok(!bundle.includes('chrome.tabs?.onActivated'))
    const data = {
      setup,
      list,
      plan,
      source,
      host,
      scope: scope(list.account, source.id, plan, false),
      site,
      version: manifest.version,
      key
    }
    for (const f of [
      'panel.css',
      'audio.js',
      'audio.html',
      'icon16.png',
      'icon32.png',
      'icon48.png',
      'icon128.png',
      'github.svg',
      'content.js'
    ])
      writeFileSync(join(ext, f), readFileSync(join(folder, f)))
    const entry = 'chrome.storage.session.set({testBuild:' + JSON.stringify(manifest.version) + '});'
    // 只在显式重载到验收完成之间重开一次。下一次冷启动由外部驱动开页，避免两个测试面板互相写入。
    const reopen = setup
      ? ''
      : "chrome.runtime.onInstalled.addListener(async()=>{if((await chrome.storage.local.get('cachedBuild')).cachedBuild) await chrome.tabs.create({url:chrome.runtime.getURL('panel.html')})});"
    writeFileSync(join(ext, 'worker.js'), entry + reopen + '\n' + read('worker.js'))
    writeFileSync(join(ext, 'manifest.json'), JSON.stringify(manifest))
    writeFileSync(join(ext, 'panel.html'), read('panel.html'))
    writeFileSync(join(ext, 'panel.js'), bundle + '\n;(' + probe + ')(' + JSON.stringify(data) + ')')
    const child = spawn(
      edge,
      [
        '--headless',
        '--no-first-run',
        '--disable-sync',
        '--disable-background-networking',
        '--edge-skip-compat-layer-relaunch',
        '--no-default-browser-check',
        '--mute-audio',
        '--user-data-dir=' + join(root, 'profile'),
        '--load-extension=' + ext,
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=0',
        'about:blank'
      ],
      { windowsHide: true, timeout: 30000, stdio: 'ignore' }
    )
    const closed = once(child, 'close')
    let browser
    try {
      for (let i = 0; i < 80 && !browser; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        try {
          const port = Number(
            readFileSync(join(root, 'profile', 'DevToolsActivePort'), 'utf8').split('\n')[0]
          )
          const address = 'http://127.0.0.1:' + port
          const version = await fetch(address + '/json/version').then((r) => r.json())
          if (!version.webSocketDebuggerUrl?.startsWith('ws://127.0.0.1:' + port + '/devtools/browser/'))
            continue
          browser = { address, socket: new WebSocket(version.webSocketDebuggerUrl) }
        } catch {}
      }
      assert.ok(browser)
      await once(browser.socket, 'open')
      const url = 'chrome-extension://' + id + '/panel.html'
      const page = await fetch(browser.address + '/json/new?' + encodeURIComponent(url), { method: 'PUT' })
      assert.ok(page.ok)
      const [outcome, cached] = await Promise.race([result.promise, closed.then(() => ['no result'])])
      assert.equal(outcome, 'ok', manifest.version + ' ' + outcome)
      console.log(
        manifest.version,
        setup
          ? 'seeded'
          : cached === 'initial'
            ? 'protected after next browser restart'
            : 'restored and protected after reload',
        'worker before explicit reload',
        cached
      )
    } finally {
      if (browser?.socket.readyState === WebSocket.OPEN)
        browser.socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }))
      await closed
      browser?.socket.close()
    }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
try {
  mkdirSync(ext)
  await run(before, true)
  await run(after, false)
  await run(after, false)
} finally {
  if (resolve(root, '..') === resolve(tmpdir()) && root.startsWith(join(tmpdir(), 'watch-upgrade-')))
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}

// 本机副本使用 localhost 收件。仅在独占的临时 Edge 配置内发送按钮点击。
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { runEdgeTrial } from './edge-lab.mjs'

const lifecycle = process.argv.includes('--lifecycle')
const keys = [crypto.randomUUID(), crypto.randomUUID()]
const second = Promise.withResolvers()
let upgrade
const dispatchTimes = []
let received = 0,
  blocked = 0,
  cancelled = 0,
  invalid = false

async function click(profile, x, y) {
  const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
  assert.ok(port > 0 && port < 65536)
  const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then((r) => r.json())
  const page = targets.find(
    (t) => t.type === 'page' && /^chrome-extension:\/\/[a-p]{32}\/panel\.html$/.test(t.url)
  )
  assert.ok(page?.webSocketDebuggerUrl.startsWith('ws://127.0.0.1:' + port + '/devtools/page/'))
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await once(socket, 'open')
  try {
    for (const [id, type] of ['mousePressed', 'mouseReleased'].entries()) {
      socket.send(
        JSON.stringify({
          id: id + 1,
          method: 'Input.dispatchMouseEvent',
          params: { type, x, y, button: 'left', clickCount: 1 }
        })
      )
      await once(socket, 'message')
    }
  } finally {
    socket.close()
  }
}
// 仅在扩展临时副本中，把第一次派发前的权限检查推迟到限频窗口之外。
function injectDelay() {
  void chrome.storage.session.set({ mailBoot: crypto.randomUUID() })
  const contains = chrome.permissions.contains.bind(chrome.permissions)
  let delayed = false
  chrome.permissions.contains = async (permissions) => {
    if (!delayed && (await chrome.storage.local.get('email')).email?.result === 'unknown') {
      delayed = true
      await new Promise((resolve) => setTimeout(resolve, 1200))
      await chrome.storage.session.set({ delayed: true })
    }
    return contains(permissions)
  }
}
async function page(site, relay, keys, lifecycle) {
  const $ = (id) => document.getElementById(id)
  const delay = (ms) => new Promise((ok) => setTimeout(ok, ms))
  const get = async () => (await chrome.storage.local.get('email')).email
  const check = (v, tag) => {
    if (!v) throw Error(tag)
  }
  const wait = async (fn, tag) => {
    const end = Date.now() + 9000
    do {
      if (await fn()) return
      await delay(40)
    } while (Date.now() < end)
    throw Error(tag)
  }
  const invoke = async (id) => {
    const button = $(id)
    check(!button.disabled && !button.hidden, id + ' disabled')
    button.scrollIntoView({ block: 'center' })
    const r = button.getBoundingClientRect()
    const event = new Promise((resolve) =>
      button.addEventListener('click', (e) => resolve(e.isTrusted), { once: true })
    )
    new Image().src =
      site + '/click?x=' + Math.floor(r.left + r.width / 2) + '&y=' + Math.floor(r.top + r.height / 2)
    check(await Promise.race([event, delay(5000)]), id + ' click')
  }
  const fill = (value) => {
    $('emailKey').value = value
    $('emailKey').dispatchEvent(new Event('input', { bubbles: true }))
  }
  const opts = { origins: ['http://localhost/*'] }
  let phase = 'loading'
  try {
    await wait(() => $('version').textContent, 'panel')
    $('emailButton').click()
    check($('emailDialog').open, 'dialog')
    phase = 'initial guide'
    check($('emailHelp').getAttribute('aria-expanded') === 'true' && $('emailTest').hidden, 'initial steps')
    const copies = []
    // 测试只核对扩展准备复制的两段固定文案，不改写本机剪贴板。
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s) => copies.push(s) } })
    $('copySubject').click()
    await Promise.resolve()
    $('copyBody').click()
    await Promise.resolve()
    check(
      copies.length === 2 && copies[0] === 'AutoDL Watch · {{title}}' && copies[1] === '{{message}}',
      'template copy'
    )
    $('emailService').value = 'not an id'
    $('emailService').dispatchEvent(new Event('input', { bubbles: true }))
    check(
      $('emailSave').disabled && $('emailService').getAttribute('aria-invalid') === 'true',
      'invalid service'
    )
    $('emailHelp').click()
    check(
      $('emailHelp').getAttribute('aria-expanded') === 'false' && $('emailService').value === 'not an id',
      'toggle'
    )
    $('emailService').value = 'service_mock'
    $('emailTemplate').value = 'template_mock'
    check(!(await get()) && $('emailKey').type === 'password' && $('emailTest').disabled, 'default')
    check(await chrome.permissions.contains(opts), 'optional')
    const before = JSON.stringify((await chrome.storage.local.get('state')).state)
    // 同一主机的其他路径仍应被扩展 CSP 阻止。
    let refused = false
    try {
      await fetch(relay + '/blocked')
    } catch {
      refused = true
    }
    check(refused, 'CSP')
    phase = 'no gesture'
    fill(keys[0])
    $('emailSave').click()
    await wait(() => $('emailResult').textContent, 'gesture gate')
    check(!(await get()), 'untrusted')
    phase = 'enable'
    await invoke('emailSave')
    await wait(async () => (await get())?.enabled && !$('emailTest').disabled, 'saved')
    check(!$('emailKey').value, 'masked')
    check(
      $('emailSave').hidden &&
        !$('emailTest').hidden &&
        $('emailHelp').getAttribute('aria-expanded') === 'false',
      'saved view'
    )
    phase = 'content'
    const tab = await chrome.tabs.create({ url: site + '/isolated', active: false })
    await wait(async () => (await chrome.tabs.get(tab.id)).status === 'complete', 'content')
    const access = await chrome.tabs.sendMessage(tab.id, { probe: 'privacy' })
    check(access?.denied && !access.triggered, 'isolation')
    phase = 'test'
    await invoke('emailTest')
    await wait(() => $('emailResult').textContent.includes('已受理') && !$('emailTest').disabled, 'receipt')
    check(!$('emailResult').textContent.includes('已送达'), 'no delivery claim')
    if (lifecycle) {
      phase = 'delayed permission'
      check((await chrome.storage.session.get('delayed')).delayed, 'missing delay')
      const duplicate = await chrome.runtime.sendMessage({
        channel: 'watch-email',
        op: 'test',
        stamp: (await get()).stamp
      })
      check(
        duplicate.ok === false && duplicate.dispatched === false && duplicate.result === 'limited',
        'early dispatch'
      )
    }
    phase = 'replace'
    await wait(
      async () =>
        performance.timeOrigin + performance.now() >=
        (await chrome.storage.local.get('emailLimit')).emailLimit.until,
      'local rate'
    )
    await invoke('emailTest')
    await new Promise((resolve) => {
      const image = new Image()
      image.onerror = image.onload = resolve
      image.src = site + '/second'
    })
    fill(keys[1])
    await invoke('emailSave')
    await wait(
      async () =>
        (await chrome.storage.local.get('emailKey')).emailKey === keys[1] && !$('emailTest').disabled,
      'replace'
    )
    await wait(
      async () =>
        performance.timeOrigin + performance.now() >=
        (await chrome.storage.local.get('emailLimit')).emailLimit.until,
      'after replace'
    )
    await invoke('emailTest')
    await wait(
      () => $('emailResult').textContent.includes('已受理') && !$('emailTest').disabled,
      'new receipt'
    )
    $('emailClose').click()
    $('emailButton').click()
    check(
      $('emailService').value === 'service_mock' &&
        $('emailTemplate').value === 'template_mock' &&
        !$('emailKey').value,
      'reopen'
    )
    check(!keys.some((key) => document.body.textContent.includes(key)), 'disclosure')
    const again = await chrome.tabs.sendMessage(tab.id, { probe: 'privacy' })
    check(again.denied && !again.leak && !again.triggered, 'content listener')
    await chrome.tabs.remove(tab.id)
    if (lifecycle) {
      phase = 'lifecycle'
      const first = (await chrome.storage.session.get('mailBoot')).mailBoot
      await delay(38000)
      const result = await chrome.runtime.sendMessage({
        channel: 'watch-email',
        op: 'test',
        stamp: (await get()).stamp
      })
      check(result.ok && (await get()).result === 'accepted', 'worker notification after restart')
      await wait(
        async () => (await chrome.storage.session.get('mailBoot')).mailBoot !== first,
        'worker restart'
      )
    }
    phase = 'revoke'
    check(await chrome.permissions.remove(opts), 'remove')
    await wait(
      async () => (await get())?.enabled === false && $('emailResult').textContent.includes('撤销'),
      'revocation'
    )
    check(!(await chrome.permissions.contains(opts)), 'permission removed')
    check((await chrome.storage.local.get('emailKey')).emailKey === keys[1], 'retained')
    const clear = await chrome.runtime.sendMessage({
      channel: 'watch-email',
      op: 'clear',
      stamp: (await get()).stamp
    })
    check(clear?.ok && !(await get()) && !(await chrome.storage.local.get('emailKey')).emailKey, 'clear')
    check(before === JSON.stringify((await chrome.storage.local.get('state')).state), 'job state')
    phase = 'ok'
  } catch (e) {
    phase += ' ' + (keys.some((k) => e.message.includes(k)) ? 'error' : e.message.slice(0, 58))
  }
  new Image().src = site + '/done?out=' + encodeURIComponent(phase)
}
function isolation() {
  let leak = false
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.emailKey) leak = true
  })
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message.probe !== 'privacy') return
    void (async () => {
      let denied = false
      try {
        denied = !(await chrome.storage.local.get('emailKey')).emailKey
      } catch {
        denied = true
      }
      const triggered = await chrome.runtime
        .sendMessage({ channel: 'watch-email', op: 'test' })
        .catch(() => false)
      reply({ denied, leak, triggered: !!triggered })
    })()
    return true
  })
}

const { output } = await runEdgeTrial(process.argv[2] || 'dist', {
  flags: ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'],
  timeout: lifecycle ? 98000 : 55000,
  prepare({ read, write, manifest, site, relay }) {
    const panel = read('panel.js')
    const hosts = manifest.host_permissions
    const optional = manifest.optional_host_permissions
    assert.deepEqual(optional, ['http://localhost/*'])
    // 只给临时测试副本预授本机权限。重载后变为真实可撤销的可选权限。
    manifest.host_permissions = [...hosts, ...optional]
    delete manifest.optional_host_permissions
    write(
      'panel.js',
      'const img=new Image();img.onerror=()=>chrome.runtime.reload();img.src=' +
        JSON.stringify(site + '/upgrade')
    )
    if (lifecycle) write('worker.js', '(' + injectDelay + ')();' + read('worker.js'))
    write('content.js', '(' + isolation + ')()')
    upgrade = () => {
      manifest.host_permissions = hosts
      manifest.optional_host_permissions = optional
      write('manifest.json', JSON.stringify(manifest))
      write(
        'panel.js',
        panel + '\n;(' + page + ')(...' + JSON.stringify([site, relay, keys, lifecycle]) + ')'
      )
    }
  },
  serve(u, res, req, profile) {
    if (u.pathname === '/upgrade') upgrade()
    if (u.pathname === '/second') return void second.promise.then(() => res.end())
    if (u.pathname === '/blocked') blocked++
    if (u.pathname === '/click')
      void click(profile, Number(u.searchParams.get('x')), Number(u.searchParams.get('y'))).catch(() => {
        invalid = true
      })
    if (u.pathname === '/isolated') {
      res.setHeader('Content-Type', 'text/html')
      return res.end('<!doctype html><title>Local test</title>')
    }
    if (u.pathname !== '/send') return res.end()
    dispatchTimes.push(performance.now())
    const n = ++received
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      try {
        const data = JSON.parse(body)
        if (
          req.method !== 'POST' ||
          u.search ||
          req.headers.cookie ||
          req.headers.referer ||
          req.headers['content-type'] !== 'application/json' ||
          Object.keys(data).sort().join() !== 'service_id,template_id,template_params,user_id' ||
          Object.keys(data.template_params).sort().join() !== 'message,title' ||
          data.service_id !== 'service_mock' ||
          data.template_id !== 'template_mock' ||
          data.user_id !== keys[n >= 3 ? 1 : 0] ||
          !data.template_params.title.includes('测试') ||
          keys.some((k) => data.template_params.message.includes(k))
        )
          invalid = true
      } catch {
        invalid = true
      }
      if (n === 2) {
        second.resolve()
        res.on('close', () => cancelled++)
        return
      }
      res.setHeader('Content-Type', 'text/plain')
      res.end('OK')
    })
  }
})
assert.equal(output, 'ok')
for (let i = 1; i < dispatchTimes.length; i++)
  assert.ok(dispatchTimes[i] - dispatchTimes[i - 1] >= 1000, '回环收到的邮件间隔过短')
assert.deepEqual(
  { received, blocked, cancelled, invalid },
  { received: lifecycle ? 4 : 3, blocked: 0, cancelled: 1, invalid: false }
)
console.log(
  JSON.stringify({
    permission: true,
    csp: true,
    isolated: true,
    received,
    cancelled,
    lifecycle,
    delayMs: lifecycle ? 1200 : 0,
    minIntervalMs: Math.min(...dispatchTimes.slice(1).map((t, i) => t - dispatchTimes[i]))
  })
)

import { Script } from 'node:vm'
// 对任一 dist 的临时副本插桩。只允许本机回环，测试数据绝不注入用户配置。
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { scope } from '../src/authorization.ts'
import { clone, adaMarkup, listMarkup, paidCard, source } from '../tests/fixture.ts'

const [dist = 'dist', sizes = '10,100,250,1000', repeats = '5', scenario = 'normal'] = process.argv.slice(2)
const cases = sizes.split(',').map(Number)
assert.ok(cases.every((n) => Number.isInteger(n) && n > 0 && n <= 2000))
assert.ok(Number.isInteger(+repeats) && +repeats >= 1 && +repeats <= 1000)
assert.ok(['normal', 'slow', 'burst', 'panel', 'sync', 'reopen'].includes(scenario))
const edge = ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA']
  .map((k) => join(process.env[k] ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
  .find(existsSync)
assert.ok(edge)
const card = paidCard()
const plan = { ...card.plan, interval: 15 }
const scopeKey = scope(createHash('sha256').update('fixture').digest('hex'), source.id, plan, true)
const shell =
  '<!doctype html><meta charset="utf-8"><style>body,td{white-space:pre-line}label,span{display:inline-block}</style><body>'
function inventory(n, scenario, prompt) {
  const row = document.querySelector('tbody tr')
  row.querySelector('input').checked = false
  row.querySelector('label').setAttribute('aria-checked', 'false')
  for (let i = 1; i < n; ++i) {
    const copy = row.cloneNode(true)
    copy.querySelector('.machineId').textContent = 'B' + i + '机'
    row.parentElement.append(copy)
  }
  const mark = (key) => document.dispatchEvent(new Event('measure-' + key))
  if (scenario === 'sync') document.querySelector('.sum .num').textContent = '0.00'
  row.querySelector('input').onchange = () => {
    row.querySelector('label').setAttribute('aria-checked', 'true')
    mark('select')
    if (scenario === 'slow') {
      row.querySelector('.price span').textContent = '￥3.10'
      setTimeout(() => {
        document.querySelector('.sum .num').textContent = '6.20'
        mark('platform')
      }, 180)
    } else {
      if (scenario === 'sync') document.querySelector('.sum .num').textContent = '6.40'
      mark('platform')
    }
  }
  document.addEventListener(
    'measure-armed',
    () => {
      let batches = scenario === 'burst' ? 40 : 0
      const change = () => {
        if (batches) {
          row.cells[3].textContent = (--batches % 2) + ' / 4'
          setTimeout(change, 10)
        } else {
          mark('stock')
          row.cells[3].textContent = '2 / 4'
        }
      }
      setTimeout(change, 100)
    },
    { once: true }
  )
  const create = document.querySelector('.operation button')
  create.onclick = () => {
    mark('create')
    create.disabled = true
    create.classList.add('is-loading')
    document.body.insertAdjacentHTML('beforeend', prompt)
    document.querySelector('.el-button--primary').onclick = () => {
      mark('continue')
      document.querySelector('.el-overlay').remove()
    }
  }
}
function contentProbe() {
  let queries = 0
  for (const proto of [Document.prototype, Element.prototype]) {
    for (const key of ['querySelectorAll', 'querySelector']) {
      const fn = proto[key]
      proto[key] = function (...args) {
        ++queries
        return fn.apply(this, args)
      }
    }
  }
  const times = {},
    reads = [],
    counts = {}
  function record(key) {
    times[key] = performance.timeOrigin + performance.now()
    counts[key] = (counts[key] || 0) + 1
  }
  for (const key of ['stock', 'select', 'platform', 'create', 'continue'])
    document.addEventListener('measure-' + key, () => record(key))
  globalThis.measureRows = (fn, ...args) => {
    const t = performance.now()
    const result = fn(...args)
    reads.push([result.length, +(performance.now() - t).toFixed(3)])
    return result
  }
  globalThis.pricesRead = 0
  chrome.runtime.onMessage.addListener((m, _, reply) => {
    if (m.op === 'listen' && !times.armed) {
      record('armed')
      queueMicrotask(() => document.dispatchEvent(new Event('measure-armed')))
    }
    if (m.op === 'measure') reply({ times, counts, reads, queries, prices: globalThis.pricesRead })
  })
}
function workerProbe() {
  globalThis.probeTime = () => performance.timeOrigin + performance.now()
  let messages = []
  globalThis.traceSend = async (id, msg, opts) => {
    const row = { t: probeTime(), op: msg.op, msg }
    messages.push(row)
    const reply = await chrome.tabs.sendMessage(id, msg, opts)
    row.end = probeTime()
    row.reply = reply?.page?.hosts
      ? { ...reply, page: { ...reply.page, hosts: reply.page.hosts.slice() } }
      : reply
    return reply
  }
  chrome.runtime.onMessage.addListener((msg, _, respond) => {
    if (msg.channel === 'watch-stock') messages.push({ t: probeTime(), op: msg.op, msg })
    if (msg.op === 'measure') {
      // 序列化在本次工作流结束之后进行，不计测试命令、回复封装和浏览器内部开销。
      const bytes = (x) => (x === undefined ? 0 : new TextEncoder().encode(JSON.stringify(x)).length)
      respond({
        candidate: globalThis.candidateTime,
        lock: globalThis.lockTime,
        messages: messages.map(({ t, end, op, msg, reply }) => ({
          t,
          end,
          op,
          bytes: bytes(msg) + bytes(reply)
        }))
      })
      messages = []
    }
  })
}
async function runPanel(site, sourceId, plan, scope, sizes, repeats, scenario, launched, fixture) {
  const time = () => performance.timeOrigin + performance.now()
  const send = async (op, args) => {
    const res = await chrome.runtime.sendMessage({ channel: 'watch-panel', op, ...args })
    if (!res?.ok) throw Error(op + ' ' + res?.message)
  }
  const measure = () => chrome.runtime.sendMessage({ op: 'measure' })
  const state = async () => (await chrome.storage.local.get('state')).state
  const loaded = async (path, active) => {
    const tab = await chrome.tabs.create({ url: site + path, active })
    for (let i = 0; i < 500; i++) {
      if ((await chrome.tabs.get(tab.id)).status === 'complete') return tab.id
      await new Promise((r) => setTimeout(r, 20))
    }
    throw Error('load timeout')
  }
  const output = document.getElementById('bench')
  const report = (data) =>
    new Promise((resolve) => {
      const img = new Image()
      img.onload = img.onerror = resolve
      img.src = site + '/sample?' + encodeURIComponent(JSON.stringify(data))
    })
  let writes = [],
    hidden = 0,
    finish
  const observer = new MutationObserver((ms) => (hidden += ms.length))
  observer.observe(document.getElementById('rows'), { childList: true, subtree: true })
  chrome.storage.onChanged.addListener((changes, area) => {
    const s = changes.state?.newValue
    if (area !== 'local' || !s?.job) return
    writes.push([time(), { ...s, job: { ...s.job, hosts: s.job.hosts.slice() } }])
    if (s.job.phase === 'VERIFYING' || s.job.phase === 'PAUSED' || s.job.phase === 'BACKOFF') finish?.(s.job)
  })
  try {
    while (!globalThis.firstRender) await new Promise((r) => setTimeout(r, 10))
    await report({
      cold: +(firstRender - launched).toFixed(3),
      panel: +(firstRender - performance.timeOrigin).toFixed(3)
    })
    if (scenario === 'reopen') {
      // 在同一隔离配置中每次创建新的扩展页文档，不测工具栏动画。
      for (let i = 0; i < repeats; i++) {
        const frame = document.createElement('iframe')
        frame.width = '396'
        frame.height = '760'
        frame.src = 'frame.html'
        const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }))
        document.body.append(frame)
        await loaded
        const page = frame.contentWindow
        for (let k = 0; k < 500 && !page.firstRender; k++) await new Promise((r) => setTimeout(r, 10))
        if (!page.firstRender || !page.document.getElementById('version').textContent)
          throw Error('面板未就绪')
        const reopen = +(page.firstRender - page.performance.timeOrigin).toFixed(3)
        frame.remove()
        await report({ n: 1, i, scenario, reopen })
      }
      output.textContent = 'ok'
      return
    }
    if (scenario === 'panel') {
      const box = document.getElementById('rows')
      const view = (name) => document.querySelector('[data-view=' + name + ']').click()
      const flush = () => box.offsetHeight
      let mutations = 0
      const counter = new MutationObserver((events) => (mutations += events.length))
      counter.observe(box, { childList: true, subtree: true })
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
      const run = async (n, i, action, fn) => {
        await frame()
        mutations = 0
        const begin = performance.now()
        fn()
        const elapsed = performance.now() - begin
        flush()
        const layout = performance.now() - begin
        await Promise.resolve()
        await report({
          n,
          i,
          scenario,
          action,
          mutations,
          render: +elapsed.toFixed(3),
          layout: +layout.toFixed(3)
        })
      }
      // 以真实打包面板的状态接收入口及 DOM 呈现路径测量，不计读存储和发送事件的时间。
      let revision = 100
      for (const n of sizes) {
        const page = {
          ...fixture,
          hosts: Array.from({ length: n }, (_, i) => ({
            ...fixture.hosts[0],
            id: 'M' + i + '机',
            selected: false,
            free: 0,
            at: Date.now()
          }))
        }
        page.at = Date.now()
        const update = () =>
          globalThis.showState({
            logs: [],
            presets: [],
            revision: ++revision,
            bind: { tab: 3, at: Date.now(), page }
          })
        view('task')
        update()
        await run(n, 0, 'open', () => view('hosts'))
        if (box.childElementCount !== n || document.hidden) throw Error('panel not visible')
        for (let i = 0; i < repeats; i++) {
          await run(n, i, 'same', update)
          const at = Math.floor(n / 2)
          page.hosts[at] = { ...page.hosts[at], free: i % 2 ? 0 : 2 }
          await run(n, i, 'row', update)
          if (!box.children[at].textContent.includes('空闲 ' + page.hosts[at].free + ' /'))
            throw Error('stale panel')
        }
      }
      counter.disconnect()
      output.textContent = 'ok'
      return
    }
    await loaded('/console/instance/list', false)
    for (let i = 0; i < repeats; i++)
      for (let k = 0; k < sizes.length; k++) {
        const n = sizes[(k + i) % sizes.length]
        const tab = await loaded(
          '/cloneInstance?id=' + sourceId + '&copy_data_disk=1&expand_size=0&ft_sparse=&n=' + n,
          true
        )
        await send('autoScan')
        const s = await state()
        if (s.bind?.tab !== tab || s.bind.page.hosts.length !== n) throw Error('绑定失败')
        await measure()
        writes = []
        hidden = 0
        const done = new Promise((r) => (finish = r))
        const started = time()
        await send('start', {
          revision: s.revision,
          input: {
            tab,
            documentKey: s.bind.page.documentKey,
            sourceId,
            permission: true,
            mode: 'once',
            plan,
            authorization: { scope, issued: Date.now(), platformAllowed: true, acceptPlatformRate: true }
          }
        })
        let timer
        const j = await Promise.race([
          done,
          new Promise((_, reject) => (timer = setTimeout(() => reject(Error('超时')), 20000)))
        ])
        clearTimeout(timer)
        finish = undefined
        if (
          j.phase !== 'VERIFYING' ||
          j.errors ||
          !j.picked ||
          j.picked.cents !== (scenario === 'slow' ? 310 : 320)
        )
          throw Error(j.phase + ' ' + j.reason)
        const { messages, candidate, lock } = await measure()
        const {
          times: t,
          reads,
          prices,
          counts,
          queries
        } = await chrome.tabs.sendMessage(tab, { op: 'measure' })
        if (counts.create !== 1 || counts.continue !== 1 || counts.select !== 1)
          throw Error('错误点击 ' + JSON.stringify(counts))
        const phases = writes.map(([t, s]) => [t, s.job.phase])
        const phase = (name) => phases.find(([, p]) => p === name)?.[0]
        const last = (op) => messages.findLast((x) => x.op === op)
        const round = (ms) => {
          if (!isFinite(ms)) throw Error('缺少时间点')
          return +ms.toFixed(3)
        }
        const quote = last('select').end
        const result = {
          n,
          i,
          scenario,
          startToListen: round(t.armed - started),
          firstRead: reads[0][1],
          wake: round(last('changed').t - t.stock),
          candidate: round(candidate - t.stock),
          select: round(t.select - t.stock),
          platformWait: round(t.platform - t.select),
          quote: round(quote - t.stock),
          lock: round(lock - t.stock),
          send: round(last('confirmOnce').t - t.stock),
          create: round(t.create - t.stock),
          confirm: round(t.continue - t.stock),
          verify: round(phase('VERIFYING') - t.stock),
          reads,
          prices,
          queries,
          hidden,
          writes: writes.length,
          writeBytes: writes.reduce((b, [, s]) => b + new TextEncoder().encode(JSON.stringify(s)).length, 0),
          messages: messages.length,
          messageBytes: messages.reduce((b, m) => b + m.bytes, 0),
          wire: messages.map(({ op, t, end, bytes }) => [
            op,
            round(t - started),
            end ? round(end - t) : null,
            bytes
          ]),
          checks: j.checks
        }
        if (
          result.hidden ||
          [result.select, result.quote, result.lock, result.send, result.create, result.confirm].some(
            (v, i, x) => v < 0 || (i && v < x[i - 1])
          )
        )
          throw Error('时序或隐藏渲染异常')
        if (scenario === 'slow' && t.create < t.platform) throw Error('过早创建')
        await report(result)
        const final = await state()
        await send('review', { revision: final.revision, job: j.id, input: '已核实抢到' })
        await chrome.tabs.remove(tab)
      }
    output.textContent = 'ok'
  } catch (e) {
    output.textContent = String(e) + ' ' + e.stack
  } finally {
    observer.disconnect()
    new Image().src = site + '/done'
  }
}
const temp = mkdtempSync(join(tmpdir(), 'watch-measure-'))
const dir = join(temp, 'edge')
const id = createHash('sha256')
  .update(dir, 'utf16le')
  .digest('hex')
  .slice(0, 32)
  .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)))
let hold,
  samples = 0
const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1')
  res.setHeader('Cache-Control', 'no-store')
  if (u.pathname === '/hold') {
    hold = res
    return
  }
  if (u.pathname === '/sample') {
    const row = JSON.parse(decodeURIComponent(u.search.slice(1)))
    if (row.n) samples++
    console.log(JSON.stringify(row))
    return res.end()
  }
  if (u.pathname === '/done') {
    setTimeout(() => hold?.end(), 100)
    return res.end()
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  if (u.pathname === '/console/instance/list')
    return res.end(
      shell +
        listMarkup +
        '<script>const b=document.querySelector("button[ariadescribedby]"),p=document.getElementById(b.getAttribute("ariadescribedby"));b.onmouseenter=()=>p.hidden=false;b.onmouseleave=()=>p.hidden=true</script>'
    )
  if (u.pathname === '/cloneInstance') {
    const n = Number(u.searchParams.get('n'))
    if (cases.includes(n))
      return res.end(
        shell +
          card.html.replace('2 / 4', '0 / 4') +
          '<script>(' +
          inventory +
          ')(' +
          [n, JSON.stringify(scenario), JSON.stringify(adaMarkup)].join(',') +
          ')</script>'
      )
  }
  res.statusCode = 404
  res.end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const site = 'http://127.0.0.1:' + server.address().port
try {
  cpSync(resolve(dist), dir, { recursive: true })
  const read = (name) => readFileSync(join(dir, name), 'utf8')
  const write = (name, s) => writeFileSync(join(dir, name), s)
  const manifest = JSON.parse(read('manifest.json'))
  manifest.host_permissions = manifest.content_scripts[0].matches = ['http://127.0.0.1/*']
  manifest.content_security_policy.extension_pages += "; img-src 'self' " + site
  write('manifest.json', JSON.stringify(manifest))
  const local = (name) => {
    const code = read(name).replaceAll('https://www.autodl.com', site).replaceAll('www.autodl.com', '本机')
    assert.ok(code.includes(site) && !code.includes('autodl.com'))
    return code
  }
  const content = local('content.js')
    .replace(/function price\([^)]*\)\s*\{/, '$& globalThis.pricesRead++;')
    .replace(
      /function hostRows\(/,
      'function hostRows(...args){return measureRows(readRows,...args)}function readRows('
    )
  assert.ok(content.includes('measureRows(') && content.includes('pricesRead++'))
  write('content.js', '(' + contentProbe + ')();\n' + content)
  const worker = local('worker.js')
    .replaceAll('chrome.tabs.sendMessage(', 'traceSend(')
    .replace(
      /async phase\(j,\s*p,\s*s\)\s*\{/,
      '$& if(p==="VALIDATING")globalThis.candidateTime=probeTime();'
    )
    .replace(/(?:const|let) saved\s*=\s*await io.readJob\(\);/, '$&globalThis.lockTime=probeTime();')
    .replace(/async function notify\([^)]*\)\s*\{/, '$& return [];')
  assert.ok(
    worker.includes('traceSend(') &&
      /async function notify\([^)]*\)\s*\{ return \[\];/.test(worker) &&
      worker.includes('lockTime=') &&
      worker.includes('candidateTime=')
  )
  write('worker.js', '(' + workerProbe + ')();\n' + worker)
  // 此夹具手动绑定每份文档，禁用额外的侧栏跟随，保留真实面板状态更新。
  const panel = read('panel.js')
    .replace('chrome.tabs?.onActivated', 'false')
    .replace(/function acceptState\(value\)\s*\{/, 'globalThis.showState=acceptState;$&')
    .replace(
      /function render\(state\)\s*\{/,
      'function render(s){renderPanel(s);globalThis.firstRender??=performance.timeOrigin+performance.now()}function renderPanel(state){'
    )
  assert.ok(panel.includes('firstRender') && !panel.includes('chrome.tabs?.onActivated'))
  write('panel.js', panel)
  if (scenario === 'reopen') {
    assert.deepEqual(cases, [1])
    write('frame.html', read('panel.html'))
  }
  write(
    'panel.html',
    read('panel.html')
      .replace(
        '<script src="panel.js"></script>',
        '<pre id="bench"></pre><script src="probe.js"></script><script src="panel.js"></script>'
      )
      .replace('</body>', '<img src="' + site + '/hold"></body>')
  )
  for (const js of ['worker.js', 'content.js', 'panel.js']) new Script(read(js))
  const start = Date.now()
  write(
    'probe.js',
    '(' +
      runPanel +
      ')(...' +
      JSON.stringify([site, source.id, plan, scopeKey, cases, +repeats, scenario, start, clone]) +
      ')'
  )
  const child = spawn(
    edge,
    [
      '--headless',
      '--edge-skip-compat-layer-relaunch',
      '--mute-audio',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--user-data-dir=' + join(temp, 'profile'),
      '--load-extension=' + dir,
      '--dump-dom',
      'chrome-extension://' + id + '/panel.html'
    ],
    {
      timeout: 45000 + cases.length * Number(repeats) * 6000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    }
  )
  console.log(JSON.stringify({ version: manifest.version, pid: child.pid, start, scenario }))
  let html = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (x) => (html += x))
  const [rc] = await once(child, 'close')
  const verdict = html.match(/<pre id="bench">([\s\S]*?)<\/pre>/)?.[1]
  assert.equal(rc, 0, verdict)
  assert.equal(verdict, 'ok')
  assert.equal(samples, cases.length * (scenario === 'panel' ? 2 * Number(repeats) + 1 : Number(repeats)))
} finally {
  server.close()
  server.closeAllConnections()
  if (resolve(temp, '..') === resolve(tmpdir()) && temp.startsWith(join(tmpdir(), 'watch-measure-')))
    rmSync(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 })
}

import { Script } from 'node:vm'
// 对任一 dist 的临时副本插桩。只允许本机回环，测试数据绝不注入用户配置。
import { runEdgeTrial } from './edge-lab.mjs'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { scope } from '../src/authorization.ts'
import { clone, adaMarkup, listMarkup, paidCard, source } from '../tests/fixture.ts'

const [dist = 'dist', sizes = '10,100,250,1000', repeats = '5', scenario = 'normal'] = process.argv.slice(2)
const fullBill = process.argv[6] === '--bill'
const light = scenario === 'paired' || process.env.WATCH_LIGHT === '1'
const cases = sizes.split(',').map(Number)
assert.ok(cases.every((n) => Number.isInteger(n) && n > 0 && n <= 2000))
assert.ok(Number.isInteger(+repeats) && +repeats >= 1 && +repeats <= 1000)
assert.ok(
  [
    'normal',
    'slowWindow',
    'simulate',
    'simulateWait',
    'watch',
    'preselected',
    'latefee',
    'latehour',
    'slow',
    'burst',
    'panel',
    'sync',
    'reopen',
    'dense',
    'invalid',
    'tail',
    'middle',
    'pending',
    'choice',
    'first',
    'storm',
    'probe',
    'hidden',
    'noisy',
    'paired'
  ].includes(scenario)
)
if (scenario === 'latefee' || scenario === 'latehour') assert.ok(cases.length === 1 && +repeats === 1)
if (fullBill) assert.ok(['sync', 'dense', 'invalid', 'tail', 'storm', 'latehour'].includes(scenario))
const card = paidCard()
const plan = { ...card.plan, interval: 15 }
const scopeKey = scope(createHash('sha256').update('fixture').digest('hex'), source.id, plan, true)
const shell =
  '<!doctype html><meta charset="utf-8"><style>body,td{white-space:pre-line}label,span{display:inline-block}</style><body>'
function inventory(n, scenario, prompt, fullBill) {
  let row = document.querySelector('tbody tr')
  row.querySelector('input').checked = false
  row.querySelector('label').setAttribute('aria-checked', 'false')
  for (let i = 1; i < n; ++i) {
    const copy = row.cloneNode(true)
    copy.querySelector('.machineId').textContent = 'B' + i + '机'
    row.parentElement.append(copy)
  }
  const rows = [...row.parentElement.rows]
  const fast = ['sync', 'dense', 'invalid', 'tail', 'storm', 'latehour'].includes(scenario)
  if (scenario === 'tail' || scenario === 'invalid') {
    if (scenario === 'invalid') row.querySelector('.price span').textContent = '待报价'
    row = rows[scenario === 'tail' ? n - 1 : 1]
  }
  if (scenario === 'middle') row = rows[Math.floor(n / 2)]
  const choice = scenario === 'first' || scenario === 'choice'
  if (choice || scenario === 'pending') row.querySelector('.price span').textContent = '待报价'
  if (scenario === 'choice') row = rows.at(-1)
  const mark = (key) => document.dispatchEvent(new Event('measure-' + key))
  if (fast) document.querySelector('.sum .num').textContent = '0.00'
  const chargeLater = () =>
    setTimeout(() => {
      document.querySelectorAll('.sum .num')[1].textContent = '0.01'
      mark('platform')
    }, 80)
  if (scenario === 'preselected' || scenario === 'latefee')
    row.querySelector('input').onclick = () => mark('repeatClick')
  row.querySelector('input').onchange = () => {
    row.querySelector('label').setAttribute('aria-checked', 'true')
    mark('select')
    if (choice || scenario === 'pending') row.querySelector('.price span').textContent = '￥3.20'
    if (scenario === 'noisy') {
      const cell = rows.at(-1).cells[3]
      for (let i = 1; i <= 8; i++) setTimeout(() => (cell.textContent = (i % 2) + ' / 4'), 40 * i)
    }
    if (scenario === 'slow') {
      row.querySelector('.price span').textContent = '￥3.10'
      setTimeout(() => {
        document.querySelector('.sum .num').textContent = '6.20'
        mark('platform')
      }, 180)
    } else {
      if (fullBill) {
        const previous = document.querySelector('.sum')
        const bill = previous.cloneNode(true)
        bill.querySelector('.num').textContent = '6.40'
        previous.replaceWith(bill)
      } else if (fast) document.querySelector('.sum .num').textContent = '6.40'
      if (scenario === 'latehour') chargeLater()
      else mark('platform')
    }
  }
  document.addEventListener(
    'measure-armed',
    () => {
      let batches = ['burst', 'storm'].includes(scenario) ? 40 : 0
      const change = () => {
        if (batches) {
          const text = (--batches % 2) + ' / 4'
          for (const r of scenario === 'storm' ? rows : [row]) r.cells[3].textContent = text
          setTimeout(change, 10)
        } else {
          mark('stock')
          const dense = ['dense', 'invalid', 'storm'].includes(scenario)
          for (const r of dense ? rows : choice ? [rows[0], rows.at(-1)] : [row]) r.cells[3].textContent = '2 / 4'
          if (scenario === 'preselected' || scenario === 'latefee') {
            row.querySelector('input').checked = true
            row.querySelector('label').setAttribute('aria-checked', 'true')
            if (scenario === 'latefee') chargeLater()
          }
          mark('stockEnd')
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
function contentProbe(light, profileObservers) {
  let callbacks = {}
  if (profileObservers) {
    // 夹具只有一个常驻型号观察器。探测时另一个观察器随库存监听启停。
    let count = 0
    globalThis.MutationObserver = class extends MutationObserver {
      constructor(fn) {
        const kind = count++ === 0 ? 'catalog' : 'watch'
        super((records, observer) => {
          const entry = (callbacks[kind] ??= [0, 0, 0])
          const t = performance.now()
          fn(records, observer)
          entry[0]++
          entry[1] += records.length
          entry[2] = +(entry[2] + performance.now() - t).toFixed(3)
        })
      }
    }
  }
  let queries = 0
  for (const proto of light ? [] : [Document.prototype, Element.prototype]) {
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
  globalThis.markContent = record
  if (!light)
    for (const event of ['visibilitychange', 'freeze', 'resume'])
      document.addEventListener(event, () => record(event))
  for (const key of ['stock', 'stockEnd', 'select', 'repeatClick', 'platform', 'create', 'continue'])
    document.addEventListener('measure-' + key, () => record(key))
  globalThis.measureRows = (fn, ...args) => {
    const t = performance.now()
    const result = fn(...args)
    reads.push([result.length ?? result.rows.length, +(performance.now() - t).toFixed(3), performance.timeOrigin + t])
    return result
  }
  globalThis.pricesRead = 0
  async function probe({ guard, repeats }) {
    // 先完成网页布局。只计打包内容脚本在当前文档内的执行，不计消息和后台开销。
    const rows = [...document.querySelectorAll('.machine-table tbody tr')]
    const result = []
    const signal = new AbortController().signal
    const actions = ['empty', 'single', 'dense', 'tail', 'unpriced', 'full', 'ready', 'readyTail', 'noise']
    if (globalThis.comparePeer)
      actions.splice(0, actions.length, 'empty', 'full', 'ready', 'readyTail', 'dense', 'tail', 'eventTail')
    const first = rows[0].querySelector('.price span')
    const stock = rows.map((row) => row.cells[3])
    let wakes = 0
    for (let i = 0; i < repeats; i++)
      for (let k = 0; k < actions.length; k++) {
        const action = actions[(k + i) % actions.length]
        first.textContent = action === 'unpriced' ? '待报价' : '￥3.20'
        const dense = action === 'dense' || action === 'unpriced' || action === 'ready'
        const tail = action === 'tail' || action === 'readyTail' || action === 'eventTail'
        for (let j = 0; j < rows.length; j++) {
          const enough = dense || (tail && j === rows.length - 1) || (action === 'single' && !j)
          stock[j].textContent = enough ? '2 / 4' : '0 / 4'
        }
        await Promise.resolve()
        const beforeLayout = performance.now()
        void document.body.offsetHeight
        const layout = performance.now() - beforeLayout
        if (globalThis.comparePeer) {
          const op =
            action === 'eventTail'
              ? 'inspect'
              : action === 'full' || action.startsWith('ready')
                ? 'configure'
                : 'reloadCheck'
          const pair = { action, i }
          for (const [name, fn] of i % 2
            ? [
                ['test', executeProbe],
                ['peer', comparePeer]
              ]
            : [
                ['peer', comparePeer],
                ['test', executeProbe]
              ]) {
            const begin = performance.now()
            const page = await fn({ ...guard, op }, signal)
            pair[name] = +(performance.now() - begin).toFixed(3)
            const picked = page.hosts.find((h) => h.free >= guard.plan.count)
            const expected =
              action === 'empty' || action === 'full'
                ? undefined
                : tail
                  ? 'B' + (rows.length - 1) + '机'
                  : 'T1机'
            if (picked?.id !== expected || (action === 'full' && (page.scanned ?? page.hosts.length) !== rows.length))
              throw Error('同页对照结果不一致')
          }
          result.push(pair)
          continue
        }
        callbacks = {}
        const q = queries,
          p = globalThis.pricesRead
        const t = performance.now()
        if (action === 'noise') {
          const stop = observeProbe(guard, () => wakes++)
          for (let j = 0; j < 6; j++) {
            for (const cell of stock) cell.textContent = 1 - (j % 2) + ' / 4'
            await Promise.resolve()
          }
          stop()
          if (wakes) throw Error('错误唤醒')
        } else {
          const op = action === 'full' || action.startsWith('ready') ? 'configure' : 'reloadCheck'
          const page = await executeProbe({ ...guard, op }, signal)
          const expected = tail ? 'B' + (rows.length - 1) + '机' : action === 'unpriced' ? 'B1机' : 'T1机'
          const picked = tail ? page.hosts.at(-1) : page.hosts[0]
          if (action === 'empty' || action === 'full' ? !!page.hosts.find(h => h.free >= guard.plan.count) : picked?.id !== expected)
            throw Error('探测结果异常 ' + action)
          if (action === 'full' && (page.scanned ?? page.hosts.length) !== rows.length) throw Error('诊断行数错误')
        }
        result.push({
          action,
          i,
          ms: +(performance.now() - t).toFixed(3),
          layout: +layout.toFixed(3),
          prices: globalThis.pricesRead - p,
          queries: queries - q,
          callbacks
        })
      }
    return result
  }
  chrome.runtime.onMessage.addListener((m, _, reply) => {
    if (m.op === 'listen' && !times.armed) {
      record('armed')
      queueMicrotask(() => document.dispatchEvent(new Event('measure-armed')))
    }
    if (m.op === 'probe') {
      probe(m).then(reply, (e) => reply({ error: String(e) }))
      return true
    }
    if (m.op === 'measure') reply({ times, counts, reads, queries, prices: globalThis.pricesRead })
  })
}
function workerProbe(windowDelay) {
  globalThis.probeTime = () => performance.timeOrigin + performance.now()
  let messages = []
  const api = []
  globalThis.measureApi = async (name, method, ...args) => {
    const t = probeTime()
    const result = await chrome[name][method](...args)
    // 只在对照组中给每次活动窗口查询的回执注入相同等待，分别核算调用次数与真实等待。
    if (windowDelay && name === 'windows' && method === 'get')
      await new Promise((done) => setTimeout(done, windowDelay))
    api.push([name + '.' + method, t, probeTime()])
    return result
  }
  globalThis.storageSpans = []
  globalThis.measureStorage = async (key, method, ...args) => {
    const t = probeTime()
    const result = await chrome.storage.local[method](...args)
    storageSpans.push([key, t, probeTime()])
    return result
  }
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
        api: api.splice(0),
        storage: storageSpans.splice(0),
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
async function runPanel(site, sourceId, plan, scope, sizes, repeats, scenario, launched, fixture, light) {
  if (document.readyState !== 'complete')
    await new Promise((resolve) => window.addEventListener('load', resolve, { once: true }))
  const readOnly = ['watch','simulate','simulateWait'].includes(scenario)
  const time = () => performance.timeOrigin + performance.now()
  const send = async (op, args) => {
    const res = await chrome.runtime.sendMessage({ channel: 'watch-panel', op, ...args })
    if (!res?.ok) throw Error(op + ' ' + res?.message)
  }
  const measure = () => chrome.runtime.sendMessage({ op: 'measure' })
  const state = async () => (await chrome.storage.local.get('state')).state
  const loaded = async (path, active) => {
    const tab = await chrome.tabs.create({ url: site + path, active })
    // 面板在后台时 20 ms 轮询会被节流。注册完成事件并立即补查，避免把节流算成装页时间。
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(Error('load timeout')), 15000)
      const updated = (id, change, current) => {
        if (id === tab.id && change.status === 'complete' && current.url === site + path) finish()
      }
      function finish(error) {
        clearTimeout(timer)
        chrome.tabs.onUpdated.removeListener(updated)
        if (error) reject(error)
        else resolve(tab.id)
      }
      chrome.tabs.onUpdated.addListener(updated)
      chrome.tabs.get(tab.id).then((current) => updated(tab.id, current, current), finish)
    })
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
    writes.push([time(), light ? s : { ...s, job: { ...s.job, hosts: s.job.hosts.slice() } }])
    if (
      s.job.phase === 'VERIFYING' ||
      s.job.phase === 'PAUSED' ||
      s.job.phase === 'BACKOFF' ||
      (readOnly && s.job.phase === 'READY')
    )
      finish?.(s.job)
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
    if (scenario === 'hidden') {
      const panelTab = await chrome.tabs.getCurrent()
      for (const n of sizes) {
        const tab = await loaded(
          '/cloneInstance?id=' + sourceId + '&copy_data_disk=1&expand_size=0&ft_sparse=&n=' + n,
          true
        )
        const { page } = await chrome.tabs.sendMessage(tab, { channel: 'watch-page', op: 'scanReady' })
        const now = Date.now()
        const job = {
          id: 'hidden',
          phase: 'MONITORING',
          mode: 'watch',
          account: page.account,
          sourceId,
          source: fixture.source,
          plan,
          tab,
          listTab: 0,
          started: now,
          last: now,
          next: now + 15000,
          until: now + 60000,
          baseline: [sourceId],
          baselineComplete: true,
          waitForStock: false,
          checks: 1,
          errors: 0,
          reason: '正在等卡',
          lastError: '',
          hosts: page.hosts
        }
        if (!document.hidden || job.hosts.length !== n) throw Error('面板没有进入后台')
        const emit = (i) => {
          const value = structuredClone({
            revision: now + i,
            job: { ...job, checks: i + 1 },
            logs: [],
            presets: []
          })
          const start = performance.now()
          showState(value)
          return +(performance.now() - start).toFixed(3)
        }
        emit(0)
        const samples = Array.from({ length: repeats }, (_, i) => emit(i + 1))
        // 注入一次晚到的较低修订号，以验证隐藏面板不会丢掉最新轮次。
        showState({ logs: [], presets: [], revision: 1 })
        // 激活回信和 visibilitychange 在不同进程排队。等面板确实处理可见事件后再断言。
        const restored = new Promise((resolve) => {
          const visible = () => {
            if (document.hidden) return
            document.removeEventListener('visibilitychange', visible)
            resolve(true)
          }
          document.addEventListener('visibilitychange', visible)
        })
        await chrome.tabs.update(panelTab.id, { active: true })
        const visible = await Promise.race([restored, new Promise((r) => setTimeout(() => r(false), 5000))])
        const checks = document.getElementById('checks').textContent
        const total = document.getElementById('total').textContent
        if (!visible || document.hidden || checks !== String(repeats + 1) || total !== String(n) || hidden)
          throw Error('面板恢复异常 ' + JSON.stringify({ visible, checks, n, total, hidden }))
        for (const [i, ms] of samples.entries()) await report({ n, scenario, i, ms })
        await chrome.tabs.remove(tab)
      }
      output.textContent = 'ok'
      return
    }
    if (scenario === 'probe' || scenario === 'paired') {
      for (const n of sizes) {
        const tab = await loaded(
          '/cloneInstance?id=' + sourceId + '&copy_data_disk=1&expand_size=0&ft_sparse=&n=' + n,
          true
        )
        const identity = await chrome.tabs.sendMessage(tab, { channel: 'watch-page', op: 'scanReady' })
        const guard = {
          account: identity.page.account,
          sourceId,
          plan,
          diskGB: 20,
          until: Date.now() + 25000
        }
        const rows = await chrome.tabs.sendMessage(tab, { op: 'probe', guard, repeats })
        if (!Array.isArray(rows)) throw Error(rows?.error ?? '无探测结果')
        for (const row of rows) await report({ scenario, n, ...row })
        await chrome.tabs.remove(tab)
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
        const opened = time()
        await send('autoScan', { summary: true })
        const bound = time()
        const s = await state()
        const stateRead = time() - bound
        if (s.bind?.tab !== tab || (s.bind.page.scanned ?? s.bind.page.hosts.length) !== n) throw Error('绑定失败')
        const prior = await measure()
        writes = []
        hidden = 0
        const done = new Promise(
          (r) =>
            (finish = (j) => {
              if (j.id !== s.job?.id) r(j)
            })
        )
        const started = time()
        await send('start', {
          revision: s.revision,
          input: {
            tab,
            documentKey: s.bind.page.documentKey,
            sourceId,
            permission: scenario !== 'simulate',
            mode: readOnly ? (scenario === 'simulateWait' ? 'simulate' : scenario) : 'once',
            plan,
            ...(!readOnly && {
              authorization: { scope, issued: Date.now(), platformAllowed: true, acceptPlatformRate: true }
            })
          }
        })
        let timer
        const j = await Promise.race([
          done,
          new Promise((_, reject) => (timer = setTimeout(() => reject(Error('超时')), 20000)))
        ])
        clearTimeout(timer)
        finish = undefined
        if (scenario === 'latefee' || scenario === 'latehour') {
          // 只在测试端等到迟到的日费落地，记录订单边界和实际点击。错误放行必须让进程失败。
          await new Promise((done) => setTimeout(done, 150))
          const { times: t, counts } = await chrome.tabs.sendMessage(tab, { op: 'measure' })
          const { messages } = await measure()
          const dispatched = messages.filter((x) => x.op === 'confirmOnce').length
          await report({
            n,
            i,
            scenario,
            phase: j.phase,
            reason: j.reason,
            attempted: !!j.attempted,
            dispatched,
            counts,
            content: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, +(v - t.stock).toFixed(3)]))
          })
          if (
            j.phase !== 'PAUSED' ||
            !j.reason.includes('日费') ||
            j.attempted ||
            !t.platform ||
            dispatched ||
            counts.repeatClick ||
            (counts.select ?? 0) !== (scenario === 'latehour' ? 1 : 0) ||
            counts.create ||
            counts.continue
          )
            throw Error('延迟日费未在提交前拦截')
          continue
        }
        const stockOnly = scenario === 'watch' && j.listTab === -1
        if (
          j.phase !== (readOnly ? 'READY' : 'VERIFYING') ||
          j.errors ||
          (stockOnly ? j.picked || j.source || j.hosts.length !== 1 || j.hosts[0].cents !== null :
            j.picked?.cents !== (scenario === 'slow' ? 310 : 320))
        )
          throw Error(j.phase + ' ' + j.reason)
        const { messages, candidate, lock, storage, api } = await measure()
        const {
          times: t,
          reads,
          prices,
          counts,
          queries
        } = await chrome.tabs.sendMessage(tab, { op: 'measure' })
        if (readOnly) {
          const final = await state()
          readBench(final)
          const at = writes.find(([, s]) => s.job.id === j.id && s.job.phase === 'READY')?.[0]
          const start = scenario === 'simulate' ? started : t.stock
          const select = messages.find((m) => m.op === 'select')
          const last = messages.find((m) => m.op === 'recheck')
          if (
            !at || !start || j.attempted || j.authorization || counts.create || counts.continue ||
            final.job.id !== j.id || messages.some((m) => m.op === 'confirmOnce') || hidden ||
            (stockOnly
              ? select || last || counts.select || messages.some(m=>m.op==='scan' && m.t>=start)
              : !select || counts.select !== 1 || at < select.end ||
                !final.job.hosts.some((h) => h.selected && h.id === j.picked.id))
          )
            throw Error('只读任务的最终状态、点击或诊断记录不符')
          const ms = (v) => +v.toFixed(3)
          await report({
            n,
            i,
            scenario,
            checks: j.checks,
            ready: ms(at - start),
            candidate: stockOnly ? null : ms(candidate - start),
            selected: stockOnly ? null : ms(t.select - start),
            quote: stockOnly ? null : ms(select.end - start),
            preflight: stockOnly || light ? null : ms(t.prepared - t.select),
            fromMatch: stockOnly || light ? null : ms(t.prepared - candidate),
            observed: stockOnly || light ? null : ms(t.mutation - t.stock),
            readyStamp: stockOnly || light ? null : ms(t.prepared - start),
            reads: reads.length,
            preflightReply: stockOnly ? null : ms(last.end - start),
            preparation: stockOnly ? null : Number(j.reason.match(/提交准备 (\d+) 毫秒/)?.[1] ?? NaN),
            finalRead: last ? ms(last.end - last.t) : 0,
            finalChecks: counts.recheckStart ?? 0,
            bytes: messages.reduce((b, m) => b + m.bytes, 0),
            windowCalls: api.filter(([name])=>name==='windows.get').length,
            wire: messages.map((m) => [m.op, ms(m.t - start), m.end ? ms(m.end - m.t) : null, m.bytes]),
            queries,
            prices,
            hidden,
            writes: writes.length,
            clicks: counts.select ?? 0
          })
          await chrome.tabs.remove(tab)
          continue
        }
        const preset = scenario === 'preselected'
        if (
          counts.create !== 1 ||
          counts.continue !== 1 ||
          (counts.select ?? 0) !== (preset ? 0 : 1) ||
          counts.repeatClick
        )
          throw Error('错误点击 ' + JSON.stringify(counts))
        const phases = writes.map(([t, s]) => [t, s.job.phase])
        const phase = (name) => phases.find(([, p]) => p === name)?.[0]
        const last = (op) => messages.findLast((x) => x.op === op)
        const round = (ms) => {
          if (!isFinite(ms)) throw Error('缺少时间点')
          return +ms.toFixed(3)
        }
        if (
          (scenario === 'invalid' || scenario === 'tail') &&
          j.picked.id !== 'B' + (scenario === 'tail' ? n - 1 : 1) + '机'
        )
          throw Error('未选中指定候选')
        if (['choice','first'].includes(scenario) && j.picked.id !== (scenario === 'choice' ? 'B' + (n-1) + '机' : 'T1机'))
          throw Error('待报价实验偏离指定策略')
        if (scenario === 'middle' && j.picked.id !== 'B' + Math.floor(n / 2) + '机')
          throw Error('未选中中间行')
        const quote = last('select').end
        const start = t.stock
        const offset = (stamp) => round(stamp - start)
        const [, writeStart, written] = storage.find(([op]) => op === 'CONFIRMING')
        const [, readStart, readBack] = storage.find(([op, a]) => op === 'read' && a >= written)
        const result = {
          n,
          i,
          scenario,
          bind: round(bound - opened),
          bindRead: round(stateRead),
          bindBytes: new TextEncoder().encode(JSON.stringify(s.bind)).length,
          bindScan: round(prior.messages.findLast((m) => m.op === 'scanReady').end - opened),
          startToListen: round(t.armed - started),
          firstRead: reads.find(([, , at]) => at >= t.configureStart)?.[1],
          stockWrite: round(t.stockEnd - start),
          stamp: +start.toFixed(3),
          content: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, offset(v)])),
          api: api.map(([name, a, b]) => [name, offset(a), round(b - a)]),
          storage: storage.map(([key, a, b]) => [key, offset(a), round(b - a)]),
          stockAt: round(start - started),
          wake: round(last('changed').t - t.stock),
          candidate: round(candidate - t.stock),
          select: round((preset ? t.stockEnd : t.select) - t.stock),
          platformWait: preset ? 0 : round(t.platform - t.select),
          quote: round(quote - t.stock),
          lock: round(lock - t.stock),
          send: round(last('confirmOnce').t - t.stock),
          preparation: j.attempted-j.last,
          preflight: preset || light ? null : round(t.prepared - t.select),
          fromMatch: light ? null : round(t.prepared - candidate),
          reported: Number(j.reason.match(/提交准备 (\d+) 毫秒/)?.[1] ?? NaN),
          readyStamp: light ? null : round(t.prepared - start),
          lockWrite: round(written - writeStart),
          lockRead: round(readBack - readStart),
          create: round(t.create - t.stock),
          confirm: round(t.continue - t.stock),
          verify: round(phase('VERIFYING') - t.stock),
          reads: reads.map(([n, ms, t]) => [n, ms, offset(t)]),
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
          result.hidden || (!light && (!Number.isFinite(result.content.prepared) || result.content.prepared > result.create)) ||
          [result.select, result.quote, result.lock, result.send, result.create, result.confirm].some(
            (v, i, x) => v < 0 || (i && v < x[i - 1])
          )
        )
          throw Error('时序或隐藏渲染异常')
        if (scenario === 'slow' && t.create < t.platform) throw Error('过早创建')
        if (!light && ['normal', 'burst', 'noisy'].includes(scenario) && t.timer - t.select < 118)
          throw Error('报价保护窗口提前结束')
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
    new Image().src = site + '/done?out=' + encodeURIComponent(output.textContent)
  }
}
let samples = 0
function serve(u, res) {
  if (u.pathname === '/sample') {
    const row = JSON.parse(decodeURIComponent(u.search.slice(1)))
    if (row.n) samples++
    console.log(JSON.stringify(row))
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
          (scenario === 'simulate' ? card.html : card.html.replace('2 / 4', '0 / 4')) +
          '<script>(' +
          inventory +
          ')(' +
          [n, JSON.stringify(scenario), JSON.stringify(adaMarkup), fullBill].join(',') +
          ')</script>'
      )
  }
  res.statusCode = 404
  res.end()
}
const { output } = await runEdgeTrial(dist, {
  serve,
  timeout: 45000 + cases.length * Number(repeats) * 6000,
  prepare({ site, read, write }) {
    const local = (name) => {
      const code = read(name).replaceAll('https://www.autodl.com', site).replaceAll('www.autodl.com', '本机')
      assert.ok(code.includes(site) && !code.includes('autodl.com'))
      return code
    }
    let content = local('content.js')
    if (scenario === 'first') {
      // 单项对照。只在回环副本中改为首个符合硬条件即选，和 choice 使用相同首尾库存。
      const pattern = /probe\.mode==="watch"\|\|hourly\((\w+),probe\.plan\.count\)!==null\?winner=entry/
      assert.match(content, pattern)
      content = content.replace(pattern, 'true?winner=entry')
    }
    if (scenario === 'probe' || scenario === 'paired') {
      assert.ok(cases.every((n) => n > 1))
      content = content.replace(
        'async function execute(cmd,signal){',
        'globalThis.executeProbe=execute;globalThis.observeProbe=observeInventory;$&'
      )
      assert.ok(content.includes('globalThis.observeProbe='))
    }
    if (scenario === 'paired') {
      // 在同一布局上测两份构建的只读命令。对照副本不注册消息或观察器。
      const peer = readFileSync(join(resolve(process.argv[6]), 'content.js'), 'utf8')
      const end = peer.indexOf('chrome.runtime.onMessage.addListener(')
      assert.ok(end > 0 && peer.startsWith('"use strict";(()=>{'))
      const head = peer
        .slice(0, end)
        .replaceAll('https://www.autodl.com', site)
        .replaceAll('www.autodl.com', '本机')
      assert.ok(
        head.includes(site) && !head.includes('autodl.com') && head.includes('async function execute(')
      )
      content = head + 'globalThis.comparePeer=execute;})();' + content
    }
    if (!light)
      content = content
        .replace(
          'observer=new MutationObserver(mutations=>{if(location.href!==url',
          'observer=new MutationObserver(mutations=>{markContent("mutation");if(location.href!==url'
        )
        .replace('function post(message){', '$&if(message.op==="changed")markContent("posted");')
        .replace(
          'send({ok:!0,page:page.kind',
          '(request.op==="select"&&markContent("sentQuote"),send)({ok:!0,page:page.kind'
        )
        .replace(',cmd.op==="recheck")return', ',(markContent("prepared"),cmd.op==="recheck"))return')
        .replace(/function price\([^)]*\)\s*\{/, '$& globalThis.pricesRead++;')
        .replace(
          /function hostRows\(/,
          'function hostRows(...args){return measureRows(readRows,...args)}function readRows('
        )
        .replace(/async function execute\(cmd,signal\)\{/, '$&markContent(cmd.op+"Start");')
        .replace('await execute(request,controller.signal);', '$&markContent(request.op+"End");')
        .replace(
          'timer=setTimeout(()=>{try{active(signal)',
          'timer=setTimeout(()=>{if(label==="主机选中")markContent("timer");try{active(signal)'
        )
    assert.ok(
      light ||
        [
          'measureRows(',
          'pricesRead++',
          'markContent(cmd.op',
          'markContent(request.op',
          'markContent("mutation")',
          'markContent("posted")',
          'markContent("sentQuote")',
          'markContent("timer")',
          'markContent("prepared")'
        ].every((s) => content.includes(s))
    )
    write('content.js', '(' + contentProbe + ')(' + light + ',' + (scenario === 'probe') + ');\n' + content)
    const worker = local('worker.js')
      .replaceAll('chrome.tabs.sendMessage(', 'traceSend(')
      .replaceAll('chrome.tabs.get(', 'measureApi("tabs","get",')
      .replaceAll('chrome.windows.get(', 'measureApi("windows","get",')
      .replaceAll('chrome.windows.getLastFocused()', 'measureApi("windows","getLastFocused")')
      .replaceAll('chrome.action.setBadgeText(', 'measureApi("action","setBadgeText",')
      .replaceAll('chrome.action.setBadgeBackgroundColor(', 'measureApi("action","setBadgeBackgroundColor",')
      .replaceAll('chrome.alarms.get(', 'measureApi("alarms","get",')
      .replaceAll('chrome.alarms.getAll()', 'measureApi("alarms","getAll")')
      .replaceAll('chrome.alarms.clear(', 'measureApi("alarms","clear",')
      .replaceAll('chrome.alarms.clearAll()', 'measureApi("alarms","clearAll")')
      .replaceAll('chrome.alarms.create(', 'measureApi("alarms","create",')
      .replaceAll('chrome.storage.local.get("state")', 'measureStorage("read","get","state")')
      .replaceAll('chrome.storage.local.set({state})', 'measureStorage(state.job?.phase,"set",{state})')
      .replaceAll('j.hosts=[first]', '(globalThis.candidateTime=probeTime(),j.hosts=[first])')
      .replace(/\bsaved\s*=\s*await io.readJob\([^;]*?\);/, '$&globalThis.lockTime=probeTime();')
      .replace(/async function notify\([^)]*\)\s*\{/, '$& return [];')
    assert.ok(
      worker.includes('traceSend(') &&
        worker.includes('measureApi("windows"') &&
        worker.includes('measureApi("tabs"') &&
        worker.includes('measureApi("action"') &&
        worker.includes('measureStorage("read"') &&
        worker.includes('measureStorage(state.job') &&
        /async function notify\([^)]*\)\s*\{ return \[\];/.test(worker) &&
        worker.includes('lockTime=') &&
        worker.includes('candidateTime=')
    )
    write('worker.js', '(' + workerProbe + ')(' + (scenario === 'slowWindow' ? 90 : 0) + ');\n' + worker)
    // 此夹具手动绑定每份文档，禁用额外的侧栏跟随，保留真实面板状态更新。
    const panel = read('panel.js')
      .replace('chrome.tabs?.onActivated', 'false')
      .replace(
        /function acceptState\(value\)\s*\{/,
        'globalThis.readBench=savedState;globalThis.showState=acceptState;$&'
      )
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
      read('panel.html').replace(
        '<script src="panel.js"></script>',
        '<pre id="bench"></pre><script src="probe.js"></script><script src="panel.js"></script>'
      )
    )
    for (const js of ['worker.js', 'content.js', 'panel.js']) new Script(read(js))
    const start = Date.now()
    write(
      'probe.js',
      '(' +
        runPanel +
        ')(...' +
        JSON.stringify([
          site,
          source.id,
          plan,
          scopeKey,
          cases,
          +repeats,
          scenario,
          start,
          { ...clone, source },
          light
        ]) +
        ')'
    )
    return { start, scenario, light, fullBill }
  }
})
assert.equal(output, 'ok')
assert.equal(
  samples,
  cases.length *
    (scenario === 'panel'
      ? 2 * Number(repeats) + 1
      : (scenario === 'probe' ? 9 : scenario === 'paired' ? 7 : 1) * Number(repeats))
)

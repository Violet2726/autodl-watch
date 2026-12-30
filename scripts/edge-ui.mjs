// 只控制本次启动的隔离 Edge。以真实面板脚本绘制合成的站点和任务记录。
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { runEdgeTrial } from './edge-lab.mjs'
import { host, list, source, plan } from '../tests/fixture.ts'
import { scope } from '../src/authorization.ts'
const [dist = 'dist', outputPath] = process.argv.slice(2)
const timing = outputPath === '--timing',
  out = timing ? undefined : outputPath
if (out) await mkdir(out, { recursive: true })
const version = JSON.parse(await readFile(join(dist, 'manifest.json'))).version
const hasUpdates = (await readFile(join(dist, 'panel.html'), 'utf8')).includes('id="updates"')
const widths = [
  [260, 425, 1],
  [320, 540, 1.25],
  [370, 720, 1],
  [400, 800, 1.5],
  [520, 880, 1.25]
]
const cards = {
  email: 'emailButton',
  plans: 'manage',
  filters: 'filterEntry',
  run: 'runEntry',
  help: 'help',
  ...(hasUpdates && { updates: 'version' })
}
const cases = [
  'first',
  'empty',
  'task',
  'once',
  'watch',
  'hosts',
  'logs',
  ...Object.keys(cards),
  'long',
  'running',
  'paused',
  'login',
  'order',
  'pending',
  'result'
]
function setup({ source, plan, host, list, scope, cards }) {
  const $ = (id) => document.getElementById(id)
  const now = Date.now(),
    region = '西北 B区',
    models = ['RTX 5090', 'RTX 4090']
  Object.assign(source, {
    region,
    gpu: models[0],
    name: '图像训练环境',
    machine: 'T08机',
    count: 1,
    diskGB: 50
  })
  Object.assign(list, { sources: [source] })
  Object.assign(plan, { region, models, count: 1, cuda: '12.8', minutes: 90, interval: 2 })
  Object.assign(host, {
    region,
    gpu: models[0],
    id: 'T16机',
    disk: 60,
    cpuModel: 'Intel Xeon Gold',
    at: now - 1000,
    cents: 298,
    vram: 32
  })
  const choices = [
    ...models,
    'RTX PRO 6000',
    'RTX 5080',
    'RTX 4090D',
    'RTX 3090',
    'vGPU-32GB',
    'A800',
    'H800',
    'A6000'
  ]
  let revision = 10
  const frame = () =>
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  const task = {
    id: 'mock-job',
    mode: 'watch',
    phase: 'MONITORING',
    source,
    sourceId: source.id,
    account: list.account,
    plan,
    listTab: 11,
    tab: 12,
    baseline: [source.id],
    started: now - 229000,
    until: now - 229000 + plan.minutes * 60000,
    checks: 84,
    errors: 0,
    lastError: '',
    last: now - 1000,
    next: now + 1200,
    baselineComplete: true,
    reason: '当前没有可选主机，继续等待',
    waitForStock: false,
    hosts: [{ ...host, free: 0, selected: false, enabled: false }]
  }
  const state = () => ({
    revision: ++revision,
    logs: [{ level: '信息', kind: '任务', time: now, message: '已核实来源与数据盘容量' }],
    presets: [{ name: '图像训练', plan }],
    bind: { tab: 11, page: list, at: now },
    catalogs: [{ region, account: list.account, choices, at: now }]
  })
  let pendingOrder
  window.uiSnapshot = async (name) => {
    document.querySelector('dialog[open]')?.close()
    document.querySelector('[data-view=task]').click()
    document.activeElement?.blur()
    if (name === 'first') {
      await chrome.storage.local.remove('lastDraft')
      await frame()
    }
    if (name === 'task') {
      await chrome.storage.local.set({ lastDraft: { account: list.account, sourceId: source.id, plan } })
      await frame()
    }
    if (cards.updates && name === 'updates' && matchMedia('(prefers-color-scheme: dark)').matches) {
      await chrome.storage.local.set({
        updates: {
          auto: false,
          at: Date.now(),
          version: '1.9.0',
          notes: '调整选择型号时的提示。\n改善窄侧栏中的文字排版。'
        }
      })
      await frame()
    } else if (cards.updates && (name === 'long' || name === 'first')) {
      await chrome.storage.local.remove('updates')
      await frame()
    }
    const s = state()
    if (name === 'first') delete s.bind
    if (name === 'empty') s.bind.page = { ...list, sources: [] }
    if (name === 'long') {
      s.bind.page = { ...list, sources: [{ ...source, name: 'LONG'.repeat(50) }] }
      s.catalogs[0].choices = ['V'.repeat(62), ...choices]
    }
    if (['running', 'paused', 'login', 'order', 'pending', 'result'].includes(name)) {
      const j = (s.job = { ...task })
      delete s.bind
      if (name === 'pending') {
        s.pendingOrder = pendingOrder
        j.id = 'second-watch'
      }
      if (name === 'login' || name === 'paused') {
        j.phase = name === 'login' ? 'LOGIN_REQUIRED' : 'PAUSED'
        j.reason =
          name === 'login'
            ? '登录已失效，请在官网重新登录后核对来源'
            : '源盘容量发生变化，请核对已关机的来源和目标主机免费容量后重新开始。'
        j.next = 0
      }
      if (name === 'result' || name === 'order') {
        j.next = 0
        j.picked = host
        j.hosts = [host]
        s.bind = state().bind
        s.bind.reviewFor = j.id
        if (name === 'order') {
          pendingOrder = j
          Object.assign(j, {
            phase: 'VERIFYING',
            mode: 'once',
            attempted: now - 600,
            reason: '已锁定提交，结果不明。请核对官网订单，勿重复下单。',
            authorization: {
              task: j.id,
              issued: j.started,
              scope,
              platformAllowed: true,
              acceptPlatformRate: true
            }
          })
        } else {
          Object.assign(j, { phase: 'READY', mode: 'simulate', reason: '匹配至提交准备 148 毫秒 · 未提交', ended: now })
        }
      }
    } else if (name === 'hosts') {
      s.bind.page = {
        kind: 'clone',
        region,
        account: list.account,
        sourceId: source.id,
        name: source.name,
        copy: true,
        billing: plan.billing,
        at: now,
        choices,
        models,
        count: 1,
        hosts: [host, { ...host, id: 'T17机', free: 0, enabled: false, selected: false, gpu: models[1] }]
      }
    }
    if (name === 'paused') {
      $('emailButton').click()
      if (!$('emailDialog').open) throw Error('dialog unavailable before pause')
    }
    window.showState(s)
    if (name === 'paused' && $('emailDialog').open) throw Error('pause hidden by dialog')
    if (name === 'pending' && $('pendingOrder').hidden) throw Error('pending order not visible')
    if ($('settings').disabled && !s.job) throw Error('state ' + name)
    if (!s.job || name === 'result' || name === 'order')
      document.querySelector('[data-mode=simulate]').click()
    if (name === 'task' && ($('models').value !== models.join(', ') || $('cuda').value !== '12.8'))
      throw Error('草稿恢复失败')
    if ($('draftNote')?.classList.contains('bad')) throw Error('unexpected draft failure')
    document.querySelector('main').scrollTop = 0
    if (name === 'once' || name === 'watch') document.querySelector('[data-mode=' + name + ']').click()
    if (name === 'hosts' || name === 'logs') document.querySelector('[data-view=' + name + ']').click()
    if (cards[name]) {
      $(cards[name]).focus()
      $(cards[name]).click()
    }
    await frame()
    const modal = document.querySelector('dialog[open]')
    const overflow = [
      ...document.querySelectorAll(
        'body,header,nav,main,footer,section,button,.row,.card,dialog,.cols,#controls,.switch,.gpuFields'
      )
    ]
      .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 2)
      .map((el) => [el.id || el.className || el.nodeName, el.clientWidth, el.scrollWidth])
    const visible = (el) => el.getClientRects().length > 0
    return {
      name,
      overflow,
      fontSizes: [
        'body',
        'nav button',
        '#copySwitch',
        '#filterEntry',
        '#identity',
        '#modes button',
        '#start'
      ].map((selector) => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)),
      modal: modal?.id || '',
      inside: modal?.contains(document.activeElement),
      access: modal ? !!modal.getAttribute('aria-labelledby') : true,
      mode: document.querySelector('[data-mode].active')?.dataset.mode,
      phase: $('phase').textContent,
      ...(cards.updates && {
        versionVisible: visible($('version')),
        showDownload: visible($('downloadUpdate'))
      }),
      authorized: $('payConsent').checked || $('permission').checked,
      order: visible($('tracking')),
      stop: visible($('stop')),
      start: visible($('start')),
      main: document.querySelector('main').clientHeight,
      scroll: document.querySelector('main').scrollHeight,
      footer: Math.round($('controls').getBoundingClientRect().bottom),
      width: innerWidth,
      height: innerHeight,
      theme: matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light',
      scale: devicePixelRatio
    }
  }
  window.draftTimes = async () => {
    const data = state()
    data.revision = 0
    await chrome.storage.local.set({ state: data })
    await frame()
    if ($('source').value !== source.id) throw Error('missing source')
    const values = [],
      changes = []
    let messages = 0
    const send = chrome.runtime.sendMessage.bind(chrome.runtime)
    chrome.runtime.sendMessage = (...args) => {
      if (args[0]?.op === 'draft') messages++
      return send(...args)
    }
    let received
    const observer = (v, area) => {
      if (area === 'local' && v.lastDraft) {
        changes.push(new TextEncoder().encode(JSON.stringify(v.lastDraft.newValue)).byteLength)
        received?.()
      }
    }
    chrome.storage.onChanged.addListener(observer)
    const field = $('models')
    for (let i = 0; i < 20; i++) {
      const value = models[i % 2]
      const begin = performance.now()
      for (let end = 1; end <= value.length; end++) {
        field.value = value.slice(0, end)
        field.dispatchEvent(new Event('input', { bubbles: true }))
      }
      const input = performance.now() - begin
      await frame()
      if (changes.length !== i) throw Error('partial input written')
      const next = new Promise((r) => {
        received = r
      })
      const time = performance.now()
      field.dispatchEvent(new Event('change', { bubbles: true }))
      await next
      values.push([+input.toFixed(3), +(performance.now() - time).toFixed(3)])
    }
    field.dispatchEvent(new Event('change', { bubbles: true }))
    await frame()
    chrome.storage.onChanged.removeListener(observer)
    if (changes.length !== 20) throw Error('wrong number of draft writes')
    return { values, changes, messages }
  }
  window.uiTimes = async (prepare = true) => {
    if (prepare) await window.uiSnapshot('task')
    const sample = {}
    for (const [name, id] of Object.entries(cards)) {
      sample[name] = []
      for (let i = 0; i < 30; i++) {
        const start = performance.now()
        $(id).click()
        await Promise.resolve()
        const dialog = document.querySelector('dialog[open]')
        if (!dialog || !dialog.clientHeight) throw Error(name)
        const open = performance.now()
        dialog.close()
        void document.body.offsetHeight
        sample[name].push([+(open - start).toFixed(3), +(performance.now() - open).toFixed(3)])
      }
    }
    return sample
  }
}
async function inspect(profile) {
  const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0])
  assert.ok(port > 0 && port <= 65535)
  const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then((r) => r.json())
  const page = targets.find(
    (t) => t.type === 'page' && /^chrome-extension:\/\/[a-p]{32}\/panel\.html$/.test(t.url)
  )
  assert.ok(page?.webSocketDebuggerUrl.startsWith('ws://127.0.0.1:' + port + '/devtools/page/'))
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await once(socket, 'open')
  let id = 0
  async function call(method, params = {}) {
    const seq = ++id
    socket.send(JSON.stringify({ id: seq, method, params }))
    for (;;) {
      const [event] = await once(socket, 'message', { signal: AbortSignal.timeout(12000) })
      const r = JSON.parse(event.data)
      if (r.id !== seq) continue
      if (r.error) throw Error(method + ' ' + r.error.message)
      return r.result
    }
  }
  const evaluate = async (expression) => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails)
      throw Error(result.exceptionDetails.exception?.description || 'UI probe failed')
    return result.result.value
  }
  const key = async (key, code) => {
    for (const type of ['keyDown', 'keyUp'])
      await call('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code })
  }
  const snap = async (name) => {
    if (!out) return
    const { data } = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    await writeFile(join(out, name + '.png'), Buffer.from(data, 'base64'))
  }
  const results = [],
    errors = []
  try {
    if (timing) {
      await call('Emulation.setDeviceMetricsOverride', {
        width: 370,
        height: 720,
        mobile: false,
        deviceScaleFactor: 1
      })
      const draft = await evaluate('draftTimes()')
      const dialogs = await evaluate('uiTimes(false)')
      console.log(JSON.stringify({ version, draft, dialogs }))
      return
    }
    for (const [width, height, scale] of widths) {
      await call('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        mobile: false,
        deviceScaleFactor: scale
      })
      for (const theme of ['light', 'dark']) {
        await call('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-color-scheme', value: theme }]
        })
        for (const name of cases) {
          const entry = await evaluate('uiSnapshot(' + JSON.stringify(name) + ')')
          results.push(entry)
          const file = width + '-' + theme + '-' + name
          if (
            entry.overflow.length ||
            (hasUpdates &&
              (!entry.versionVisible || entry.showDownload !== (theme === 'dark' && name === 'updates'))) ||
            entry.fontSizes.some((v) => v < 13) ||
            entry.fontSizes[0] !== 14 ||
            entry.width !== width ||
            entry.height !== height ||
            entry.theme !== theme ||
            entry.authorized ||
            entry.footer > height + 1 ||
            entry.main < 80
          )
            errors.push(file + ' ' + JSON.stringify(entry))
          if (
            (name === 'order' && !entry.order) ||
            (name === 'once' && entry.mode !== 'once') ||
            (name === 'running' && !entry.stop) ||
            (name === 'login' && !entry.phase.includes('登录')) ||
            (name === 'result' && !entry.phase.includes('模拟'))
          )
            errors.push(file + ' wrong state')
          if (out) await snap(file)
          if (cards[name]) {
            if (!entry.modal || !entry.inside || !entry.access) errors.push(file + ' dialog semantics')
            await key('Tab', 9)
            if (
              !(await evaluate("!!document.querySelector('dialog[open]')?.contains(document.activeElement)"))
            )
              errors.push(file + ' tab')
            await key('Escape', 27)
            const focus = await evaluate(
              "new Promise(r=>requestAnimationFrame(()=>r([document.querySelector('dialog[open]')?.id,document.activeElement.id])))"
            )
            if (focus[0] || focus[1] !== cards[name]) errors.push(file + ' focus ' + JSON.stringify(focus))
          }
        }
      }
    }
    const times = await evaluate('uiTimes()')
    // 在真实扩展文档检查浏览器注入规则覆盖后的实际字号和中文字体。
    await call('DOM.enable')
    await call('CSS.enable')
    const { root } = await call('DOM.getDocument', { depth: 1 })
    const fonts = {}
    for (const selector of ['nav button', '#copySwitch', '#filterEntry', '#modelOrigin', '#start']) {
      const { nodeId } = await call('DOM.querySelector', { nodeId: root.nodeId, selector })
      const used = await call('CSS.getPlatformFontsForNode', { nodeId })
      fonts[selector] = used.fonts.map((f) => f.familyName)
      if (!fonts[selector].length) errors.push('missing font ' + selector)
    }
    await call('Emulation.setDeviceMetricsOverride', {
      width: 440,
      height: 850,
      mobile: false,
      deviceScaleFactor: 1
    })
    const zoom = []
    for (const ratio of [1.25, 1.5, 1]) {
      const factor = await evaluate(
        '(async()=>{const {id}=await chrome.tabs.getCurrent();await chrome.tabs.setZoom(id,' +
          ratio +
          ');return chrome.tabs.getZoom(id)})()'
      )
      const sample = await evaluate("uiSnapshot('task')")
      zoom.push({ factor, width: sample.width, height: sample.height, overflow: sample.overflow })
      if (Math.abs(ratio - factor) > 0.02 || sample.overflow.length)
        errors.push('page zoom ' + JSON.stringify(zoom.at(-1)))
    }
    if (out) await writeFile(join(out, 'ui.json'), JSON.stringify({ results, times, zoom, fonts, errors }))
    console.log(
      JSON.stringify({
        cases: results.length,
        dialogs: results.filter((r) => r.modal).length,
        errors: errors.length,
        zoom
      })
    )
    if (errors.length) throw Error(errors.slice(0, 12).join('\n'))
  } finally {
    socket.close()
  }
}
let work
const { output } = await runEdgeTrial(dist, {
  timeout: 110000,
  flags: ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'],
  prepare({ site, read, write }) {
    const panel = read('panel.js')
      .replace('chrome.tabs?.onActivated', 'false')
      .replace(/function acceptState\(value\)\s*\{/, 'globalThis.showState=acceptState;$&')
    assert.ok(panel.includes('showState=') && !panel.includes('chrome.tabs?.onActivated'))
    const data = {
      source,
      plan,
      host,
      list,
      scope: scope(
        list.account,
        source.id,
        {
          ...plan,
          region: '西北 B区',
          models: ['RTX 5090', 'RTX 4090'],
          count: 1,
          cuda: '12.8',
          minutes: 90,
          interval: 2
        },
        false
      ),
      cards
    }
    write(
      'panel.js',
      panel +
        '\n;(' +
        setup +
        ')(' +
        JSON.stringify(data) +
        ');\n' +
        'window.addEventListener("load",()=>{const probe=new Image();probe.onload=probe.onerror=()=>{new Image().src=' +
        JSON.stringify(site + '/done?out=ready') +
        '};probe.src=' +
        JSON.stringify(site + '/inspect') +
        '})'
    )
  },
  serve(u, res, req, profile) {
    if (u.pathname !== '/inspect') return res.end()
    work = inspect(profile)
    work.then(
      () => res.end(),
      () => res.end()
    )
  }
})
assert.equal(output, 'ready')
await work

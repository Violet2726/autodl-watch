// 仅在临时 Edge 配置与回环网页中运行。发行扩展与安装目录不做任何修改。
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { scope } from '../src/authorization.ts'
import { adaMarkup, listMarkup, markup, plan, source } from '../tests/fixture.ts'

const dist = resolve(process.argv[2] || 'dist')
const order = process.argv[4] === '--order'
const target = 'testtarget-87654321'
const orderPlan = { ...plan, models: [plan.models[1]] }
const scopeKey = scope(createHash('sha256').update('fixture').digest('hex'), source.id, orderPlan, false)
const rounds = Number(process.argv[3] || 7)
assert.ok(Number.isInteger(rounds) && rounds >= 3 && rounds <= 1000)
const edge = ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA']
  .map((k) => join(process.env[k] ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
  .find(existsSync)
assert.ok(edge, '未找到 Microsoft Edge')
const root = mkdtempSync(join(tmpdir(), 'watch-bench-'))
const dir = join(root, 'edge')
const id = createHash('sha256')
  .update(dir, 'utf16le')
  .digest('hex')
  .slice(0, 32)
  .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)))
const shell =
  '<!doctype html><meta charset="utf-8"><style>body,td{white-space:pre-line}label,span{display:inline-block}</style><body>'

// 第一种型号默认选中。每次切换后，异步返回十行主机。加载途中的库存不算最终结果。
function website(round, last, prompt) {
  const table = document.querySelector('.machine-table')
  const row = table.querySelector('tbody tr')
  const controls = document.querySelectorAll('.filter-item input[type=checkbox]')
  function mark(key) {
    const img = new Image()
    img.src = '/log?round=' + round + '&key=' + key + '&time=' + Date.now()
  }
  row.querySelector('input').checked = false
  row.querySelector('label').setAttribute('aria-checked', 'false')
  row.querySelector('input').onchange = () => {
    row.querySelector('label').setAttribute('aria-checked', 'true')
    mark('selected')
  }
  for (let i = 1; i < 10; i++) {
    const copy = row.cloneNode(true)
    copy.querySelector('.machineId').textContent = 'F' + i + '机'
    row.parentElement.append(copy)
  }
  for (const input of controls)
    input.onchange = () => {
      mark(input === controls[0] ? 'remove' : 'add')
      const mask = document.createElement('div')
      mask.style.cssText = 'width:35px;height:20px'
      mask.className = 'el-loading-mask'
      table.append(mask)
      setTimeout(() => {
        if (!controls[0].checked) {
          for (const r of table.querySelectorAll('tbody tr')) r.cells[2].textContent = 'TEST Plus\n16GB'
          row.querySelector('.machineId').textContent = 'Z2机'
          document.querySelector('.ins-value').textContent = 'TEST Plus * 2卡'
          if (round > 1 && document.readyState !== 'complete') row.cells[3].textContent = '2 / 4'
        }
        mask.remove()
      }, 130)
    }
  window.addEventListener('load', () => {
    row.cells[3].textContent = '0 / 4'
  })
  // 从实际开始监听起计时，避免把慢机器仍在启动时的库存算成监听命中。
  document.addEventListener(
    'bench-armed',
    () => {
      for (const ms of [60, 120, 180])
        setTimeout(() => {
          row.cells[3].textContent = '0 / 4'
        }, ms)
      if (round === last)
        setTimeout(() => {
          mark('available')
          row.cells[3].textContent = '2 / 4'
        }, 320)
    },
    { once: true }
  )
  const create = document.querySelector('.operation button')
  create.onclick = () => {
    if (!prompt || round !== last) return mark('unexpected')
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
// 列表入口只做无库存的模拟与暂停检查，不能触发交易夹具。
function sourceMenu(sourceId) {
  const menu = document.getElementById('dropdown-menu-1')
  const dialog = document.querySelector('.copy-dialog')
  document.querySelector('.el-dropdown').onmouseenter = () => (menu.hidden = false)
  menu.querySelector('li').onclick = () => {
    menu.hidden = true
    dialog.hidden = false
  }
  dialog.querySelector('button:last-child').onclick = () => {
    if (dialog.querySelector('label input:not(:disabled)').checked)
      location.assign('/cloneInstance?id=' + sourceId + '&copy_data_disk=1&expand_size=0')
  }
}
async function panel(site, sourceId, model, timeout, orderPlan, scopeKey, target) {
  const out = document.getElementById('bench')
  let writes = 0,
    bytes = 0,
    hiddenRows = 0,
    previous = 0
  const times = [],
    counts = []
  const send = (op, data = {}) => chrome.runtime.sendMessage({ channel: 'watch-panel', op, ...data })
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  chrome.runtime.onMessage.addListener((m) => {
    if (m.profile) counts.push(m.profile)
  })
  const observer = new MutationObserver((changes) => {
    hiddenRows += changes.length
  })
  observer.observe(document.getElementById('rows'), { childList: true })
  chrome.storage.onChanged.addListener((changes, area) => {
    const s = changes.state?.newValue,
      j = s?.job
    if (area !== 'local' || !j) return
    if (j.last && previous !== j.last) {
      times.push(j.last)
      previous = j.last
    }
    if (j.phase === 'MONITORING' && times.length >= 1) {
      writes++
      bytes += new TextEncoder().encode(JSON.stringify(s)).length
    }
  })
  try {
    const list = await chrome.tabs.create({ url: site + '/console/instance/list', active: false })
    const tab = await chrome.tabs.create({
      url: site + '/cloneInstance?id=' + sourceId + '&copy_data_disk=&expand_size=0',
      active: true
    })
    const end = Date.now() + timeout
    let s
    do {
      await pause(100)
      s = (await chrome.storage.local.get('state')).state
      if (Date.now() > end) throw Error('自动绑定异常')
    } while (s?.bind?.tab !== tab.id || !s.bind.page.hosts?.length)
    const models = document.getElementById('models')
    models.value = model
    models.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('[data-mode=watch]').click()
    document.getElementById('permission').click()
    const start = document.getElementById('start')
    while (start.disabled && Date.now() < end) await pause(80)
    if (start.disabled) throw Error('启动按钮不可用')
    start.click()
    while (Date.now() < end) {
      await pause(120)
      const j = (await chrome.storage.local.get('state')).state?.job
      if (!j) continue
      if (!['READY', 'PAUSED', 'BACKOFF', 'STOPPED', 'LOGIN_REQUIRED', 'VERIFYING'].includes(j.phase)) continue
      const result = {
        phase: j.phase,
        reason: j.reason,
        errors: j.errors,
        checks: j.checks,
        match: j.picked?.id,
        attempted: !!j.attempted,
        times: [...times],
        counts: [...counts],
        writes,
        bytes,
        hiddenRows
      }
      if (orderPlan && j.phase === 'READY') {
        // 只在回环测试副本中发送本地夹具的授权消息，不模拟真实用户勾选。
        const state = async () => (await chrome.storage.local.get('state')).state
        let bound
        do {
          await pause(100)
          bound = await state()
          if (Date.now() > end) throw Error('命中后未同步最新选机页')
        } while (bound.bind?.tab !== tab.id || bound.bind.at < j.last || !bound.bind.page.hosts[0]?.selected)
        if (!document.getElementById('stop').hidden || document.getElementById('settings').hidden)
          throw Error('提醒命中后应允许直接配置下一轮')
        const request = {
          revision: bound.revision,
          input: {
            tab: tab.id,
            documentKey: bound.bind.page.documentKey,
            sourceId,
            permission: false,
            mode: 'once',
            plan: orderPlan,
            authorization: { scope: scopeKey, issued: Date.now(), platformAllowed: true, acceptPlatformRate: true }
          }
        }
        const launched = await send('start', request)
        if (!launched.ok) throw Error(launched.message)
        const lock = (await state()).job
        if (lock.phase !== 'VERIFYING') throw Error(lock.phase + ' ' + lock.reason)
        if ((await send('start', request)).ok) throw Error('重复授权未被拒绝')
        await pause(300)
        await chrome.tabs.update(list.id, { active: true })
        await chrome.tabs.reload(list.id)
        while (Date.now() < end) {
          await pause(150)
          const reading = await state()
          if (reading.bind?.reviewFor !== lock.id || reading.bind.page.sources?.length !== 2) continue
          const recorded = await send('review', { job: lock.id, input: target, revision: reading.revision })
          if (!recorded.ok) throw Error(recorded.message)
          const final = (await state()).job
          result.order = [lock.phase, final.phase, final.result?.id, final.result?.status]
          break
        }
        const until = async (check, message) => {
          while (Date.now() < end) {
            await pause(100)
            const current = await state()
            if (check(current)) return current
          }
          throw Error(
            message + ' · ' + (await state())?.job?.reason + ' · ' + document.getElementById('notice').textContent
          )
        }
        const set = (id, value) => {
          const field = document.getElementById(id)
          field.value = value
          for (const type of ['input', 'change']) field.dispatchEvent(new Event(type, { bubbles: true }))
        }
        await until((s) => s.bind?.tab === list.id && s.job.phase === 'RECORDED', '核对后未返回列表')
        const click = (id) => document.getElementById(id).click()
        document.querySelector('[data-mode=simulate]').click()
        set('source', sourceId)
        set('models', 'TEST GPU')
        set('interval', '60')
        if (!document.getElementById('copy').checked) click('copy')
        await until(() => !start.disabled, '无法从实例列表模拟')
        start.click()
        const after = await until(
          (s) => s.job.phase === 'READY' && s.bind?.page.kind === 'clone' && !start.disabled,
          '未自动进入克隆页'
        )
        if (
          after.job.picked ||
          after.job.mode !== 'simulate' ||
          after.job.attempted ||
          !after.bind.page.copy ||
          after.job.sourceId !== sourceId ||
          after.bind.tab !== after.job.tab ||
          !document.getElementById('stop').hidden
        )
          throw Error('无库存模拟未自然结束')
        document.querySelector('[data-mode=watch]').click()
        click('permission')
        await until(() => !start.disabled, '模拟结束后不能继续提醒')
        start.click()
        const waiting = await until((s) => s.job.phase === 'MONITORING' && s.job.checks === 1, '未持续等卡')
        click('pause')
        await until((s) => s.job.phase === 'PAUSED' && !start.disabled, '未暂停')
        start.click()
        await until((s) => s.job.phase === 'MONITORING' && s.job.checks === 2, '未复用当前表单继续')
        click('stop')
        const stopped = await until(
          (s) => s.job.phase === 'STOPPED' && s.bind?.page.kind === 'clone',
          '停止后未恢复表单'
        )
        if (
          stopped.job.id !== waiting.job.id ||
          stopped.job.tab !== after.job.tab ||
          stopped.job.attempted ||
          document.getElementById('settings').hidden ||
          !document.getElementById('stop').hidden
        )
          throw Error('非付费任务在暂停或停止时发生错误')
        result.navigation = [after.job.phase, waiting.job.phase, stopped.job.phase]
      }
      out.textContent = JSON.stringify(result)
      return
    }
    throw Error(document.getElementById('notice').textContent || '测试超时')
  } catch (error) {
    out.textContent = String(error)
  } finally {
    observer.disconnect()
    const img = new Image()
    img.src = site + '/done'
  }
}

let round = 0,
  hold
const events = []
const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1')
  res.setHeader('Cache-Control', 'no-store')
  if (u.pathname === '/hold') {
    hold = res
    return
  }
  if (u.pathname === '/done') {
    setTimeout(() => hold?.end(), 150)
    return res.end()
  }
  if (u.pathname === '/log') {
    events.push(Object.fromEntries(u.searchParams))
    return res.end()
  }
  if (u.pathname === '/slow') return void setTimeout(() => res.end(), 1850)
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  if (u.pathname === '/console/instance/list') {
    let rows = listMarkup
    if (order && events.some((e) => e.key === 'continue')) {
      const row = listMarkup.match(/<tbody>([\s\S]+)<\/tbody>/)[1]
      const added = row
        .replace(source.id, target)
        .replace(source.gpu, orderPlan.models[0])
        .replace(source.machine, 'Z2机')
        .replace('已关机', '创建中')
      rows = rows.replace('</tbody>', added + '</tbody>').replace('共 1 条', '共 2 条')
    }
    return res.end(
      shell +
        rows.replace(
          '<button type="button" aria-controls="dropdown-menu-1">更多</button>',
          '<div class="el-dropdown"><button type="button" aria-haspopup="list" aria-controls="dropdown-menu-1">更多</button></div>'
        ) +
        '<ul hidden class="el-dropdown-menu" id="dropdown-menu-1"><li aria-disabled="false"><span>克隆实例</span></li></ul>' +
        '<div class="copy-dialog" role="dialog" hidden><div class="el-dialog__title">克隆实例</div>克隆后源实例不受影响' +
        '<label><input type="checkbox" checked disabled>系统盘</label><label><input type="checkbox">数据盘</label>' +
        '<div class="el-dialog__footer">今天剩余克隆次数：1次<button type="button">取消</button><button type="button">继续</button></div></div>' +
        '<script>(' +
        sourceMenu +
        ')(' +
        JSON.stringify(source.id) +
        ')</script>'
    )
  }
  if (u.pathname === '/cloneInstance') {
    const rows = markup.replace('value="TEST Plus" checked', 'value="TEST Plus"').replace('2 / 4', '0 / 4')
    if (u.searchParams.get('copy_data_disk') === '1')
      return res.end(
        shell +
          rows.replace('2 / 4', '0 / 4') +
          '<script>document.querySelector(".operation button").onclick=()=>new Image().src="/log?key=unexpected"</script>'
      )
    round++
    return res.end(
      shell +
        rows +
        '<script>(' +
        website +
        ')(' +
        round +
        ',' +
        rounds +
        ',' +
        JSON.stringify(order ? adaMarkup : null) +
        ')</script>' +
        (round > 1 && round % 2 === 0 ? '<img src="/slow">' : '')
    )
  }
  res.statusCode = 404
  res.end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const site = 'http://127.0.0.1:' + server.address().port
const timeout = rounds * 4200 + (order ? 45000 : 14000)
try {
  cpSync(dist, dir, { recursive: true })
  const read = (f) => readFileSync(join(dir, f), 'utf8')
  const write = (f, s) => writeFileSync(join(dir, f), s)
  const man = JSON.parse(read('manifest.json'))
  man.host_permissions = man.content_scripts[0].matches = ['http://127.0.0.1/*']
  man.content_security_policy.extension_pages += "; img-src 'self' " + site
  write('manifest.json', JSON.stringify(man))
  for (const name of ['content.js', 'worker.js']) {
    let code = read(name).replaceAll('https://www.autodl.com', site).replaceAll('www.autodl.com', '本地站点')
    assert.ok(code.includes(site) && !code.includes('autodl.com'))
    if (name === 'content.js') {
      code =
        'let tablesRead=0;\n' +
        code
          .replace(
            'disconnect = observeInventory(',
            'queueMicrotask(()=>document.dispatchEvent(new Event("bench-armed"))); disconnect = observeInventory('
          )
          .replace(/function hostRows\([^)]*\) \{/, '$& tablesRead++;')
          .replace(
            'const page = await execute(request, controller.signal);',
            '$& if(["reloadCheck","select"].includes(request.op))chrome.runtime.sendMessage({profile:tablesRead});'
          )
      assert.ok(
        code.includes('bench-armed') && code.includes('tablesRead++') && code.includes('profile:tablesRead')
      )
    } else {
      code = code.replace(/async function notify\([^)]*\) \{/, '$& return [];')
      assert.match(code, /function notify\([^)]*\) \{ return \[\]/)
    }
    write(name, code)
  }
  write(
    'panel.html',
    read('panel.html').replace(
      '</body>',
      '<pre id="bench"></pre><img src="' + site + '/hold"><script src="test.js"></script></body>'
    )
  )
  write(
    'test.js',
    '(' +
      panel +
      ')(' +
      [site, source.id, plan.models[1], timeout, order ? orderPlan : null, scopeKey, target]
        .map((v) => JSON.stringify(v))
        .join(',') +
      ')'
  )
  const child = spawn(
    edge,
    [
      '--headless',
      '--mute-audio',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--user-data-dir=' + join(root, 'profile'),
      '--load-extension=' + dir,
      '--dump-dom',
      'chrome-extension://' + id + '/panel.html'
    ],
    { timeout: timeout + 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
  )
  let output = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (x) => (output += x))
  const [rc] = await once(child, 'close')
  assert.equal(rc, 0, '隔离 Edge 退出异常')
  const raw = output.match(/<pre id="bench">([^<]+)<\/pre>/)?.[1]
  assert.ok(raw?.startsWith('{'), raw || '未取得测试结果')
  const r = JSON.parse(raw)
  const intervals = r.times.slice(1, -1).map((t, i) => t - r.times[i])
  const delta = (a, b) =>
    Number(events.find((e) => e.key === b)?.time) - Number(events.find((e) => e.key === a)?.time)
  console.log(
    JSON.stringify({
      version: man.version,
      round,
      intervals,
      selectMs: delta('available', 'selected'),
      filterMs: events
        .filter((e) => e.key === 'remove')
        .map((e) => e.time - events.find((a) => a.key === 'add' && a.round === e.round).time),
      ...r
    })
  )
  assert.equal(r.phase, 'READY')
  assert.equal(r.errors, 0)
  assert.equal(r.checks, rounds + 1)
  assert.equal(round, rounds)
  assert.equal(r.match, 'Z2机')
  assert.equal(r.attempted, false)
  assert.equal(r.counts.length, rounds)
  assert.equal(r.times.length, rounds + 1)
  assert.equal(events.filter((e) => e.key === 'selected').length, 1)
  assert.ok(delta('available', 'selected') >= 0)
  assert.ok(!events.some((e) => e.key === 'unexpected'))
  if (order) assert.equal(r.hiddenRows, 0, '隐藏的主机页发生渲染')
  if (order) assert.equal(r.writes, rounds, '常规等卡期间不应有重复写入')
  assert.deepEqual(
    events.filter((e) => e.key === 'create' || e.key === 'continue').map((e) => e.key),
    order ? ['create', 'continue'] : []
  )
  if (order) assert.deepEqual(r.order, ['VERIFYING', 'RECORDED', target, '创建中'])
  if (order) assert.deepEqual(r.navigation, ['READY', 'MONITORING', 'STOPPED'])
} finally {
  server.close()
  server.closeAllConnections()
  if (root.startsWith(join(tmpdir(), 'watch-bench-')) && resolve(root, '..') === resolve(tmpdir()))
    rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 500 })
}

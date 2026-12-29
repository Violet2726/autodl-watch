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
const recovery = process.argv[3] === '--recovery'
const refresh = process.argv[3] === '--refresh'
const order = !recovery && process.argv[4] === '--order'
const tail = process.argv[6] === '--tail'
const target = 'testtarget-87654321'
const rowCount = Number(process.argv[5] || 10)
assert.ok(Number.isInteger(rowCount) && rowCount > 0 && rowCount <= 2000)
const orderPlan = { ...plan, models: ['RTX 4090'] }
const scopeKey = scope(createHash('sha256').update('fixture').digest('hex'), source.id, orderPlan, false)
const rounds = recovery || refresh ? 0 : Number(process.argv[3] || 7)
assert.ok(recovery || refresh || (Number.isInteger(rounds) && rounds >= 3 && rounds <= 1000))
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

// 第一种型号默认选中。每次切换后异步返回主机，加载途中的库存不算最终结果。
function website(round, last, prompt, rowCount, stall, tail) {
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
    // 先变单卡价，整机费用稍后更新，核价期间不得点击创建。
    if (prompt) {
      row.querySelector('.price span').textContent = '￥3.10'
      setTimeout(() => (document.querySelector('.sum .num').textContent = '6.20'), 180)
    }
  }
  for (let i = 1; i < rowCount; i++) {
    const copy = row.cloneNode(true)
    copy.querySelector('.machineId').textContent = 'F' + i + '机'
    row.parentElement.append(copy)
  }
  if (tail && round === last && rowCount > 1) {
    // 命中页第一行库存足够但缺少单价，真正的候选在末行。监控和付费都要越过首行。
    const first = row.nextElementSibling
    first.cells[3].textContent = '2 / 4'
    first.querySelector('.price span').textContent = '待报价'
    first.querySelector('input').onchange = () => mark('unexpected')
    row.parentElement.append(row)
    mark('unpriced')
  }
  for (const input of controls)
    input.onchange = () => {
      mark(input === controls[0] ? 'remove' : 'add')
      const mask = document.createElement('div')
      mask.style.cssText = 'width:35px;height:20px'
      mask.className = 'el-loading-mask'
      table.append(mask)
      if (stall) return mark('stalled')
      setTimeout(() => {
        if (!controls[0].checked) {
          for (const r of table.querySelectorAll('tbody tr')) r.cells[2].textContent = 'RTX 4090\n24GB'
          row.querySelector('.machineId').textContent = 'Z2机'
          document.querySelector('.ins-value').textContent = 'RTX 4090 * 2卡'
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
    if (!prompt || round !== last || document.querySelector('.sum .num').textContent !== '6.20')
      return mark('unexpected')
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
  const details = document.querySelector('button[ariadescribedby]')
  const popup = document.getElementById(details.getAttribute('ariadescribedby'))
  const disk = popup.querySelector('.harDisk div:last-child span:not(.label)')
  disk.textContent = '免费:0GB  付费:0GB'
  details.onmouseenter = () => {
    popup.hidden = false
    if (disk.textContent.startsWith('免费:0GB')) {
      setTimeout(() => {
        disk.textContent = '免费:20GB SSD\u00a0\u00a0付费:0GB'
      }, 130)
    }
  }
  details.onmouseleave = () => (popup.hidden = true)
  const menu = document.getElementById('dropdown-menu-1')
  const dialog = document.querySelector('.copy-dialog')
  document.querySelector('.el-dropdown').onmouseenter = () => (menu.hidden = false)
  menu.querySelector('li').onclick = () => {
    menu.hidden = true
    dialog.hidden = false
  }
  dialog.querySelector('button:last-child').onclick = () => {
    if (dialog.querySelector('label input:not(:disabled)').checked)
      location.assign('/cloneInstance?id=' + sourceId + '&copy_data_disk=1&expand_size=0&ft_sparse=')
  }
}
async function panel(site, sourceId, model, timeout, orderPlan, scopeKey, target, recovery, refresh) {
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
    let freezes = 0,
      listReplacements = 0
    chrome.tabs.onReplaced.addListener((added, removed) => {
      if (removed === list.id) {
        list.id = added
        listReplacements++
      }
    })
    chrome.tabs.onUpdated.addListener((id, change) => {
      if (id === list.id && change.frozen) freezes++
    })
    const tab = await chrome.tabs.create({
      url: site + '/cloneInstance?id=' + sourceId + '&copy_data_disk=1&expand_size=0&ft_sparse=',
      active: true
    })
    const end = Date.now() + timeout
    const start = document.getElementById('start')
    const click = (id) => document.getElementById(id).click()
    const state = async () => (await chrome.storage.local.get('state')).state
    const until = async (check, message) => {
      while (Date.now() < end) {
        await pause(100)
        const current = await state()
        if (await check(current)) return current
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
    await until((s) => s?.bind?.tab === tab.id && s.bind.page.hosts?.length, '自动绑定异常')
    if (refresh) {
      const button = document.getElementById('scan')
      const read = async (id, ready) => {
        const old = (await until((s) => s?.bind?.tab === id && !button.disabled, '未绑定待刷页面')).bind.page
        button.click()
        button.click()
        const result = await until(
          (s) =>
            s?.bind?.tab === id &&
            s.bind.page.documentKey !== old.documentKey &&
            ready(s.bind.page) &&
            !button.disabled,
          '按钮未取得新文档数据'
        )
        if (result.job || document.getElementById('scanLabel').textContent !== '读取当前页')
          throw Error('意外启动或按钮未恢复')
        return result.bind.page
      }
      const clone = await read(tab.id, (p) => p.hosts?.[0]?.id === 'R2机')
      await chrome.tabs.update(list.id, { active: true })
      const instance = await read(list.id, (p) => p.sources?.[0]?.name === '刷新后')
      out.textContent = JSON.stringify({ clone: clone.hosts[0].id, list: instance.sources[0].name })
      return
    }
    document.querySelector('[data-mode=watch]').click()

    if (recovery) {
      const boot = async () => (await chrome.storage.session.get('boot')).boot
      const network = (state) =>
        new Promise((resolve) => {
          const image = new Image()
          image.onload = image.onerror = resolve
          image.src = site + '/network/' + state
        })
      const watch = async (seconds) => {
        set('interval', String(seconds))
        click('permission')
        await until(() => !start.disabled, '不能开始监控')
        start.click()
        return (await until((s) => s.job?.phase === 'MONITORING' && s.job.checks === 1, '未进入监控')).job
      }
      const stop = async () => {
        click('stop')
        await until((s) => s.job.phase === 'STOPPED' && s.bind?.tab === tab.id, '停止后未重新绑定')
      }
      // 从页面等待，期间不向服务工作进程发消息。
      const first = await watch(47)
      const original = await boot()
      await pause(39000)
      const idle = (await chrome.runtime.getContexts({ contextTypes: ['BACKGROUND'] })).length === 0
      const woke = (await until((s) => s.job.checks >= 2, '到期未重新唤醒')).job
      const restarted = original && original !== (await boot())
      if (!idle || !restarted || woke.errors || woke.id !== first.id || woke.checks !== 2)
        throw Error('未观察到工作进程回收及同任务恢复')
      const unloaded = await chrome.tabs.discard(list.id)
      if (!unloaded?.discarded) throw Error('未卸载后台列表')
      await until((s) => s.job.listTab === unloaded.id && s.job.phase === 'MONITORING', '列表卸载后任务异常')
      click('pause')
      await until((s) => s.job.phase === 'PAUSED' && !start.disabled, '列表卸载后无法暂停')
      start.click()
      const awake = (
        await until((s) => s.job.phase === 'MONITORING' && s.job.checks === 3, '无法重新核对原列表')
      ).job
      if (
        awake.id !== first.id ||
        awake.errors ||
        (await chrome.tabs.get(list.id)).discarded ||
        !(await chrome.tabs.get(tab.id)).active
      )
        throw Error('恢复列表时任务、校验或前台异常')
      await stop()

      const before = await watch(2)
      await network('down')
      const broken = (await until((s) => s.job.phase === 'BACKOFF', '未进入断线退避')).job
      await network('up')
      await chrome.tabs.reload(tab.id)
      const after = (await until((s) => s.job.phase === 'MONITORING' && s.job.checks >= 2, '重载后未恢复'))
        .job
      if (broken.errors !== 1 || after.errors || after.id !== before.id)
        throw Error('退避后任务或错误计数异常')
      await stop()

      const last = await watch(4)
      await chrome.tabs.update(list.id, { active: true })
      const discarded = await chrome.tabs.discard(tab.id)
      if (!discarded?.discarded) throw Error('测试标签未被回收')
      const replaced = discarded.id !== tab.id
      tab.id = discarded.id
      await until((s) => s.job.phase === 'PAUSED' && s.job.tab === tab.id, '标签回收时未暂停')
      click('focus')
      await until(async () => {
        const t = await chrome.tabs.get(tab.id)
        return t.active && !t.discarded && t.status === 'complete' && !start.disabled
      }, '无法定位并唤醒受控标签')
      start.click()
      const resumed = (
        await until((s) => s.job.phase === 'MONITORING' && s.job.checks >= 2, '标签激活后无法继续')
      ).job
      if (resumed.id !== last.id || resumed.errors || resumed.attempted) throw Error('恢复后任务异常')
      await stop()
      // 保留一次真实加载超时的遮罩，等待文档自然过期；由模拟任务的继续操作恢复。
      const oldKey = (await state()).bind.page.documentKey
      await network('stall')
      await chrome.tabs.reload(tab.id)
      const stale = (
        await until(
          (s) => s.bind?.tab === tab.id && s.bind.page.documentKey !== oldKey && s.bind.page.hosts?.length,
          '未进入延迟加载页面'
        )
      ).bind.page
      document.querySelector('[data-mode=simulate]').click()
      set('models', model)
      await until(() => !start.disabled, '模拟检查不可用')
      start.click()
      const interrupted = (
        await until(
          (s) => s.job?.phase === 'PAUSED' && s.job.mode === 'simulate' && !start.disabled,
          '未捕获模拟读表超时'
        )
      ).job
      if (interrupted.checks || interrupted.attempted || !interrupted.reason.includes('超时'))
        throw Error(interrupted.reason)
      await pause(Math.max(0, stale.documentAt + 26000 - Date.now()))
      start.click()
      const single = await until(
        (s) => s.job?.id === interrupted.id && s.job.phase === 'READY' && s.bind?.tab === tab.id,
        '单轮未能更换过期文档'
      )
      if (
        single.bind.page.documentKey === stale.documentKey ||
        single.job.checks !== 1 ||
        single.job.attempted ||
        single.job.picked ||
        single.job.errors
      )
        throw Error('单轮恢复结果异常')
      const test = await send('test')
      const notifications = Object.keys(await chrome.notifications.getAll()).length
      if (
        !test.ok ||
        !notifications ||
        !(await chrome.offscreen.hasDocument()) ||
        (await state()).logs.some((x) => x.message.includes('未能送达'))
      )
        throw Error('通知或音频回执异常')
      await pause(38000)
      if ((await chrome.offscreen.hasDocument()) || (await chrome.alarms.getAll()).length)
        throw Error('停止后仍有音频文档或任务闹钟')
      out.textContent = JSON.stringify({
        idle,
        restarted,
        wakeMs: woke.last - first.last,
        listReplacements,
        network: broken.phase,
        replaced,
        resumed: resumed.checks,
        single: [interrupted.phase, single.job.phase, single.job.checks],
        notifications,
        cleanup: true
      })
      return
    }

    set('models', model)
    click('permission')
    await until(() => !start.disabled, '启动按钮不可用')
    start.click()
    while (Date.now() < end) {
      await pause(120)
      const j = (await chrome.storage.local.get('state')).state?.job
      if (!j) continue
      if (!['READY', 'PAUSED', 'BACKOFF', 'STOPPED', 'LOGIN_REQUIRED', 'VERIFYING'].includes(j.phase))
        continue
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
        hiddenRows,
        freezes,
        listReplacements
      }
      if (orderPlan && j.phase === 'READY') {
        if (j.picked?.cents !== 310 || j.source.diskGB !== 20 || !j.plan.copy)
          throw Error('监控命中未核实新报价或源数据盘')
        // 只在回环测试副本中发送本地夹具的授权消息，不模拟真实用户勾选。
        let bound
        do {
          await pause(100)
          bound = await state()
          if (Date.now() > end) throw Error('命中后未同步最新选机页')
        } while (
          bound.bind?.tab !== tab.id ||
          bound.bind.at < j.last ||
          !bound.bind.page.hosts.some((h) => h.selected && h.id === j.picked.id)
        )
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
            authorization: {
              scope: scopeKey,
              issued: Date.now(),
              platformAllowed: true,
              acceptPlatformRate: true
            }
          }
        }
        const launched = await send('start', request)
        if (!launched.ok) throw Error(launched.message)
        const lock = (await state()).job
        if (lock.phase !== 'VERIFYING' || lock.picked?.cents !== 310 || !lock.plan.copy)
          throw Error(lock.phase + ' ' + lock.reason)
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
        await until((s) => s.bind?.tab === list.id && s.job.phase === 'RECORDED', '核对后未返回列表')
        document.querySelector('[data-mode=simulate]').click()
        set('source', sourceId)
        set('models', 'TEST GPU')
        set('interval', '60')
        if (!document.getElementById('copy').checked) throw Error('默认未选择复制数据盘')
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
let disconnected = false,
  stall = false,
  listLoads = 0
const events = []
const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1')
  res.setHeader('Cache-Control', 'no-store')
  if (recovery && u.pathname.startsWith('/network/')) {
    disconnected = u.pathname === '/network/down'
    stall = u.pathname === '/network/stall'
    return res.end()
  }
  if (disconnected && u.pathname === '/cloneInstance') return req.socket.destroy()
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
    if (!events.some((e) => e.key === 'selected')) listLoads++
    let rows = refresh && listLoads === 2 ? listMarkup.replace('测试来源', '刷新后') : listMarkup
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
        '<div class="content">优化稀疏文件拷贝：<div class="el-switch" role="switch" aria-checked="false"><input type="checkbox"></div></div>' +
        '<div class="el-dialog__footer">今天剩余克隆次数：1次<button type="button">取消</button><button type="button">继续</button></div></div>' +
        '<script>(' +
        sourceMenu +
        ')(' +
        JSON.stringify(source.id) +
        ')</script>'
    )
  }
  if (u.pathname === '/cloneInstance') {
    const rows = markup
      .replace('value="TEST Plus" checked', 'value="TEST Plus"')
      .replaceAll('TEST Plus', orderPlan.models[0])
      .replace('2 / 4', '0 / 4')
    if (order && events.some((e) => e.key === 'continue') && u.searchParams.get('copy_data_disk') === '1')
      return res.end(
        shell +
          rows.replace('2 / 4', '0 / 4') +
          '<script>document.querySelector(".operation button").onclick=()=>new Image().src="/log?key=unexpected"</script>'
      )
    round++
    const delayTable = stall
    stall = false
    if (rounds >= 100 && round % 100 === 0)
      console.log('本机加载选机页', round, '次，实例列表', listLoads, '次')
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
        ',' +
        rowCount +
        ',' +
        JSON.stringify(delayTable) +
        ',' +
        JSON.stringify(tail) +
        ')</script>' +
        (refresh && round === 2
          ? `<script>
          const table=document.querySelector('.machine-table'), parent=table.parentElement
          table.remove()
          addEventListener('load',()=>setTimeout(()=>{
            table.querySelector('.machineId').textContent='R2机'
            parent.append(table)
          },220))
        </script>`
          : '') +
        (round > 1 && round % 2 === 0 ? '<img src="/slow">' : '')
    )
  }
  res.statusCode = 404
  res.end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const site = 'http://127.0.0.1:' + server.address().port
const timeout = recovery ? 210000 : refresh ? 30000 : rounds * 4200 + (order ? 45000 : 14000)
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
        'let pricesRead=0;\n' +
        code
          .replace(
            /disconnect\s*=\s*observeInventory\(/,
            'queueMicrotask(()=>document.dispatchEvent(new Event("bench-armed"))); disconnect = observeInventory('
          )
          .replace(/function price\([^)]*\)\s*\{/, '$& pricesRead++;')
          .replace(
            /(?:let|const) page\s*=\s*await execute\(request,\s*controller.signal\);/,
            '$& if(["reloadCheck","select"].includes(request.op))chrome.runtime.sendMessage({profile:pricesRead});'
          )
      assert.ok(
        code.includes('bench-armed') && code.includes('pricesRead++') && code.includes('profile:pricesRead')
      )
    } else if (recovery) {
      code = 'chrome.storage.session.set({boot:crypto.randomUUID()});\n' + code
    } else {
      code = code.replace(/async function notify\([^)]*\)\s*\{/, '$& return [];')
      assert.match(code, /function notify\([^)]*\)\s*\{ return \[\]/)
    }
    write(name, code)
  }
  write(
    'panel.html',
    read('panel.html').replace(
      '<script src="panel.js"></script>',
      '<pre id="bench"></pre><img src="' +
        site +
        '/hold"><script src="test.js"></script><script src="panel.js"></script>'
    )
  )
  write(
    'test.js',
    '(' +
      panel +
      ')(' +
      [
        site,
        source.id,
        orderPlan.models[0],
        timeout,
        order ? orderPlan : null,
        scopeKey,
        target,
        recovery,
        refresh
      ]
        .map((v) => JSON.stringify(v))
        .join(',') +
      ')'
  )
  const child = spawn(
    edge,
    [
      '--headless',
      '--edge-skip-compat-layer-relaunch', // 避免 Edge 二次启动后丢失 --dump-dom 输出。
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
  if (refresh) {
    assert.equal(round, 2)
    assert.equal(listLoads, 2)
    assert.deepEqual(r, { clone: 'R2机', list: '刷新后' })
    assert.equal(events.length, 0)
    console.log(JSON.stringify({ version: man.version, round, listLoads, ...r }))
  } else if (recovery) {
    assert.equal(events.filter((e) => e.key === 'stalled').length, 1)
    assert.deepEqual(r.single, ['PAUSED', 'READY', 1])
    assert.ok(r.cleanup && !events.some((e) => ['create', 'continue', 'unexpected'].includes(e.key)))
    console.log(JSON.stringify({ version: man.version, ...r }))
  } else {
    const intervals = r.times.slice(1, -1).map((t, i) => t - r.times[i])
    const delta = (a, b) =>
      Number(events.find((e) => e.key === b)?.time) - Number(events.find((e) => e.key === a)?.time)
    console.log(
      JSON.stringify({
        version: man.version,
        rowCount,
        round,
        listLoads,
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
    // 空轮只在读取新表时解析价格。首次监听与到期检查均先查库存。
    assert.ok(
      r.counts.slice(1, -1).every((count) => count <= rowCount),
      '无库存页面重复解析报价'
    )
    assert.equal(r.times.length, rounds + 1)
    assert.equal(events.filter((e) => e.key === 'selected').length, 1)
    assert.ok(delta('available', 'selected') >= 0)
    assert.ok(!events.some((e) => e.key === 'unexpected'))
    assert.equal(events.filter((e) => e.key === 'unpriced').length, tail && rowCount > 1 ? 1 : 0)
    if (order) assert.equal(r.hiddenRows, 0, '隐藏的主机页发生渲染')
    if (order) assert.equal(r.writes, rounds + r.listReplacements, '常规等卡与列表换号各只应保存一次')
    assert.deepEqual(
      events.filter((e) => e.key === 'create' || e.key === 'continue').map((e) => e.key),
      order ? ['create', 'continue'] : []
    )
    if (order) assert.deepEqual(r.order, ['VERIFYING', 'RECORDED', target, '创建中'])
    if (order) assert.deepEqual(r.navigation, ['READY', 'MONITORING', 'STOPPED'])
  }
} finally {
  server.close()
  server.closeAllConnections()
  if (root.startsWith(join(tmpdir(), 'watch-bench-')) && resolve(root, '..') === resolve(tmpdir()))
    rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 500 })
}

// 仅在临时 Edge 配置与回环网页中运行。发行扩展与安装目录不做任何修改。
import { runEdgeTrial } from './edge-lab.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { scope } from '../src/authorization.ts'
import { adaMarkup, listMarkup, markup, plan, source } from '../tests/fixture.ts'

const dist = resolve(process.argv[2] || 'dist')
const poll = process.env.WATCH_POLL === '1'
const trace = process.env.WATCH_TRACE
const recovery = process.argv[3] === '--recovery'
const refresh = process.argv[3] === '--refresh'
const replay = process.argv[4] === '--page'
const dormant = process.argv[4] === '--idle'
const timeline = dormant || process.argv[4] === '--lifecycle'
const native = process.argv[4] === '--inventory' ? Number(process.argv[6] || 1) : 0
if (process.argv[4] === '--inventory') assert.ok(native >= 0.1 && native <= 2)
const discardFrozen = process.argv[6] === '--discard-frozen'
const discardNow = process.argv[6] === '--discard-now'
assert.ok(!(discardNow || discardFrozen) || process.argv[4] === '--lifecycle')
const order = !recovery && process.argv[4] === '--order'
const tail = process.argv[6] === '--tail'
const race = process.argv[6] === '--race'
const stale = process.argv[6] === '--stale'
assert.ok(!race || !order)
const target = 'testtarget-87654321'
const rowCount = Number(process.argv[5] || 10)
assert.ok(Number.isInteger(rowCount) && rowCount > 0 && rowCount <= 2000)
const orderPlan = { ...plan, models: ['RTX 4090'] }
const scopeKey = scope(createHash('sha256').update('fixture').digest('hex'), source.id, orderPlan, false)
const rounds = recovery || refresh ? 0 : Number(process.argv[3] || 7)
assert.ok(recovery || refresh || (Number.isInteger(rounds) && rounds >= 3 && rounds <= 1000))
const shell =
  '<!doctype html><meta charset="utf-8"><style>body,td{white-space:pre-line}label,span{display:inline-block}</style><body>'

// 第一种型号默认选中。每次切换后异步返回主机，加载途中的库存不算最终结果。
function website(round, last, prompt, rowCount, stall, tail, race, replay, native) {
  const table = document.querySelector('.machine-table')
  const row = table.querySelector('tbody tr')
  const controls = document.querySelectorAll('.filter-item input[type=checkbox]')
  let action = 0
  function mark(key) {
    // 网络交付可能乱序。交易动作只按同一网页处理器现场记录的序号判定。
    const stamp =
      key === 'create' || key === 'continue' ? '&step=' + ++action + '&at=' + performance.now() : ''
    const img = new Image()
    img.src = '/log?round=' + round + '&key=' + key + '&time=' + Date.now() + stamp
  }
  row.querySelector('input').checked = false
  row.querySelector('label').setAttribute('aria-checked', 'false')
  row.querySelector('input').onchange = () => {
    row.querySelector('label').setAttribute('aria-checked', 'true')
    mark('selected')
    if (race) {
      // 在选中时同步掉卡，不依赖选中后的额外等待。
      race = false
      row.cells[3].textContent = '0 / 4'
      row.querySelector('input').checked = false
      row.querySelector('label').setAttribute('aria-checked', 'false')
      mark('lost')
      setTimeout(() => {
        row.cells[3].textContent = '2 / 4'
        mark('returned')
      }, 380)
    }
    // 账单可以晚于配置就绪。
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
  let unpriced
  if (tail && round === last && rowCount > 1) {
    // 首行待报价、尾行已报价，必须选首行。
    unpriced = row.nextElementSibling
    row.querySelector('.price span').textContent = '待报价'
    unpriced.querySelector('input').onchange = () => mark('unexpected')
    row.parentElement.append(unpriced)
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
  if (replay) {
    // 单独测网页、加载和绘制的量级。重放相同两次筛选与空轮变动，完全不加载业务脚本。
    const loaded = new Promise((resolve) => window.addEventListener('load', resolve, { once: true }))
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    void (async () => {
      await delay(0)
      controls[1].click()
      await delay(170)
      controls[0].click()
      await delay(230)
      await loaded
      mark('read')
      for (const ms of [60, 120, 180]) setTimeout(() => (row.cells[3].textContent = '0 / 4'), ms)
      await delay(1000)
      if (round < last) location.reload()
      else new Image().src = '/done'
    })()
    return
  }
  if (native) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'el-button refresh-inventory'
    button.textContent = '刷新库存'
    button.setAttribute('aria-busy', 'false')
    const group = [...document.querySelectorAll('.filter-item')].find(
      (e) => e.querySelector('.filter-label').innerText === 'GPU数量:'
    )
    group.append(button)
    let number = 0
    button.onclick = () => {
      if (button.disabled || table.querySelector('.el-loading-mask')) return mark('unexpected')
      mark('refresh')
      number++
      button.disabled = true
      button.setAttribute('aria-busy', 'true')
      const mask = document.createElement('div')
      mask.className = 'el-loading-mask'
      mask.style.cssText = 'width:40px;height:18px'
      table.append(mask)
      // 加载期间在旧行制造假阳性，只有最后一次完成时才真的有卡。
      row.cells[3].textContent = '2 / 4'
      setTimeout(() => {
        row.cells[3].textContent = number === last - 1 ? '2 / 4' : '0 / 4'
        mask.remove()
        mark('painted')
        if (number === last - 1) mark('available')
      }, 400)
      setTimeout(() => {
        button.disabled = false
        button.setAttribute('aria-busy', 'false')
        mark('enabled')
      }, 1000)
    }
    return
  }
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
          if (unpriced) unpriced.cells[3].textContent = '2 / 4'
          row.cells[3].textContent = '2 / 4'
        }, 320)
    },
    { once: true }
  )
  const create = document.querySelector('.operation button')
  create.onclick = () => {
    if (!prompt || round !== last || document.querySelector('.ins-value').textContent !== 'RTX 4090 * 2卡' || !row.querySelector('input').checked)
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
function sourceMenu(sourceId, stale, timeline) {
  const mark = (key) => {
    if (timeline) new Image().src = '/log?key=' + key + '&time=' + Date.now()
  }
  const details = document.querySelector('button[ariadescribedby]')
  const popup = document.getElementById(details.getAttribute('ariadescribedby'))
  const disk = popup.querySelector('.harDisk div:last-child span:not(.label)')
  disk.textContent = '免费:0GB  付费:0GB'
  let reads = 0
  details.onmouseenter = () => {
    mark('diskHover')
    reads++
    if (reads > 1 && stale) {
      new Image().src = '/log?key=expiredDisk'
      return
    }
    popup.hidden = false
    if (disk.textContent.startsWith('免费:0GB')) {
      setTimeout(() => {
        disk.textContent = '免费:20GB SSD\u00a0\u00a0付费:0GB'
        mark('diskPainted')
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
async function panel(
  site,
  sourceId,
  model,
  timeout,
  orderPlan,
  scopeKey,
  target,
  recovery,
  refresh,
  poll,
  timeline,
  dormant,
  discardBefore,
  native,
  simulate
) {
  if (document.readyState !== 'complete')
    await new Promise((resolve) => window.addEventListener('load', resolve, { once: true }))
  const out = document.getElementById('bench')
  let writes = 0,
    bytes = 0,
    hiddenRows = 0,
    previous = 0,
    reservations = 0
  const origin = Date.now()
  const lifecycle = []
  const note = (event, tab) => {
    if (timeline)
      lifecycle.push([
        Date.now() - origin,
        event,
        tab?.status,
        !!tab?.active,
        !!tab?.frozen,
        !!tab?.discarded,
        !!tab?.pendingUrl
      ])
  }
  let terminal
  const completed = new Promise((resolve) => (terminal = resolve))
  const times = [],
    counts = []
  const send = (op, data = {}) => chrome.runtime.sendMessage({ channel: 'watch-panel', op, ...data })
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  chrome.runtime.onMessage.addListener((m) => {
    if (Number.isInteger(m.profile)) counts.push(m.profile)
  })
  const discardOnce = (id) => {
    discardBefore = 0
    chrome.tabs.discard(id).then(
      (result) => note('forced', result),
      () => note('discardError')
    )
  }
  const observer = new MutationObserver((changes) => {
    hiddenRows += changes.length
  })
  observer.observe(document.getElementById('rows'), { childList: true })
  chrome.storage.onChanged.addListener((changes, area) => {
    if (dormant && area === 'session' && changes.boot && times.length) note('boot')
    const s = changes.state?.newValue,
      j = s?.job
    if (area !== 'local' || !j) return
    if (j.reopenedList && !changes.state.oldValue?.job?.reopenedList) reservations++
    if (['READY', 'PAUSED', 'BACKOFF', 'STOPPED', 'LOGIN_REQUIRED', 'VERIFYING'].includes(j.phase))
      terminal(j)
    if (j.last && previous !== j.last) {
      times.push(j.last)
      previous = j.last
    }
    if (j.phase === 'MONITORING' && times.length >= 1) {
      if (discardBefore === -1 && j.checks === 1) discardOnce(j.listTab)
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
        note('replace')
      }
    })
    chrome.tabs.onUpdated.addListener((id, change, info) => {
      if (id !== list.id) {
        if (timeline && info.url === site + '/console/instance/list' && change.status)
          note('replacementList', info)
        return
      }
      if (change.frozen) freezes++
      if ('status' in change || 'frozen' in change || 'discarded' in change) note('source', info)
      // 仅回环实验。在前景选机页继续工作的同时，等列表自然冻结才主动卸载一次。
      if (
        change.frozen &&
        times.length &&
        times.length < discardBefore &&
        !info.active &&
        !info.discarded &&
        !info.pendingUrl
      ) {
        discardOnce(id)
      }
    })
    const tab = await chrome.tabs.create({
      url: site + '/cloneInstance?id=' + sourceId + '&copy_data_disk=1&expand_size=0&ft_sparse=',
      active: true
    })
    const end = Date.now() + timeout
    const start = document.getElementById('start')
    const click = (id) => document.getElementById(id).click()
    const state = async () => {
      const value = (await chrome.storage.local.get('state')).state
      if (value?.bind?.page.kind === 'clone') readBench(value)
      return value
    }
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
    await until((s) => s?.bind?.tab === tab.id && (s.bind.page.scanned ?? s.bind.page.hosts?.length), '自动绑定异常')
    if (refresh) {
      const button = document.getElementById('scan')
      let waitMs = 0,
        totalMs = 0
      const read = async (id, ready) => {
        const old = (await until((s) => s?.bind?.tab === id && !button.disabled, '未绑定待刷页面')).bind.page
        const began = performance.now()
        button.click()
        button.click()
        if (id === list.id) {
          // 模拟服务器迟迟没有提交新文档。旧表仍在屏幕上，此时只能等待。
          const waiting = await until((s) => {
            if (s?.bind && s.bind.page.documentKey !== old.documentKey)
              throw Error('未反馈慢导航就完成了绑定')
            return (
              !s?.bind &&
              !button.disabled &&
              document.getElementById('identity').textContent.includes('无需重复刷新')
            )
          }, '慢刷新后没有自动接续提示')
          waitMs = Math.round(performance.now() - began)
          if (!start.disabled || waiting.job || document.getElementById('source').value)
            throw Error('加载中仍能使用旧来源')
          button.click()
          await until((s) => !s?.bind && !button.disabled, '重复点击未复用当前导航')
          // 确认队列已释放后再交付新文档，避免依赖测试机定时器精度。
          const deliver = new Image()
          deliver.src = site + '/resume-list'
        }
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
        if (id === tab.id && (result.logs.filter(l => l.message === '已读取 ' + result.bind.page.hosts.length + ' 行主机').length !== 1 ||
          result.logs.some(l => l.message === '已读取 0 行主机')))
          throw Error('未按实际到达的主机明细记录一次读取结果')
        if (id === list.id) {
          totalMs = Math.round(performance.now() - began)
          if (result.logs.filter((l) => l.message === '已读取 1 个实例').length !== 1)
            throw Error('刷新结果日志缺失或重复')
        }
        return result.bind.page
      }
      const clone = await read(tab.id, (p) => p.hosts?.[0]?.id === 'R2机')
      await chrome.tabs.update(list.id, { active: true })
      const instance = await read(list.id, (p) => p.sources?.[0]?.name === '刷新后')
      const other = await chrome.tabs.create({ url: site + '/console/file-store', active: true })
      const notice = document.getElementById('notice')
      await until((s) => !s?.bind && !button.disabled, '切到文件存储仍有绑定')
      button.click()
      await until(
        () => !button.disabled && !notice.hidden && notice.textContent.includes('请切换'),
        '未提示页面类型'
      )
      await chrome.tabs.update(list.id, { active: true })
      await until((s) => s?.bind?.tab === list.id && !button.disabled && notice.hidden, '切回列表未自动恢复')
      await chrome.tabs.remove(other.id)
      out.textContent = JSON.stringify({
        clone: clone.hosts[0].id,
        list: instance.sources[0].name,
        waitMs,
        totalMs
      })
      return
    }
    if (simulate) click('untilStock')
    else document.querySelector('[data-mode=watch]').click()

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
      await until((s) => s.job.listTab === -1 && s.job.phase === 'MONITORING', '提醒错误依赖列表')
      click('pause')
      await until((s) => s.job.phase === 'PAUSED' && !start.disabled, '列表卸载后无法暂停')
      start.click()
      const awake = (
        await until((s) => s.job.phase === 'MONITORING' && s.job.checks === 3, '无法继续读表')
      ).job
      const reopened = !(await chrome.tabs.get(unloaded.id)).discarded
      if (awake.id !== first.id || awake.errors || awake.listTab !== -1 || reopened ||
          !(await chrome.tabs.get(tab.id)).active || reservations) throw Error('监控无故唤醒来源')
      list.id = unloaded.id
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
          (s) => s.bind?.tab === tab.id && s.bind.page.documentKey !== oldKey && (s.bind.page.scanned ?? s.bind.page.hosts?.length),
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
      await until((s) => !start.disabled && s?.job?.id === interrupted.id && start.textContent === '继续任务',
        '过期单轮未显示可用的继续操作')
      start.click()
      if (!start.disabled) throw Error('单轮继续未收到按钮事件')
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
        reopened,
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

    if (native) set('interval', String(native))
    set('models', model)
    if (dormant) {
      set('interval', '47')
      set('minutes', '150')
    }
    click('permission')
    await until(() => !start.disabled, '启动按钮不可用')
    start.click()
    while (Date.now() < end) {
      // 长测只观察实际状态变化。可单独开启旧夹具的读盘轮询来量化探针开销。
      if (poll) await pause(120)
      const j = poll
        ? (await state())?.job
        : await Promise.race([completed, pause(Math.max(0, end - Date.now()))])
      if (!j) continue
      if (!['READY', 'PAUSED', 'BACKOFF', 'STOPPED', 'LOGIN_REQUIRED', 'VERIFYING'].includes(j.phase))
        continue
      const observedAt = Date.now()
      if (timeline) {
        const source = await chrome.tabs.get(simulate ? list.id : j.listTab)
        note('result', source)
        note('clone', await chrome.tabs.get(tab.id))
        if (j.reopenedList) {
          const original = await chrome.tabs.get(list.id)
          note('original', original)
          if (
            !original.discarded ||
            original.active ||
            source.active ||
            source.id === original.id ||
            source.windowId !== original.windowId ||
            source.status !== 'complete' ||
            source.discarded
          )
            throw Error('恢复后未保留原标签，或新清单不在原窗口后台')
        }
      }
      const result = {
        ...(timeline && {
          lifecycle,
          origin,
          observedAt,
          interval: j.plan.interval,
          reused: j.listTab === list.id,
          reopened: !!j.reopenedList,
          reservations
        }),
        phase: j.phase,
        reason: j.reason,
        errors: j.errors,
        checks: j.checks,
        match: j.picked?.id ?? (j.mode === 'watch' && j.phase === 'READY' ? j.hosts[0]?.id : undefined),
        mode: j.mode,
        stockOnly: j.mode === 'watch' && j.listTab === -1,
        observedAt,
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
        if (j.picked?.id !== 'Z2机' || j.picked.gpu !== 'RTX 4090' || j.plan.count !== 2 || !j.plan.copy || 'cents' in j.picked)
          throw Error('模拟命中的主机、型号、卡数或复制选项不符')
        // 只在回环测试副本中发送本地夹具的授权消息，不模拟真实用户勾选。
        let bound
        do {
          await pause(100)
          bound = await state()
          if (Date.now() > end) throw Error('命中后未同步最新选机页')
        } while (
          bound.bind?.tab !== tab.id ||
          bound.bind.at < j.last ||
          !(bound.bind.page.scanned || bound.bind.page.hosts.some((h) => h.selected && h.id === j.picked.id))
        )
        if (!document.getElementById('stop').hidden || document.getElementById('settings').hidden)
          throw Error('模拟命中后应允许直接配置下一轮')
        // 任务页只需要行数。展开主机后才应读取包含选中行的明细。
        if (document.getElementById('permission').checked) throw Error('模拟结束后意外保留持续授权')
        document.querySelector('[data-view=hosts]').click()
        bound = await until((s) => s?.bind?.tab === tab.id &&
          s.bind.page.hosts?.some((h) => h.selected && h.id === j.picked.id) && !document.getElementById('scan').disabled, '主机详情未按需加载')
        document.querySelector('[data-view=task]').click()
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
        if (lock.phase !== 'VERIFYING' || lock.picked?.id !== j.picked.id || lock.plan.count !== 2 || !lock.plan.copy || 'cents' in lock.picked)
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
        click('oneRound')
        set('source', sourceId)
        set('models', 'TEST GPU')
        set('interval', '60')
        if (!document.getElementById('copy').checked) throw Error('默认未选择复制数据盘')
        await until(() => !start.disabled, '无法从实例列表模拟')
        start.click()
        const after = await until(
          (s) => s.job.phase === 'READY' && s.bind?.page.kind === 'list' && !start.disabled,
          '后台模拟结束后未保持原列表'
        )
        if (
          after.job.picked ||
          after.job.mode !== 'simulate' ||
          after.job.attempted ||
          !after.job.plan.copy ||
          after.job.sourceId !== sourceId ||
          after.bind.tab !== list.id || !(await chrome.tabs.get(list.id)).active ||
          (await chrome.tabs.get(after.job.tab)).active ||
          !document.getElementById('stop').hidden
        )
          throw Error('无库存模拟未自然结束或错误激活了选机页')
        // 只有使用者主动切到后台任务页，侧栏才应改绑这张选机表。
        await chrome.tabs.update(after.job.tab, { active: true })
        await until((s) => s.bind?.tab === after.job.tab && s.bind.page.kind === 'clone' &&
          s.bind.page.copy && !start.disabled, '手动切到任务页后未恢复克隆配置')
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
    img.src = site + '/done?out=' + encodeURIComponent(out.textContent)
  }
}

let round = 0
let disconnected = false,
  stall = false,
  listLoads = 0,
  totalListLoads = 0
function verifyClicks(arrivals, expectedRound) {
  const clicks = arrivals.toSorted((a, b) => a.step - b.step)
  assert.deepEqual(
    clicks.map(({ key, step, round }) => [key, step, round]),
    expectedRound
      ? [
          ['create', 1, expectedRound],
          ['continue', 2, expectedRound]
        ]
      : []
  )
  if (expectedRound) assert.ok(clicks.every((x) => Number.isFinite(x.at)) && clicks[0].at <= clicks[1].at)
}
const events = []
let resumeList
function serve(u, res, req) {
  if (refresh && u.pathname === '/resume-list') {
    resumeList?.()
    return res.end()
  }
  if (recovery && u.pathname.startsWith('/network/')) {
    disconnected = u.pathname === '/network/down'
    stall = u.pathname === '/network/stall'
    return res.end()
  }
  if (disconnected && u.pathname === '/cloneInstance') return req.socket.destroy()
  if (u.pathname === '/log') {
    events.push(Object.fromEntries(u.searchParams))
    return res.end()
  }
  if (u.pathname === '/slow') return void setTimeout(() => res.end(), refresh ? 3050 : 1850)
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  if (u.pathname === '/console/instance/list') {
    totalListLoads++
    if (!events.some((e) => e.key === 'selected')) listLoads++
    if (refresh && listLoads === 2) {
      resumeList = () => res.end(shell + listMarkup.replace('测试来源', '刷新后'))
      return
    }
    let rows = listMarkup
    if (order && events.some((e) => e.key === 'continue')) {
      const row = listMarkup.match(/<tbody>([\s\S]+)<\/tbody>/)[1]
      // 列表中的新实例不能复用来源行的详情与菜单标识。
      const added = row
        .replace('el-popper-17', 'el-popper-18')
        .replace('dropdown-menu-1', 'dropdown-menu-2')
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
        [JSON.stringify(source.id), stale, timeline].join(',') +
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
        ',' +
        JSON.stringify(race) +
        ',' +
        JSON.stringify(replay) +
        ',' + JSON.stringify(native) +
        ')</script>' +
        (refresh && round === 2
          ? `<script>
          // 慢导航先交给侧栏，等新文档发布空表后再异步挂载真实行。
          const table=document.querySelector('.machine-table'), parent=table.parentElement
          table.remove()
          addEventListener('load',()=>setTimeout(()=>{
            table.querySelector('.machineId').textContent='R2机'
            parent.append(table)
          },3050))
        </script>`
          : '') +
        (round > 1 && round % 2 === 0 ? '<img src="/slow">' : '')
    )
  }
  res.statusCode = 404
  res.end()
}
const timeout = recovery
  ? 210000
  : refresh
    ? 45000
    : rounds * (dormant ? 53000 : 4200) + (order || race ? 45000 : 14000)
const { output: raw, version } = await runEdgeTrial(dist, {
  serve,
  timeout: timeout + 15000,
  flags: trace
    ? [
        '--trace-startup=' +
          (process.env.WATCH_TIMELINE === '1'
            ? 'devtools.timeline,v8,blink.user_timing'
            : 'toplevel,devtools.timeline,v8,blink.user_timing,disabled-by-default-v8.cpu_profiler'),
        '--trace-startup-format=json',
        '--trace-startup-duration=' + (process.env.WATCH_TRACE_SECONDS || 14),
        '--trace-startup-file=' + resolve(trace)
      ]
    : [],
  prepare({ site, read, write, manifest }) {
    if (replay) delete manifest.content_scripts
    for (const name of ['content.js', 'worker.js']) {
      let code = read(name)
        .replaceAll('https://www.autodl.com', site)
        .replaceAll('www.autodl.com', '本地站点')
      assert.ok(code.includes(site) && !code.includes('autodl.com'))
      if (name === 'content.js') {
        const parsesPrices = code.includes('function price(')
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
          code.includes('bench-armed') && (!parsesPrices || code.includes('pricesRead++')) && code.includes('profile:pricesRead')
        )
      } else if (recovery) {
        code = 'chrome.storage.session.set({boot:crypto.randomUUID()});\n' + code
      } else {
        code = code.replace(/async function notify\([^)]*\)\s*\{/, '$& return [];')
        assert.match(code, /function notify\([^)]*\)\s*\{ return \[\]/)
        if (dormant) code = 'chrome.storage.session.set({boot:crypto.randomUUID()});\n' + code
      }
      write(name, code)
    }
    // 按面板实际使用的协议读取多行绑定，不在夹具复制字段顺序。
    const decoded = read('panel.js').replace(
      /function acceptState\(value\)\s*\{/,
      'globalThis.readBench=savedState;$&'
    )
    assert.ok(decoded.includes('globalThis.readBench='))
    write('panel.js', decoded)
    write(
      'panel.html',
      read('panel.html').replace(
        '<script src="panel.js"></script>',
        '<pre id="bench"></pre><script src="test.js"></script><script src="panel.js"></script>'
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
          refresh,
          poll,
          timeline,
          dormant,
          discardFrozen ? rounds : discardNow ? -1 : 0,
          native,
          !!(order || race || native || timeline || stale || tail)
        ]
          .map((v) => JSON.stringify(v))
          .join(',') +
        ')'
    )
    if (replay) {
      write('worker.js', '')
      const open = async (site, id) => {
        if (document.readyState !== 'complete')
          await new Promise((resolve) => window.addEventListener('load', resolve, { once: true }))
        await chrome.tabs.create({ url: site + '/console/instance/list', active: false })
        await chrome.tabs.create({
          url: site + '/cloneInstance?id=' + id + '&copy_data_disk=1&expand_size=0&ft_sparse=',
          active: true
        })
      }
      write('panel.html', read('panel.html').replace('<script src="panel.js"></script>', ''))
      write('test.js', '(' + open + ')(' + JSON.stringify(site) + ',' + JSON.stringify(source.id) + ')')
    }
  }
})
if (replay) {
  const times = events.filter((e) => e.key === 'read').map((e) => Number(e.time))
  assert.equal(round, rounds)
  for (const key of ['add', 'remove', 'read'])
    assert.equal(events.filter((e) => e.key === key).length, rounds)
  console.log(
    JSON.stringify({
      version: 'page',
      rowCount,
      round,
      times,
      intervals: times.slice(1).map((t, i) => t - times[i])
    })
  )
} else {
  assert.ok(raw?.startsWith('{'), raw || '未取得测试结果')
  const r = JSON.parse(raw)
  if (refresh) {
    assert.equal(round, 2)
    assert.equal(listLoads, 2)
    assert.equal(r.clone, 'R2机')
    assert.equal(r.list, '刷新后')
    assert.ok(r.waitMs >= 1900 && r.waitMs < r.totalMs)
    assert.equal(events.length, 0)
    console.log(JSON.stringify({ version, round, listLoads, ...r }))
  } else if (native) {
    const times = (key) => events.filter((e) => e.key === key).map((e) => Number(e.time)).sort((a,b) => a-b)
    const requests = times('refresh'), painted = times('painted'), picked = times('selected')
    assert.equal(r.phase, 'READY', r.reason)
    assert.equal(round, 1, '不能叠加整页刷新')
    assert.equal(requests.length, rounds - 1)
    assert.equal(painted.length, requests.length)
    assert.equal(r.checks, rounds)
    assert.equal(r.match, 'Z2机')
    assert.equal(picked.length, 1)
    assert.ok(!r.attempted && !events.some((e) => ['create','continue','unexpected'].includes(e.key)))
    assert.ok(requests.every((v,i) => !i || v >= times('enabled')[i-1]))
    const selectMs = picked[0] - painted.at(-1)
    assert.ok(selectMs >= 0 && selectMs < 600, '选机不可等待按钮恢复')
    console.log(JSON.stringify({version, interval: native, rowCount, round, checks:r.checks, requests, painted,
      enabled:times('enabled'), selectMs, gaps: requests.slice(1).map((v,i) => v-requests[i]),
      matched:r.match, writes:r.writes, bytes:r.bytes, times:r.times, counts:r.counts, mode:r.mode, errors:r.errors, attempted:r.attempted}))
  } else if (recovery) {
    assert.equal(events.filter((e) => e.key === 'stalled').length, 1)
    assert.deepEqual(r.single, ['PAUSED', 'READY', 1])
    assert.ok(r.cleanup && !events.some((e) => ['create', 'continue', 'unexpected'].includes(e.key)))
    console.log(JSON.stringify({ version, ...r }))
  } else {
    const intervals = r.times.slice(1, -1).map((t, i) => t - r.times[i])
    const delta = (a, b) =>
      Number(events.find((e) => e.key === b)?.time) - Number(events.find((e) => e.key === a)?.time)
    if (timeline) {
      const zero = Number(events.find((e) => e.key === 'available')?.time)
      const after = (key) => events.filter((e) => e.key === key && Number(e.time) >= zero)
      const last = (key) => Number(after(key).at(-1)?.time) - zero
      r.totalListLoads = totalListLoads
      r.finalHovers = after('diskHover').length
      r.finalHoverMs = last('diskHover')
      r.finalDiskMs = last('diskPainted')
      r.resultMs = r.observedAt - zero
      if (r.phase === 'READY') {
        if (r.mode === 'simulate') {
          assert.equal(r.finalHovers, 0)
          assert.equal(totalListLoads, 1)
        } else assert.ok(r.resultMs >= r.finalHoverMs && r.finalHoverMs >= 0 && r.finalHovers === 1)
        assert.ok(r.resultMs >= delta('available', 'selected'))
        if (r.reopened) assert.ok(r.finalDiskMs >= r.finalHoverMs && r.resultMs >= r.finalDiskMs)
      }
    }
    const clicks = events
      .filter((e) => e.key === 'create' || e.key === 'continue')
      .map((e) => ({
        key: e.key,
        step: Number(e.step),
        round: Number(e.round),
        time: Number(e.time),
        at: Number(e.at)
      }))
    console.log(
      JSON.stringify({
        version,
        clicks,
        poll,
        rowCount,
        round,
        listLoads,
        intervals,
        selectMs: r.stockOnly ? null : delta('available', 'selected'),
        ...(race && {competition:events.filter(e => ['available','lost','returned','selected'].includes(e.key))
          .map(e => [e.key, Number(e.time)]).sort((a,b) => a[1]-b[1])}),
        resultMs: r.observedAt - Number(events.find((e) => e.key === 'available')?.time),
        filterMs: events
          .filter((e) => e.key === 'remove')
          .map((e) => e.time - events.find((a) => a.key === 'add' && a.round === e.round).time),
        ...r
      })
    )
    if (timeline) {
      assert.equal(r.interval, dormant ? 47 : 1)
      assert.ok(r.lifecycle.findLast((entry) => entry[1] === 'clone')?.[3])
      if (r.mode !== 'simulate') assert.equal(r.reused, !r.reopened)
      assert.equal(r.reservations, Number(r.reopened))
      if (r.reopened) assert.deepEqual([listLoads, totalListLoads, r.finalHovers], [2, 2, 1])
      if (discardNow) assert.ok((r.reopened || (r.mode==='simulate' && totalListLoads===1)) &&
        r.lifecycle.some((x) => x[1] === 'forced' && x[5]))
      assert.equal(r.writes, rounds + (r.mode==='simulate' ? 0 : r.listReplacements))
      assert.equal(r.hiddenRows, 0)
      if (dormant)
        assert.ok(
          r.lifecycle.some(([, op]) => op === 'boot'),
          '未观察到后台重启'
        )
    }
    if (stale) {
      assert.equal(totalListLoads, 1)
      assert.ok(!events.some((e) => e.key === 'expiredDisk'))
    }
    if (timeline && r.phase === 'PAUSED') {
      // 不把末轮安全暂停算作通过。单独返回失败码，供采样器保留基线的完整时间线。
      assert.match(r.reason, /休眠/)
      assert.equal(round, rounds)
      assert.equal(r.checks, rounds + 1)
      assert.equal(r.times.length, rounds + 1)
      assert.equal(r.errors, 0)
      assert.equal(r.attempted, false)
      assert.ok(r.freezes && r.listReplacements && !r.match)
      assert.ok(
        r.lifecycle.some(([, op, status, , frozen]) => op === 'result' && status === 'complete' && frozen)
      )
      assert.equal(events.filter((e) => e.key === 'available').length, 1)
      assert.ok(!events.some((e) => ['selected', 'create', 'continue', 'unexpected'].includes(e.key)))
      console.error('FAIL: source still flagged frozen, monitoring paused without a hit')
      process.exitCode = 2
    } else if (race) {
      assert.equal(events.filter((e) => e.key === 'lost').length, 1)
      assert.ok(!events.some((e) => ['unexpected','create','continue'].includes(e.key)))
      assert.equal(r.attempted, false)
      assert.equal(round, rounds)
      const attempts = events.filter((e) => e.key === 'selected')
      assert.equal(attempts.length, 2)
      assert.equal(r.phase, 'READY')
      assert.equal(r.errors, 0)
      assert.equal(r.match, 'Z2机')
      assert.equal(r.checks, rounds + 2)
      assert.ok(Number(attempts[1].time) >= Number(events.find((e) => e.key === 'returned').time))
    } else {
      assert.equal(r.phase, 'READY')
      assert.equal(r.errors, 0)
      assert.equal(r.checks, rounds + 1)
      assert.equal(round, rounds)
      assert.equal(r.match, 'Z2机')
      assert.equal(r.attempted, false)
      assert.equal(r.counts.length, rounds - Number(r.stockOnly))
      assert.ok(r.counts.every(count => count === 0), '库存与试选不应读取金额')
      assert.equal(r.times.length, rounds + 1)
      assert.equal(events.filter((e) => e.key === 'selected').length, r.stockOnly ? 0 : 1)
      if (r.stockOnly) {
        assert.equal(totalListLoads,1)
        assert.ok(r.observedAt >= Number(events.find(e=>e.key==='available').time))
      } else assert.ok(delta('available', 'selected') >= 0)
      assert.ok(!events.some((e) => e.key === 'unexpected'))
      assert.equal(events.filter((e) => e.key === 'unpriced').length, tail && rowCount > 1 ? 1 : 0)
      if (order) assert.equal(r.hiddenRows, 0, '隐藏的主机页发生渲染')
      if (order) assert.equal(r.writes, rounds + r.listReplacements, '常规等卡与列表换号各只应保存一次')
      verifyClicks(clicks, order ? rounds : undefined)
      if (order) assert.deepEqual(r.order, ['VERIFYING', 'RECORDED', target, '创建中'])
      if (order) assert.deepEqual(r.navigation, ['READY', 'MONITORING', 'STOPPED'])
    }
  }
}

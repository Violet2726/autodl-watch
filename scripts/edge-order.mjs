// 回环页分别核对两个非付费入口和两次付费点击后的缺货保护。绝不打开真实实例。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { betaOne, runEdgeTrial } from './edge-lab.mjs'
import { scope } from '../src/authorization.ts'
import { adaMarkup, listMarkup, paidCard, source } from '../tests/fixture.ts'

const dir = process.argv[2] || 'dist'
const alerts = process.argv[3] === '--alerts'
const delayed = process.argv[3] === '--source'
const restore = process.argv[3] === '--restore'
const guards = process.argv[3] === '--guards'
const prior = betaOne(dir)
assert.ok(alerts || delayed || restore || guards || !process.argv[3])
const card = paidCard()
const plan = { ...card.plan, interval: 1 }
const currentScope = scope(createHash('sha256').update('fixture').digest('hex'), source.id, plan, true)
const auth = prior ? currentScope.replace('允许后台创建，','') : currentScope
const shell = '<!doctype html><meta charset="utf-8"><style>td,body{white-space:pre-line}label,span{display:inline-block}</style><body>'

function sourcePage(id, menu) {
  const cells = document.querySelector('tbody tr').cells
  cells[1].innerHTML = '<div class="cell"><div><div class="status"><span>已关机</span></div>' +
    '<div class="gpuTips"><span>GPU充足</span></div></div></div>'
  // 打开来源绝不需要实际开机。误点时由动作断言拦截。
  const power = document.createElement('button')
  power.type = 'button'
  power.textContent = '开机'
  power.onclick = () => { new Image().src = '/event?key=power&t=' + Date.now() }
  cells[3].prepend(power)
  // 普通提示可与详情同编号，只有后者具备磁盘结构。
  const tip = document.createElement('div')
  tip.className = 'light el-popper is-light'
  tip.id = 'el-popper-17'
  tip.setAttribute('role', 'tooltip')
  tip.hidden = true
  document.body.prepend(tip)
  const b = document.querySelector('button[ariadescribedby]')
  const box = document.querySelector('.el-popover#' + b.getAttribute('ariadescribedby'))
  b.onmouseenter = () => {
    new Image().src = '/event?key=diskHover&t=' + Date.now()
    box.hidden = false
  }
  b.onmouseleave = () => { box.hidden = true }
  if (!menu) return
  const more = document.querySelector('button[aria-controls]')
  more.setAttribute('aria-haspopup', 'list')
  more.outerHTML = '<div class="el-dropdown">' + more.outerHTML + '</div>'
  document.body.insertAdjacentHTML('beforeend',
    '<ul hidden class="el-dropdown-menu" id="dropdown-menu-1"><li aria-disabled="false"><span>克隆实例</span></li></ul>' +
    '<div hidden class="copy-dialog" role="dialog"><div class="el-dialog__title">克隆实例</div>克隆后源实例不受影响' +
    '<label><input type="checkbox" disabled checked>系统盘</label><label><input type="checkbox">数据盘</label>' +
    '优化稀疏文件拷贝<div class="el-switch" role="switch" aria-checked="false"><input type="checkbox"></div>' +
    '<div class="el-dialog__footer">今天剩余克隆次数：1次<button type="button">取消</button><button type="button">继续</button></div></div>')
  const list = document.querySelector('.el-dropdown-menu')
  const dialog = document.querySelector('.copy-dialog')
  document.querySelector('.el-dropdown').onmouseenter = () => queueMicrotask(() => { list.hidden = false })
  list.querySelector('li').onclick = () => queueMicrotask(() => { list.hidden = true; dialog.hidden = false })
  dialog.querySelector('button:last-child').onclick = () => {
    if (dialog.querySelector('label input:not(:disabled)').checked)
      location.assign('/cloneInstance?id=' + id + '&copy_data_disk=1&expand_size=0&ft_sparse=')
  }
}

// 单独测后台清单的分批渲染。只使用两个版本都能核实的普通表格和账单。
function delayedSource(html) {
  const mark = (key) => { new Image().src = '/event?key=' + key + '&t=' + Date.now() }
  const render = () => {
    document.body.insertAdjacentHTML('beforeend', html)
    const button = document.querySelector('button[ariadescribedby]')
    const box = document.querySelector('.el-popover')
    button.onmouseenter = () => {
      box.hidden = false
      if (!document.getElementById('new-list')) return
      const amount = box.querySelector('.harDisk > div:last-child span:not(.label)')
      amount.textContent = '免费:0GB  付费:0GB'
      mark('hover')
      setTimeout(() => {
        amount.textContent = '免费:20GB  付费:0GB'
        mark('disk')
      }, 130)
    }
    button.onmouseleave = () => { box.hidden = true }
    if (document.getElementById('new-list')) mark('render')
  }
  if (document.getElementById('new-list')) setTimeout(render, 160)
  else render()
}
function clonePage(prompt, stage) {
  const sum = document.querySelector('.pay-wrap .sum')
  const [hour, day] = sum.children
  day.insertAdjacentHTML('beforeend','<span class="iconfont icon-wenhao"></span>')
  if (stage !== 'source') hour.insertAdjacentHTML('beforeend','<span class="price-tooltip">费用明细</span>')
  sum.prepend(day)
  const mark = (key) => {
    const hidden = document.visibilityState === 'hidden'
    const required = ['background','switch','minimized'].includes(stage) || (stage === 'dialog' && key === 'continue')
    new Image().src = '/event?key=' + (required && !hidden ? 'visible-' : '') + key + '&t=' + Date.now()
  }
  const row = document.querySelector('tbody tr')
  const radio = row.querySelector('input')
  const label = radio.closest('label')
  const price = row.querySelector('.price span')
  radio.checked = false
  label.setAttribute('aria-checked','false')
  const refresh = document.createElement('button')
  refresh.textContent = '刷新库存'
  refresh.className = 'refresh-inventory'
  refresh.type = 'button'
  refresh.setAttribute('aria-busy','false')
  document.querySelectorAll('.filter-item')[1].append(refresh)
  refresh.onclick = () => {
    mark('refresh')
    const mask = document.createElement('div')
    mask.className = 'el-loading-mask'
    mask.style.cssText = 'width:30px;height:30px'
    document.querySelector('.machine-table').append(mask)
    refresh.disabled = true
    refresh.setAttribute('aria-busy', 'true')
    setTimeout(() => {
      price.textContent = '待报价'
      row.cells[3].textContent = '2 / 4'
      mask.remove()
      mark('available')
      // 官网可能自行预选。即使有已选行，也不该由提醒任务点选或核价。
      if (stage === 'clone') {
        // 监控只依赖库存列，移除非必要表头和单元格。
        for (const tr of [document.querySelector('thead tr'), row])
          while (tr.cells.length > 4) tr.deleteCell(-1)
        radio.checked = true
        label.setAttribute('aria-checked','true')
      }
    }, 100)
    setTimeout(() => {
      refresh.setAttribute('aria-busy','false')
      refresh.disabled = false
    }, 1100)
  }
  const gpu = document.querySelector('.desc-right .ins-value')
  const config = gpu.textContent
  if (stage === 'before') hour.querySelector('.price-tooltip').onmouseenter = () => mark('detail')
  radio.onchange = () => {
    mark('selected')
    label.setAttribute('aria-checked','true')
    if (stage === 'continue' || stage === 'quantity') {
      // 先留旧的单卡摘要。双卡确认分支只有在摘要更新后才能继续。
      gpu.textContent = 'RTX 4090 * 1卡'
      if (stage === 'continue') setTimeout(() => { gpu.textContent = config; mark('synced') }, 190)
    }
    if (stage === 'extra') document.querySelector('.disk-size input').value = '1'
    if (stage === 'four') {
      price.textContent = '￥2.98'
      hour.querySelector('.num').textContent = '11.93'
    } else if (stage === 'before') {
      price.textContent = '￥3.33'
      hour.querySelector('.num').textContent = '6.65'
    } else if (stage === 'continue') {
      price.textContent = '待报价'
      sum.remove()
    } else {
      price.textContent = '￥3.20'
    }
  }
  function shortage() {
    mark('shortage')
    document.body.insertAdjacentHTML('beforeend',
      '<div role="alert" class="el-message el-message--error">当前主机空闲 GPU 不足，请重新选择主机。</div>')
  }
  // 仅回环页面。让库存恰好在后台已回读锁、内容脚本尚未进行最终检查时消失。
  if (stage === 'before') document.addEventListener('lose-stock', () => {
    mark('lost')
    row.cells[3].textContent = '0 / 4'
    radio.checked = false
    label.setAttribute('aria-checked','false')
    setTimeout(() => {
      row.cells[3].textContent = '2 / 4'
      mark('returned')
    }, 180)
  }, {once:true})
  const create = document.querySelector('.operation button')
  create.onclick = () => {
    mark('create')
    create.disabled = true
    create.classList.add('is-loading')
    if (stage === 'create') return shortage()
    if (stage === 'unknown') prompt = prompt.replace('CUDA11.3','CUDA11.3，另收服务费')
    const show = () => {
      document.body.insertAdjacentHTML('beforeend', prompt)
      document.querySelector('.el-button--primary').onclick = () => {
        mark('continue')
        document.querySelector('.el-overlay').remove()
        setTimeout(shortage, 100)
      }
    }
    if (stage === 'dialog') {
      // 只有真实切到别的标签才出现确认框。
      document.addEventListener('visibilitychange', () => { if (document.hidden) show() }, {once:true})
      document.title = '测试页等待确认'
    } else show()
  }
}

async function panel(site, id, plan, scope, entry, mode) {
  const state = async () => (await chrome.storage.local.get('state')).state
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const wait = async (fn) => {
    const until = Date.now() + 16000
    do {
      const s = await state()
      if (fn(s)) return s
      await pause(50)
    } while (Date.now() < until)
    throw Error((await state())?.job?.reason ?? '页面未关联')
  }
  const out = (data) => { new Image().src = site + '/done?out=' + encodeURIComponent(JSON.stringify(data)) }
  try {
    const fromList = entry === 'list' || entry === 'background'
    const list = await chrome.tabs.create({ url: site + '/console/instance/list', active: fromList })
    const tab = fromList ? list : await chrome.tabs.create({
      url: site + '/cloneInstance?id=' + id + '&copy_data_disk=1&expand_size=0&ft_sparse=', active: true
    })
    const s = await wait((s) => s?.bind?.tab === tab.id && (s.bind.page.scanned ?? (s.bind.page.hosts ?? s.bind.page.sources)?.length))
    const activated = []
    chrome.tabs.onActivated.addListener(e => activated.push(e.tabId))
    async function noFocus(job) {
      if (activated.some(t => t !== list.id) || !(await chrome.tabs.get(list.id)).active ||
          (await chrome.tabs.get(job.tab)).active) throw Error('后台选机抢占了标签焦点')
    }
    if (mode) {
      // 走面板控件和实际通知 API。测试页、权限确认及音频文档只存在于临时 Edge。
      const field = (name) => document.getElementById(name)
      const change = (name, value) => {
        field(name).value = value
        for (const event of ['input', 'change']) field(name).dispatchEvent(new Event(event, { bubbles:true }))
      }
      const start = field('start')
      document.querySelector('[data-mode=' + mode + ']').click()
      change('models', plan.models.join(', '))
      change('count', String(plan.count))
      const notifications = async () => Object.keys(await chrome.notifications.getAll()).length
      if (mode === 'watch') {
        if (!start.disabled || field('permission').checked) throw Error('未确认许可却允许监控')
        field('permission').click()
      }
      await wait(() => !start.disabled && field('source').value === id && field('copy').checked)
      if (entry === 'source' || mode === 'watch') {
        let captured = false
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area !== 'local' || captured || changes.state?.newValue?.job?.phase !== 'READY') return
          captured = true
          new Image().src = site + '/event?key=result&t=' + Date.now()
        })
      }
      start.click()
      if (mode === 'watch') {
        await wait((s) => s?.job?.phase === 'MONITORING' && s.job.checks === 1 && s.job.next)
        if (await notifications() || await chrome.offscreen.hasDocument()) throw Error('无库存就提醒')
      }
      const {job} = await wait((s) => s?.job?.phase === 'READY' && s.bind?.page.kind === (fromList ? 'list' : 'clone'))
      if (fromList) await noFocus(job)
      // 跨过下一轮刷新时机，确认停止、没有重复通知或付费痕迹。
      await pause(entry === 'source' ? 200 : 1500)
      const last = await state()
      if (entry === 'source') {
        const remaining = (await chrome.tabs.query({})).filter((t) => t.url === site + '/console/instance/list')
        if (remaining.length !== 1 || remaining[0].id !== list.id || remaining[0].active ||
            last.job.listTab !== list.id || (await chrome.tabs.get(tab.id)).active !== true)
          throw Error('核对结束后未保留原列表、脚本新开了多余标签或转移了焦点')
      }
      if (last.job.id !== job.id || last.job.phase !== 'READY' || last.job.next ||
          last.job.authorization || last.job.attempted || last.job.checks !== job.checks ||
          !field('stop').hidden || last.logs.some((l) => /提醒失败|未能送达|通知超时/.test(l.message)))
        throw Error('命中后未停止、派发异常或发生付费尝试')
      if (mode==='watch' && (job.source || job.listTab!==-1 || job.picked || job.hosts.length!==1 ||
          job.hosts[0].selected !== (entry === 'clone') || 'cents' in job.hosts[0] || !field('tracking').hidden ||
          !field('brief').textContent.includes('扩展未点选'))) throw Error('库存提醒不得选机、核价或建立订单记录')
      out({mode:job.mode, checks:job.checks, phase:job.phase, ...(job.picked && {count:job.plan.count, gpu:job.picked.gpu}),
        selected:!!job.picked?.selected, notices:await notifications(), audio:await chrome.offscreen.hasDocument()})
      return
    }
    const input = { tab: tab.id, documentKey: s.bind.page.documentKey, sourceId: id, mode: 'once',
      plan, permission: true,
      authorization: { issued: Date.now(), scope, platformAllowed: true, acceptPlatformRate: true } }
    const request = (op, revision, job) =>
      chrome.runtime.sendMessage({ channel: 'watch-panel', op, revision, job, input })
    const single = entry === 'resume'
    if (single || entry === 'backoff') {
      delete input.authorization
      input.mode = 'simulate'
      input.permission = !single
    }
    if (entry === 'unauthorized') {
      input.authorization.acceptPlatformRate = false
      const r = await request('start', s.revision)
      return out({denied:!r.ok && !(await state()).job})
    }
    if (entry === 'dialog') {
      const switchAtPrompt = (id, change) => {
        if (id !== tab.id || change.title !== '测试页等待确认') return
        chrome.tabs.onUpdated.removeListener(switchAtPrompt)
        void chrome.tabs.update(list.id, {active:true})
      }
      chrome.tabs.onUpdated.addListener(switchAtPrompt)
    }
    if (!(await request('start', s.revision)).ok) throw Error('启动失败')
    const windowTest = entry === 'minimized' || entry === 'unfocused'
    async function verifyWindow() {
      const win = await chrome.windows.get(tab.windowId)
      if (win.focused || (win.state === 'minimized') !== (entry === 'minimized') ||
          !(await chrome.tabs.get(tab.id)).active) throw Error('任务窗口状态与测试条件不符')
    }
    if (entry === 'switch') await chrome.tabs.update(list.id, {active:true})
    if (windowTest) {
      if (entry === 'minimized') await chrome.windows.update(tab.windowId, {state:'minimized'})
      else {
        await chrome.windows.create({url:site+'/blank', focused:true})
        await chrome.windows.update(tab.windowId, {focused:false})
      }
      await verifyWindow()
    }
    if (input.mode === 'simulate') {
      const stale = await wait(s => s.job.phase === (single ? 'PAUSED' : 'BACKOFF'))
      if (stale.job.checks || stale.job.attempted) throw Error('预期首次加载失败')
      const begin = single ? Date.now() : stale.job.next
      if (single && !(await request('resume', stale.revision, stale.job.id)).ok) throw Error('继续失败')
      const {job} = await wait(s => s.job.phase === 'READY')
      if (job.authorization || job.attempted || !job.picked || job.checks !== 1) throw Error('恢复后状态异常')
      return out({ phase:job.phase, start:begin })
    }
    if (['pending','quantity','extra'].includes(entry)) {
      const {job} = await wait(s => ['PAUSED','VERIFYING'].includes(s.job.phase))
      return out({phase:job.phase, locked:!!job.attempted})
    }
    const done = await wait((s) => s?.job?.phase === 'VERIFYING' && s.job.lastError)
    const { job, revision } = done
    if (fromList || entry === 'switch' || entry === 'dialog') await noFocus(job)
    if (windowTest) await verifyWindow()
    if ('cents' in job.picked || 'discount' in job.picked || job.picked.gpu!=='RTX 4090' || job.plan.count!==2)
      throw Error('提交快照或实际卡数异常')
    for (const op of ['start','resume','forget']) {
      if ((await request(op, revision, job.id)).ok) throw Error('未阻止 ' + op)
    }
    await pause(250)
    const last = (await state()).job
    out({ phase:last.phase, locked:!!last.attempted && last.attempted === job.attempted && job.id === last.id,
      stock:/库存|空闲 GPU/.test(last.reason), clicksProtected:!last.next, checks:last.checks })
  } catch (e) { out({ error: String(e) }) }
}

const inBackground = ['background','switch','dialog','unfocused','minimized']
const cases = guards ? ['quantity','extra','unknown','receipt','unauthorized',...inBackground].map(k=>[k])
  : restore ? [['backoff'], ['resume'], ['pending']] : delayed ? [['source', 'simulate']] : alerts
  ? [['list','simulate'],['clone','simulate'],['list','watch'],['clone','watch'],['four','simulate']]
  : [['before'],['create'],['continue']]
for (const [stage, mode] of cases) {
  const testPlan = stage === 'four' ? {...plan,count:4} : plan
  const html = stage === 'four'
    ? card.html.replace('>2</label>', '>4</label>').replace('2 / 4', '4 / 4').replace(' * 2卡', ' * 4卡')
    : card.html
  const trace = {}
  let lists = 0, clones = 0
  const result = await runEdgeTrial(dir, {
    timeout: 36000,
    prepare({site, read, write}) {
      for (const name of ['content.js','worker.js']) {
        let code = read(name).replaceAll('https://www.autodl.com', site)
          .replaceAll('www.autodl.com','本地站点')
        if (restore && name === 'content.js') {
          // 仅回环副本。首轮同步筛选时注入一次加载失败，令原文档年龄超过 25 秒。
          code = code.replace('async function execute(cmd,signal){',
            '$&if(cmd.op==="configure" && document.getElementById("interrupt")){document.documentElement.dataset.stale="1";throw new Fault("加载","模拟加载超时")}')
            .replace('documentAt=()=>Math.floor(window.performance.timeOrigin)',
              '$&-(document.documentElement.dataset.stale?30000:0)')
          assert.ok(code.includes('dataset.stale?30000'))
          code = 'chrome.runtime.onMessage.addListener(m=>{if(m.op==="confirmOnce")new Image().src="/event?key=sent&t="+Date.now()});\n'+code
        }
        if (stage === 'receipt' && name === 'worker.js')
          code = 'const send=chrome.tabs.sendMessage;chrome.tabs.sendMessage=async(...a)=>{const r=await send(...a);if(a[1].op==="confirmOnce")throw Error("lost");return r};\n'+code
        if (stage === 'pending' && name === 'worker.js') {
          // 锁写入后、尚未发送创建时，模拟原标签正在跳转。
          code = 'const getTab=chrome.tabs.get;chrome.tabs.get=async id=>{const t=await getTab(id);return (await chrome.storage.local.get("state")).state.job?.phase==="CONFIRMING"?{...t,pendingUrl:t.url}:t};\n'+code
        }
        if (stage === 'before' && name === 'content.js')
          code = 'chrome.runtime.onMessage.addListener(m=>{if(m.op==="confirmOnce")document.dispatchEvent(new Event("lose-stock"))});\n' + code
        if (!mode) code = code.replace(/async function notify\([^)]*\)\s*\{/, '$& return [];')
        if (delayed && name === 'content.js') {
          // 只将首份合成清单的导航时间提前，避免每个样本为过期空等 25 秒。
          code = code.replace('documentAt=()=>Math.floor(window.performance.timeOrigin)',
            '$&-(location.pathname.includes("instance/list")&&!document.getElementById("new-list")?30000:0)')
          assert.ok(code.includes('#new-list') || code.includes('getElementById("new-list")'))
        }
        assert.ok(code.includes(site) && !code.includes('autodl.com'))
        write(name, code)
      }
      write('panel.js',read('panel.js')+'\n;('+panel+')('+
        [site,source.id,testPlan,mode ? null : auth,stage,mode ?? null].map((v) => JSON.stringify(v)).join(',')+');')
    },
    serve(url, res) {
      res.setHeader('Content-Type','text/html; charset=utf-8')
      if (url.pathname === '/event') {
        const key = url.searchParams.get('key')
        ;(trace[key] ??= []).push(Number(url.searchParams.get('t')))
      } else if (url.pathname === '/console/instance/list') {
        if (delayed) {
          if (++lists === 2) trace.reload = [Date.now()]
          return res.end(shell + (lists === 2 ? '<div id="new-list"></div>' : '') +
            '<script>(' + delayedSource + ')(' + JSON.stringify(listMarkup) + ')</script>')
        }
        return res.end(shell+listMarkup+'<script>('+sourcePage+')('+JSON.stringify(source.id)+','+(['list','background'].includes(stage))+')</script>')
      } else if (url.pathname === '/cloneInstance') {
        clones++
        const interrupted = restore && stage !== 'pending' && clones === 1
        const full = mode === 'simulate' || (restore && !interrupted)
        return res.end(shell+(interrupted ? '<i id="interrupt"></i>' : '')+
          (full ? html : html.replace('2 / 4','0 / 4'))+'<script>('+clonePage+')('+
          JSON.stringify(adaMarkup)+','+JSON.stringify(stage)+')</script>')
      }
      res.end()
    }
  })
  const data = JSON.parse(result.output)
  assert.equal(trace.power, undefined)
  assert.equal(trace.detail, undefined)
  assert.equal(trace.diskHover, undefined)
  if (guards && !inBackground.includes(stage)) {
    assert.ok(!data.error, data.error)
    const clicked = stage === 'unknown' || stage === 'receipt'
    if (stage === 'unauthorized') assert.deepEqual(data,{denied:true})
    else if (!clicked) assert.deepEqual(data,{phase:'PAUSED',locked:false})
    else assert.ok(data.phase==='VERIFYING' && data.locked && data.clicksProtected)
    assert.equal(trace.create?.length??0,Number(clicked))
    assert.equal(trace.continue?.length??0,Number(stage==='receipt'))
    console.log(JSON.stringify({version:result.version,stage,...data,trace}))
    continue
  }
  if (restore) {
    assert.ok(!data.error, data.error)
    assert.equal(trace.sent, undefined)
    assert.equal(trace.create, undefined)
    assert.equal(trace.continue, undefined)
    assert.equal(trace.selected.length, 1)
    if (stage === 'pending') {
      assert.deepEqual(data, {phase:'PAUSED', locked:false})
    } else {
      assert.equal(data.phase, 'READY')
      assert.equal(clones, 1)
      assert.equal(trace.refresh?.length ?? 0, 1)
      assert.ok(trace.selected[0] >= data.start)
    }
    console.log(JSON.stringify({version:result.version,stage,clones,...data,trace}))
    continue
  }
  if (mode) {
    const hit = mode === 'watch'
    assert.deepEqual(data, {mode, checks:hit ? 2 : 1, phase:'READY', ...(hit ? {} : {count:testPlan.count,gpu:'RTX 4090'}),
      selected:!hit, notices:Number(hit), audio:hit})
    if (delayed) {
      assert.equal(lists, 1)
      assert.deepEqual(Object.keys(trace).sort(), ['result','selected'])
      assert.ok(trace.result[0] >= trace.selected[0])
    } else assert.deepEqual(Object.keys(trace).sort(), hit ? ['available','refresh','result'] : ['selected'])
    if (hit) assert.ok(trace.result[0] >= trace.available[0])
    for (const entries of Object.values(trace)) assert.equal(entries.length, 1)
    console.log(JSON.stringify({version:result.version, entry:stage, ...data, trace}))
    continue
  }
  assert.ok(!data.error, data.error)
  assert.ok(!Object.keys(trace).some(k => k.startsWith('visible-')), JSON.stringify(trace))
  const before = stage === 'before'
  assert.deepEqual(data, {phase:'VERIFYING',locked:true,stock:true,clicksProtected:true,checks:before ? 3 : 2})
  if (before) {
    assert.equal(trace.lost.length, 1)
    assert.equal(trace.returned.length, 1)
    assert.ok(trace.selected[0] <= trace.lost[0] && trace.returned[0] <= trace.selected[1] && trace.selected[1] <= trace.create[0])
  }
  for (const key of ['refresh','available','selected','create','shortage'])
    assert.equal(trace[key]?.length, before && key === 'selected' ? 2 : 1, key)
  assert.equal(trace.continue?.length ?? 0, stage === 'create' ? 0 : 1)
  if (stage === 'continue') {
    assert.ok(trace.synced[0] > trace.selected[0] && trace.create[0] >= trace.synced[0])
  }
  console.log(JSON.stringify({ version:result.version, stage, ...data, trace }))
}

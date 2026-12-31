import { test } from 'node:test'
import assert from 'node:assert/strict'
import { install, listMarkup, plan, source } from './fixture'
import { execute } from '../src/content/actions'
import { account, sourceDisk, documentAt, inventoryAt } from '../src/content/dom'

function mockMenu(quota: number, sparse = false) {
  const html = listMarkup.replace(
    '<button type="button" aria-controls="dropdown-menu-1">更多</button>',
    '<div class="el-dropdown"><button type="button" aria-haspopup="list" aria-controls="dropdown-menu-1">更多</button></div>'
  )
  const w = install(html, '/console/instance/list')
  const events: string[] = []
  document.querySelector('.el-dropdown')!.addEventListener('mouseenter', () => {
    events.push('hover')
    const ul = document.createElement('ul')
    ul.className = 'el-dropdown-menu'
    ul.id = 'dropdown-menu-1'
    ul.innerHTML = '<li aria-disabled="false"><span>克隆实例</span><span>新</span></li><li>释放实例</li>'
    document.body.append(ul)
    ul.lastElementChild!.addEventListener('click', () => events.push('forbidden'))
    ul.firstElementChild!.addEventListener('click', () => {
      events.push('open')
      const dialog = document.createElement('div')
      dialog.className = 'copy-dialog'
      dialog.setAttribute('role', 'dialog')
      dialog.innerHTML =
        '<div class="el-dialog__title">克隆实例</div><div role="alert">克隆后源实例不受影响，不会释放也不会清理数据</div>' +
        '<label><input type="checkbox" disabled checked>系统盘</label><label><input type="checkbox">数据盘</label>' +
        '<div class="content">优化稀疏文件拷贝：<div class="el-switch" role="switch" aria-checked="false"><input type="checkbox"></div></div>' +
        '<div class="el-dialog__footer">今天剩余克隆次数：' +
        quota +
        '次<button type="button">取消</button><button type="button">继续</button></div>'
      if (sparse) {
        const toggle = dialog.querySelector('[role=switch]')!
        toggle.setAttribute('aria-checked', 'true')
        toggle.querySelector('input')!.checked = true
      }
      document.body.append(dialog)
      dialog
        .querySelector('button:last-child')!
        .addEventListener('click', () =>
          events.push(
            dialog.querySelector<HTMLInputElement>('label input:not(:disabled)')!.checked ? 'copy' : 'system'
          )
        )
    })
  })
  document.body.insertAdjacentHTML(
    'beforeend',
    '<ul class="el-dropdown-menu" id="dropdown-menu-2"><li aria-disabled="false"><span>克隆实例</span></li></ul>'
  )
  document.querySelector('#dropdown-menu-2 li')!.addEventListener('click', () => events.push('wrong'))
  return { events, w }
}
async function enter(copy: boolean) {
  return execute(
    {
      op: 'enter',
      account: await account(),
      sourceId: source.id,
      plan: { ...plan, copy },
      until: Date.now() + 30000
    },
    new AbortController().signal
  )
}
test('悬停只展开源 ID 关联菜单，延迟遮罩消失后勾选数据盘', async () => {
  const { w, events } = mockMenu(1)
  const mask = document.createElement('div')
  mask.className = 'el-loading-mask'
  mask.getBoundingClientRect = () => new w.DOMRect(0, 0, 40, 40)
  document.body.append(mask)
  setTimeout(() => mask.remove(), 680)
  await enter(true)
  assert.deepEqual(events, ['hover', 'open', 'copy'])
})
test('仅系统盘路径不改变默认磁盘设置', async () => {
  const { events } = mockMenu(2)
  await enter(false)
  assert.deepEqual(events, ['hover', 'open', 'system'])
})
test('没有剩余克隆次数时禁止继续', async () => {
  const { events } = mockMenu(0)
  await assert.rejects(enter(false), /次数/)
  assert.deepEqual(events, ['hover', 'open'])
})

test('稀疏优化是独立选项。已开启或状态冲突时不改变它，也不继续进入选机', async (t) => {
  for (const mismatch of [true, false]) {
    const { w, events } = mockMenu(1, true)
    t.after(() => w.close())
    if (mismatch)
      document.addEventListener('click', () =>
        document.querySelector('[role=switch]')?.setAttribute('aria-checked', 'false')
      )
    await assert.rejects(enter(true), /稀疏/)
    assert.equal(document.querySelector<HTMLInputElement>('[role=switch] input')!.checked, true)
    assert.deepEqual(events, ['hover', 'open'])
  }
})
test('悬停只读取所选来源关联的可见详情，按配置容量而非使用百分比判断', async (t) => {
  for (const invalid of [true, false]) {
    const w = install(listMarkup, '/console/instance/list')
    t.after(() => w.close())
    const button = document.querySelector<HTMLButtonElement>('button[ariadescribedby]')!
    const details = document.getElementById(button.getAttribute('ariadescribedby')!)!
    const duplicate = details.cloneNode(true) as HTMLElement
    duplicate.hidden = false
    duplicate.id = 'el-popper-94'
    document.body.prepend(duplicate)
    details.querySelector('.harDisk div:last-child span:nth-child(2)')!.textContent = invalid
      ? '数据盘 83.9%'
      : '免费:50GB  付费:12GB'
    let clicks = 0
    document.addEventListener('click', () => clicks++)
    button.onmouseenter = () => (details.hidden = false)
    button.onmouseleave = () => (details.hidden = true)
    const read = execute({ op: 'scan', diskFor: source.id }, new AbortController().signal)
    if (invalid) await assert.rejects(read, /源数据盘/)
    else {
      const p = await read
      assert.ok(p.kind === 'list' && p.sources[0].diskGB === 62)
    }
    assert.equal(clicks, 0)
    assert.equal(details.hidden, true)
  }
})

test('旧选机文档即使一直加载也能安全预检，验证或来源变化仍必须阻断', async (t) => {
  const w = install()
  t.after(() => w.close())
  const key = await account()
  Object.defineProperty(document, 'readyState', { value: 'loading', configurable: true })
  const mask = document.createElement('div')
  mask.className = 'el-loading-mask'
  mask.getBoundingClientRect = () => new w.DOMRect(0, 0, 100, 80)
  document.body.append(mask)
  const ctrl = new AbortController()
  const check = {
    op: 'reloadCheck' as const,
    account: key,
    sourceId: source.id,
    plan,
    until: Date.now() + 80000
  }
  await assert.rejects(execute(check, ctrl.signal), /未加载完成/)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 30000 })
  const next = await execute(check, ctrl.signal)
  assert.ok(next.kind === 'clone' && !next.hosts.length)
  await assert.rejects(execute({ ...check, sourceId: 'wrong' }, ctrl.signal), /变化/)
  document.body.insertAdjacentHTML('beforeend', '<div role="alert">需要验证</div>')
  await assert.rejects(execute(check, ctrl.signal), /验证/)
})

test('官网源数据盘的 SSD 标记与异步零占位均可核实，免费与付费容量相加', async (t) => {
  for (const [value, total, delayed] of [
    ['免费:50GB SSD\u00a0\u00a0付费:0GB', 50, false],
    ['免费:50GB \u00a0\u00a0付费:0GB', 50, true],
    ['免费:50GB SSD\u00a0\u00a0付费:12GB', 62, true]
  ] as const) {
    const w = install(listMarkup, '/console/instance/list')
    t.after(() => w.close())
    const button = document.querySelector<HTMLButtonElement>('button[ariadescribedby]')!
    const details = document.getElementById(button.getAttribute('ariadescribedby')!)!
    const field = details.querySelector('.harDisk div:last-child span:not(.label)')!
    let opens = 0
    button.onmouseenter = () => {
      opens++
      details.hidden = false
      field.textContent = delayed ? '免费:0GB  付费:0GB' : value
      if (delayed)
        setTimeout(() => {
          field.textContent = value
        }, 130)
    }
    button.onmouseleave = () => (details.hidden = true)
    const p = await execute({ op: 'scan', diskFor: source.id }, new AbortController().signal)
    assert.ok(p.kind === 'list' && p.sources[0].diskGB === total)
    assert.equal(opens, 1)
    assert.equal(details.hidden, true)
  }
})

test('占位和不完整的容量不能授权复制，拒绝多余字段、畸形数字和无关的浮层', (t) => {
  const w = install(listMarkup, '/console/instance/list')
  t.after(() => w.close())
  const button = document.querySelector<HTMLButtonElement>('button[ariadescribedby]')!
  const details = document.getElementById(button.getAttribute('ariadescribedby')!)!
  const field = details.querySelector('.harDisk div:last-child span:not(.label)')!
  assert.equal(sourceDisk(button), undefined)
  details.hidden = false
  for (const placeholder of ['', '免费:0GB  付费:0GB']) {
    field.textContent = placeholder
    assert.equal(sourceDisk(button), undefined)
  }
  for (const invalid of [
    '免费:50GB SSD',
    '免费:5 0GB SSD 付费:0GB',
    '免费:50GB SSD 付费:0GB 付费:1GB',
    '免费:50GB SSD 付费:0GB/日',
    '免费:50GB SSD 付费:-1GB',
    '免费:9007199254740991GB 付费:1GB',
    '数据盘可扩容：1313 GB'
  ]) {
    field.textContent = invalid
    assert.throws(() => sourceDisk(button), /源数据盘/)
  }
})

test('源盘占位不消失时超时退出，不能把零当真或点击其他控件', async (t) => {
  const w = install(listMarkup, '/console/instance/list')
  t.after(() => w.close())
  const button = document.querySelector<HTMLButtonElement>('button[ariadescribedby]')!
  const popup = document.getElementById(button.getAttribute('ariadescribedby')!)!
  popup.querySelector('.harDisk div:last-child span:not(.label)')!.textContent = '免费:0GB 付费:0GB'
  let clicks = 0
  button.onmouseenter = () => {
    popup.hidden = false
  }
  button.onmouseleave = () => {
    popup.hidden = true
  }
  document.addEventListener('click', () => clicks++)
  await assert.rejects(
    execute({ op: 'scan', diskFor: source.id }, new AbortController().signal),
    /未返回有效容量/
  )
  assert.equal(clicks, 0)
  assert.ok(popup.hidden)
})

test('启动时从已打开的列表读取当前来源及容量，筛选与限流仍然有效', async (t) => {
  const w = install(listMarkup, '/console/instance/list')
  t.after(() => w.close())
  const button = document.querySelector<HTMLButtonElement>('button[ariadescribedby]')!
  const popup = document.getElementById(button.getAttribute('ariadescribedby')!)!
  let hovers = 0
  button.onmouseenter = () => { hovers++; popup.hidden = false }
  button.onmouseleave = () => { popup.hidden = true }
  t.mock.timers.enable({ apis: ['Date'], now: Math.floor(w.performance.timeOrigin) + 25000 })
  const read = () => execute({ op: 'scan', diskFor: source.id }, new AbortController().signal)
  const page = await read()
  assert.ok(page.kind === 'list' && page.complete && page.sources[0].diskGB === 20)
  assert.equal(hovers,1)
  assert.equal(popup.hidden,true)
  document.querySelector('input')!.value = 'filter'
  const filtered = await read()
  assert.ok(filtered.kind === 'list' && !filtered.complete)
  document.body.insertAdjacentHTML('beforeend', '<div role="alert">访问频繁</div>')
  await assert.rejects(read(), /限制/)
})

test('源盘由双零变为正数后继续补齐付费容量，启动时不采用中间值', async (t) => {
  const w = install(listMarkup, '/console/instance/list')
  t.after(() => w.close())
  const button = document.querySelector<HTMLButtonElement>('button[ariadescribedby]')!
  const panel = document.getElementById(button.getAttribute('ariadescribedby')!)!
  const field = panel.querySelector('.harDisk div:last-child span:not(.label)')!
  let reads = 0
  button.onmouseenter = () => {
    reads++
    panel.hidden = false
    field.textContent = '免费:0GB 付费:0GB'
    queueMicrotask(() => {
      field.textContent = '免费:20GB SSD 付费:0GB'
      setTimeout(() => (field.textContent = '免费:20GB SSD 付费:10GB'), 5)
    })
  }
  button.onmouseleave = () => (panel.hidden = true)
  const page = await execute(
    { op: 'scan', diskFor: source.id },
    new AbortController().signal
  )
  assert.ok(page.kind === 'list' && page.sources[0].diskGB === 30)
  assert.equal(reads, 1)
  assert.equal(panel.hidden, true)
})

async function refreshFixture() {
  const w = install()
  if (document.readyState !== 'complete')
    await new Promise<void>((ok) => w.addEventListener('load', () => ok(), { once: true }))
  const group = document.querySelectorAll('.filter-item')[1]
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'el-button refresh-inventory'
  button.setAttribute('aria-busy', 'false')
  button.textContent = ' 刷新库存'
  group.append(button)
  const table = document.querySelector<HTMLElement>('.machine-table')!
  const stock = table.querySelectorAll('tbody td')[3]
  stock.textContent = '0 / 4'
  const mask = document.createElement('div')
  mask.className = 'el-loading-mask'
  mask.getBoundingClientRect = () => new w.DOMRect(0, 0, 100, 50)
  const ctrl = new AbortController()
  const cmd = { op: 'reloadCheck' as const, account: await account(), sourceId: source.id, plan,
    until: Date.now() + 60000, refresh: 'due' as const }
  const run = () => execute(cmd, ctrl.signal)
  const start = () => {
    button.disabled = true
    button.setAttribute('aria-busy', 'true')
    table.append(mask)
  }
  return { w, button, stock, mask, ctrl, cmd, run, start }
}

test('官网原地刷新以表内加载完成为准，冷却不挡选机，旧文档只更新库存时间', async (t) => {
  const { w, button, stock, mask, run, start } = await refreshFixture()
  t.after(() => w.close())
  const old = Date.now() - 30000
  Object.defineProperty(w.performance, 'timeOrigin', { value: old })
  let clicks = 0
  button.onclick = () => {
    clicks++
    start()
    stock.textContent = '4 / 4'
    setTimeout(() => {
      stock.textContent = '2 / 4'
      mask.remove()
    }, 30)
  }
  const began = Date.now()
  const page = await run()
  assert.ok(page.kind === 'clone' && page.refreshed)
  assert.equal(page.hosts[0].free, 2)
  assert.equal(page.hosts[0].at, inventoryAt())
  assert.ok(page.hosts[0].at >= began && page.hosts[0].at <= Date.now())
  assert.equal(documentAt(), old)
  assert.equal(button.getAttribute('aria-busy'), 'true')
  const next = await run()
  assert.ok(next.kind === 'clone' && !next.refreshed && next.hosts[0].at === page.hosts[0].at)
  assert.equal(clicks, 1)
  document.querySelector('.machine-table')!.replaceWith(document.createElement('div'))
  assert.equal(inventoryAt(), old)
})

test('只读指令、重复或伪装的刷新控件、筛选不符均不点击', async (t) => {
  for (const issue of ['read', 'disabled', 'duplicate', 'submit', 'form', 'model', 'owner', 'label']) {
    const { w, button, stock, cmd, run } = await refreshFixture()
    t.after(() => w.close())
    let clicks = 0
    button.onclick = () => { clicks++ }
    if (issue === 'read') {
      const p = await execute({ ...cmd, refresh: undefined }, new AbortController().signal)
      assert.ok(p.kind === 'clone' && !p.refreshed)
    } else if (issue === 'disabled') {
      button.disabled = true
      button.setAttribute('aria-busy','true')
      setTimeout(() => (stock.textContent = '2 / 4'), 20)
      const page = await run()
      assert.ok(page.kind === 'clone' && page.hosts[0].free === 2 && !page.refreshed)
    } else {
      if (issue === 'duplicate') button.after(button.cloneNode(true))
      if (issue === 'submit') button.type = 'submit'
      if (issue === 'form') {
        const form = document.createElement('form')
        button.before(form)
        form.append(button)
      }
      if (issue === 'owner') document.querySelector('.filter-item')!.append(button)
      if (issue === 'model') document.querySelector<HTMLInputElement>('.filter-item input[type=checkbox]')!.checked = false
      if (issue === 'label') button.textContent = '创建并开机'
      await assert.rejects(run(), Error, issue)
    }
    assert.equal(clicks, 0)
    assert.equal(inventoryAt(), documentAt())
  }
})

test('刷新失败、控件单独变化、加载未结束、身份或筛选变化不能采用旧库存', async (t) => {
  for (const issue of ['account','plan','warning','button','abort','table']) {
    const { w, button, stock, mask, ctrl, run, start } = await refreshFixture()
    t.after(() => w.close())
    let clicks = 0
    button.onclick = () => {
      clicks++
      if (issue === 'button') button.setAttribute('aria-busy', 'true')
      else start()
      stock.textContent = '4 / 4'
      setTimeout(() => {
        if (issue === 'abort' || issue === 'button') return ctrl.abort()
        if (issue === 'account') document.querySelector('.user-info span')!.textContent = 'other'
        if (issue === 'table') document.querySelector('.machine-table')!.remove()
        if (issue === 'plan') document.querySelector<HTMLInputElement>('.filter-item input[type=checkbox]')!.checked = false
        if (issue === 'warning') document.body.insertAdjacentHTML('beforeend','<div class="el-message">请求频繁</div>')
        mask.remove()
      }, 20)
    }
    await assert.rejects(run(), Error, issue)
    assert.equal(clicks, 1)
    assert.equal(inventoryAt(), documentAt())
  }
})

test('点击仅触发按钮冷却，未观察到主机表真实加载时超时退出，不采用旧行或再次点击', async (t) => {
  const { w, button, stock, run } = await refreshFixture()
  t.after(() => w.close())
  let submit!: () => void
  const sent = new Promise<void>((ok) => { submit=ok })
  let count=0
  button.onclick = () => {
    count++
    button.disabled=true
    button.setAttribute('aria-busy','true')
    stock.textContent='2 / 4'
    submit()
  }
  t.mock.timers.enable({apis:['setTimeout']})
  const pending = run()
  await sent
  await new Promise((r)=>setImmediate(r))
  button.disabled=false
  button.setAttribute('aria-busy','false')
  await new Promise((r)=>setImmediate(r))
  t.mock.timers.tick(8000)
  await assert.rejects(pending,/未确认官网库存刷新完成/)
  assert.equal(count,1)
  assert.equal(inventoryAt(),documentAt())
})

test('官网普通提示与磁盘详情重用同一编号，仍只读唯一可见的本行详情', async (t) => {
  for (const first of [true, false]) {
    const w = install(listMarkup, '/console/instance/list')
    t.after(() => w.close())
    const button = document.querySelector<HTMLButtonElement>('button[ariadescribedby]')!
    const disk = document.getElementById('el-popper-17')!
    const hint = document.createElement('div')
    hint.className = 'light el-popper is-light'
    hint.id = disk.id
    hint.setAttribute('role','tooltip')
    hint.textContent = '主机可扩容 999GB'
    if (first) disk.before(hint)
    else disk.after(hint)
    button.onmouseenter = () => { disk.hidden = false }
    button.onmouseleave = () => { disk.hidden = true }
    assert.equal(sourceDisk(button),undefined)
    const result = await execute({op:'scan',diskFor:source.id},new AbortController().signal)
    assert.ok(result.kind==='list' && result.sources[0].diskGB===20)
    assert.ok(disk.hidden)
    const other = disk.cloneNode(true) as HTMLElement
    disk.after(other)
    disk.hidden=false
    assert.throws(()=>sourceDisk(button), /标识重复/)
    other.hidden = false
    assert.throws(()=>sourceDisk(button), /标识重复/)
  }
})

test('按钮处于冷却时只发生属性解禁也可读到库存，不等计时器或再次点击', async (t) => {
  for (const attr of ['disabled', 'aria-disabled', 'class', 'style']) {
    const { w, button, stock, run } = await refreshFixture()
    t.after(() => w.close())
    let attempts = 0
    button.disabled = true
    button.setAttribute('aria-busy', 'true')
    button.onclick = () => { attempts++ }
    stock.textContent = '2 / 4'
    const el = attr === 'disabled' ? document.querySelector('tbody input')! : document.querySelector('tbody label')!
    if (attr === 'style') el.setAttribute(attr, 'display:none')
    else el.setAttribute(attr, attr === 'class' ? 'is-disabled' : 'true')
    const promise = run()
    await new Promise((r) => setImmediate(r))
    el.removeAttribute(attr)
    const page = await Promise.race([promise, new Promise<never>((_, fail) =>
      setTimeout(() => fail(Error('错过解禁信号')), 1000).unref())])
    assert.ok(page.kind === 'clone' && page.hosts[0]?.enabled && !page.refreshed)
    assert.ok(button.disabled)
    assert.equal(attempts, 0)
  }
})

test('接管过期且型号不符的克隆页只在启动时同步筛选，不能把勾选当作新库存', async (t) => {
  const { w, button, stock, mask, cmd, start } = await refreshFixture()
  t.after(() => w.close())
  Object.defineProperty(w.performance, 'timeOrigin', { value: Date.now() - 40000 })
  const option = document.querySelectorAll<HTMLInputElement>('.filter-item input[type=checkbox]')[1]
  option.checked = false
  const order: string[] = []
  option.onchange = () => {
    order.push('filter')
    stock.closest('.machine-table')!.append(mask)
    setTimeout(() => { stock.textContent = '4 / 4'; mask.remove() }, 15)
  }
  button.onclick = () => {
    order.push('refresh')
    start()
    setTimeout(() => { stock.textContent = '2 / 4'; mask.remove() }, 15)
  }
  const signal = new AbortController().signal
  await assert.rejects(execute(cmd, signal), /筛选/)
  assert.deepEqual(order, [])
  const page = await execute({ ...cmd, documentKey: 'initial' }, signal)
  assert.ok(page.kind === 'clone' && page.refreshed && page.hosts[0].free === 2)
  assert.deepEqual(order, ['filter','refresh'])
})

test('单轮继续有时效才复用现表，过期也必须等官网冷却后原地刷新', async (t) => {
  const { w, button, mask, stock, cmd, ctrl, start } = await refreshFixture()
  t.after(() => w.close())
  const run = () => execute({ ...cmd, refresh: 'expired' }, ctrl.signal)
  let clicks = 0
  button.onclick = () => {
    clicks++
    start()
    setTimeout(() => {
      stock.textContent = '2 / 4'
      mask.remove()
    }, 25)
  }
  await run()
  assert.equal(clicks, 0)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 30000 })
  button.disabled = true
  button.setAttribute('aria-busy','true')
  const active = run()
  await new Promise(r => setTimeout(r, 45))
  assert.equal(clicks, 0)
  button.disabled = false
  button.setAttribute('aria-busy','false')
  const page = await active
  assert.ok(page.kind === 'clone' && page.refreshed && page.hosts[0].free === 2)
  assert.equal(clicks, 1)
})

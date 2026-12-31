import test from 'node:test'
import { diagnostic, CREATE_PROMPT, type Command } from '../src/domain'
import assert from 'node:assert/strict'
import { batch, jobSnapshot, migrateStored, reply, savedState } from '../src/protocol'
import { presets, reasons, validate } from '../src/filters'
import { account, inspectSafety, configurationReady, readClone, readList } from '../src/content/dom'
import { execute } from '../src/content/actions'
import { clone, list, host, install, paidCard, listMarkup, markup, plan, source, adaMarkup } from './fixture'

test('配置与导入校验，不能注入权限或绕开间隔', () => {
  assert.deepEqual(validate(plan), plan)
  for (const interval of [0.1, 0.5, 0.9, 1, 1.5])
    assert.equal(validate({ ...plan, interval }).interval, interval)
  for (const patch of [
    { interval: 0 },
    { interval: 0.01 },
    { interval: 0.15 },
    { interval: Infinity },
    { copy: 1 },
    { count: 1.1 },
    { models: [] },
    { minutes: 0 },
    { failures: 0 },
    { extra: true },
    { billing: '包月' }
  ])
    assert.throws(() => validate({ ...plan, ...patch } as typeof plan))
  assert.throws(() =>
    presets([
      { name: 'x', plan },
      { name: 'x', plan }
    ])
  )
  assert.deepEqual(presets([{ name: 'A', plan, permission: true }]), [{ name: 'A', plan }])
})
test('按页面顺序保留匹配主机，不按价格或选中状态重排', () => {
  const all = [{ ...host, id: 'T9机', selected: false }, host]
  assert.deepEqual(
    all.filter((h) => !reasons(h, plan, 10000).length),
    all
  )
})
test('硬筛选逐项独立拒绝，禁止合并多台主机的空闲卡', () => {
  assert.deepEqual(reasons(host, plan, 10000), [])
  for (const patch of [
    { free: 1 },
    { free: 5 },
    { enabled: false },
    { gpu: 'TEST GPU D' },
    { region: '其他区' },
    { at: 12000 }
  ])
    assert.ok(reasons({ ...host, ...patch }, plan, 10000).length)
  assert.ok(
    [
      { ...host, free: 1 },
      { ...host, id: 'T2机', free: 1 }
    ].every((h) => reasons(h, plan, 10000).includes('空闲不足'))
  )
  for (const patch of [{ minExpand: 81 }, { cuda: '13.10' }, { driver: '601' }])
    assert.ok(reasons(host, { ...plan, ...patch }, 10000).length)
  assert.deepEqual(reasons(host, { ...plan, driver: '600.9' }, 10000), [])
  assert.ok(reasons(host, plan, 40000).length)
})
test('CUDA 门槛仅在填写后生效，逐段比较且包含边界', () => {
  assert.deepEqual(reasons({ ...host, driver: '', cuda: '99' }, plan, 10000), [])
  assert.equal(plan.cuda, '')
  assert.deepEqual(reasons({ ...host, cuda: '12.6' }, plan, 10000), [])
  const accepts = (cuda: string, min = '13.0') =>
    !reasons({ ...host, cuda }, { ...plan, cuda: min }, 10000).length
  for (const cuda of ['13.0', '13.0.1', '13.2', '13.10', '14.0']) assert.ok(accepts(cuda), cuda)
  for (const cuda of ['12.9', '12.99', '', '未知']) assert.ok(!accepts(cuda), cuda)
  assert.ok(accepts('13.10', '13.2'))
  assert.ok(!accepts('13.2', '13.10'))
})
test('真实结构脱敏夹具，读取 ID、状态、型号及分页', () => {
  install(listMarkup, '/console/instance/list')
  const l = readList('fixture')
  assert.deepEqual(l.sources, [source])
  assert.ok(l.complete)
  document.querySelector('input')!.value = 'test'
  assert.ok(!readList('fixture').complete)
  document.querySelector('tbody')!.append(document.querySelector('tbody tr')!.cloneNode(true))
  assert.throws(() => readList('fixture'), /重复/)
})
test('账号、地区、源 ID、磁盘选项与重复表头均安全失败', () => {
  install()
  const g = { account: 'fixture', sourceId: source.id, plan, until: Date.now() + 50000 }
  assert.throws(() => readClone('other', g))
  assert.throws(() => readClone('fixture', { ...g, plan: { ...plan, copy: false } }))
  assert.throws(() => readClone('fixture', { ...g, sourceId: 'other' }))
  assert.throws(() => readClone('fixture', { ...g, plan: { ...plan, region: '其他' } }))
  document.querySelector('thead tr')!.append(document.querySelector('thead th:nth-child(2)')!.cloneNode(true))
  assert.throws(() => readClone('fixture'), /匹配/)
})
test('未知弹窗、登录、限流和余额异常均拦截', () => {
  for (const msg of [
    '<div role="dialog">未知</div>',
    '<div role="alert">访问频繁</div>',
    '<div role="alert">余额不足</div>',
    '<input type="password">'
  ]) {
    install(msg)
    assert.throws(() => inspectSafety())
  }
})
test('DOM 选中并复核模拟主机，创建按钮从未点击', async (t) => {
  const w = install()
  t.after(()=>w.close())
  if(document.readyState !== 'complete') await new Promise(done=>w.addEventListener('load',done,{once:true}))
  let submitted = 0
  document.querySelector('button')!.onclick = () => submitted++
  const g = { account: await account(), sourceId: source.id, plan, until: Date.now() + 30000 }
  const ctrl = new AbortController()
  const fresh = { ...host, at: Date.now() }
  const result = await execute({ ...g, op: 'select', documentKey: 'fixture', expected: fresh }, ctrl.signal)
  assert.equal(result.kind, 'clone')
  assert.equal(submitted, 0)
  await execute(
    { ...g, op: 'select', documentKey: 'fixture', expected: fresh },
    ctrl.signal
  )
  assert.equal(submitted, 0)
})
test('仅针对本次授权的目标选中行，重复、换机或过期均阻断', async () => {
  const card = paidCard()
  const w = install(card.html)
  if (document.readyState !== 'complete')
    await new Promise((done) => w.addEventListener('load', done, { once: true }))
  let n = 0
  const button = document.querySelector('button')!
  button.onclick = () => {
    n++
    button.disabled = true
    button.classList.add('is-loading')
    document.body.insertAdjacentHTML('beforeend', adaMarkup)
  }
  const signal = new AbortController().signal
  const cmd: Command = {
    op: 'confirmOnce' as const,
    prompt: CREATE_PROMPT,
    taskId: 'test',
    account: await account(),
    sourceId: source.id,
    ...card,
    until: Date.now() + 30000
  }
  await assert.rejects(execute({ ...cmd, expected: { ...cmd.expected, id: 'X3机' } }, signal))
  await assert.rejects(execute({ ...cmd, expected: { ...cmd.expected, at: 10000 } }, signal))
  assert.equal(n, 0)
  await execute(cmd, signal)
  await assert.rejects(execute(cmd, signal))
  assert.equal(n, 1)
  w.close()
})
test('结构完整的空表与加载未完成、重复筛选框分别处理', () => {
  const w = install()
  const body = document.querySelector('tbody')!
  body.replaceChildren()
  assert.equal(readClone('fixture').hosts.length, 0)
  body.remove()
  assert.throws(() => readClone('fixture'), /未就绪/)
  w.close()
  const l = install(listMarkup, '/console/instance/list')
  const fields = document.querySelectorAll('input')
  fields[0].placeholder = fields[1].placeholder
  assert.equal(readList('fixture').complete, false)
  l.close()
})

test('型号和表体都未加载时也能立即停止在验证码、权限或限流提示', async () => {
  for (const html of [
    '<iframe title="验证"></iframe>',
    '<div id="captcha">验证</div>',
    '<div role="alert">访问频繁</div>'
  ]) {
    const w = install(html)
    try {
      await assert.rejects(execute({ op: 'scan' }, new AbortController().signal), /验证|限制/)
    } finally {
      w.close()
    }
  }
})
test('页面反复读取只改变读取时间，选机、重绘和跨过时限都不能给旧库存续期', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 })
  const w = install()
  t.after(() => w.close())
  const first = readClone(list.account)
  assert.equal(first.hosts[0].at, first.at)
  t.mock.timers.tick(26000)
  const row = document.querySelector('tbody tr')!
  row.replaceWith(row.cloneNode(true))
  const after = readClone(list.account)
  assert.ok(after.at > first.at)
  assert.equal(after.hosts[0].at, first.hosts[0].at)
  assert.ok(reasons(after.hosts[0], plan, after.at).includes('快照已过期'))
})

test('总数与行数一致但存在标签或状态筛选，不能作为完整来源清单', (t) => {
  const w = install(listMarkup, '/console/instance/list')
  t.after(() => w.close())
  const field = document.querySelector('input')!
  field.outerHTML = '<div class="el-select"><span class="el-tag">项目</span>' + field.outerHTML + '</div>'
  assert.equal(readList(list.account).complete, false)
  document.querySelector('.el-tag')!.remove()
  document.querySelector('th')!.innerHTML += '<button aria-pressed="true"></button>'
  assert.equal(readList(list.account).complete, false)
})

test('设置、方案、日志、缓存必须逐项校验，日志展示和导出隐藏 ID、网址和账号摘要', () => {
  const clean = { revision: 1, logs: [], presets: [] }
  const entry = { account: list.account, region: plan.region, at: 1, choices: plan.models }
  const good = { time: 1, level: '警告', message: '请检查页面', kind: '网页' }
  savedState({ ...clean, catalogs: [entry], logs: [good], presets: [{ name: '配置', plan }] })
  for (const data of [
    { presets: [{ name: '配置', plan: { ...plan, count: 0 } }] },
    { presets: [null] },
    { settings: { minutes: 120, interval: 0, failures: 2 } },
    { logs: [false] },
    { logs: [{ ...good, time: -1 }] },
    { logs: [{ ...good, kind: '其他' }] },
    { logs: Array(301).fill(good) },
    { catalogs: [{ ...entry, choices: ['a', 'a'] }] },
    { catalogs: [entry, entry] },
    { catalogs: [{ ...entry, account: 'bad' }] }
  ])
    assert.throws(() => savedState({ ...clean, ...data }), /记录不完整/)
  const line = diagnostic('任务 ' + source.id + ' ' + list.account + ' https://example.invalid/?key=secret')
  assert.equal(line, '任务 [实例] [账号摘要] [网址]')
})

test('接管克隆页逐项核实数据盘、稀疏与扩容参数，参数缺失、重复或未知时拒绝', (t) => {
  const path = '/cloneInstance?id=' + source.id
  for (const suffix of [
    '&copy_data_disk=1&expand_size=0',
    '&copy_data_disk=1&expand_size=0&ft_sparse=1',
    '&copy_data_disk=1&expand_size=0&ft_sparse=&ft_sparse=',
    '&copy_data_disk=1&copy_data_disk=&expand_size=0&ft_sparse=',
    '&copy_data_disk=0&expand_size=0&ft_sparse=',
    '&expand_size=0&ft_sparse=',
    '&copy_data_disk=&expand_size=10&ft_sparse='
  ]) {
    const w = install(markup, path + suffix)
    t.after(() => w.close())
    assert.throws(() => readClone(list.account, { account: list.account, plan, sourceId: source.id, until: Date.now() + 5000 }), /数据盘|扩容|稀疏/)
  }
  const w = install(markup, path + '&copy_data_disk=&expand_size=0&ft_sparse=')
  t.after(() => w.close())
  assert.equal(readClone(list.account).copy, false)
  assert.throws(
    () =>
      readClone(list.account, { account: list.account, plan, sourceId: source.id, until: Date.now() + 5000 }),
    /磁盘/
  )
})

test('官网空白容量框不等于付费扩容。容量值、无障碍值、免费容量必须相符', (t) => {
  for (const mutation of [
    (e: HTMLInputElement) => (e.value = '20'),
    (e: HTMLInputElement) => e.setAttribute('aria-valuenow', '5'),
    (e: HTMLInputElement) => e.removeAttribute('aria-valuemin'),
    () => (document.querySelector('.data-disk')!.firstChild!.textContent = '免费15GB'),
    () => document.querySelector('.data-disk')!.insertAdjacentHTML('beforeend','<input type="checkbox" checked>'),
    () => document.querySelectorAll('.ins-value')[3].textContent = '免费20GB + 付费1GB'
  ]) {
    const w = install()
    t.after(() => w.close())
    const field = document.querySelector<HTMLInputElement>('.disk-size input')!
    assert.ok(configurationReady(host.gpu,plan.count))
    mutation(field)
    assert.throws(() => configurationReady(host.gpu,plan.count), /扩容|数据盘/)
  }
})
test('批量主机回复保留所有字段和时间，损坏、混用、重复和跨区行全部拒绝', () => {
  const page = {
    ...clone,
    documentKey: 'fixture',
    documentAt: 10000,
    hosts: [host, { ...host, id: 'T2机', enabled: false, selected: false, at: 9999, free: 1 }]
  }
  const packed = batch(page)
  assert.ok(Array.isArray(packed.hosts[0]))
  const wire = () => JSON.parse(JSON.stringify({ ok: true, page: packed }))
  const decoded = wire()
  assert.ok(reply(decoded) && decoded.ok)
  assert.deepEqual(decoded.page, page)
  for (const modify of [
    (x: unknown[][]) => x[0].pop(),
    (x: unknown[][]) => x[1].push(null),
    (x: unknown[][]) => (x[1][0] = host.id),
    (x: unknown[][]) => (x[1][6] = '其他地区'),
    (x: unknown[][]) => (x[1][4] = 0),
    (x: unknown[][]) => (x[1][5] = true),
    (x: unknown[][]) => (x[1][10] = 10001),
    (x: unknown[][]) => Object.assign(x, { 1: host })
  ]) {
    const msg = wire()
    modify(msg.page.hosts)
    assert.equal(reply(msg), false)
  }
})
test('目标行检查保留全表 ID 与选中唯一性，隐藏或错型的目标行不可用，其他行不读详情', async (t) => {
  for (const issue of ['duplicate', 'radio', 'hidden', 'model', 'ok']) {
    const w = install()
    t.after(() => w.close())
    if(document.readyState !== 'complete') await new Promise(done=>w.addEventListener('load',done,{once:true}))
    const row = document.querySelector('tbody tr')!.cloneNode(true) as HTMLElement
    if (issue !== 'duplicate') row.querySelector('.machineId')!.textContent = 'Other机'
    if (issue !== 'radio') {
      row.querySelector('input')!.checked = false
      row.querySelector('label')!.setAttribute('aria-checked', 'false')
    }
    const target = document.querySelector<HTMLElement>('tbody tr')!
    if (issue === 'model') target.children[2].textContent = 'Different\n16GB'
    if (issue === 'hidden') target.hidden = true
    if (issue === 'ok') row.children[2].textContent = '其他行不读详情'
    let reads = 0
    Object.defineProperty(row.querySelector('.price')!, 'innerText', {
      get() {
        reads++
        return this.textContent
      }
    })
    document.querySelector('tbody')!.append(row)
    const result = execute(
      {
        op: 'select',
        expected: { ...host, at: Date.now() },
        plan,
        sourceId: source.id,
        taskId: 'single',
        documentKey: 'fixture',
        account: await account(),
        until: Date.now() + 10000
      },
      new AbortController().signal
    )
    if (issue === 'ok') {
      const p = await result
      assert.ok(p.kind === 'clone' && p.hosts.length === 1 && p.hosts[0].id === host.id)
      assert.equal(reads, 0)
    } else await assert.rejects(result)
  }
})

test('授权任务到期后，即使选中行和数量均正确也不点击创建', async (t) => {
  const card = paidCard()
  const w = install(card.html)
  t.after(() => w.close())
  let clicks = 0
  document.querySelector('button')!.onclick = () => clicks++
  await assert.rejects(
    execute(
      {
        op: 'confirmOnce',
        account: await account(),
        plan: card.plan,
        expected: card.expected,
        documentKey: 'test',
        sourceId: source.id,
        taskId: 'test',
        until: Date.now() - 1,
        prompt: CREATE_PROMPT
      },
      new AbortController().signal
    )
  )
  assert.equal(clicks, 0)
})

test('点击之前最后一项控件检查耗尽时限，不得在过期后发出创建', async (t) => {
  const card = paidCard()
  const w = install(card.html)
  t.after(() => w.close())
  if (document.readyState !== 'complete')
    await new Promise((r) => w.addEventListener('load', r, { once: true }))
  const button = document.querySelector('button')!
  const accountKey = await account()
  let clicks = 0,
    probes = 0
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  button.onclick = () => clicks++
  button.checkVisibility = () => {
    if (++probes === 2) t.mock.timers.tick(100)
    return true
  }
  await assert.rejects(
    execute(
      {
        op: 'confirmOnce',
        account: accountKey,
        plan: card.plan,
        expected: card.expected,
        documentKey: 'fixture',
        sourceId: source.id,
        taskId: 'deadline',
        until: Date.now() + 50,
        prompt: CREATE_PROMPT
      },
      new AbortController().signal
    )
  )
  assert.equal(probes, 2)
  assert.equal(clicks, 0)
})

test('同批足量直接采用无报价的首行，所有行均不读价格，仍检查表尾身份及结构', async (t) => {
  for (const issue of ['ok', 'duplicate', 'stock', 'model', 'radio', 'hidden', 'columns']) {
    const w = install()
    t.after(() => w.close())
    if (document.readyState !== 'complete')
      await new Promise((resolve) => w.addEventListener('load', resolve, { once: true }))
    const first = document.querySelector('tbody tr')!
    const add = (id: string) => {
      const row = first.cloneNode(true) as HTMLTableRowElement
      row.querySelector('.machineId')!.textContent = id
      row.querySelector('label')!.setAttribute('aria-checked', 'false')
      row.querySelector('input')!.checked = false
      first.parentElement!.append(row)
      return row
    }
    const valid = add('Good机')
    const tail = add(issue === 'duplicate' ? 'Good机' : 'Last机')
    first.querySelector('.price span')!.textContent = '待报价'
    if (issue === 'stock') tail.cells[3].textContent = '8 / 4'
    if (issue === 'columns') tail.cells[5].remove()
    if (issue === 'model') tail.cells[2].textContent = 'Other\n16GB'
    if (issue === 'hidden') tail.hidden = true
    if (issue === 'radio') tail.querySelector('input')!.checked = true
    let reads = 0
    Object.defineProperty(tail.querySelector('.price')!, 'innerText', {
      get() {
        reads++
        return this.textContent
      }
    })
    for (const op of ['inspect', 'reloadCheck'] as const) {
      const result = execute(
        { op, plan, account: await account(), sourceId: source.id, until: Date.now() + 10000 },
        new AbortController().signal
      )
      if (issue === 'ok') {
        const page = await result
        assert.ok(page.kind === 'clone')
        assert.deepEqual(
          page.hosts.map((x) => x.id),
          ['T1机']
        )
        assert.equal(reads, 0)
        assert.equal(valid.querySelector('input')!.checked, false)
      } else await assert.rejects(result, Error, issue)
    }
  }
})

test('命中前只读复核不重新勾选或点击创建，拒绝掉卡、选择改变及错误数量', async (t) => {
  for (const issue of ['stock', 'lost', 'count', 'disabled', 'extra', 'form', 'ok']) {
    const w = install()
    t.after(() => w.close())
    if (document.readyState !== 'complete')
      await new Promise((resolve) => w.addEventListener('load',resolve,{ once:true }))
    const row = document.querySelector('tbody tr')!
    if (issue === 'stock') row.children[3].textContent = '0 / 4'
    if (issue === 'count') document.querySelector('.desc-right .ins-value')!.textContent = 'TEST GPU * 1卡'
    if (issue === 'lost') {
      row.querySelector('input')!.checked = false
      row.querySelector('label')!.setAttribute('aria-checked', 'false')
    }
    if (issue === 'disabled') document.querySelector('button')!.disabled = true
    if (issue === 'extra')
      row.children[0].insertAdjacentHTML('beforeend', '<input hidden type="radio" checked>')
    if (issue === 'form') document.querySelector('button')!.type = 'submit'
    let clicks = 0
    document.addEventListener('click', () => clicks++)
    const result = execute(
      {
        op: 'recheck',
        expected: { ...host, at: Date.now() },
        documentKey: 'current',
        account: await account(),
        plan,
        sourceId: source.id,
        until: Date.now() + 20000
      },
      new AbortController().signal
    )
    if (issue === 'ok') {
      const page = await result
      assert.ok(page.kind === 'clone' && page.hosts[0].selected)
    } else await assert.rejects(result, Error, issue)
    assert.equal(clicks, 0)
  }
})

test('导航时间仍在未来时，不能认定库存有效', async (t) => {
  const w = install()
  t.after(() => w.close())
  Object.defineProperty(w.performance, 'timeOrigin', { value: Date.now() + 5000 })
  const guard = { plan, account: await account(), sourceId: source.id, until: Date.now() + 10000 }
  let clicks = 0
  document.addEventListener('click', () => clicks++)
  await assert.rejects(
    execute(
      { ...guard, op: 'recheck', expected: { ...host, at: Date.now() }, documentKey: 'time' },
      new AbortController().signal
    ),
    /库存|时间/
  )
  assert.equal(clicks, 0)
})

test('多行监控记录逐项还原，错误地区、重复编号、残缺快照全部拒绝', () => {
  const job = {
    id: 'multi',
    mode: 'watch' as const,
    phase: 'MONITORING' as const,
    account: list.account,
    plan,
    source,
    sourceId: source.id,
    listTab: 1,
    tab: 2,
    started: 10000,
    last: 12000,
    next: 13000,
    until: 60000,
    checks: 2,
    waitForStock: false,
    baseline: [source.id],
    baselineComplete: true,
    reason: '等待',
    lastError: '',
    errors: 0,
    hosts: [
      { ...host, selected: false, free: 0 },
      { ...host, at: 11000, id: 'T2机', selected: false }
    ]
  }
  const state = { logs: [], presets: [], revision: 1, job }
  savedState(state)
  const encoded = jobSnapshot(job)
  assert.equal(typeof encoded.hosts, 'string')
  const read = (hosts: unknown) => {
    const value: unknown = { ...state, job: { ...job, hosts } }
    savedState(value)
    return value
  }
  assert.deepEqual(read(encoded.hosts), state)
  assert.deepEqual(read(structuredClone(batch(job).hosts)), state)
  const raw = encoded.hosts as string
  const rows = JSON.parse(raw)
  const foreign = [...rows[0]]
  foreign[6] = '异地'
  for (const invalid of [
    '{', null, [], [rows[0]], [rows[0], rows[0]], [rows[0], job.hosts[1]], [foreign, rows[1]],
    [rows[0].slice(1), rows[1]], [rows[0], [...rows[1], null]], Array(2001).fill(rows[0])
  ]) assert.throws(() => read(invalid === '{' ? invalid : JSON.stringify(invalid)), /记录不完整/)
  const single = { ...job, hosts: [host] }
  assert.equal(jobSnapshot(single), single)
  const order = { ...job, attempted: 12001 }
  assert.equal(jobSnapshot(order), order)
  assert.throws(() => savedState({ ...state, job: { ...order, hosts: raw } }))
})

test('按量计费的显示与原生选项冲突时不能选机', (t) => {
  for (const edit of ['unchecked', 'two', 'aria'] as const) {
    const w = install()
    t.after(() => w.close())
    const label = document.querySelector<HTMLElement>('.create-wrap .card label[role=radio]')!
    if (edit === 'unchecked') label.querySelector('input')!.checked = false
    if (edit === 'two')
      label.insertAdjacentHTML(
        'afterend',
        '<label role="radio" aria-checked="false"><input type="radio" checked>包月</label>'
      )
    if (edit === 'aria') document.querySelector('.filter-item label')!.setAttribute('aria-checked', 'false')
    assert.throws(() => readClone('fixture',{ account:'fixture',plan,sourceId:source.id,until:Date.now()+5000 }), /计费|选中|选项|状态/)
  }
})

test('原生禁用分组中的主机控件不能参与自动选机', (t) => {
  const w = install()
  t.after(() => w.close())
  const root = document.querySelector('.machine-table')!
  const block = document.createElement('fieldset')
  block.disabled = true
  root.replaceWith(block)
  block.append(root)
  assert.equal(readClone('fixture').hosts[0].enabled, false)
})

test('状态栏的 GPU 余量不改变来源状态。只识别独立的关机文案、提示和开机操作', (t) => {
  const w = install(listMarkup, '/console/instance/list')
  t.after(() => w.close())
  const [, state, , actions] = document.querySelectorAll('tbody td')
  const value = () => readList('fixture').sources[0].status
  const off = '<div class="status"><span>已关机</span></div>'
  const tip = '<div class="gpuTips"><span>GPU充足</span></div>'
  const row = (body: string) => { state.innerHTML = '<div class="cell"><div>' + body + '</div></div>' }
  const on = document.createElement('button')
  on.type = 'button'
  on.textContent = '开机'
  actions.prepend(on)
  row(off + '\n' + tip)
  assert.equal(value(), '已关机')
  for (const text of ['运行中', '关机中', '已关机中', '正在开机']) {
    row(off.replace('已关机', text) + tip)
    assert.notEqual(value(), '已关机')
  }
  for (const mixed of [off + 'GPU充足', '已关机 GPU充足', tip + off, off + tip + '运行中',
    off + tip + tip, off + tip.replace('GPU充足', 'GPU充足 正在开机'),
    off + tip.replace('gpuTips', 'unknown'), off + tip.replace('class=', 'hidden class=')]) {
    row(mixed)
    assert.notEqual(value(), '已关机')
  }
  row(off + tip)
  on.textContent = '关机'
  assert.notEqual(value(), '已关机')
  on.remove()
  assert.notEqual(value(), '已关机')
  state.textContent = '已关机'
  assert.equal(value(), '已关机')
})

test('仅完整缺货短句归为库存竞争，未知、限流、余额、混合消息不可吞掉', (t) => {
  const w = install()
  t.after(() => w.close())
  const messages = document.createElement('div')
  document.body.append(messages)
  for (const [message, kind] of [
    ['空闲 GPU 不足', '库存'], ['当前主机空闲 GPU 数量不足，请重新选择。', '库存'],
    ['库存不足，余额不足', '费用'], ['库存不足，请稍后再试', '权限'],
    ['库存不足，请确认是否付费购买', '网页'], ['部分主机已售出', '网页']
  ]) {
    messages.innerHTML = '<div class="el-message">' + message + '</div>'
    assert.throws(() => inspectSafety(), {kind})
  }
  messages.innerHTML = '<div class="el-message">库存不足</div><div role="alert">访问频繁</div>'
  assert.throws(() => inspectSafety(), {kind:'权限'})
  w.history.pushState({}, '', '/console/instance/list')
  messages.innerHTML = '<div class="el-message">库存不足</div>'
  assert.throws(() => inspectSafety(), {kind:'网页'})
})

test('只有库存错误可携带严格的未点击回执，不能由其他故障或残缺标记解除提交保护', () => {
  const drop = { ok: false, kind: '库存', message: '已掉卡', notClicked: ['task', 'doc'] }
  assert.ok(reply(drop))
  for (const kind of ['网络', '身份', '费用', '登录', '加载', '网页']) assert.ok(!reply({ ...drop, kind }))
  for (const notClicked of [true, [], ['task'], ['task', ''], ['', 'doc'], ['task', 'doc', 'extra']])
    assert.ok(!reply({ ...drop, notClicked }))
})

test('纯库存不要求未设置的规格和价格列，显式条件缺少证据时不报命中', async (t) => {
  const w = install()
  t.after(() => w.close())
  const accountId = await account()
  const cmd = { op: 'inspect' as const, account: accountId, sourceId: source.id, plan, until: Date.now() + 8000 }
  const run = (criteria = plan) => execute({ ...cmd, plan: criteria, mode: 'watch' }, new AbortController().signal)
  const row = document.querySelector<HTMLTableRowElement>('tbody tr')!
  const header = document.querySelector<HTMLTableRowElement>('thead tr')!
  header.cells[4].hidden = row.cells[4].hidden = true
  const noCpu = await run()
  assert.ok(noCpu.kind === 'clone' && noCpu.hosts.length === 1)
  for (const i of [8,5,4]) { row.deleteCell(i); header.deleteCell(i) }
  const filtered = await run({...plan,driver:'600',cuda:'13',minExpand:80})
  assert.ok(filtered.kind==='clone' && filtered.hosts[0].expand===80)
  row.cells[5].textContent = 'CUDA：13.2'
  row.cells[4].textContent = '可扩容：80GB'
  const minimal = await run({ ...plan, cuda: '13', minExpand: 80 })
  assert.ok(minimal.kind === 'clone' && minimal.hosts[0].cuda === '13.2' && minimal.hosts[0].expand === 80)
  for (const i of [5,4]) { row.deleteCell(i); header.deleteCell(i) }
  const found = await run()
  assert.ok(found.kind==='clone' && found.hosts.length===1 && found.hosts[0].free===2)
  for(const patch of [{driver:'600'}, {cuda:'13'}, {minExpand:1}]) {
    const unavailable = await run({...plan,...patch})
    assert.ok(unavailable.kind === 'clone' && reasons(unavailable.hosts[0], {...plan,...patch}, unavailable.at).length)
  }
  const minimalSim = await execute({ ...cmd, mode:'simulate' }, new AbortController().signal)
  assert.ok(minimalSim.kind === 'clone' && minimalSim.hosts[0]?.id === host.id)
  row.cells[3].textContent = '9 / 4'
  await assert.rejects(run(), /库存/)
})

// 页面先提交单选状态，再更新规格。通过不同步的中间帧检查只读边界。
test('等待本机单选、整机 GPU 数量与按钮全部同步，价格永远不返回也可结束', async (t) => {
  const w = install()
  t.after(() => w.close())
  await new Promise(done => w.addEventListener('load',done,{once:true}))
  const key = await account()
  const label = document.querySelector<HTMLElement>('tbody label')!
  const input = label.querySelector('input')!
  input.checked = false
  label.setAttribute('aria-checked','false')
  document.querySelector('.price')!.remove()
  document.querySelector('.pay-wrap .sum')!.remove()
  const gpu = document.querySelector('.desc-right .ins-value')!
  gpu.textContent = 'TEST GPU * 1卡'
  const create = document.querySelector('button')!
  create.disabled = true
  let selected = 0, charged = 0, done = false
  create.onclick = () => charged++
  input.onchange = () => {
    selected++
    label.setAttribute('aria-checked','true')
  }
  const g = {account:key,sourceId:source.id,plan,expected:{...host,at:Date.now()},documentKey:'test',until:Date.now()+5000}
  const signal = new AbortController().signal
  const result = execute({...g,op:'select'},signal).then(p=>{done=true;return p})
  const next = () => new Promise(resolve=>setImmediate(resolve))
  await next()
  assert.equal(selected,1)
  assert.equal(done,false)
  gpu.textContent = 'TEST GPU * 2卡'
  await next()
  assert.equal(done,false)
  create.disabled = false
  const page = await result
  assert.ok(page.kind==='clone' && page.hosts[0]?.selected)
  await execute({...g,op:'recheck'},signal)
  gpu.textContent = 'TEST GPU * 1卡'
  await assert.rejects(execute({...g,op:'recheck'},signal))
  assert.equal(charged,0)
  assert.equal(selected,1)
})

test('等待旧配置期间掉卡、停止或更换账号立即失效，不能用原选中状态继续', async (t) => {
  for (const error of ['库存','任务','身份']) {
    const w=install()
    t.after(()=>w.close())
    await new Promise(done=>w.addEventListener('load',done,{once:true}))
    const key=await account()
    document.querySelector('.desc-right .ins-value')!.textContent='TEST GPU * 1卡'
    const controller=new AbortController()
    let paid=0
    document.querySelector('button')!.onclick=()=>paid++
    const check = execute({op:'select',plan,sourceId:source.id,account:key,documentKey:'doc',
      expected:{...host,at:Date.now()},until:Date.now()+5000},controller.signal)
    await new Promise(done=>setImmediate(done))
    if(error==='任务')controller.abort()
    if(error==='身份')document.querySelector('.user-info span')!.textContent='other'
    if(error==='库存')document.querySelector('tbody tr')!.children[3].textContent='0 / 4'
    await assert.rejects(check,{kind:error})
    assert.equal(paid,0)
  }
})

test('监控不依赖复制参数、镜像、扩容、计费卡或配置摘要，模拟仍拒绝不明确的操作范围', async t=>{
  const w=install(markup,'/cloneInstance?id='+source.id+'&expand_size=200')
  t.after(()=>w.close())
  for(const el of document.querySelectorAll('.card:nth-child(2),.card:nth-child(3),.desc-right,.pay-wrap,.data-disk'))
    el.remove()
  const g={op:'inspect' as const,plan,sourceId:source.id,account:await account(),until:Date.now()+10000}
  const signal=new AbortController().signal
  const page=await execute({...g,mode:'watch'},signal)
  assert.ok(page.kind==='clone' && page.hosts.length===1 && page.hosts[0].id===host.id)
  await assert.rejects(execute({...g,mode:'simulate'},signal))
})

test('旧文档和未加载完成的页面不能试选或通过终检', async t=>{
  const w=install()
  t.after(()=>w.close())
  const key=await account()
  const g={plan,sourceId:source.id,account:key,expected:{...host,at:Date.now()},documentKey:'doc',until:Date.now()+5000}
  const signal=new AbortController().signal
  Object.defineProperty(document,'readyState',{value:'interactive',configurable:true})
  for(const op of ['select','recheck'] as const) await assert.rejects(execute({...g,op},signal))
})

test('预选行和新选行都不能被重复或互相矛盾的 GPU 摘要误导', t=>{
  const w=install()
  t.after(()=>w.close())
  const item=document.querySelector('.desc-right .item')!
  item.after(item.cloneNode(true))
  assert.throws(()=>configurationReady(host.gpu,2),/匹配到/)
})

test('原生单选和 aria 分批更新时只点一次，卡数标签与控件值冲突时拒绝', async t => {
  const w=install()
  t.after(()=>w.close())
  await new Promise(done=>w.addEventListener('load',done,{once:true}))
  const radio = document.querySelector<HTMLInputElement>('tbody input')!
  const label = radio.closest('label')!
  radio.checked = false
  label.setAttribute('aria-checked','false')
  let clicks = 0
  radio.onchange = () => {
    clicks++
    setTimeout(()=>label.setAttribute('aria-checked','true'),30)
  }
  const cmd={op:'select' as const, expected: {...host,at:Date.now()}, documentKey:'test',
    account:await account(),sourceId:source.id,plan,until:Date.now()+5000}
  const result=await execute(cmd,new AbortController().signal)
  assert.ok(result.kind==='clone'&&result.hosts[0]?.selected)
  document.querySelectorAll<HTMLInputElement>('.filter-item input')[1].value='4'
  await assert.rejects(execute({...cmd,op:'recheck'},new AbortController().signal),/卡数/)
  assert.equal(clicks,1)
})

test('协议升级只收敛旧版多行诊断，损坏或混用的锁定记录不能经由转换解除', () => {
  const old = ['T1机','TEST GPU',16,2,4,true,false,8,32,'X',20,80,'600','13',320,10000]
  const other = [...old]
  other[0]='Next机'
  const group = JSON.stringify([plan.region,plan.billing,[old,other]])
  const state={job:{hosts:group,plan},bind:{page:{hosts:[[...old.slice(0,7),plan.region,plan.billing,...old.slice(7)]]}}}
  assert.ok(migrateStored(state))
  assert.deepEqual(state.job.hosts,[['T1机','TEST GPU',2,4,true,false,plan.region,80,'600','13',10000],
    ['Next机','TEST GPU',2,4,true,false,plan.region,80,'600','13',10000]])
  assert.deepEqual(state.bind.page.hosts[0],state.job.hosts[0])
  assert.ok(!migrateStored(state))
  for(const job of [{hosts:group,plan,attempted:1},{hosts:group,plan:{...plan,region:'新地区'}},
    {hosts:JSON.stringify([plan.region,plan.billing,[old,[]]]),plan}])
    assert.throws(()=>migrateStored({job}))
})

import test from 'node:test'
import { diagnostic, CREATE_PROMPT, type Command } from '../src/domain'
import assert from 'node:assert/strict'
import { batch, jobSnapshot, reply, savedState } from '../src/protocol'
import { hourly, money, presets, reasons, validate, verifyQuote } from '../src/filters'
import { account, inspectSafety, memberRate, readClone, readList, summary } from '../src/content/dom'
import { execute } from '../src/content/actions'
import { clone, list, host, install, paidCard, listMarkup, markup, plan, source, adaMarkup } from './fixture'

test('价格按分解析，拒绝不明单位、指数与额外精度', () => {
  assert.deepEqual(['0.29', '3', '5.4', '5.123', '1e2', '10/月', '-3', ''].map(money), [
    29,
    300,
    540,
    null,
    null,
    null,
    null,
    null
  ])
})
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
  const all = [{ ...host, id: 'T9机', cents: 910, selected: false }, host, { ...host, cents: null }]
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
    { cpu: null },
    { disk: null },
    { billing: '包周' },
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
  const { diskGB: _diskGB, ...row } = source
  assert.deepEqual(l.sources, [row])
  assert.equal(l.sources[0].diskGB, undefined)
  assert.ok(l.complete)
  document.querySelector('input')!.value = 'test'
  assert.ok(!readList('fixture').complete)
  document.querySelector('tbody')!.append(document.querySelector('tbody tr')!.cloneNode(true))
  assert.throws(() => readList('fixture'), /重复/)
})
test('读取克隆模板、划线价、日费和整机摘要，禁止额外费用', () => {
  install()
  const c = readClone('fixture')
  assert.equal(c.sourceId, source.id)
  assert.equal(c.copy, true)
  assert.deepEqual({ ...c.hosts[0], at: 10000 }, host)
  const q = summary()
  verifyQuote(host, plan, 10000, q)
  for (const patch of [{ hour: 641 }, { day: 1 }, { hour: null }, { gpu: '另一个型号' }, { memory: '0GB' }])
    assert.throws(() => verifyQuote(host, plan, 10000, { ...q, ...patch }))
})
test('未划线的双价格不能被当成现价', () => {
  install(markup.replace('line-through', 'none'))
  assert.equal(readClone('fixture').hosts[0].cents, null)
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
test('DOM 选中并复核模拟主机，创建按钮从未点击', async () => {
  install()
  let submitted = 0
  document.querySelector('button')!.onclick = () => submitted++
  const g = { account: await account(), sourceId: source.id, plan, until: Date.now() + 30000 }
  const ctrl = new AbortController()
  const fresh = { ...host, at: Date.now() }
  const result = await execute({ ...g, op: 'select', documentKey: 'fixture', expected: fresh }, ctrl.signal)
  assert.equal(result.kind, 'clone')
  assert.equal(submitted, 0)
  await execute(
    { ...g, op: 'select', documentKey: 'fixture', expected: { ...fresh, cents: 301 } },
    ctrl.signal
  )
  assert.equal(submitted, 0)
})
test('仅针对本次授权的前台选中行，重复、变价或过期均阻断', async () => {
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
test('报价摘要额外出现收费项时不接受已知两项价格', (t) => {
  for (const html of [
    '<span class="pay-mode">其他费用</span><span class="num">9</span>',
    '<span>附加服务 ¥1.00/时</span>',
    '<span>附加服务费 3.00/时</span>',
    '<span>磁盘另计</span>'
  ]) {
    const w = install()
    t.after(() => w.close())
    document.querySelector('.pay-wrap .sum')!.insertAdjacentHTML('beforeend', html)
    assert.throws(summary, /费用项目/)
  }
})

test('辅助规格缺失不阻塞点选，显式筛选和已知弹窗仍各自核实', (t) => {
  for (const patch of [{ cpuModel: '' }, { vram: null }, { expand: null }, { cuda: '99' }, { driver: '' }])
    assert.deepEqual(reasons({ ...host, ...patch }, plan, 10000), [])
  const w = install(markup.replace('16GB', '未知GB').replace('600.23.1', '不明').replace('13.2', '99.0'))
  t.after(() => w.close())
  const h = readClone(list.account).hosts[0]
  assert.equal(h.vram, null)
  assert.deepEqual(reasons(h, plan, h.at), [])
  for (const mode of ['once', 'simulate', 'watch'] as const) {
    for (const filter of [{ cuda: '12.8' }, { driver: '501' }, { minExpand: 81 }])
      assert.ok(reasons(h, { ...plan, ...filter }, h.at, 20, mode).length)
  }
})

test('业务规格须为可辨认的正数，畸形单位和拼接字段不能产生合格报价', (t) => {
  for (const [from, to] of [
    ['CPU：8核', 'CPU：0核'],
    ['CPU：8核', 'CPU：8核 CPU：1核'],
    ['内存：32GB', '内存：0GB'],
    ['内存：32GB', '内存：32GB/节点'],
    ['数据盘：20GB', '数据盘：0GB'],
    ['可扩容：80GB', '可扩容：80GB 付费']
  ]) {
    const w = install(markup.replace(from, to))
    t.after(() => w.close())
    const row = readClone(list.account).hosts[0]
    assert.ok(reasons(row, { ...plan, cuda: '' }, row.at).length, to)
  }
  for (const bad of ['1e1', '02', '2.0', '+2']) {
    const w = install(markup.replace('>2</label>', '>' + bad + '</label>'))
    t.after(() => w.close())
    assert.throws(() => readClone(list.account), /卡数/)
  }
})

test('单卡现价与整机金额按分核对，异常金额禁止提交，额外磁盘控件要阻断', (t) => {
  const w = install()
  t.after(() => w.close())
  verifyQuote(host, plan, host.at, summary())
  for (const cents of [null, 0, -2, 1.5, Number.MAX_SAFE_INTEGER])
    assert.throws(() => verifyQuote({ ...host, cents }, plan, host.at, summary()))
  document.querySelector('.data-disk')!.insertAdjacentHTML('beforeend', '<input value="50">')
  assert.throws(summary, /扩容/)
})

test('页面反复读取只改变读取时间，选机、重绘和跨过时限都不能给旧报价续期', (t) => {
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
    assert.throws(() => readClone(list.account), /数据盘|扩容|稀疏/)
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

test('官网空白容量框不等于付费扩容。容量值、无障碍值、免费容量和日费必须相符', (t) => {
  for (const mutation of [
    (e: HTMLInputElement) => (e.value = '20'),
    (e: HTMLInputElement) => e.setAttribute('aria-valuenow', '5'),
    (e: HTMLInputElement) => e.removeAttribute('aria-valuemin'),
    () => (document.querySelector('.data-disk')!.firstChild!.textContent = '免费15GB'),
    () => (document.querySelectorAll('.sum .num')[1].textContent = '0.01')
  ]) {
    const w = install()
    t.after(() => w.close())
    const field = document.querySelector<HTMLInputElement>('.disk-size input')!
    verifyQuote(host, plan, host.at, summary())
    mutation(field)
    assert.throws(() => verifyQuote(host, plan, host.at, summary()), /扩容|容量|日费/)
  }
})
test('即使网页保留报价和可用创建按钮，选中行掉到零库存且禁用也不能通过', (t) => {
  const w = install()
  t.after(() => w.close())
  const r = document.querySelector('tbody tr')!
  r.children[3].textContent = '0 / 4'
  r.querySelector('input')!.disabled = true
  const chosen = readClone(list.account).hosts[0]
  assert.ok(
    chosen.selected &&
      !chosen.enabled &&
      !document.querySelector<HTMLButtonElement>('.operation button')!.disabled
  )
  assert.throws(() => verifyQuote(chosen, plan, chosen.at, summary()), /变化/)
})

test('报价延迟同步只核实目标行，不为其他主机反复解析单价', async (t) => {
  const w = install()
  t.after(() => w.close())
  const r = document.querySelector('tbody tr')!.cloneNode(true) as HTMLElement
  r.querySelector('.machineId')!.textContent = 'T8机'
  r.querySelector('label')!.setAttribute('aria-checked', 'false')
  r.querySelector('input')!.checked = false
  document.querySelector('tbody')!.append(r)
  let extraReads = 0
  const other = r.querySelector('.price')!
  Object.defineProperty(other, 'innerText', {
    get() {
      extraReads++
      return this.textContent
    }
  })
  const key = await account()
  const ctrl = new AbortController()
  const expected = { ...host, at: Date.now() }
  document.querySelector('.price span')!.textContent = '￥2.90'
  setTimeout(() => (document.querySelector('.sum .num')!.textContent = '5.80'), 350)
  const result = await execute(
    {
      op: 'select',
      documentKey: 'fixture',
      account: key,
      sourceId: source.id,
      plan,
      until: Date.now() + 10000,
      expected
    },
    ctrl.signal
  )
  assert.equal(extraReads, 0)
  assert.ok(result.kind === 'clone' && result.hosts[0].cents === 290 && result.hosts.length === 1)
})

test('批量主机回复保留所有字段和时间，损坏、混用、重复和跨区行全部拒绝', () => {
  const page = {
    ...clone,
    documentKey: 'fixture',
    documentAt: 10000,
    hosts: [host, { ...host, id: 'T2机', enabled: false, selected: false, at: 9999, free: 1, cents: null }]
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
    (x: unknown[][]) => (x[1][7] = '其他地区'),
    (x: unknown[][]) => (x[1][4] = 0),
    (x: unknown[][]) => (x[1][6] = true),
    (x: unknown[][]) => (x[1][17] = 10001),
    (x: unknown[][]) => Object.assign(x, { 1: host })
  ]) {
    const msg = wire()
    modify(msg.page.hosts)
    assert.equal(reply(msg), false)
  }
})
test('局部核价保留全表 ID 与选中唯一性，隐藏或错型的目标行不可用，其他行不读详情', async (t) => {
  for (const issue of ['duplicate', 'radio', 'hidden', 'model', 'ok']) {
    const w = install()
    t.after(() => w.close())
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

test('点选初期保留旧摘要时，拦截异步出现的日费、零库存及账号变更', async (t) => {
  for (const issue of ['fee', 'stock', 'account']) {
    const w = install()
    t.after(() => w.close())
    const radio = document.querySelector<HTMLInputElement>('.machine-table input')!
    const label = radio.closest('label')!
    radio.checked = false
    label.setAttribute('aria-checked', 'false')
    radio.onchange = () => {
      label.setAttribute('aria-checked', 'true')
      setTimeout(() => {
        if (issue === 'fee') document.querySelectorAll('.sum .num')[1].textContent = '0.01'
        if (issue === 'stock') document.querySelector('tbody tr')!.children[3].textContent = '1 / 4'
        if (issue === 'account') document.querySelector('.user-info span')!.textContent = 'other'
      }, 30)
    }
    let clicks = 0
    document.querySelector('button')!.onclick = () => clicks++
    await assert.rejects(
      execute(
        {
          op: 'select',
          account: await account(),
          plan,
          expected: { ...host, at: Date.now() },
          documentKey: 'test',
          sourceId: source.id,
          taskId: 'test',
          until: Date.now() + 20000
        },
        new AbortController().signal
      ),
      /日费|库存|账号/
    )
    assert.equal(clicks, 0)
  }
})

test('授权任务到期后，即使行和整机报价均正确也不点击创建', async (t) => {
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

test('主机硬盘栏标注 SSD 不改变免费容量，也不能计入额外可扩容空间', (t) => {
  const w = install(markup.replace('数据盘：20GB', '数据盘：20GB SSD'))
  t.after(() => w.close())
  const row = readClone(list.account).hosts[0]
  assert.equal(row.disk, 20)
  assert.equal(row.expand, 80)
  assert.ok(reasons(row, plan, row.at, 21).some((r) => r.includes('免费盘')))
  verifyQuote(row, plan, row.at, summary())
})

test('同批足量先跳过无报价行，首个有效候选之后不再读价格，仍检查表尾身份及结构', async (t) => {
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
        { op, plan, diskGB: 20, account: await account(), sourceId: source.id, until: Date.now() + 10000 },
        new AbortController().signal
      )
      if (issue === 'ok') {
        const page = await result
        assert.ok(page.kind === 'clone')
        assert.deepEqual(
          page.hosts.map((x) => x.id),
          ['Good机']
        )
        assert.equal(reads, 0)
        assert.equal(valid.querySelector('input')!.checked, false)
      } else await assert.rejects(result, Error, issue)
    }
  }
})

test('金额仅改格式或日费文本重排都不能缩短原报价保护窗口', async (t) => {
  for (const formatted of ['hour', 'day', 'order']) {
    const w = install()
    t.after(() => w.close())
    const radio = document.querySelector<HTMLInputElement>('.machine-table input')!
    const label = radio.closest('label')!
    radio.checked = false
    label.setAttribute('aria-checked', 'false')
    const nums = document.querySelectorAll('.sum .num')
    const sum = document.querySelector('.sum')!
    radio.onchange = () => {
      label.setAttribute('aria-checked', 'true')
      if (formatted === 'hour') nums[0].textContent = '6.4'
      if (formatted === 'day') nums[1].textContent = '0'
      if (formatted === 'order') sum.prepend(sum.lastElementChild!)
      setTimeout(() => (nums[1].textContent = '0.01'), 40)
    }
    await assert.rejects(
      execute(
        {
          op: 'select',
          account: await account(),
          plan,
          expected: { ...host, at: Date.now() },
          documentKey: 'current',
          sourceId: source.id,
          taskId: 'test',
          until: Date.now() + 20000
        },
        new AbortController().signal
      ),
      /日费/
    )
  }
})

test('报价未更新时其他主机持续变化不拖延选机，目标行变化仍重新等稳定', async (t) => {
  const w = install()
  t.after(() => w.close())
  const first = document.querySelector('tbody tr')!
  const radio = first.querySelector('input')!
  const label = first.querySelector('label')!
  radio.checked = false
  label.setAttribute('aria-checked', 'false')
  const other = first.cloneNode(true) as HTMLElement
  other.querySelector('.machineId')!.textContent = 'Other机'
  first.parentElement!.append(other)
  const key = await account()
  let click!: () => void
  const clicked = new Promise<void>((r) => (click = r))
  radio.onchange = () => {
    label.setAttribute('aria-checked', 'true')
    click()
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let ready = false
  const request = execute(
    {
      op: 'select',
      account: key,
      plan,
      expected: { ...host, at: Date.now() },
      documentKey: 'current',
      sourceId: source.id,
      until: Date.now() + 20000
    },
    new AbortController().signal
  ).then(() => (ready = true))
  await clicked
  const tick = async (ms: number) => {
    await new Promise((r) => setImmediate(r))
    t.mock.timers.tick(ms)
    await new Promise((r) => setImmediate(r))
  }
  await tick(60)
  first.children[3].textContent = '3 / 4'
  await tick(55)
  other.children[3].textContent = '0 / 4'
  await tick(60)
  assert.equal(ready, false)
  other.children[3].textContent = '2 / 4'
  await tick(5)
  assert.equal(ready, true)
  await request
})

test('命中前只读复核不重新勾选或点击创建，拒绝掉卡、选择改变及额外日费', async (t) => {
  for (const issue of ['stock', 'lost', 'fee', 'disabled', 'extra', 'form', 'ok']) {
    const w = install()
    t.after(() => w.close())
    if (document.readyState !== 'complete')
      await new Promise((resolve) => w.addEventListener('load',resolve,{ once:true }))
    const row = document.querySelector('tbody tr')!
    if (issue === 'stock') row.children[3].textContent = '0 / 4'
    if (issue === 'fee') document.querySelectorAll('.sum .num')[1].textContent = '9.00'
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

test('足量行优先核价，唯一可选行待报价时仍返回它，其他情况只回传足量诊断', async (t) => {
  const w = install()
  t.after(() => w.close())
  if (document.readyState !== 'complete')
    await new Promise((resolve) => w.addEventListener('load', resolve, { once: true }))
  const first = document.querySelector('tbody tr')!
  const rows = [first]
  for (let i = 2; i <= 5; i++) {
    const row = first.cloneNode(true) as HTMLElement
    row.querySelector('.machineId')!.textContent = 'T' + i + '机'
    row.querySelector('label')!.setAttribute('aria-checked', 'false')
    row.querySelector('input')!.checked = false
    first.parentElement!.append(row)
    rows.push(row)
  }
  rows[0].querySelector('input')!.disabled = true
  rows[1].querySelector('.price span')!.textContent = '待报价'
  rows[2].children[6].textContent = '数据盘：5GB\n可扩容：1000GB'
  rows[3].querySelector('.price span')!.textContent = '￥9.90'
  let reads = 0
  Object.defineProperty(rows[4].querySelector('.price')!, 'innerText', {
    get() {
      ++reads
      return this.textContent
    }
  })
  const cmd = {
    op: 'configure' as const,
    account: await account(),
    plan,
    diskGB: 20,
    sourceId: source.id,
    until: Date.now() + 15000
  }
  const read = () => execute(cmd, new AbortController().signal)
  const available = await read()
  assert.ok(available.kind === 'clone')
  assert.deepEqual(
    available.hosts.map((h) => h.id),
    ['T4机']
  )
  assert.equal(reads, 0)
  rows[3].children[3].textContent = '0 / 4'
  const tail = await read()
  assert.ok(tail.kind === 'clone')
  assert.deepEqual(
    tail.hosts.map((h) => h.id),
    ['T5机']
  )
  rows[4].children[3].textContent = '1 / 4'
  const pending = await read()
  assert.ok(pending.kind === 'clone')
  assert.deepEqual(pending.hosts.map((h) => [h.id, h.cents]), [['T2机', null]])
  rows[1].children[3].textContent = '1 / 4'
  const none = await read()
  assert.ok(none.kind === 'clone')
  assert.equal(none.scanned, 5)
  assert.deepEqual(none.hosts.map((h) => h.id), ['T1机', 'T3机'])
  assert.equal(none.hosts[0].enabled, false)
  assert.equal(none.hosts[1].disk, 5)
  assert.equal(reads, 1, '仅尾行实际成为候选时读取一次单价')
})

test('导航时间仍在未来时，即使报价完全一致也不能认定库存有效', async (t) => {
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

test('有足量可选行时只读候选价格，其他主机与空轮不解析价格', async (t) => {
  const w = install()
  t.after(() => w.close())
  if (document.readyState !== 'complete')
    await new Promise((resolve) => w.addEventListener('load', resolve, { once: true }))
  const first = document.querySelector('tbody tr')!
  first.querySelector('label')!.setAttribute('aria-checked', 'false')
  first.querySelector('input')!.checked = false
  const rows = Array.from({ length: 12 }, (_, i) => {
    const row = i ? (first.cloneNode(true) as HTMLElement) : first
    row.querySelector('.machineId')!.textContent = 'S' + i + '机'
    row.children[3].textContent = i === 11 ? '2 / 4' : '0 / 4'
    if (i) first.parentElement!.append(row)
    return row
  })
  let prices = 0
  for (const row of rows)
    Object.defineProperty(row.querySelector('.price')!, 'innerText', {
      get() {
        ++prices
        return this.textContent
      }
    })
  const g = { account: await account(), plan, sourceId: source.id, diskGB: 20, until: Date.now() + 25000 }
  for (const op of ['inspect', 'configure'] as const) {
    prices = 0
    const page = await execute({ ...g, op }, new AbortController().signal)
    assert.ok(page.kind === 'clone' && page.hosts.length === 1 && page.hosts[0].id === 'S11机')
    assert.equal(prices, 1)
  }
  rows[4].children[3].textContent = '3 / 4'
  rows[4].querySelector('input')!.disabled = true
  rows[11].querySelector('.price span')!.textContent = '未报价'
  prices = 0
  const result = await execute({ ...g, op: 'inspect' }, new AbortController().signal)
  assert.ok(result.kind === 'clone')
  assert.deepEqual(result.hosts.map((h) => h.id), ['S11机'])
  assert.equal(prices, 1)
  assert.equal(result.hosts[0].cents, null)
  for (const row of rows) row.children[3].textContent = '0 / 4'
  const none = await execute({ ...g, op: 'inspect' }, new AbortController().signal)
  assert.ok(none.kind === 'clone')
  assert.equal(none.scanned, 12)
  assert.equal(none.hosts.length, 0)
  assert.equal(prices, 1)
  assert.equal(readClone(list.account).hosts.length, rows.length)
  assert.equal(prices, rows.length + 1)
})

test('多行监控记录逐项还原，错误地区、错误计费、重复编号、残缺快照全部拒绝', () => {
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
      { ...host, at: 11000, id: 'T2机', cents: null, selected: false }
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
  const [region, billing, rows] = JSON.parse(raw)
  for (const invalid of [
    '{',
    null,
    [],
    [region, billing, rows, 0],
    [region, billing, {}],
    [region, billing, job.hosts],
    [region, billing, [rows[0], job.hosts[1]]],
    [region, billing, batch(job).hosts],
    [null, billing, rows],
    [region, [], rows],
    ['异地', billing, rows],
    [region, '包年', rows],
    [region, billing, [rows[1]]],
    [region, billing, [rows[0], rows[0]]],
    [region, billing, [rows[0].slice(1), rows[1]]],
    [region, billing, [rows[0], [...rows[1], null]]],
    [region, billing, Array(2001).fill(rows[0])]
  ])
    assert.throws(() => read(invalid === '{' ? invalid : JSON.stringify(invalid)), /记录不完整/)
  const single = { ...job, hosts: [host] }
  assert.equal(jobSnapshot(single), single)
  const order = { ...job, attempted: 12001 }
  assert.equal(jobSnapshot(order), order)
  assert.throws(() => savedState({ ...state, job: { ...order, hosts: raw } }))
})

test('网页预先勾选的主机不能跳过报价保护，迟到的额外日费拒绝选机且不重复点击', async (t) => {
  const w = install()
  let timer: ReturnType<typeof setTimeout> | undefined
  t.after(() => {
    clearTimeout(timer)
    w.close()
  })
  let clicks = 0
  document.addEventListener('click', () => clicks++)
  const day = document.querySelectorAll('.sum .num')[1]
  const machine = document.querySelector('.machineId')!
  Object.defineProperty(machine, 'innerText', {
    get() {
      timer ??= setTimeout(() => (day.textContent = '0.01'), 40)
      return machine.textContent
    }
  })
  await assert.rejects(
    execute(
      {
        op: 'select',
        account: await account(),
        plan,
        expected: { ...host, at: Date.now() },
        documentKey: 'current',
        sourceId: source.id,
        taskId: 'test',
        until: Date.now() + 20000
      },
      new AbortController().signal
    ),
    /日费/
  )
  assert.equal(clicks, 0)
})

test('小时费先变化时，无论是否在点击期间重建整份账单，都必须拦截延迟日费', async (t) => {
  for (const change of ['sync', 'text', 'hour', 'async', 'split'] as const) {
    const w = install()
    t.after(() => w.close())
    const input = document.querySelector<HTMLInputElement>('.machine-table input')!
    const label = input.closest('label')!
    input.checked = false
    label.setAttribute('aria-checked', 'false')
    const sum = document.querySelector('.sum')!
    const hour = sum.querySelector('.num')!
    hour.textContent = '0.00'
    input.onchange = () => {
      label.setAttribute('aria-checked', 'true')
      const update = () => {
        hour.textContent = '6.40'
        if (change === 'hour') hour.replaceWith(hour.cloneNode(true))
        if (change === 'sync' || change === 'async') sum.replaceWith(sum.cloneNode(true))
        setTimeout(() => (w.document.querySelectorAll('.sum .num')[1].textContent = '0.01'), 45)
      }
      if (change === 'async') queueMicrotask(update)
      else if (change === 'split') setTimeout(update, 180)
      else update()
    }
    await assert.rejects(
      execute(
        {
          op: 'select',
          account: await account(),
          plan,
          expected: { ...host, at: Date.now() },
          documentKey: 'current',
          sourceId: source.id,
          taskId: 'test',
          until: Date.now() + 20000
        },
        new AbortController().signal
      ),
      /日费/,
      change
    )
  }
})

test('整份账单同步替换后仍保留完整报价稳定期、规格及收费检查', async (t) => {
  for (const issue of ['none', 'fee', 'same', 'spec', 'invalid']) {
    const w = install()
    t.after(() => w.close())
    const key = await account()
    const input = document.querySelector<HTMLInputElement>('.machine-table input')!
    const label = input.closest('label')!
    const bill = document.querySelector('.sum')!
    input.checked = false
    label.setAttribute('aria-checked', 'false')
    bill.querySelector('.num')!.textContent = issue === 'same' ? '6.40' : '0.00'
    let notify!: () => void
    const clicked = new Promise<void>((resolve) => (notify = resolve))
    input.onchange = () => {
      label.setAttribute('aria-checked', 'true')
      const fresh = bill.cloneNode(true) as Element
      const numbers = fresh.querySelectorAll('.num')
      numbers[0].textContent = '6.40'
      if (issue === 'fee') numbers[1].textContent = '0.01'
      if (issue === 'invalid') fresh.querySelector('.unit')!.textContent = '/周'
      if (issue === 'spec') document.querySelector('.ins-value')!.textContent = 'TEST GPU * 3卡'
      bill.replaceWith(fresh)
      notify()
    }
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let done = false
    const result = execute(
      {
        op: 'select',
        account: key,
        plan,
        expected: { ...host, at: Date.now() },
        documentKey: 'current',
        sourceId: source.id,
        taskId: 'test',
        until: Date.now() + 20000
      },
      new AbortController().signal
    ).finally(() => (done = true))
    const verify =
      issue === 'none' || issue === 'same'
        ? result.then((page) => assert.ok(page.kind === 'clone' && page.hosts[0].selected))
        : assert.rejects(result, /日费|规格|单位/)
    await clicked
    t.mock.timers.tick(1)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(done, false, issue)
    t.mock.timers.tick(119)
    await verify
    t.mock.timers.reset()
  }
})

test('按量计费的显示与原生选项冲突时不能核价，即使金额和库存仍匹配', (t) => {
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
    assert.throws(() => readClone('fixture'), /计费|选中|选项|状态/)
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

test('数据盘详情浮层由多个按钮共用时不采信其容量', async (t) => {
  const w = install(listMarkup, '/console/instance/list')
  t.after(() => w.close())
  const button = document.querySelector<HTMLButtonElement>('button[ariadescribedby]')!
  const other = button.cloneNode(true)
  document.body.append(other)
  const pop = document.querySelector<HTMLElement>('#el-popper-17')!
  pop.hidden = false
  await assert.rejects(
    execute({ op: 'scan', diskFor: source.id }, new AbortController().signal),
    /引用|归属|标识|唯一|共用/
  )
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

test('当前官网账单包含小时费明细入口和日费问号，严格核实明细之外的费用、单位和顺序', (t) => {
  const w=install()
  t.after(()=>w.close())
  const sum=document.querySelector('.pay-wrap .sum')!
  const [hour, day] = [...sum.children]
  sum.prepend(day)
  day.insertAdjacentHTML('beforeend', '<span class="iconfont icon-wenhao"></span>')
  const tip=document.createElement('span')
  tip.className='price-tooltip'
  tip.textContent='费用明细'
  hour.append(tip)
  assert.equal(summary().hour,640)
  assert.equal(summary().day,0)
  tip.textContent='费用明细 附加 1元'
  assert.throws(summary, /费用/)
  tip.textContent='费用明细'
  tip.className='other'
  assert.throws(summary,/费用/)
  tip.className='price-tooltip'
  tip.innerHTML='<a>费用明细</a>'
  assert.throws(summary,/费用/)
  tip.textContent='费用明细'
  day.append(tip)
  assert.throws(summary,/费用/)
  hour.append(tip)
  hour.append(tip.cloneNode(true))
  assert.throws(summary,/费用/)
  hour.lastElementChild!.remove()
  day.querySelector('.num')!.textContent='0.01'
  assert.throws(()=>verifyQuote({...host,at:Date.now()},plan,Date.now(),summary()), /日费/)
})

test('只有库存错误可携带严格的未点击回执，不能由其他故障或残缺标记解除提交保护', () => {
  const drop = { ok: false, kind: '库存', message: '已掉卡', notClicked: ['task', 'doc'] }
  assert.ok(reply(drop))
  for (const kind of ['网络', '身份', '费用', '登录', '加载', '网页']) assert.ok(!reply({ ...drop, kind }))
  for (const notClicked of [true, [], ['task'], ['task', ''], ['', 'doc'], ['task', 'doc', 'extra']])
    assert.ok(!reply({ ...drop, notClicked }))
})

test('待报价单价和整单跨过首个稳定窗口分批出现，仍能完成一次试选', async (t) => {
  const w = install()
  t.after(() => w.close())
  const row = document.querySelector('tbody tr')!
  const price = row.querySelector('.price span')!
  price.textContent = '待报价'
  const button = row.querySelector('input')!
  button.checked = false
  row.querySelector('label')!.setAttribute('aria-checked','false')
  document.querySelector('.sum .num')!.textContent = '-'
  let clicks = 0
  const timers: ReturnType<typeof setTimeout>[] = []
  t.after(() => timers.forEach(clearTimeout))
  button.onchange = () => {
    ++clicks
    row.querySelector('label')!.setAttribute('aria-checked','true')
    timers.push(setTimeout(() => { price.textContent = '￥3.10' }, 280))
    timers.push(setTimeout(() => {
      const bill = document.querySelector('.pay-wrap')!
      const next = bill.cloneNode(true) as HTMLElement
      next.querySelector('.sum .num')!.textContent = '6.20'
      bill.replaceWith(next)
    }, 490))
  }
  const result = await execute({
    op: 'select', account: await account(), plan, documentKey: 'current', sourceId: source.id,
    expected: { ...host, at: Date.now(), selected: false, cents: null }, until: Date.now() + 10000
  }, new AbortController().signal)
  assert.equal(clicks, 1)
  assert.ok(result.kind === 'clone' && result.hosts[0].cents === 310 && result.hosts[0].selected)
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
  assert.ok(filtered.kind==='clone' && filtered.hosts[0].expand===80 && filtered.hosts[0].cents===null)
  row.cells[5].textContent = 'CUDA：13.2'
  row.cells[4].textContent = '可扩容：80GB'
  const minimal = await run({ ...plan, cuda: '13', minExpand: 80 })
  assert.ok(minimal.kind === 'clone' && minimal.hosts[0].cuda === '13.2' && minimal.hosts[0].expand === 80)
  for (const i of [5,4]) { row.deleteCell(i); header.deleteCell(i) }
  const found = await run()
  assert.ok(found.kind==='clone' && found.hosts.length===1 && found.hosts[0].free===2)
  assert.equal(found.hosts[0].cpu, null)
  for(const patch of [{driver:'600'}, {cuda:'13'}, {minExpand:1}]) await assert.rejects(run({...plan,...patch}), /硬盘|驱动|列/)
  await assert.rejects(execute({ ...cmd, mode:'simulate' }, new AbortController().signal), /每GPU分配|列/)
  row.cells[3].textContent = '9 / 4'
  await assert.rejects(run(), /库存/)
})

test('等待补价时出现日费、掉卡或超时都不能通过，不重选、不点击创建', async (t) => {
  for (const reason of ['费用', '库存', '无报价']) {
    const w = install()
    t.after(() => w.close())
    const row = document.querySelector<HTMLTableRowElement>('tbody tr')!
    const unit = row.querySelector('.price span')!
    unit.textContent = '待报价'
    const sums = document.querySelectorAll('.sum .num')
    let clicks = 0
    document.addEventListener('click', () => { clicks++ })
    const args = { op: 'select' as const, account: await account(), plan,
      expected: { ...host, at: Date.now(), cents: null }, documentKey: 'current', sourceId: source.id,
      until: Date.now() + 10000 }
    const result = execute(args, new AbortController().signal)
    const timer = setTimeout(() => {
      if (reason === '库存') row.cells[3].textContent = '0 / 4'
      if (reason === '费用') {
        unit.textContent = '￥3.20'
        setTimeout(() => { sums[1].textContent = '0.01' }, 75)
      }
    }, 320)
    t.after(() => clearTimeout(timer))
    if (reason === '无报价') await assert.rejects(result, /报价未同步/)
    else await assert.rejects(result, { kind: reason })
    assert.equal(clicks, 0)
  }
})

test('整份费用区域暂时卸载后重新挂载，缺少日费期间不能误用旧账单', async (t) => {
  const w = install()
  t.after(() => w.close())
  const bill = document.querySelector('.sum')!
  const day = bill.querySelectorAll('.num')[1]
  bill.remove()
  const key = await account()
  let ready = false
  day.textContent = '-'
  const timers = [
    setTimeout(() => document.querySelector('.pay-wrap')!.prepend(bill), 260),
    setTimeout(() => { day.textContent = '0.00'; ready = true }, 500)
  ]
  t.after(() => timers.forEach(clearTimeout))
  const result = await execute({
    op: 'select', account:key, plan, sourceId: source.id, documentKey:'current',
    expected:{ ...host, at: Date.now() }, until: Date.now() + 8000
  }, new AbortController().signal)
  assert.ok(ready && result.kind === 'clone' && result.hosts[0].selected)
})

const billExample = '我的会员折扣：9.5折 * 价格计算公式：（原价 - 优惠券优惠金额）× 会员折扣\n' +
  '计费项 原价 优惠金额 最终价格 实例 ￥6.28/时 ￥- 0.00/时 ￥5.97/时 ￥6.28/时\n' +
  '付费数据盘 ￥0.00/日 ￥- 0.00/日 ￥0.00/日 ￥0.00/日'

test('折扣整单精确到分，禁止按一分误差放行、忽略优惠券或复用其他浮层', (t) => {
  const w = install()
  t.after(() => w.close())
  const trigger = document.createElement('span')
  trigger.setAttribute('aria-describedby','rate')
  const tip = document.createElement('div')
  tip.id = 'rate'
  tip.setAttribute('role','tooltip')
  tip.textContent = billExample
  document.body.append(trigger, tip)
  const offer = { ...host, cents:298, discount:[314,95] as [number,number] }
  assert.equal(hourly(offer, 1), 298)
  assert.equal(hourly(offer, 2), 597)
  const accepts = (row: unknown) => reply({
    ok: true, page: { ...clone, documentKey: 'doc', documentAt: 10000, hosts: [row] }
  })
  assert.ok(accepts(offer))
  assert.ok(!accepts({ ...offer, selected: false }))
  for (const discount of [[314, 96], [314, 95, 1], [314, 95.1], [314, 0], null])
    assert.ok(!accepts({ ...offer, discount }))
  assert.equal(hourly({ ...offer, discount:[314,96] }, 2), null)
  assert.equal(hourly({ ...offer, discount:[Number.MAX_SAFE_INTEGER,95] }, 2), null)
  assert.throws(() => verifyQuote({ ...host, cents:298 }, plan, host.at, { ...summary(), hour:597 }))
  verifyQuote(offer, plan, host.at, { ...summary(), hour:597 })
  assert.equal(memberRate(trigger,628,597),95)
  assert.equal(memberRate(trigger,628,598),undefined)
  assert.equal(memberRate(trigger,629,597),undefined)
  for (const text of [billExample + '其他收费', billExample.replace('0.00/时','0.01/时'),
    billExample.replace('0.00/日','0.01/日'), billExample.replace('×','+')]) {
    tip.textContent = text
    assert.equal(memberRate(trigger,628,597),undefined)
  }
  tip.textContent = billExample
  trigger.setAttribute('aria-describedby','other')
  assert.equal(memberRate(trigger,628,597),undefined)
  trigger.setAttribute('aria-describedby','rate')
  tip.after(tip.cloneNode(true))
  assert.equal(memberRate(trigger,628,597),undefined)
})

test('会员价只在单价与整机取整不同的点选阶段读取明细，模拟终检重新核实金额', async (t) => {
  const w = install(markup.replace('￥3.20','￥2.98').replace('￥3.50','￥3.14').replace('6.40','5.97'))
  t.after(() => w.close())
  const trigger = document.createElement('span')
  trigger.className = 'price-tooltip'
  trigger.textContent = '费用明细'
  document.querySelector('.sum .unit')!.after(trigger)
  const tip = document.createElement('div')
  tip.id = 'rate'
  tip.setAttribute('role','tooltip')
  tip.textContent = billExample
  let opens = 0
  trigger.onmouseenter = () => {
    ++opens
    setTimeout(() => {
      trigger.setAttribute('aria-describedby','rate')
      document.body.append(tip)
    }, 90)
  }
  trigger.onmouseleave = () => tip.remove()
  const input = { account:await account(), documentKey:'present', sourceId:source.id,
    plan, until: Date.now()+12000, expected:{...host, cents:298, at:Date.now()} }
  const signal = new AbortController().signal
  const result = await execute({...input, op:'select'},signal)
  assert.ok(result.kind === 'clone')
  const [expected] = result.hosts
  assert.equal(hourly(expected,2),597)
  assert.ok(!tip.isConnected)
  const final = await execute({...input, op:'recheck', expected},signal)
  assert.ok(final.kind === 'clone' && hourly(final.hosts[0],2) === 597)
  assert.equal(opens,1)
  document.querySelector('.sum .num')!.textContent = '5.98'
  await assert.rejects(execute({...input, op:'recheck',expected},signal), {kind:'费用'})
})

test('费用区变化后即使折扣浮层已经出现，也要等待新账单稳定并拦住迟到日费', async (t) => {
  const w = install(markup.replace('￥3.20','￥2.98').replace('￥3.50','￥3.14').replace('6.40','5.97'))
  t.after(() => w.close())
  const trigger = document.createElement('span')
  trigger.className = 'price-tooltip'
  trigger.textContent = '费用明细'
  trigger.setAttribute('aria-describedby','price-id')
  document.querySelector('.sum .unit')!.after(trigger)
  trigger.onmouseenter = () => {
    setTimeout(() => { document.querySelector('.sum .num')!.textContent = '5.97' }, 15)
    setTimeout(() => {
      const tip = document.createElement('div')
      tip.id = 'price-id'
      tip.setAttribute('role','tooltip')
      tip.textContent = billExample
      document.body.append(tip)
    }, 40)
    setTimeout(() => { document.querySelectorAll('.sum .num')[1].textContent = '0.01' }, 90)
  }
  await assert.rejects(execute({
    op:'select', account:await account(), documentKey:'current', sourceId:source.id, plan,
    expected:{...host,cents:298,at:Date.now()},until:Date.now()+6000
  },new AbortController().signal), /日费/)
})

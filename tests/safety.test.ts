import test from 'node:test'
import { diagnostic, CREATE_PROMPT, type Command } from '../src/domain'
import assert from 'node:assert/strict'
import { batch, reply, savedState } from '../src/protocol'
import { money, presets, reasons, validate, verifyQuote } from '../src/filters'
import { account, inspectSafety, readClone, readList, summary } from '../src/content/dom'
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
  assert.ok(reasons({ ...host, driver: '', cuda: '99' }, plan, 10000).includes('CUDA 99 无法核实'))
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
    sourceUntil: Date.now() + 25000,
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

test('业务规格须为可辨认的正数，畸形单位和拼接字段不能产生合格报价', (t) => {
  for (const [from, to] of [
    ['CPU：8核', 'CPU：0核'],
    ['CPU：8核', 'CPU：8核 CPU：1核'],
    ['内存：32GB', '内存：0GB'],
    ['内存：32GB', '内存：32GB/节点'],
    ['数据盘：20GB', '数据盘：0GB'],
    ['可扩容：80GB', '可扩容：80GB 付费'],
    ['16GB', '未知GB'],
    ['16GB', '0GB'],
    ['CUDA：13.2', 'CUDA：13.2beta'],
    ['驱动：600.23.1', '驱动：不明'],
    ['CUDA：13.2', 'CUDA：99.0']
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
  const w = install()
  t.after(() => w.close())
  const first = readClone(list.account)
  t.mock.timers.enable({ apis: ['Date'], now: first.at + 26000 })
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

test('报价延迟同步期间只探测目标行，其他行只在前后两次完整核价时读取', async (t) => {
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
  assert.equal(extraReads, 2)
  assert.ok(result.kind === 'clone' && result.hosts[0].cents === 290 && result.hosts.length === 2)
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
test('付费局部核价仍验证全表 ID、选中控件、可见性和实际型号', async (t) => {
  for (const issue of ['duplicate', 'radio', 'hidden', 'model', 'ok']) {
    const w = install()
    t.after(() => w.close())
    const row = document.querySelector('tbody tr')!.cloneNode(true) as HTMLElement
    if (issue !== 'duplicate') row.querySelector('.machineId')!.textContent = 'Other机'
    if (issue !== 'radio') {
      row.querySelector('input')!.checked = false
      row.querySelector('label')!.setAttribute('aria-checked', 'false')
    }
    if (issue === 'model') row.children[2].textContent = 'Different\n16GB'
    if (issue === 'hidden') row.hidden = true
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

test('来源凭据到期后，即使行和整机报价均正确也不点击创建', async (t) => {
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
        until: Date.now() + 20000,
        sourceUntil: Date.now() - 1,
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
        until: Date.now() + 25000,
        sourceUntil: Date.now() + 50,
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

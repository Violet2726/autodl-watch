import test from 'node:test'
import { CREATE_PROMPT, type Command } from '../src/domain'
import assert from 'node:assert/strict'
import { money, presets, reasons, validate, verifyQuote } from '../src/filters'
import { account, inspectSafety, readClone, readList, summary } from '../src/content/dom'
import { execute } from '../src/content/actions'
import { host, install, listMarkup, markup, plan, source, adaMarkup } from './fixture'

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
  for (const interval of [0.1, 0.5, 0.9, 1, 1.5]) assert.equal(validate({ ...plan, interval }).interval, interval)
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
    all.slice(0, 2)
  )
})
test('硬筛选逐项独立拒绝，禁止合并多台主机的空闲卡', () => {
  assert.deepEqual(reasons(host, plan, 10000), [])
  for (const patch of [
    { free: 1 },
    { free: 5 },
    { enabled: false },
    { cents: null },
    { cents: 0 },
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
test('最低 CUDA 默认 13.0，等于或更高均允许，按版本号逐段比较', () => {
  assert.ok(reasons({ ...host, driver: '', cuda: '99' }, plan, 10000).includes('驱动缺失，CUDA 99 无法核实'))
  assert.equal(plan.cuda, '13.0')
  const accepts = (cuda: string, min = plan.cuda) =>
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
test('读取克隆模板、划线价、日费和整机摘要，禁止额外费用', () => {
  install()
  const c = readClone('fixture')
  assert.equal(c.sourceId, source.id)
  assert.equal(c.copy, false)
  assert.deepEqual({ ...c.hosts[0], at: 10000 }, host)
  const q = summary()
  verifyQuote(host, plan, 10000, q)
  for (const patch of [
    { hour: 641 },
    { day: 1 },
    { hour: null },
    { extra: '20' },
    { gpu: '另一个型号' },
    { memory: '0GB' }
  ])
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
  assert.throws(() => readClone('fixture', { ...g, plan: { ...plan, copy: true } }))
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
  const result = await execute({ ...g, op: 'select', taskId: 'test', expected: fresh }, ctrl.signal)
  assert.equal(result.kind, 'clone')
  assert.equal(submitted, 0)
  await assert.rejects(
    execute({ ...g, op: 'select', taskId: 'test', expected: { ...fresh, cents: 301 } }, ctrl.signal)
  )
  assert.equal(submitted, 0)
})
test('仅针对本次授权的前台选中行，重复、变价或过期均阻断', async () => {
  const w = install()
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
    plan,
    until: Date.now() + 30000,
    expected: { ...host, at: Date.now() }
  }
  await assert.rejects(execute({ ...cmd, expected: { ...cmd.expected, cents: 299 } }, signal))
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
test('报价摘要额外出现收费项时不接受已知两项价格', () => {
  const w = install()
  try {
    document
      .querySelector('.pay-wrap .sum')!
      .insertAdjacentHTML('beforeend', '<span class="pay-mode">其他费用</span><span class="num">9</span>')
    assert.throws(summary, /费用项目/)
  } finally {
    w.close()
  }
})

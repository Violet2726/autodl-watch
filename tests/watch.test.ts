import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { account, readClone } from '../src/content/dom'
import { observeInventory } from '../src/content/watch'
import { sameRow } from '../src/filters'
import { install, source, plan } from './fixture'
import { defaults } from '../src/domain'
function guard() {
  return {
    account: createHash('sha256').update('fixture').digest('hex'),
    sourceId: source.id,
    plan,
    diskGB: 20,
    until: Date.now() + 60000
  }
}
function noStock() {
  document.querySelector('.machine-table tbody tr')!.children[3].textContent = '0 / 4'
  return guard()
}
const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve))

test('小数秒按毫秒调度，0.3 秒在第 300 毫秒到期', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 })
  const w = install()
  let due = 0
  const stop = observeInventory(noStock(), () => assert.fail(), {
    due: Date.now() + 0.3 * 1000,
    run: () => due++
  })
  t.mock.timers.tick(299)
  assert.equal(due, 0)
  t.mock.timers.tick(1)
  assert.equal(due, 1)
  t.mock.timers.tick(5000)
  assert.equal(due, 1)
  stop()
  w.close()
})

test('默认间隔 1 秒，仅发送一次到期信号，延迟唤醒也不补刷', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 })
  const w = install()
  let due = 0
  const stop = observeInventory(noStock(), () => assert.fail('表格未变化'), {
    due: Date.now() + defaults.interval * 1000,
    run: () => due++
  })
  t.mock.timers.tick(999)
  assert.equal(due, 0)
  t.mock.timers.tick(1)
  assert.equal(due, 1)
  t.mock.timers.tick(60000)
  assert.equal(due, 1)
  stop()
  w.close()
})
test('库存变化和停止都会取消当前计时，不重复触发', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 })
  const w = install()
  let due = 0,
    changed = 0
  const arm = () => observeInventory(noStock(), () => changed++, { due: Date.now() + 1000, run: () => due++ })
  const stop = arm()
  t.mock.timers.tick(500)
  document.querySelector('.machine-table tbody tr')!.children[3].textContent = '2 / 4'
  await flush()
  assert.equal(changed, 1)
  stop()
  const cancel = arm()
  cancel()
  t.mock.timers.tick(2000)
  assert.equal(due, 0)
  w.close()
})

test('库存变化在下一轮微任务唤醒，不轮询，不受同批多次更新影响', async () => {
  const w = install()
  let wakes = 0
  const stop = observeInventory(noStock(), () => wakes++)
  const cell = document.querySelector('.machine-table tbody tr')!.children[3]
  cell.textContent = '0 / 4'
  await flush()
  assert.equal(wakes, 0)
  cell.textContent = '1 / 4'
  await flush()
  assert.equal(wakes, 0)
  cell.textContent = '2 / 4'
  await flush()
  assert.equal(wakes, 1)
  cell.textContent = '2 / 4'
  await flush()
  assert.equal(wakes, 1)
  stop()
  w.close()
})
test('并发更新早于注册，监听启动时仍可捕获', () => {
  const w = install()
  let signals = 0
  const before = noStock()
  document.querySelector('.machine-table tbody tr')!.children[3].textContent = '2 / 4'
  observeInventory(before, () => signals++)()
  assert.equal(signals, 1)
  w.close()
})
test('重建表格后能检测新行，停止后无动作', async () => {
  const w = install()
  let signals = 0
  const stop = observeInventory(noStock(), () => signals++)
  const row = document.querySelector('.machine-table tbody tr')!
  const copy = row.cloneNode(true) as HTMLElement
  row.replaceWith(copy)
  await flush()
  assert.equal(signals, 0)
  copy.children[3].textContent = '2 / 4'
  await flush()
  assert.equal(signals, 1)
  stop()
  const cancel = observeInventory(noStock(), () => signals++)
  cancel()
  copy.children[3].textContent = '3 / 4'
  await flush()
  assert.equal(signals, 1)
  w.close()
})
test('仅样式或不相关区域变化不唤醒，未知弹窗触发复核', async () => {
  const w = install()
  let signals = 0
  const stop = observeInventory(noStock(), () => signals++)
  document.querySelector('.machine-table tbody tr')!.className = 'hover'
  document.body.append(document.createElement('aside'))
  await flush()
  assert.equal(signals, 0)
  document.body.insertAdjacentHTML('beforeend', '<div role="dialog">unknown</div>')
  await flush()
  assert.equal(signals, 1)
  stop()
  w.close()
})
test('存储重排字段及扫描时间变化不触发额外复查', () => {
  const w = install()
  const [h] = readClone('fixture').hosts
  const reordered = { ...Object.fromEntries(Object.entries(h).reverse()), at: h.at + 8000 } as typeof h
  assert.ok(sameRow(h, reordered))
  assert.ok(!sameRow(h, { ...h, free: 0 }))
  w.close()
})

test('库存直接变动仅唤醒后台重新读取，不在监听回调内反复解析价格', async (t) => {
  const w = install()
  t.after(() => w.close())
  let wakes = 0,
    reads = 0
  const price = document.querySelector('.price-slot .price')!
  Object.defineProperty(price, 'innerText', {
    get() {
      reads++
      return this.textContent
    }
  })
  const stop = observeInventory(noStock(), () => wakes++)
  const initial = reads
  assert.equal(initial, 0)
  document.querySelector('.machine-table tbody tr')!.children[3].textContent = '3 / 4'
  await flush()
  assert.equal(wakes, 1)
  assert.equal(reads, initial)
  stop()
})
test('账号或路由改变即使库存未变也通知后台复查且不重复唤醒', async (t) => {
  for (const kind of ['account', 'route']) {
    const w = install()
    t.after(() => w.close())
    let calls = 0
    const stop = observeInventory(noStock(), () => calls++)
    if (kind === 'account') document.querySelector('.user-info span')!.textContent = 'another'
    else w.dispatchEvent(new w.Event('popstate'))
    await flush()
    w.dispatchEvent(new w.Event('popstate'))
    assert.equal(calls, 1)
    stop()
  }
})

test('手动切换筛选时即使表格还是旧行也要重新核对，停止后不再监听', async (t) => {
  const w = install()
  t.after(() => w.close())
  let calls = 0
  const stop = observeInventory(noStock(), () => calls++)
  const option = document.querySelector<HTMLInputElement>('.filter-item input[type=checkbox]')!
  option.click()
  await flush()
  assert.equal(calls, 1)
  stop()
  option.click()
  await flush()
  assert.equal(calls, 1)
})

test('库存过期后仍检查账号、来源、弹窗和网络，终止监听后无迟到唤醒', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10000 })
  for (const change of ['account', 'source', 'dialog', 'offline', 'captcha']) {
    const w = install()
    t.after(() => w.close())
    t.mock.timers.tick(30000)
    const guard = { account: await account(), sourceId: source.id, plan, until: Date.now() + 60000 }
    let signals = 0
    const stop = observeInventory(guard, () => signals++)
    await flush()
    assert.equal(signals, 0)
    document.querySelector('tbody tr')!.children[3].textContent = '3 / 4'
    await flush()
    assert.equal(signals, 0, '旧文档从空表变为有卡不应反复唤醒')
    if (change === 'account') document.querySelector('.user-info span')!.textContent = 'other'
    if (change === 'source') document.querySelector('.card .value')!.textContent = 'another'
    if (change === 'dialog') document.body.insertAdjacentHTML('beforeend', '<div role="dialog">未知</div>')
    if (change === 'captcha') document.body.insertAdjacentHTML('beforeend', '<div id="captcha">验证</div>')
    if (change === 'offline') w.dispatchEvent(new w.Event('offline'))
    await flush()
    assert.equal(signals, 1, change)
    stop()
    w.dispatchEvent(new w.Event('offline'))
    assert.equal(signals, 1)
  }
})

test('40 批不足量变化不唤醒，不推迟首次有效库存；同一批中的安全提示仍优先', async (t) => {
  for (const alert of [false, true]) {
    const w = install()
    t.after(() => w.close())
    let wakes = 0
    const stop = observeInventory(noStock(), () => wakes++)
    const cell = document.querySelector('tbody tr')!.children[3]
    for (let i = 0; i < 40; i++) {
      cell.textContent = (i % 2) + ' / 4'
      await flush()
    }
    assert.equal(wakes, 0)
    cell.textContent = alert ? '0 / 4' : '2 / 4'
    if (alert) document.body.insertAdjacentHTML('beforeend', '<div aria-live="assertive">访问频繁</div>')
    await flush()
    assert.equal(wakes, 1)
    stop()
  }
})

test('控件解禁或整表替换会唤醒，已有库存无需先等报价补齐', async (t) => {
  for (const change of ['disabled', 'price', 'replace']) {
    const w = install()
    t.after(() => w.close())
    const label = document.querySelector('tbody label')!
    const price = document.querySelector('.price span')!
    const table = document.querySelector('tbody')!
    const copy = table.cloneNode(true)
    if (change === 'disabled') label.className = 'is-disabled'
    else if (change === 'price') price.textContent = '--'
    else table.replaceChildren()
    let wakes = 0
    const stop = observeInventory(guard(), () => wakes++)
    assert.equal(wakes, Number(change==='price'))
    if (change === 'disabled') label.className = ''
    else if (change === 'price') price.textContent = '￥999.98'
    else table.replaceWith(copy)
    await flush()
    assert.equal(wakes, 1, change)
    stop()
  }
})

test('划线价不遮住有效库存，官网补价不会重复唤醒', async (t) => {
  const w = install()
  t.after(() => w.close())
  const price = document.querySelector<HTMLElement>('.price')!
  price.style.textDecorationLine = 'line-through'
  let wakes = 0
  const stop = observeInventory(guard(), () => wakes++)
  assert.equal(wakes, 1)
  price.style.textDecorationLine = 'none'
  await flush()
  assert.equal(wakes, 1)
  stop()
})

test('只改变可选控件或祖先的属性也能唤醒，初次挂载隐藏的单选框不算库存', async (t) => {
  for (const type of ['style', 'disabled', 'aria-disabled', 'class', 'parent']) {
    const w = install()
    t.after(() => w.close())
    const row = document.querySelector('tbody tr')!
    const el = type === 'parent' ? row : type === 'disabled' ? row.querySelector('input')! : row.querySelector('label')!
    const [key, value] = type === 'style' ? ['style', 'display:none'] :
      type === 'parent' || type === 'class' ? ['class', 'is-disabled'] : [type, 'true']
    el.setAttribute(key, value)
    let wakes = 0
    const stop = observeInventory(guard(), () => wakes++)
    await flush()
    assert.equal(wakes, 0, type)
    el.removeAttribute(key)
    await flush()
    assert.equal(wakes, 1, type)
    stop()
  }
})

test('官网缺货提示还未退场时不会立即反复唤醒，退场后仍可命中', async () => {
  const w = install()
  try {
    document.body.insertAdjacentHTML('beforeend', '<div class="el-message">库存不足</div>')
    let wakes = 0
    const stop = observeInventory(guard(), () => wakes++)
    await flush()
    assert.equal(wakes, 0)
    document.querySelector('.el-message')!.remove()
    await flush()
    assert.equal(wakes, 1)
    stop()
  } finally { w.close() }
})

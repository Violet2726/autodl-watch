import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { addCatalog, lifetime, modelSuggestions, pagePath } from '../src/catalog'
import { observeCatalog } from '../src/content/catalog'
import { execute, until } from '../src/content/actions'
import { account, gpuOptions } from '../src/content/dom'
import { CLONE, LIST, SITE, type Catalog } from '../src/domain'
import { clone, install, list, listMarkup, markup, plan, source } from './fixture'
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function switchGpu(t: TestContext) {
  const w = install()
  t.after(() => w.close())
  if (document.readyState !== 'complete')
    await new Promise((resolve) => w.addEventListener('load', resolve, { once: true }))
  const [old, next] = [...document.querySelectorAll<HTMLInputElement>('.filter-item input[type=checkbox]')]
  next.checked = false
  const row = document.querySelector('tbody tr')!
  const controls: string[] = []
  let signalChange!: () => void
  const first = new Promise<void>((resolve) => {
    signalChange = resolve
  })
  for (const input of [old, next])
    input.addEventListener('change', () => {
      controls.push(input.value)
      signalChange()
    })
  const key = await account()
  const controller = new AbortController()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const request = {
    op: 'configure' as const,
    account: key,
    sourceId: source.id,
    plan: { ...plan, models: [next.value] },
    until: Date.now() + 25000
  }
  const result = execute(request, controller.signal)
  await first
  const tick = async (ms: number) => {
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    t.mock.timers.tick(ms)
    await new Promise<void>((resolve) => queueMicrotask(resolve))
  }
  const update = (id: string) => {
    row.querySelector('.machineId')!.textContent = id
    row.children[2].textContent = next.value + '\n16GB'
  }
  return { controls, update, tick, result, controller, row }
}

test('切换型号后等待新主机行稳定 100 毫秒再继续', async (t) => {
  const { controls, update, tick, result } = await switchGpu(t)
  assert.deepEqual(controls, [plan.models[1]])
  await tick(150)
  update('Z1机')
  await tick(99)
  assert.equal(controls.length, 1)
  await tick(1)
  assert.deepEqual(controls, [plan.models[1], plan.models[0]])
  await tick(150)
  update('Z2机')
  await tick(100)
  const page = await result
  assert.ok(page.kind === 'clone')
  assert.deepEqual(page.models, [plan.models[1]])
  assert.equal(page.hosts[0].id, 'Z2机')
})
test('只改勾选框未更新主机时维持保守等待，暂停后不再点击', async (t) => {
  const { controls, tick, controller, result } = await switchGpu(t)
  await tick(949)
  assert.equal(controls.length, 1)
  controller.abort()
  await assert.rejects(result, /已取消/)
  await tick(10000)
  assert.equal(controls.length, 1)
})
test('表内加载完成直接继续切换，相同编号不需要额外静默期', async (t) => {
  const { controls, row, tick, update, result } = await switchGpu(t)
  const table = row.closest('.machine-table')!
  const mask = document.createElement('div')
  mask.className = 'el-loading-mask'
  mask.getBoundingClientRect = () => new window.DOMRect(0, 0, 500, 180)
  table.append(mask)
  await tick(1200)
  assert.equal(controls.length, 1)
  mask.remove()
  await tick(0)
  assert.equal(controls.length, 2)
  update('Z4机')
  await tick(99)
  assert.equal(controls.length, 2)
  await tick(1)
  const page = await result
  assert.ok(page.kind === 'clone')
  assert.equal(page.hosts[0].id, 'Z4机')
})
test('表外加载和空占位不作为主机表刷新的证据', async (t) => {
  const { controls, tick, controller, result, row } = await switchGpu(t)
  const group = document.querySelector('.select-server .filter-item')!
  group.setAttribute('aria-busy', 'true')
  await tick(120)
  group.removeAttribute('aria-busy')
  row.querySelector('.machineId')!.textContent = ''
  await tick(400)
  assert.equal(controls.length, 1)
  controller.abort()
  await assert.rejects(result, /已取消/)
})
test('DOM 就绪信号提前结束等待，密集变更不无限重置计时，结束后不再回调', async (t) => {
  const w = install()
  t.after(() => w.close())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let probes = 0
  const result = until(
    () => {
      probes++
      return !!document.querySelector('#ready')
    },
    new AbortController().signal,
    5000,
    350
  )
  const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve))
  const el = document.createElement('p')
  el.id = 'ready'
  document.body.append(el)
  await flush()
  for (let i = 0; i < 4; i++) {
    el.textContent = String(i)
    await flush()
    t.mock.timers.tick(10)
  }
  await result
  assert.equal(probes, 2)
  el.remove()
  await flush()
  t.mock.timers.tick(6000)
  assert.equal(probes, 2)
})
test('主机编号更新但型号仍为旧行时禁止交给选机流程', async (t) => {
  const { tick, update, row, result } = await switchGpu(t)
  update('Z1机')
  await tick(100)
  update('Z2机')
  row.children[2].textContent = plan.models[0] + '\n16GB'
  await tick(1000)
  await tick(4500)
  await assert.rejects(result, /主机表未同步/)
})

test('主机表先于型号列表挂载时等待真实选项，不误暂停、不点击', async () => {
  const w = install()
  try {
    const labels = [...document.querySelectorAll('.filter-item input[type=checkbox]')].map(
      (x) => x.parentElement!
    )
    const group = labels[0].parentElement!
    for (const label of labels) label.remove()
    let clicks = 0
    document.addEventListener('click', () => clicks++)
    const request = {
      op: 'configure' as const,
      account: await account(),
      sourceId: source.id,
      plan,
      until: Date.now() + 10000
    }
    const result = execute(request, new AbortController().signal)
    setTimeout(() => group.append(...labels), 200)
    const page = await result
    assert.ok(page.kind === 'clone')
    assert.deepEqual(page.models, plan.models)
    assert.equal(page.hosts.length, 1)
    assert.equal(clicks, 0)
  } finally {
    w.close()
  }
})

test('型号末尾的库存数字可有空格换行，型号本身和复选框值必须一致', () => {
  const w = install()
  try {
    const label = document.querySelector('.filter-item input[type=checkbox]')!.parentElement!
    label.lastChild!.textContent = 'TEST GPU\n( 2 / 4 )'
    assert.equal(gpuOptions()[0].input.value, 'TEST GPU')
    label.lastChild!.textContent = 'TEST GPU D (2/4)'
    assert.throws(() => gpuOptions(), /型号与网页选项不符/)
  } finally {
    w.close()
  }
})

test('型号早于主机表出现时先显示标签，未触发页面操作', async () => {
  const w = install()
  const table = document.querySelector('.machine-table')!
  table.remove()
  let clicks = 0
  document.addEventListener('click', () => clicks++)
  const page = await execute({ op: 'scanReady' }, new AbortController().signal)
  assert.equal(page.kind, 'clone')
  if (page.kind === 'clone') {
    assert.deepEqual(page.choices, plan.models)
    assert.deepEqual(page.hosts, [])
  }
  assert.equal(clicks, 0)
  w.close()
})
test('列表切换到克隆路由时自动发现型号，普通库存数字变化不会重复上报', async () => {
  const w = install(listMarkup, LIST)
  const found: Catalog[] = []
  const stop = observeCatalog((entry) => found.push(entry))
  try {
    await pause(120)
    assert.equal(found.length, 0)
    w.history.pushState({}, '', CLONE + '?id=' + source.id + '&copy_data_disk=1&expand_size=0&ft_sparse=')
    document.body.innerHTML = markup
    await pause(180)
    assert.deepEqual(found[0].choices, plan.models)
    const change = document.querySelector('.filter-item input[type=checkbox]')!.parentElement!
    change.lastChild!.textContent = plan.models[0] + ' (0/4)'
    await pause(160)
    assert.equal(found.length, 1)
    change.parentElement!.insertAdjacentHTML(
      'beforeend',
      '<label><input type="checkbox" value="Test new">Test new (0/8)</label>'
    )
    await pause(180)
    assert.deepEqual(found[1].choices, [...plan.models, 'Test new'])
  } finally {
    stop()
    w.close()
  }
})
test('仅使用同账号同地区最近读到的选项，无缓存回退到该区实例的真实型号', () => {
  const cache = addCatalog([], clone, 10000)
  assert.deepEqual(modelSuggestions(list, source.region, cache, 10001).choices, clone.choices)
  assert.deepEqual(modelSuggestions({ ...list, account: 'different' }, source.region, cache, 10001).choices, [
    source.gpu
  ])
  assert.deepEqual(modelSuggestions(list, '其他区', cache, 10001).choices, [])
  assert.deepEqual(modelSuggestions(list, source.region, cache, 10000 + lifetime).choices, [source.gpu])
  assert.equal(addCatalog(cache, clone, 10002), cache)
  assert.equal(Object.hasOwn(cache[0], 'hosts'), false)
  assert.equal(pagePath(SITE + LIST), LIST)
  assert.equal(pagePath(SITE + CLONE + '?id=test'), CLONE)
  assert.equal(pagePath(SITE + '/login'), undefined)
  assert.equal(pagePath(SITE + '.invalid' + CLONE), undefined)
})

test('慢资源仍在加载时只应用筛选，完成后才读取主机，瞬时库存不作为结果', async (t) => {
  const w = install()
  t.after(() => w.close())
  const cmd = { account: await account(), plan, sourceId: source.id, until: Date.now() + 15000 }
  const signal = new AbortController().signal
  Object.defineProperty(document, 'readyState', { configurable: true, value: 'interactive' })
  const early = await execute({ ...cmd, op: 'configure' }, signal)
  assert.ok(early.kind === 'clone' && early.loading)
  assert.deepEqual(early.hosts, [])
  document.querySelector('tbody tr')!.children[3].textContent = '0 / 4'
  Object.defineProperty(document, 'readyState', { value: 'complete' })
  const final = await execute({ ...cmd, op: 'inspect' }, signal)
  assert.ok(final.kind === 'clone' && !final.loading)
  assert.equal(final.scanned, 1)
  assert.deepEqual(final.hosts, [])
})

test('实例表明确为零条时可读取，搜索中的空结果不算完整列表', async (t) => {
  const w = install(
    listMarkup.replace(/<tbody>.*?<\/tbody>/s, '<tbody></tbody>').replace('共 1 条', '共 0 条'),
    LIST
  )
  t.after(() => w.close())
  const signal = new AbortController().signal
  const empty = await execute({ op: 'scanReady' }, signal)
  assert.ok(empty.kind === 'list' && empty.complete && empty.sources.length === 0)
  document.querySelector('input')!.value = '过滤'
  const filtered = await execute({ op: 'scanReady' }, signal)
  assert.ok(filtered.kind === 'list' && !filtered.complete && filtered.sources.length === 0)
  document.querySelector('.el-pagination__total')!.textContent = '共 1 条'
  await assert.rejects(execute({ op: 'scanReady' }, signal), /加载|就绪/)
})

test('实例页先展示零条占位，核对命令等到真实行，空表也不能忽略验证提示', async (t) => {
  const w = install(listMarkup, LIST)
  t.after(() => w.close())
  const body = document.querySelector('tbody')!
  const row = body.children[0]
  const total = document.querySelector('.el-pagination__total')!
  row.remove()
  total.textContent = '共 0 条'
  setTimeout(() => {
    body.append(row)
    total.textContent = '共 1 条'
  }, 220)
  const signal = new AbortController().signal
  const page = await execute({ op: 'scan' }, signal)
  assert.ok(page.kind === 'list' && page.complete && page.sources[0]?.id === source.id)
  row.remove()
  document.body.insertAdjacentHTML('beforeend', '<div role="alert">访问频繁</div>')
  await assert.rejects(execute({ op: 'scanReady' }, signal), /限制/)
})

test('自动同步阶段的空表和旧型号行只显示型号，任务等待延迟返回的首批主机', async (t) => {
  const w = install()
  t.after(() => w.close())
  if (document.readyState !== 'complete')
    await new Promise((r) => w.addEventListener('load', r, { once: true }))
  const row = document.querySelector('tbody tr')!
  document.querySelector<HTMLInputElement>('.filter-item input[type=checkbox]')!.checked = false
  const signal = new AbortController().signal
  const stale = await execute({ op: 'scanReady' }, signal)
  assert.ok(stale.kind === 'clone' && stale.loading && !stale.hosts.length)
  const manual = await execute({ op: 'scan' }, signal)
  assert.ok(manual.kind === 'clone' && manual.loading && !manual.hosts.length)
  row.remove()
  const pending = await execute({ op: 'scanReady' }, signal)
  assert.ok(pending.kind === 'clone' && !pending.hosts.length && pending.choices.length === 2)
  const cmd = {
    account: await account(),
    plan: { ...plan, models: [plan.models[1]] },
    sourceId: source.id,
    until: Date.now() + 15000
  }
  setTimeout(() => {
    row.children[2].textContent = plan.models[1] + '\n16GB'
    document.querySelector('tbody')!.append(row)
  }, 1100)
  const final = await execute({ op: 'configure', ...cmd }, signal)
  assert.ok(final.kind === 'clone' && !final.loading && final.hosts[0]?.gpu === plan.models[1])
})

test('先同步主机 ID 再同步 GPU 时等待同一批行更新完成，不重做筛选', async (t) => {
  const { controls, update, tick, row, result } = await switchGpu(t)
  update('Z1机')
  await tick(100)
  update('Z2机')
  row.children[2].textContent = plan.models[0] + '\n16GB'
  await tick(150)
  await tick(250)
  row.children[2].textContent = plan.models[1] + '\n16GB'
  await tick(100)
  const page = await result
  assert.ok(page.kind === 'clone' && page.hosts[0]?.gpu === plan.models[1])
  assert.deepEqual(controls, [plan.models[1], plan.models[0]])
})

test('实例总数已归零但旧行未卸载时，不继续把旧行作为可用来源', async (t) => {
  const w = install(listMarkup.replace('共 1 条', '共 0 条'), LIST)
  t.after(() => w.close())
  const signal = new AbortController().signal
  await assert.rejects(execute({ op: 'scanReady' }, signal), /同步|就绪/)
  setTimeout(() => {
    document.querySelector('.el-pagination__total')!.textContent = '共 1 条'
  }, 140)
  const current = await execute({ op: 'scan' }, signal)
  assert.ok(current.kind === 'list' && current.complete && current.sources.length === 1)
})

test('加载遮罩消失前的等待时长不能充当空表已稳定的依据', async (t) => {
  const w = install()
  t.after(() => w.close())
  if (document.readyState !== 'complete')
    await new Promise((r) => w.addEventListener('load', r, { once: true }))
  const row = document.querySelector('tbody tr')!
  row.remove()
  const table = document.querySelector('.machine-table')!
  const mask = document.createElement('div')
  mask.className = 'el-loading-mask'
  mask.getBoundingClientRect = () => new w.DOMRect(0, 0, 700, 200)
  const guard = { account: await account(), sourceId: source.id, plan, until: Date.now() + 25000 }
  setTimeout(() => table.append(mask), 150)
  setTimeout(() => mask.remove(), 2750)
  setTimeout(() => table.querySelector('tbody')!.append(row), 3020)
  const result = await execute({ ...guard, op: 'configure' }, new AbortController().signal)
  assert.ok(result.kind === 'clone' && result.hosts[0]?.id === 'T1机')
})

test('已选旧型号换到八个目标时按先加后减逐项等待，每项只点击一次', async (t) => {
  const w = install()
  t.after(() => w.close())
  if (document.readyState !== 'complete')
    await new Promise((resolve) => w.addEventListener('load', resolve, { once: true }))
  const [old, next] = document.querySelectorAll<HTMLInputElement>('.filter-item input[type=checkbox]')
  const models = Array.from({ length: 8 }, (_, i) => 'M' + i)
  next.parentElement!.remove()
  const labels = old.parentElement!.parentElement!
  for (const value of models)
    labels.insertAdjacentHTML(
      'beforeend',
      '<label><input type="checkbox" value="' + value + '">' + value + ' (0/4)</label>'
    )
  const changed: string[] = []
  for (const input of labels.querySelectorAll('input'))
    input.onchange = () => {
      changed.push(input.value)
      const mask = document.createElement('div')
      mask.className = 'el-loading-mask'
      mask.getBoundingClientRect = () => new w.DOMRect(0, 0, 320, 50)
      document.querySelector('.machine-table')!.append(mask)
      setTimeout(() => {
        document.querySelector('tbody tr')!.children[2].textContent = models[0] + '\n16GB'
        mask.remove()
      }, 10)
    }
  const result = await execute(
    {
      op: 'configure',
      plan: { ...plan, models },
      account: await account(),
      sourceId: source.id,
      until: Date.now() + 25000
    },
    new AbortController().signal
  )
  assert.ok(result.kind === 'clone')
  assert.deepEqual(changed, [...models, old.value])
  assert.deepEqual(result.models, models)
})

test('首批已有可用型号，稍后才挂载目标型号时不误判为不支持', async (t) => {
  const w = install()
  t.after(() => w.close())
  if (document.readyState !== 'complete')
    await new Promise((resolve) => w.addEventListener('load', resolve, { once: true }))
  const second = document.querySelectorAll('.filter-item input[type=checkbox]')[1].parentElement!
  const group = second.parentElement!
  second.remove()
  let clicks = 0
  document.addEventListener('click', () => clicks++)
  setTimeout(() => group.append(second), 150)
  const result = await execute(
    { op: 'configure', account: await account(), plan, sourceId: source.id, until: Date.now() + 15000 },
    new AbortController().signal
  )
  assert.ok(result.kind === 'clone' && result.models.length === 2)
  assert.equal(clicks, 0)
})

test('自动绑定只取主机行数，用户打开主机时才读完整库存，手动刷新仍返回完整行', async (t) => {
  const w = install()
  t.after(() => w.close())
  const price = document.querySelector('.price')!
  let reads = 0
  Object.defineProperty(price, 'innerText', { get() { reads++; return this.textContent } })
  const signal = new AbortController().signal
  const table = document.querySelector('.machine-table')!
  const parent = table.parentElement!
  table.remove()
  for (const summary of [true, undefined] as const) {
    const pending = await execute({ op: 'scanReady', summary }, signal)
    assert.ok(pending.kind === 'clone' && pending.loading)
    assert.equal(pending.scanned, summary ? 0 : undefined)
  }
  parent.append(table)
  const compact = await execute({ op: 'scanReady', summary: true }, signal)
  assert.ok(compact.kind === 'clone' && compact.scanned === 1 && !compact.hosts.length)
  assert.deepEqual(compact.models, plan.models)
  assert.equal(reads, 0)
  for (const op of ['scanReady', 'scan'] as const) {
    const details = await execute({ op }, signal)
    assert.ok(details.kind === 'clone' && details.hosts[0].free === 2 && !details.scanned)
  }
  assert.equal(reads, 0)
})

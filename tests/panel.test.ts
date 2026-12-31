import { scope } from '../src/authorization'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { clone, list, source, plan, host } from './fixture'
import type { State, Job } from '../src/domain'
const manifest = JSON.parse(readFileSync('dist/manifest.json', 'utf8'))
test('仓库按钮仅在点击时打开固定地址，保持当前页面和草稿', async () => {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), { runScripts: 'outside-only' }).window
  const opened: { url: string; active: boolean }[] = []
  Object.assign(w, {
    chrome: {
      tabs: { create: async (opts: { url: string; active: boolean }) => opened.push(opts) },
      storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
      runtime: { getManifest: () => manifest }
    }
  })
  try {
    w.eval(readFileSync('dist/panel.js', 'utf8'))
    await new Promise<void>((r) => setTimeout(r, 10))
    assert.equal(opened.length, 0)
    const field = w.document.querySelector<HTMLTextAreaElement>('#models')!
    const link = w.document.querySelector<HTMLButtonElement>('#about #repo')!
    field.value = 'RTX 5090'
    assert.match(link.getAttribute('aria-label') ?? '', /GitHub/)
    assert.equal(link.querySelector('img')?.getAttribute('src'), 'github.svg')
    link.click()
    await new Promise<void>((r) => setTimeout(r, 0))
    assert.equal(opened.length, 1)
    assert.equal(opened[0].url, 'https://github.com/Violet2726/autodl-watch')
    assert.equal(opened[0].active, false)
    assert.match(link.textContent, /GitHub/)
    assert.equal(field.value, 'RTX 5090')
  } finally {
    w.close()
  }
})
test('打包侧栏默认模拟，显示来源和网页主机，隔离 HTML，禁止自动创建', async () => {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), {
    runScripts: 'outside-only',
    url: 'https://extension.invalid/'
  }).window
  let onChange!: (changes: object, area: string) => void
  const sent: unknown[] = []
  const state: State = { logs: [], revision: 1, presets: [], bind: { at: 10000, tab: 2, page: list } }
  Object.assign(w, {
    chrome: {
      storage: {
        local: { get: async () => ({ state }) },
        onChanged: {
          addListener: (f: typeof onChange) => {
            onChange = f
          }
        }
      },
      runtime: {
        getManifest: () => manifest,
        sendMessage: async (m: { op: string }) => {
          if (m.op === 'draft') return { ok: true }
          sent.push(m)
          return { ok: true }
        }
      }
    }
  })
  try {
    w.eval(readFileSync('dist/panel.js', 'utf8'))
    await new Promise<void>((r) => setTimeout(r, 15))
    const node = (id: string) => w.document.getElementById(id) as HTMLInputElement
    assert.equal(w.document.querySelector('#modes .active')?.textContent, '模拟检查')
    assert.equal(node('version').textContent, 'v' + (manifest.version_name ?? manifest.version))
    assert.equal(node('confirmOnce'), null)
    assert.equal(node('interval').value, '1')
    assert.equal(node('cuda').value, '')
    assert.equal(node('copy').checked, true)
    assert.ok(!node('waitChoice').hidden && node('oneRound').checked)
    node('untilStock').click()
    assert.ok(!node('consent').hidden && node('start').disabled && node('authorization').hidden)
    assert.match(node('start').textContent!, /模拟.*持续等卡/)
    node('permission').click()
    assert.ok(!node('start').disabled)
    w.document.querySelector<HTMLButtonElement>('[data-mode=once]')!.click()
    assert.ok(node('consent').hidden && !node('waitChoice').hidden)
    assert.ok(!node('authorization').hidden)
    assert.equal(node('payConsent').disabled, false)
    assert.match(node('authorization').textContent!, /允许在后台创建并开机，按官网实际计费，扩展不核价/)
    assert.match(node('authorization').textContent!, /兼容提示/)
    assert.ok(node('untilStock').checked)
    assert.match(node('scope').textContent!, /持续等卡，最长 120 分钟/)
    assert.match(node('grantText').textContent!, /每 1 秒监测/)
    assert.match(node('start').textContent!, /持续等卡/)
    assert.equal(node('payConsent').checked, false)
    assert.equal(node('start').disabled, true)
    node('payConsent').click()
    node('start').click()
    assert.equal(sent.length, 0)
    node('oneRound').click()
    assert.match(node('scope').textContent!, /只检查一轮/)
    assert.doesNotMatch(node('grantText').textContent!, /监测/)
    assert.match(node('start').textContent!, /只查一轮/)
    assert.ok(!node('payConsent').checked && node('start').disabled)
    node('untilStock').click()
    node('interval').value = '45'
    node('interval').dispatchEvent(new w.Event('input', { bubbles: true }))
    assert.equal(node('permission').checked, false)
    assert.match(node('scope').textContent!, /持续等卡/)
    assert.match(node('grantText').textContent!, /每 45 秒监测/)
    assert.ok(!node('payConsent').checked && node('start').disabled)
    node('interval').value = '0.5'
    node('minutes').value = '19'
    node('failures').value = '3'
    node('saveRun').click()
    await new Promise<void>((r) => setTimeout(r, 5))
    assert.deepEqual(JSON.parse(JSON.stringify(sent.pop())), {
      channel: 'watch-panel',
      op: 'settings',
      revision: 1,
      input: { interval: 0.5, minutes: 19, failures: 3 }
    })
    node('resetRun').click()
    await new Promise<void>((r) => setTimeout(r, 5))
    assert.equal(node('interval').value, '1')
    sent.pop()
    w.document.querySelector<HTMLButtonElement>('[data-mode=watch]')!.click()
    assert.ok(node('waitChoice').hidden && !node('consent').hidden && node('start').disabled)
    node('permission').click()
    assert.ok(!node('start').disabled)
    w.document.querySelector<HTMLButtonElement>('[data-mode=simulate]')!.click()
    assert.ok(!node('permission').checked)
    assert.match(node('start').textContent!, /仅一轮/)
    assert.equal(node('source').value, source.id)
    assert.equal(node('region').value, source.region)
    assert.ok(node('minExpand'))
    node('start').click()
    await new Promise<void>((r) => setTimeout(r, 15))
    assert.equal(sent.length, 1)
    assert.equal((sent[0] as { input: { mode: string } }).input.mode, 'simulate')
    assert.equal((sent[0] as { input: { plan: { copy: boolean } } }).input.plan.copy, true)
    onChange(
      {
        state: {
          newValue: {
            ...state,
            revision: 2,
            bind: {
              tab: 3,
              at: 11000,
              page: { ...clone, hosts: [{ ...clone.hosts[0], driver: '<script>no</script>' }] }
            }
          }
        }
      },
      'local'
    )
    assert.equal(node('total').textContent, '1')
    assert.equal(node('rows').children.length, 0)
    w.document.querySelector<HTMLButtonElement>('[data-view=hosts]')!.click()
    assert.match(node('rows').textContent!, /当时匹配/)
    assert.match(node('snapshot').textContent!, /历史快照/)
    assert.equal(node('rows').querySelector('script'), null)
    assert.ok(node('copy').disabled)
    onChange({ state: { newValue: { ...state, revision: 3, logs: [false] } } }, 'local')
    assert.ok(node('start').disabled && node('settings').disabled && node('forget').disabled)
    assert.match(node('notice').textContent!, /本地记录无法核实/)
    node('count').dispatchEvent(new w.Event('input', { bubbles: true }))
    assert.ok(node('start').disabled)
    onChange({ state: { newValue: { ...state, revision: 4 } } }, 'local')
    assert.ok(!node('settings').disabled && !node('start').disabled)
  } finally {
    w.close()
  }
})
test('新开面板加载自定义运行设置，不继承过往付费或刷新许可', async () => {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), {
    runScripts: 'outside-only',
    url: 'https://extension.invalid/'
  }).window
  const settings = { interval: 0.3, minutes: 17, failures: 4 }
  Object.assign(w, {
    chrome: {
      runtime: { getManifest: () => manifest },
      storage: {
        local: { get: async () => ({ state: { logs: [], presets: [], revision: 0, settings } }) },
        onChanged: { addListener: () => {} }
      }
    }
  })
  try {
    w.eval(readFileSync('dist/panel.js', 'utf8'))
    await new Promise<void>((r) => setTimeout(r, 10))
    const node = (id: string) => w.document.getElementById(id) as HTMLInputElement
    for (const [key, value] of Object.entries(settings)) assert.equal(node(key).value, String(value))
    assert.ok(!node('permission').checked && !node('payConsent').checked)
    assert.equal(w.document.querySelector('#modes .active')?.textContent, '模拟检查')
  } finally {
    w.close()
  }
})
test('面板打开、页面加载、切换标签后自动读取，已有自选型号不被覆盖', async () => {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), {
    runScripts: 'outside-only',
    url: 'https://extension.invalid/'
  }).window
  const wait = () => new Promise<void>((r) => setTimeout(r, 160))
  let notify!: (changes: object, area: string) => void
  let activated!: () => void, updated!: (id: number, c: object, t: object) => void
  let count = 0
  const state: State = { revision: 0, logs: [], presets: [] }
  const ops: string[] = []
  Object.assign(w, {
    chrome: {
      storage: {
        local: { get: async () => ({ state }) },
        onChanged: {
          addListener: (fn: typeof notify) => {
            notify = fn
          }
        }
      },
      tabs: {
        onActivated: {
          addListener: (fn: typeof activated) => {
            activated = fn
          },
          removeListener: () => {}
        },
        onUpdated: {
          addListener: (fn: typeof updated) => {
            updated = fn
          },
          removeListener: () => {}
        }
      },
      runtime: {
        getManifest: () => manifest,
        sendMessage: async (m: { op: string }) => {
          ops.push(m.op)
          if (m.op === 'draft') return { ok: true }
          count++
          notify(
            { state: { newValue: { ...state, revision: count, bind: { at: count, tab: 2, page: clone } } } },
            'local'
          )
          return { ok: true }
        }
      }
    }
  })
  try {
    w.eval(readFileSync('dist/panel.js', 'utf8'))
    await wait()
    const field = w.document.querySelector<HTMLTextAreaElement>('#models')!
    assert.equal(w.document.querySelectorAll('#available button').length, clone.choices.length)
    assert.equal(field.value, clone.models.join(', '))
    w.document.querySelector<HTMLButtonElement>('#available button')!.click()
    assert.equal(field.value, clone.models[1])
    activated()
    activated()
    await wait()
    updated(2, { status: 'complete' }, { active: true })
    await wait()
    assert.equal(field.value, clone.models[1])
    assert.deepEqual(ops, ['autoScan', 'draft', 'autoScan', 'autoScan'])
  } finally {
    w.close()
  }
})
test('从列表导航到克隆页，启动期间丢失的切页事件在一轮结束后自动补读', async () => {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), { runScripts: 'outside-only' }).window
  const state: State = { revision: 1, logs: [], presets: [], bind: { at: 1, tab: 1, page: list } }
  const job: Job = {
    id: 'single',
    mode: 'simulate',
    phase: 'NAVIGATING',
    plan,
    source,
    account: list.account,
    sourceId: source.id,
    listTab: 1,
    tab: 2,
    baseline: [source.id],
    baselineComplete: true,
    started: 5,
    until: 120005,
    next: 0,
    last: 0,
    waitForStock: false,
    checks: 0,
    errors: 0,
    reason: '进入克隆页',
    hosts: [],
    lastError: ''
  }
  let changed!: (event: object, area: string) => void, activated!: () => void
  const emit = () => changed({ state: { newValue: structuredClone(state) } }, 'local')
  const sent: { op: string; input?: { tab: number; permission: boolean } }[] = []
  let onClone = false
  const stub = { addListener: () => {}, removeListener: () => {} }
  Object.assign(w, {
    chrome: {
      storage: {
        local: { get: async () => ({ state: structuredClone(state) }) },
        onChanged: {
          addListener: (fn: typeof changed) => {
            changed = fn
          }
        }
      },
      tabs: {
        onActivated: {
          ...stub,
          addListener: (fn: typeof activated) => {
            activated = fn
          }
        },
        onUpdated: stub
      },
      runtime: {
        getManifest: () => manifest,
        sendMessage: async (m: (typeof sent)[number]) => {
          sent.push(m)
          if (m.op === 'autoScan' && onClone) {
            state.bind = { at: 10, tab: 2, page: clone }
            state.revision++
            emit()
          }
          if (m.op === 'start' && !onClone) {
            state.job = job
            state.revision++
            emit()
            onClone = true
            activated()
            job.phase = 'STOPPED'
            job.checks = 1
            job.last = 9
            job.ended = 10
            job.reason = '模拟只查一轮，未提交'
            state.revision++
            emit()
          }
          return { ok: true }
        }
      }
    }
  })
  try {
    w.eval(readFileSync('dist/panel.js', 'utf8'))
    const node = (id: string) => w.document.getElementById(id) as HTMLInputElement
    await new Promise((r) => setTimeout(r, 10))
    node('start').click()
    await new Promise((r) => setTimeout(r, 180))
    assert.equal(sent.filter((x) => x.op === 'start').length, 1)
    assert.match(node('connected').textContent!, /#2 · 克隆选机/)
    assert.equal(node('copy').disabled, true)
    w.document.querySelector<HTMLButtonElement>('[data-mode=once]')!.click()
    assert.match(node('modeBadge').textContent!, /上次 · 模拟检查/)
    assert.match(node('scope').textContent!, /持续等卡/)
    assert.ok(!node('payConsent').checked)
    w.document.querySelector<HTMLButtonElement>('[data-mode=simulate]')!.click()
    node('start').click()
    assert.equal(sent.at(-1)?.input?.tab, 2)
    assert.equal(sent.at(-1)?.input?.permission, false)
  } finally {
    w.close()
  }
})
test('运行参数和核对结果独立显示，重新绑定和结束任务不覆盖输入中的草稿', async () => {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), { runScripts: 'outside-only' }).window
  const state: State = { revision: 1, logs: [], presets: [], bind: { at: 1, tab: 2, page: clone } }
  let changed!: (event: object, area: string) => void
  Object.assign(w, {
    chrome: {
      storage: {
        local: { get: async () => ({ state }) },
        onChanged: {
          addListener: (f: typeof changed) => {
            changed = f
          }
        }
      },
      runtime: { getManifest: () => manifest }
    }
  })
  const node = (id: string) => w.document.getElementById(id) as HTMLInputElement
  const update = (job: Job, at: number, page = list) =>
    changed(
      {
        state: { newValue: { ...state, revision: at, job, bind: { at, tab: 9, page, reviewFor: job.id } } }
      },
      'local'
    )
  try {
    w.eval(readFileSync('dist/panel.js', 'utf8'))
    await new Promise((r) => setTimeout(r, 10))
    for (const [id, value] of [
      ['models', '用户型号'],
      ['count', '4'],
      ['interval', '0.2'],
      ['cuda', '13.1']
    ]) {
      node(id).value = value
      node(id).dispatchEvent(new w.Event('input', { bubbles: true }))
    }
    const j: Job = {
      id: 'task',
      phase: 'VERIFYING',
      mode: 'once',
      account: list.account,
      sourceId: source.id,
      source,
      plan,
      listTab: 1,
      tab: 2,
      baseline: [source.id],
      baselineComplete: true,
      started: 10000,
      last: 10001,
      attempted: 10002,
      authorization: {
        task: 'task',
        scope: scope(list.account, source.id, plan, false),
        issued: 10000,
        acceptPlatformRate: true,
        platformAllowed: true
      },
      next: 0,
      until: 10000 + plan.minutes * 60000,
      waitForStock: false,
      checks: 1,
      errors: 0,
      reason: '待核对',
      hosts: [host],
      picked: host,
      lastError: ''
    }
    update(j, 4)
    assert.ok(!node('settings').hidden && !node('settings').disabled && !node('controls').hidden)
    assert.ok(!node('modes').hidden && !node('start').disabled)
    w.document.querySelector<HTMLButtonElement>('[data-mode=once]')!.click()
    assert.equal(node('start').textContent, '核对上次抢卡结果')
    assert.ok(node('authorization').hidden)
    assert.ok(!node('acknowledge').hidden)
    node('acknowledge').click()
    assert.equal(node('phase').textContent, '待人工核对')
    assert.ok(node('report').hasAttribute('open'))
    assert.doesNotMatch(node('pick').textContent!, /¥|报价|日费/)
    assert.match(node('pick').textContent!, /TEST GPU × 2/)
    assert.ok(!node('confirmedFailure').hidden && node('record').hidden)
    const target = { ...source, id: 'testtarget-87654321', machine: host.id }
    const unrelated = { ...source, id: 'unrelatedx-00000001' }
    update(j, 5, { ...list, sources: [source, unrelated] })
    assert.ok(!node('confirmedFailure').hidden && node('record').hidden)
    update(j, 6, { ...list, sources: [source, unrelated, target] })
    assert.ok(node('confirmedFailure').hidden && !node('record').hidden)
    assert.match(node('record').textContent!, /testtarget-87654321/)
    update(j, 7, { ...list, sources: [source, target, { ...target, id: 'anotherttt-00000002' }] })
    assert.ok(node('confirmedFailure').hidden && node('record').hidden)
    assert.ok(!node('acknowledge').hidden)
    update(j, 8, { ...list, complete: false })
    assert.ok(node('confirmedFailure').hidden && node('record').hidden)
    update({ ...j, phase: 'RECORDED', ended: 10003, result: { id: target.id, status: target.status } }, 9)
    assert.match(node('outcome').textContent!, /testtarget-87654321/)
    assert.ok(!node('settings').hidden && !node('controls').hidden)
    assert.equal(w.document.querySelector('#modes .active')?.textContent, '模拟检查')
    assert.deepEqual(
      ['models', 'count', 'interval', 'cuda'].map((k) => node(k).value),
      ['用户型号', '4', '0.2', '13.1']
    )
  } finally {
    w.close()
  }
})

test('自动读取不重建正在编辑的方案、来源和隐藏页，修改条件后重新打开主机页才更新', async (t) => {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), {
    runScripts: 'outside-only',
    pretendToBeVisual: true
  }).window
  t.after(() => w.close())
  const state: State = {
    revision: 1,
    logs: [],
    presets: [{ name: '训练', plan }],
    bind: { at: 1, tab: 1, page: clone }
  }
  let change!: (event: object, area: string) => void
  const emit = () => {
    state.revision++
    change({ state: { newValue: structuredClone(state) } }, 'local')
  }
  let timers = 0
  const timer = w.setTimeout
  w.setTimeout = (...args: Parameters<typeof timer>) => {
    timers++
    return timer(...args)
  }
  Object.assign(w, {
    chrome: {
      runtime: { getManifest: () => manifest },
      storage: {
        local: { get: async () => ({ state: structuredClone(state) }) },
        onChanged: { addListener: (cb: typeof change) => (change = cb) }
      }
    }
  })
  w.eval(readFileSync('dist/panel.js', 'utf8'))
  await new Promise<void>((r) => setImmediate(r))
  const node = (k: string) => w.document.getElementById(k) as HTMLInputElement
  const view = (k: string) => w.document.querySelector<HTMLButtonElement>('[data-view=' + k + ']')!.click()
  const option = node('presets').lastChild,
    identity = node('source').lastChild
  const draft = node('models')
  draft.value = '手动输入'
  draft.dispatchEvent(new w.Event('input', { bubbles: true }))
  draft.focus()
  draft.setSelectionRange(1, 3)
  for (let i = 2; i < 25; i++) {
    state.bind!.at = i
    emit()
  }
  assert.equal(node('presets').lastChild, option)
  assert.equal(node('source').lastChild, identity)
  assert.equal(w.document.activeElement, draft)
  assert.equal(draft.selectionStart, 1)
  assert.equal(draft.selectionEnd, 3)
  assert.equal(node('rows').childElementCount, 0)
  assert.equal(node('entries').childElementCount, 0)
  assert.equal(timers, 0)
  view('hosts')
  assert.match(node('rows').textContent!, /型号不符/)
  const first = node('rows').firstChild
  emit()
  assert.equal(node('rows').firstChild, first)
  view('task')
  draft.value = plan.models[0]
  draft.dispatchEvent(new w.Event('input', { bubbles: true }))
  view('hosts')
  assert.match(node('rows').textContent!, /当时匹配/)
  assert.match(node('snapshot').textContent!, /历史快照/)
})
test('来源暂时不可见时保留同账号选择，拒绝未关机来源、尚未就绪的表格与非法草稿', async (t) => {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), { runScripts: 'outside-only' }).window
  t.after(() => w.close())
  const second = { ...source, id: 'bbbbbbbbbb-87654321', status: '运行中' }
  const page = { ...list, sources: [second, source] }
  const state: State = { revision: 1, logs: [], presets: [], bind: { at: 1, tab: 1, page } }
  let changed!: (event: object, area: string) => void
  Object.assign(w, {
    chrome: {
      runtime: { getManifest: () => manifest },
      storage: {
        local: { get: async () => ({ state: structuredClone(state) }) },
        onChanged: { addListener: (cb: typeof changed) => (changed = cb) }
      }
    }
  })
  w.eval(readFileSync('dist/panel.js', 'utf8'))
  await new Promise<void>((resolve) => setImmediate(resolve))
  const node = (k: string) => w.document.getElementById(k) as HTMLInputElement
  const choose = (id: string) => {
    node('source').value = id
    node('source').dispatchEvent(new w.Event('change'))
  }
  const bind = (b?: State['bind']) =>
    changed({ state: { newValue: { ...state, revision: ++state.revision, bind: b } } }, 'local')
  assert.equal(node('source').value, source.id)
  bind({ at: 2, tab: 1, page: { ...list, sources: [] } })
  assert.match(node('blocked').textContent!, /当前列表没有实例/)
  assert.ok(node('source').disabled && node('start').disabled)
  assert.ok(node('sourcePicker').hidden && node('copySwitch').hidden)
  assert.equal(node('sourceState').textContent, '列表为空')
  bind(state.bind)
  assert.ok(!node('sourcePicker').hidden && !node('copySwitch').hidden)
  choose(second.id)
  assert.ok(node('start').disabled)
  assert.match(node('blocked').textContent!, /未关机/)
  choose(source.id)
  assert.ok(!node('start').disabled)
  bind()
  assert.ok(node('start').disabled)
  bind(state.bind)
  assert.equal(node('source').value, source.id)
  bind({ at: 4, tab: 1, page: { ...list, sources: [{ ...second, status: '已关机' }] } })
  assert.equal(node('source').value, '')
  assert.ok(node('start').disabled)
  assert.match(node('blocked').textContent!, /上次来源/)
  bind({ at: 6, tab: 3, page: { ...clone, sourceId: second.id } })
  assert.equal(node('source').value, second.id)
  bind(state.bind)
  assert.equal(node('source').value, source.id)
  bind({ at: 10, tab: 2, page: { ...clone, hosts: [], loading: true } })
  assert.ok(node('start').disabled)
  assert.match(node('blocked').textContent!, /主机表/)
  bind({ at: 11, tab: 2, page: clone })
  assert.ok(!node('start').disabled)
  node('count').value = ''
  node('count').dispatchEvent(new w.Event('input', { bubbles: true }))
  assert.ok(node('start').disabled)
  assert.match(node('blocked').textContent!, /GPU/)
  bind({ at: 12, tab: 4, page: { ...page, account: 'b'.repeat(64) } })
  assert.equal(node('source').value, '')
})

test('保存方案时先验证名称，回执早于存储事件也能选中，新草稿不被其他面板的更新覆盖', async (t) => {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), { runScripts: 'outside-only' }).window
  t.after(() => w.close())
  const state: State = { revision: 1, logs: [], presets: [], bind: { at: 1, tab: 1, page: clone } }
  let changed!: (event: object, area: string) => void
  const writes: string[] = []
  Object.assign(w, {
    chrome: {
      runtime: {
        getManifest: () => manifest,
        sendMessage: async (m: { op: string; input: State['presets'] }) => {
          if (m.op === 'draft') return { ok: true }
          writes.push(m.op)
          state.presets = structuredClone(m.input)
          state.revision++
          return { ok: true }
        }
      },
      storage: {
        local: { get: async () => ({ state: structuredClone(state) }) },
        onChanged: { addListener: (cb: typeof changed) => (changed = cb) }
      }
    }
  })
  w.eval(readFileSync('dist/panel.js', 'utf8'))
  const node = (key: string) => w.document.getElementById(key) as HTMLInputElement
  const dialog = w.document.querySelector<HTMLDialogElement>('#plans')!
  dialog.showModal = () => (dialog.open = true)
  dialog.close = () => (dialog.open = false)
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
  await tick()
  node('manage').click()
  await tick()
  node('commit').click()
  await tick()
  assert.ok(dialog.open)
  assert.match(node('planError').textContent!, /无效/)
  assert.deepEqual(writes, [])
  node('name').value = '测试方案'
  node('commit').click()
  await tick()
  assert.equal(dialog.open, false)
  assert.equal(node('presets').value, '测试方案')
  assert.deepEqual(writes, ['presets'])
  assert.deepEqual(state.presets[0].plan, plan)
  state.presets[0].plan.minutes = 7
  state.revision++
  changed({ state: { newValue: structuredClone(state) } }, 'local')
  assert.equal(node('presets').value, '')
  assert.equal(node('minutes').value, '120')
  node('presets').value = '测试方案'
  node('presets').dispatchEvent(new w.Event('change'))
  assert.equal(node('minutes').value, '7')
  node('minutes').value = '8'
  node('minutes').dispatchEvent(new w.Event('input', { bubbles: true }))
  node('manage').click()
  await tick()
  assert.equal(node('name').value, '测试方案')
  assert.equal(node('presets').value, '')
  assert.equal(state.presets[0].plan.minutes, 7)
})

test('模拟和提醒结果折叠展示，下一次配置可直接编辑，切换来源不串用历史库存', async (t) => {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), {
    runScripts: 'outside-only',
    pretendToBeVisual: true
  }).window
  t.after(() => w.close())
  const other = { ...source, id: 'bbbbbbbbbb-45671234' }
  const now = Date.now()
  const job: Job = {
    id: 'preview',
    phase: 'READY',
    mode: 'watch',
    account: list.account,
    sourceId: source.id,
    plan,
    tab: 2,
    listTab: -1,
    baseline: [],
    baselineComplete: false,
    started: now - 1000,
    ended: now,
    last: now,
    until: now + 10000,
    checks: 1,
    next: 0,
    errors: 0,
    hosts: [{ ...host, at: now, selected:false, }],
    reason: '仅库存匹配',
    waitForStock: false,
    lastError: ''
  }
  let changed!: (event: object, area: string) => void
  const state: State = {
    revision: 1,
    logs: [],
    presets: [],
    job,
    bind: { at: now, tab: 2, page: { ...clone, documentKey: 'current', counts: [1, 2] } }
  }
  Object.assign(w, {
    chrome: {
      runtime: { getManifest: () => manifest },
      storage: {
        local: { get: async () => ({ state: structuredClone(state) }) },
        onChanged: { addListener: (cb: typeof changed) => (changed = cb) }
      }
    }
  })
  w.eval(readFileSync('dist/panel.js', 'utf8'))
  await new Promise<void>((r) => setImmediate(r))
  const node = (k: string) => w.document.getElementById(k) as HTMLInputElement
  const emit = () => changed({ state: { newValue: structuredClone(state) } }, 'local')
  const view = (v: string) => w.document.querySelector<HTMLButtonElement>('[data-view=' + v + ']')!.click()
  assert.ok(node('stop').hidden && !node('settings').hidden && !node('start').disabled)
  assert.ok(!node('report').hasAttribute('open'))
  assert.match(node('phase').textContent!, /发现匹配库存/)
  assert.match(node('brief').textContent!, /T1机.*扩展未点选/)
  assert.ok(node('chosen').hidden && node('tracking').hidden)
  assert.doesNotMatch(node('brief').textContent!, /¥|费用|整机/)
  assert.ok(node('copySwitch').hidden && !node('diskHint').hidden)
  assert.match(node('diskHint').textContent!, /列表/)
  const chip = w.document.querySelector<HTMLButtonElement>('#available button')!
  chip.focus()
  chip.click()
  assert.equal(w.document.activeElement, chip)
  assert.equal(chip.getAttribute('aria-pressed'), 'false')
  node('count').value = '3'
  node('count').dispatchEvent(new w.Event('input', { bubbles: true }))
  assert.ok(node('start').disabled)
  assert.match(node('blocked').textContent!, /可选卡数/)
  node('count').value = '2'
  node('count').dispatchEvent(new w.Event('input', { bubbles: true }))
  state.bind = { at: now + 1, tab: 1, page: { ...list, sources: [source, other] }, reviewFor: job.id }
  emit()
  assert.equal(node('total').textContent, '历史 1')
  view('hosts')
  assert.ok(node('controls').hidden)
  assert.match(node('snapshot').textContent!, /上次任务.*aaaaaaaaaa-12345678/)
  assert.match(node('rows').textContent!, /当时匹配/)
  view('task')
  node('source').value = other.id
  node('source').dispatchEvent(new w.Event('change'))
  assert.equal(node('total').textContent, '0')
  view('hosts')
  assert.doesNotMatch(node('rows').textContent!, /T1机/)
  state.bind = { at: now - 9000, tab: 3, page: { ...clone, sourceId: other.id, hosts: [] } }
  emit()
  assert.equal(node('total').textContent, '0')
  assert.equal(node('models').value, clone.models.join(', '), '切换来源后沿用新克隆页实际型号')
  assert.match(node('rows').textContent!, /暂未显示主机行/)
  state.bind = { at: now, tab: 3, page: { ...clone, sourceId: other.id, hosts: [], loading: true } }
  emit()
  assert.match(node('rows').textContent!, /等待主机表/)
  state.bind = undefined
  state.job = { ...job, mode: 'simulate', source, baseline:[source.id], listTab:1, baselineComplete:true, hosts: [], picked: undefined }
  emit()
  assert.match(node('phase').textContent!, /本轮未匹配/)
  assert.match(node('rows').textContent!, /没有足量候选/)
})

test('短暂的空表会补读，页面切换使旧回执失效，退出侧栏清理计时与监听', async (t) => {
  const { followActivePage } = await import('../src/panel/sync')
  const callbacks = new Set<() => void>()
  const event = {
    addListener: (fn: () => void) => callbacks.add(fn),
    removeListener: (fn: () => void) => callbacks.delete(fn)
  }
  Object.defineProperty(globalThis, 'chrome', {
    value: { tabs: { onActivated: event, onUpdated: event }, windows: { onFocusChanged: event } },
    configurable: true
  })
  t.after(() => Reflect.deleteProperty(globalThis, 'chrome'))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls: boolean[] = []
  let release!: (done: boolean) => void
  const pending = new Promise<boolean>((r) => (release = r))
  const tick = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise<void>((r) => setImmediate(r))
  }
  const sync = followActivePage(
    () => true,
    async (last) => {
      calls.push(last)
      return calls.length === 1 ? pending : false
    }
  )
  await tick(80)
  sync.schedule()
  release(false)
  await tick(0)
  for (const ms of [80, 200, 500, 1000, 2000, 3500, 8000]) await tick(ms)
  assert.deepEqual(calls, [false, false, false, false, false, false, true])
  sync.schedule()
  sync.stop()
  sync.schedule()
  await tick(9000)
  assert.equal(calls.length, 7)
  assert.equal(callbacks.size, 0)
})

test('数据盘默认随系统盘复制。主动取消、页面接管、保存方案及重置各自按来源生效', async (t) => {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), { runScripts: 'outside-only' }).window
  t.after(() => w.close())
  const state: State = {
    revision: 1,
    logs: [],
    presets: [{ name: '只要系统盘', plan: { ...plan, copy: false } }],
    bind: { tab: 1, at: 10000, page: list }
  }
  let changed!: (event: object, area: string) => void
  const sent: { op: string; input?: { plan: typeof plan } }[] = []
  Object.assign(w, {
    chrome: {
      runtime: {
        getManifest: () => manifest,
        sendMessage: async (m: (typeof sent)[number]) => {
          sent.push(m)
          return { ok: true }
        }
      },
      storage: {
        local: { get: async () => ({ state: structuredClone(state) }) },
        onChanged: { addListener: (f: typeof changed) => (changed = f) }
      }
    }
  })
  const node = (id: string) => w.document.getElementById(id) as HTMLInputElement
  const show = (page: NonNullable<State['bind']>['page']) => {
    state.bind = { tab: page.kind === 'list' ? 1 : 2, at: 10000, page }
    changed({ state: { newValue: structuredClone(state) } }, 'local')
  }
  const preset = (name: string) => {
    node('presets').value = name
    node('presets').dispatchEvent(new w.Event('change', { bubbles: true }))
  }
  w.eval(readFileSync('dist/panel.js', 'utf8'))
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.ok(node('copy').checked)
  node('copy').click()
  assert.ok(!node('copy').checked)
  show({ ...clone, copy: true })
  assert.ok(node('copy').checked && node('copy').disabled)
  assert.match(node('diskHint').textContent!, /含数据盘/)
  show(list)
  assert.ok(!node('copy').checked && !node('copy').disabled)
  node('start').click()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(sent.at(-1)?.input?.plan.copy, false)
  preset('只要系统盘')
  assert.ok(!node('copy').checked)
  preset('')
  assert.ok(node('copy').checked)
  show({ ...clone, copy: false })
  assert.match(node('diskHint').textContent!, /仅系统盘/)
  node('copy').checked = true
  node('start').click()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(sent.at(-1)?.input?.plan.copy, false)
  show(list)
  assert.ok(node('copy').checked)
})

test('当前克隆页仅展示库存匹配，单行变化不重建其他卡片；筛选后顺序与历史状态一致', async (t) => {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), {
    runScripts: 'outside-only',
    pretendToBeVisual: true
  }).window
  t.after(() => w.close())
  let change!: (event: object, area: string) => void
  const now = Date.now()
  const page = {
    ...clone,
    at: now,
    hosts: [
      { ...host, at: now },
      { ...host, id: 'T2机', at: now, selected: false },
      { ...host, id: 'T3机', at: now, selected: false }
    ]
  }
  const state = { revision: 1, logs: [], presets: [], bind: { tab: 2, at: now, page } }
  const emit = () =>
    change({ state: { newValue: structuredClone({ ...state, revision: ++state.revision }) } }, 'local')
  Object.assign(w, {
    chrome: {
      runtime: { getManifest: () => manifest },
      storage: {
        local: { get: async () => ({ state: structuredClone(state) }) },
        onChanged: { addListener: (fn: typeof change) => (change = fn) }
      }
    }
  })
  w.eval(readFileSync('dist/panel.js', 'utf8'))
  await new Promise<void>((resolve) => setImmediate(resolve))
  w.document.querySelector<HTMLButtonElement>('[data-view=hosts]')!.click()
  const rows = w.document.getElementById('rows')!
  const [a, b, c] = Array.from(rows.children)
  assert.match(a.textContent!, /库存匹配/)
  assert.doesNotMatch(b.textContent!, /报价|核价|¥|元\/时/)
  page.hosts[1].free = 0
  emit()
  assert.equal(rows.children[0], a)
  assert.notEqual(rows.children[1], b)
  assert.match(rows.children[1].textContent!, /空闲不足/)
  assert.equal(rows.children[2], c)
  w.document.getElementById('only')!.click()
  assert.equal(rows.children.length, 2)
  page.hosts.reverse()
  emit()
  assert.match(rows.children[0].textContent!, /T3机/)
  assert.match(rows.children[1].textContent!, /T1机/)
  page.hosts.forEach((h) => (h.at = now - 26000))
  emit()
  assert.match(rows.children[0].textContent!, /当时匹配/)
})

test('面板隐藏时连续监控只接收最新状态，恢复可见时更新，暂停不被延迟', async (t) => {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), {
    runScripts: 'outside-only',
    pretendToBeVisual: true
  }).window
  t.after(() => w.close())
  const now = Date.now()
  const job: Job = {
    id: 'running',
    mode: 'watch',
    phase: 'MONITORING',
    account: list.account,
    tab: 2,
    listTab: 1,
    plan,
    sourceId: source.id,
    source,
    started: now - 100,
    last: now,
    next: now + 1000,
    until: now + 60000,
    checks: 1,
    errors: 0,
    reason: '正在等卡',
    lastError: '',
    hosts: [{ ...host, at: now, free: 0, selected: false }],
    baseline: [source.id],
    baselineComplete: true,
    waitForStock: false
  }
  const state: State = { job, presets: [], logs: [], revision: 1 }
  let change!: (event: object, area: string) => void
  const emit = () =>
    change({ state: { newValue: structuredClone({ ...state, revision: ++state.revision }) } }, 'local')
  Object.assign(w, {
    chrome: {
      runtime: { getManifest: () => manifest },
      storage: {
        local: { get: async () => ({ state: structuredClone(state) }) },
        onChanged: { addListener: (fn: typeof change) => (change = fn) }
      }
    }
  })
  const visibility = (v: string) => {
    Object.defineProperty(w.document, 'visibilityState', { value: v, configurable: true })
    Object.defineProperty(w.document, 'hidden', { value: v === 'hidden', configurable: true })
    w.document.dispatchEvent(new w.Event('visibilitychange'))
  }
  w.eval(readFileSync('dist/panel.js', 'utf8'))
  await new Promise<void>((resolve) => setImmediate(resolve))
  const id = (name: string) => w.document.getElementById(name)!
  assert.equal(id('checks').textContent, '1')
  visibility('hidden')
  for (let i = 2; i <= 101; i++) {
    job.checks = i
    emit()
  }
  assert.equal(id('checks').textContent, '1')
  assert.equal(id('rows').childElementCount, 0)
  change(
    { state: { newValue: { ...structuredClone(state), revision: 10, job: { ...job, checks: 8 } } } },
    'local'
  )
  // 晚到的其他状态（例如首次目录更新）同样不能覆盖隐藏时的新轮次。
  change({ state: { newValue: { logs: [], presets: [], revision: 1 } } }, 'local')
  visibility('visible')
  assert.equal(id('checks').textContent, '101')
  visibility('hidden')
  change(
    {
      state: {
        newValue: { ...structuredClone(state), revision: ++state.revision, job: { ...job, hosts: [[1]] } }
      }
    },
    'local'
  )
  visibility('visible')
  assert.match(id('notice').textContent!, /记录无法核实/)
  assert.ok((id('start') as HTMLButtonElement).disabled)
  emit()
  assert.ok(id('notice').hidden)
  visibility('hidden')
  job.checks++
  emit()
  job.phase = 'PAUSED'
  emit()
  assert.equal(id('phase').textContent, '已暂停')
  assert.equal(id('start').hidden, false)
  visibility('visible')
  assert.equal(id('phase').textContent, '已暂停')
})

const nextFrame = () => new Promise<void>((resolve) => setImmediate(resolve))
async function localPanel(
  data: Record<string, unknown>,
  page: State['bind'] = { tab: 1, at: 10000, page: list },
  race?: (change: (patch: object, area: string) => void, state: State) => void
) {
  const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), { runScripts: 'outside-only' }).window
  let state: State = { revision: 4, presets: [], logs: [], bind: page }
  const node = (id: string) => w.document.getElementById(id) as HTMLInputElement
  let change!: (record: object, kind: string) => void
  const writes: unknown[] = [],
    requests: { channel: string; op: string; key?: string }[] = []
  const settings = { granted: false, prompts: 0, fail: false }
  Object.assign(w, {
    confirm: () => true,
    chrome: {
      permissions: {
        request: async (options: { origins: string[] }) => {
          settings.prompts++
          assert.deepEqual(Array.from(options.origins), ['https://api.emailjs.com/*'])
          return settings.granted
        }
      },
      storage: {
        local: {
          get: async (keys: string[] | string) => {
            const list = typeof keys === 'string' ? [keys] : Array.from(keys)
            assert.ok(!list.includes('emailKey'))
            const initial = structuredClone(
              Object.fromEntries(list.map((k) => [k, k === 'state' ? state : data[k]]))
            )
            race?.(change, state)
            return initial
          }
        },
        onChanged: { addListener: (f: typeof change) => (change = f), removeListener() {} }
      },
      runtime: {
        getManifest: () => manifest,
        sendMessage: async (m: {
          channel: string
          op: string
          key?: string
          service?: string
          template?: string
          input?: unknown
        }) => {
          if (m.op === 'draft') {
            if (settings.fail) throw Error()
            writes.push(m.input)
            data.lastDraft = structuredClone(m.input)
            change({ lastDraft: { newValue: data.lastDraft } }, 'local')
            return { ok: true }
          }
          requests.push(m)
          if (m.channel === 'watch-email') {
            if (m.op === 'enable')
              data.email = { enabled: true, service: m.service, template: m.template, result: 'ready' }
            if (m.op === 'disable') data.email = { ...(data.email as object), enabled: false, result: 'off' }
            if (m.op === 'clear') delete data.email
            change({ email: { newValue: data.email } }, 'local')
          }
          return { ok: true }
        }
      }
    }
  })
  const dialog = w.document.querySelector<HTMLDialogElement>('#emailDialog')!
  dialog.showModal = () => {
    dialog.open = true
  }
  dialog.close = () => {
    dialog.open = false
    dialog.dispatchEvent(new w.Event('close'))
  }
  w.eval(readFileSync('dist/panel.js', 'utf8'))
  await nextFrame()
  function enter(id: string, value: string, commit = true) {
    node(id).value = value
    node(id).dispatchEvent(new w.Event('input', { bubbles: true }))
    if (commit) node(id).dispatchEvent(new w.Event('change', { bubbles: true }))
  }
  return {
    w,
    node,
    enter,
    emit: change,
    settings,
    writes,
    requests,
    dialog,
    bind(page: NonNullable<State['bind']>['page']) {
      state = { ...state, bind: { tab: 2, at: 10000, page }, revision: state.revision + 1 }
      change({ state: { newValue: structuredClone(state) } }, 'local')
    }
  }
}
test('重开侧栏按账号和来源恢复有效草稿，保留主动磁盘选择，不继承授权或运行模式', async (t) => {
  const data: Record<string, unknown> = {}
  const initial = await localPanel(data)
  const { node, enter, w } = initial
  assert.equal(initial.writes.length, 0)
  enter('models', 'RTX 4090, RTX 5090')
  enter('cuda', '12.8')
  enter('driver', '550.18')
  enter('minExpand', '96')
  enter('interval', '2')
  enter('minutes', '45')
  enter('failures', '8')
  node('copy').click()
  node('extraPage').click()
  enter('count', '4', false)
  node('payConsent').checked = true
  node('permission').checked = true
  w.dispatchEvent(new w.Event('pagehide'))
  w.close()
  await nextFrame()
  assert.ok(data.lastDraft)
  assert.doesNotMatch(
    JSON.stringify(data),
    /permission|authorization|payConsent|mode"|hosts|password|emailKey|attempted/
  )
  const second = { ...source, id: 'bbbbbbbbbb-87654321', gpu: 'OTHER GPU', count: 1 }
  const restored = await localPanel(data, { tab: 3, at: 12, page: { ...list, sources: [second, source] } })
  t.after(() => restored.w.close())
  assert.equal(restored.node('source').value, source.id)
  for (const [k, v] of Object.entries({
    models: 'RTX 4090, RTX 5090',
    count: '4',
    cuda: '12.8',
    driver: '550.18',
    minExpand: '96',
    interval: '2',
    minutes: '45',
    failures: '8'
  }))
    assert.equal(restored.node(k).value, v, k)
  assert.ok(!restored.node('copy').checked && restored.node('extraPage').checked)
  assert.ok(!restored.node('payConsent').checked && !restored.node('permission').checked)
  assert.equal(restored.w.document.querySelector('#modes .active')!.textContent, '模拟检查')
  assert.equal(restored.requests.length, 0)
  assert.equal(restored.writes.length, 0)
  restored.bind({ ...clone, copy: true })
  assert.ok(restored.node('copy').disabled && restored.node('copy').checked)
  restored.bind({ ...list, sources: [source, second] })
  assert.ok(!restored.node('copy').checked)
  restored.enter('source', second.id)
  assert.equal(restored.node('models').value, second.gpu)
  assert.ok(restored.node('copy').checked)
  assert.equal(restored.node('cuda').value, '')
})
test('无效输入、账号或地区变化、损坏草稿均不能放宽校验或复用原条件', async (t) => {
  const saved = { account: list.account, sourceId: source.id, plan: { ...plan, count: 7, copy: false } }
  for (const page of [
    { ...list, account: 'a'.repeat(64) },
    { ...list, sources: [{ ...source, region: '新地区' }] }
  ]) {
    const p = await localPanel({ lastDraft: saved }, { tab: 2, at: 99, page })
    t.after(() => p.w.close())
    assert.notEqual(p.node('count').value, '7')
    assert.ok(p.node('copy').checked)
  }
  const data: Record<string, unknown> = { lastDraft: { ...saved, plan: { ...plan, count: 999 } } }
  const p = await localPanel(data)
  t.after(() => p.w.close())
  assert.ok(!p.node('start').disabled)
  p.enter('count', '3')
  const last = JSON.stringify(data)
  p.enter('count', '0')
  assert.equal(JSON.stringify(data), last)
  assert.ok(p.node('start').disabled)
  p.settings.fail = true
  p.enter('count', '5')
  await nextFrame()
  assert.equal(JSON.stringify(data), last)
  assert.match(p.node('savedRun').textContent!, /未保存/)
})
test('顶部邮箱弹窗独立，权限拒绝不发送，保存关闭重开和清除不改付费草稿', async (t) => {
  const data: Record<string, unknown> = {}
  const p = await localPanel(data)
  t.after(() => p.w.close())
  const { node, enter, requests, settings } = p
  const key = crypto.randomUUID()
  p.w.document.querySelector<HTMLButtonElement>('[data-mode=once]')!.click()
  node('payConsent').checked = true
  const before = node('scope').textContent
  node('emailButton').click()
  assert.ok(p.dialog.open && node('emailTest').disabled)
  assert.equal(node('emailKey').type, 'password')
  enter('emailService', 'service_mock')
  enter('emailTemplate', 'template_mock')
  enter('emailKey', key)
  node('emailSave').click()
  assert.equal(settings.prompts, 1)
  await nextFrame()
  assert.equal(requests.length, 0)
  assert.match(node('emailResult').textContent!, /权限/)
  settings.granted = true
  node('emailSave').click()
  await nextFrame()
  assert.equal(node('emailKey').value, '')
  assert.equal(requests[0].key, key)
  assert.ok(!node('emailTest').disabled)
  node('emailTest').click()
  await nextFrame()
  node('emailDisable').click()
  await nextFrame()
  node('emailClose').click()
  assert.ok(!p.dialog.open)
  assert.equal(node('scope').textContent, before)
  assert.ok(node('payConsent').checked)
  assert.deepEqual(
    requests.map((m) => m.op),
    ['enable', 'test', 'disable']
  )
  assert.ok(requests.every((m) => m.channel === 'watch-email' && !('job' in m) && !('revision' in m)))
  assert.ok(!JSON.stringify(data).includes(key))
  assert.equal(p.writes.length, 0)
  const reopened = await localPanel(data)
  t.after(() => reopened.w.close())
  reopened.node('emailButton').click()
  assert.equal(reopened.node('emailService').value, 'service_mock')
  assert.equal(reopened.node('emailTemplate').value, 'template_mock')
  assert.equal(reopened.node('emailKey').value, '')
  assert.equal(reopened.node('emailBadge').textContent, '已关闭')
  reopened.node('emailClear').click()
  await nextFrame()
  assert.equal(data.email, undefined)
})

test('首次存储读取前出现业务更新仍恢复来源草稿，保留更新的业务状态', async (t) => {
  const other = { ...source, id: 'cccccccccc-12345678' }
  const saved = { account: list.account, sourceId: source.id, plan: { ...plan, count: 6, copy: false } }
  const ui = await localPanel({ lastDraft: saved }, undefined, (emit, initial) => {
    emit(
      {
        state: {
          newValue: {
            ...initial,
            revision: 5,
            bind: { ...initial.bind, page: { ...list, sources: [other, source] } }
          }
        }
      },
      'local'
    )
  })
  t.after(() => ui.w.close())
  assert.equal(ui.w.document.querySelectorAll('#source option').length, 3)
  assert.equal(ui.node('source').value, source.id)
  assert.equal(ui.node('count').value, '6')
  assert.equal(ui.node('copy').checked, false)
  assert.equal(ui.writes.length, 0)
})
test('关闭侧栏再打开时，原来源缺失不能自动改选另一个已关机实例', async (t) => {
  const saved = { account: list.account, sourceId: source.id, plan: { ...plan, count: 6, copy: false } }
  const ui = await localPanel(
    { lastDraft: saved },
    { tab: 1, at: 1234, page: { ...list, sources: [{ ...source, id: 'cccccccccc-12345678' }] } }
  )
  t.after(() => ui.w.close())
  assert.equal(ui.node('source').value, '')
  assert.ok(ui.node('start').disabled)
  assert.match(ui.node('blocked').textContent!, /来源/)
})

test('草稿仅在有效编辑完成时提交，字段顺序、同值重复、半截输入和清除不会重复落盘', async (t) => {
  const data: Record<string, unknown> = {}
  const p = await localPanel(data)
  t.after(() => p.w.close())
  for (const v of ['1', '12', '12.', '12.8']) p.enter('cuda', v, false)
  assert.equal(p.writes.length, 0)
  p.enter('cuda', '12.8')
  assert.equal(p.writes.length, 1)
  const saved = structuredClone(data.lastDraft as { plan: typeof plan })
  p.emit(
    { lastDraft: { newValue: { ...saved, plan: Object.fromEntries(Object.entries(saved.plan).reverse()) } } },
    'local'
  )
  p.enter('cuda', '12.8')
  p.enter('cuda', '12.')
  assert.equal(p.writes.length, 1)
  p.enter('minutes', '88', false)
  p.emit(
    { lastDraft: { newValue: null }, state: { newValue: { revision: 5, logs: [], presets: [] } } },
    'local'
  )
  p.w.dispatchEvent(new p.w.Event('pagehide'))
  assert.equal(p.writes.length, 1)
  assert.equal(p.node('source').value, '')
  assert.equal(p.node('minutes').value, '120')
})

test('未完成的编辑不能跨账号、来源或同 ID 规格变化，其他面板编辑不覆盖当前表单', async (t) => {
  const p = await localPanel({})
  t.after(() => p.w.close())
  p.enter('driver', '551')
  p.enter('count', '5', false)
  p.emit(
    {
      lastDraft: {
        newValue: { account: list.account, sourceId: source.id, plan: { ...plan, count: 4, driver: '500' } }
      }
    },
    'local'
  )
  assert.equal(p.node('count').value, '5')
  p.bind({ ...list, account: 'a'.repeat(64) })
  assert.equal(p.node('source').value, '')
  assert.equal(p.node('driver').value, '')
  p.enter('source', source.id)
  p.enter('driver', '552')
  p.node('copy').click()
  p.bind({ ...list, account: 'a'.repeat(64), sources: [{ ...source, gpu: 'Other GPU' }] })
  assert.equal(p.node('source').value, '')
  assert.ok(p.node('start').disabled)
  p.enter('source', source.id)
  assert.equal(p.node('driver').value, '')
  assert.equal(p.node('models').value, 'Other GPU')
  assert.ok(p.node('copy').checked)
})

test('首读期间草稿清除和多次业务事件按键处理，不让过期修订覆盖较新来源', async (t) => {
  const data = {
    lastDraft: { account: list.account, sourceId: source.id, plan: { ...plan, count: 7, copy: false } }
  }
  const ui = await localPanel(data, undefined, (changed, initial) => {
    changed(
      {
        state: {
          newValue: { ...initial, revision: 6, settings: { ...{ minutes: 25, interval: 3, failures: 4 } } }
        },
        lastDraft: { newValue: null }
      },
      'local'
    )
    changed({ state: { newValue: { ...initial, revision: 5 } } }, 'local')
  })
  t.after(() => ui.w.close())
  assert.equal(ui.node('count').value, String(source.count))
  assert.equal(ui.node('minutes').value, '25')
  assert.ok(ui.node('copy').checked)
})

test('多面板换钥时保护正在编辑的邮箱输入，重新打开前不能盲目覆盖新设置', async (t) => {
  const data = {
    email: {
      enabled: true,
      result: 'ready',
      service: 'service_mock',
      template: 'template_mock',
      stamp: 'before'
    }
  }
  const p = await localPanel(data)
  t.after(() => p.w.close())
  p.node('emailButton').click()
  p.enter('emailService', 'pending_edit')
  p.emit({ email: { newValue: { ...data.email, service: 'replacement', stamp: 'after' } } }, 'local')
  assert.equal(p.node('emailService').value, 'pending_edit')
  assert.match(p.node('emailResult').textContent!, /其他侧栏/)
  assert.ok(p.node('emailSave').disabled && p.node('emailTest').disabled && p.node('emailClear').disabled)
  p.node('emailClose').click()
  p.node('emailButton').click()
  assert.equal(p.node('emailService').value, 'replacement')
  assert.ok(!p.node('emailTest').disabled)
})

test('从文件存储返回有效列表时，自动消除旧读页提示，保留无关错误', async (t) => {
  const p = await localPanel({})
  t.after(() => p.w.close())
  const failed = '请切换至已加载的实例列表或克隆选机页'
  const { w, node, bind, emit } = p
  const dismount = () => emit({ state: { newValue: { revision: 4, logs: [], presets: [] } } }, 'local')
  dismount()
  Object.assign((w as unknown as { chrome: typeof chrome }).chrome.runtime, {
    sendMessage: async () => ({ ok: false, message: failed })
  })
  node('scan').click()
  await nextFrame()
  assert.equal(node('notice').textContent, failed)
  assert.ok(!node('notice').hidden)
  bind(list)
  assert.ok(node('connected').textContent?.includes('实例列表'))
  assert.equal(node('notice').textContent, '')
  assert.equal(node('notice').hidden, true)
  node('repo').click()
  await nextFrame()
  assert.match(node('notice').textContent!, /仓库未打开/)
  bind({ ...clone, documentKey: 'fresh' })
  assert.match(node('notice').textContent!, /仓库未打开/)
})

test('模拟和提醒的读页启动失败只在成功绑定新页面后清除，并重置频率许可', async (t) => {
  for (const mode of ['simulate', 'watch']) {
    const { w, node, bind } = await localPanel({})
    t.after(() => w.close())
    const reason = '来源页暂时未连接'
    Object.assign((w as unknown as { chrome: typeof chrome }).chrome.runtime, {
      sendMessage: async ({ op }: { op: string }) => op === 'start' ? { ok: false, message: reason } : { ok: true }
    })
    if (mode === 'watch') {
      w.document.querySelector<HTMLButtonElement>('[data-mode=watch]')!.click()
      node('permission').click()
    }
    assert.ok(!node('start').disabled)
    node('start').click()
    await nextFrame()
    assert.equal(node('notice').textContent, reason)
    assert.equal(node('notice').hidden, false)
    bind({ ...list, documentKey: 'replacement' })
    await nextFrame()
    assert.equal(node('notice').textContent, '')
    assert.equal(node('notice').hidden, true)
    assert.equal(node('permission').checked, false)
    assert.equal(node('payConsent').checked, false)
  }
})

test('邮箱首次配置按步骤提供入口与可复制文本，折叠和字段纠错不申请权限', async (t) => {
  const p = await localPanel({})
  t.after(() => p.w.close())
  const { node, w, settings, requests, enter } = p
  const urls: string[] = []
  const copied: string[] = []
  Object.defineProperty(w.navigator, 'clipboard', {
    value: {
      writeText: async (text: string) => {
        copied.push(text)
      }
    }
  })
  Object.assign((w as unknown as { chrome: typeof chrome }).chrome, {
    tabs: {
      query: async () => [{ id: 23, index: 3, windowId: 5 }],
      create: async ({ url, openerTabId, index, windowId }: chrome.tabs.CreateProperties) => {
        assert.deepEqual([openerTabId, index, windowId], [23, 4, 5])
        urls.push(url!)
      }
    }
  })
  node('emailButton').click()
  assert.equal(node('emailHelp').getAttribute('aria-expanded'), 'true')
  assert.ok(node('emailTest').hidden && node('emailSave').disabled)
  for (const id of ['emailServices', 'emailTemplates', 'emailAccount']) node(id).click()
  await nextFrame()
  assert.deepEqual(urls, [
    'https://dashboard.emailjs.com/admin',
    'https://dashboard.emailjs.com/admin/templates',
    'https://dashboard.emailjs.com/admin/account'
  ])
  node('copySubject').click()
  await nextFrame()
  node('copyBody').click()
  await nextFrame()
  assert.deepEqual(copied, ['AutoDL Watch · {{title}}', '{{message}}'])
  assert.equal(node('copyBody').textContent, '已复制')
  enter('emailService', 'https://invalid.example')
  assert.equal(node('emailService').getAttribute('aria-invalid'), 'true')
  assert.match(node('emailFieldsHint').textContent!, /Service ID/)
  assert.doesNotMatch(node('emailFieldsHint').textContent!, /invalid\.example/)
  enter('emailService', 'service_mock')
  assert.match(node('emailFieldsHint').textContent!, /Template ID/)
  enter('emailTemplate', 'template_mock')
  assert.match(node('emailFieldsHint').textContent!, /Public Key/)
  node('emailHelp').click()
  assert.equal(node('emailHelp').getAttribute('aria-expanded'), 'false')
  assert.equal(node('emailService').value, 'service_mock')
  assert.ok(node('emailSave').disabled)
  enter('emailKey', crypto.randomUUID())
  assert.equal(node('emailSave').disabled, false)
  node('emailClose').click()
  assert.equal(node('emailKey').value, '')
  assert.equal(settings.prompts, 0)
  assert.deepEqual(requests, [])
})
test('已启用邮箱默认显示测试操作，展开引导和复制失败不改已保存配置或回执', async (t) => {
  const data = {
    email: {
      enabled: true,
      service: 'service_mock',
      template: 'template_mock',
      stamp: 'mock',
      result: 'accepted'
    }
  }
  const p = await localPanel(data)
  t.after(() => p.w.close())
  const { node, requests } = p
  node('emailButton').click()
  assert.equal(node('emailHelp').getAttribute('aria-expanded'), 'false')
  assert.ok(node('emailSave').hidden && !node('emailTest').hidden && !node('emailTest').disabled)
  node('emailHelp').click()
  node('copyBody').click()
  await nextFrame()
  assert.equal(node('copyBody').textContent, '按 Ctrl+C')
  assert.equal(p.w.getSelection()?.toString(), '{{message}}')
  assert.match(node('emailResult').textContent!, /已受理/)
  assert.equal(node('emailKey').value, '')
  assert.equal(requests.length, 0)
})

test('版本卡片尊重已关闭偏好，手动确认与自动偏好分开，纯文本展示并在任务期间拦截操作', async (t) => {
  const p = await localPanel({ updates: { auto: false } })
  t.after(() => p.w.close())
  const { node, w, emit, requests } = p
  const modal = w.document.querySelector<HTMLDialogElement>('#updates')!
  modal.showModal = () => {
    modal.open = true
  }
  modal.close = () => {
    modal.open = false
  }
  assert.equal(requests.length, 0)
  node('version').click()
  assert.ok(modal.open)
  assert.ok(!node('autoUpdate').checked)
  assert.ok(node('downloadUpdate').hidden)
  node('checkUpdate').click()
  await nextFrame()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].channel, 'watch-update')
  assert.equal(requests[0].op, 'check')
  assert.equal(node('autoUpdate').checked, false)
  const entry = { auto: false, at: Date.now(), version: '1.5.1' }
  emit({ updates: { newValue: entry } }, 'local')
  assert.match(node('updateState').textContent!, /本机版本较新/)
  assert.ok(node('downloadUpdate').hidden)
  emit({ updates: { newValue: { ...entry, version: manifest.version } } }, 'local')
  const beta = !!manifest.version_name?.includes(' β')
  assert.match(node('updateState').textContent!, beta ? /发现新版本/ : /已是最新/)
  assert.equal(node('version').hasAttribute('data-new'), beta)
  assert.equal(node('downloadUpdate').hidden, !beta)
  emit(
    { updates: { newValue: { ...entry, version: '20.0.0', notes: '<img src=x onerror=alert(0)>\n第二条' } } },
    'local'
  )
  assert.equal(node('releaseNotes').children.length, 2)
  assert.ok(!node('releaseNotes').querySelector('img'))
  assert.equal(node('downloadUpdate').hidden, false)
  assert.ok(node('version').hasAttribute('data-new'))
  node('downloadUpdate').click()
  node('reloadUpdate').click()
  assert.equal(requests.length, 1, '脚本合成事件不能下载或重载')
  node('autoUpdate').click()
  await nextFrame()
  assert.equal(requests.at(-1)?.op, 'enable')
  emit({ updates: { newValue: { ...entry, auto: true, version: '20.0.0' } } }, 'local')
  assert.ok(node('autoUpdate').checked)
  emit({ updates: { newValue: { auto: true, at: Date.now() - 86400001, version: '20.0.0' } } }, 'local')
  assert.ok(node('downloadUpdate').hidden)
  emit({ updates: { newValue: { auto: true, at: Date.now(), version: 'broken' } } }, 'local')
  assert.ok(!node('autoUpdate').checked && node('downloadUpdate').hidden)
  assert.ok(!node('version').hasAttribute('data-new'))
  emit({ updates: { newValue: { ...entry, auto: true, version: '20.0.0' } } }, 'local')
  emit({ state: { newValue: { revision: 7, logs: [false] } } }, 'local')
  node('version').click()
  assert.ok(node('checkUpdate').disabled && node('reloadUpdate').disabled && node('downloadUpdate').disabled)
  assert.equal(requests.length, 2)
})
test('版本自动检测仅在可见时检查，关闭后不重试，首读与其他面板的开关事件合并', async (t) => {
  for (const enabled of [true, false]) {
    const sent: { op: string; channel: string }[] = []
    const w = new JSDOM(readFileSync('dist/panel.html', 'utf8'), { runScripts: 'outside-only' }).window
    t.after(() => w.close())
    const visible = (value: string) => {
      Object.defineProperty(w.document, 'visibilityState', { configurable: true, value })
      w.document.dispatchEvent(new w.Event('visibilitychange'))
    }
    visible('hidden')
    let changed!: (event: object, area: string) => void
    const update = (auto: boolean, at?: number) =>
      changed({ updates: { newValue: at ? { auto, at, version: '1.7.0' } : { auto } } }, 'local')
    Object.assign(w, {
      chrome: {
        runtime: {
          getManifest: () => manifest,
          sendMessage: async (m: (typeof sent)[number]) => {
            sent.push(m)
            return { ok: true }
          }
        },
        storage: {
          onChanged: { addListener: (fn: typeof changed) => (changed = fn), removeListener() {} },
          local: {
            get: async (keys: string[]) => {
              assert.ok(keys.includes('updates'))
              update(enabled)
              return { updates: { auto: !enabled }, state: { revision: 0, logs: [], presets: [] } }
            }
          }
        }
      }
    })
    w.eval(readFileSync('dist/panel.js', 'utf8'))
    await nextFrame()
    assert.equal(sent.length, 0)
    visible('visible')
    await nextFrame()
    assert.equal(sent.length, enabled ? 1 : 0)
    if (enabled) assert.deepEqual([sent[0].channel, sent[0].op], ['watch-update', 'automatic'])
    update(enabled, Date.now())
    visible('hidden')
    visible('visible')
    await nextFrame()
    assert.equal(sent.length, enabled ? 1 : 0)
    update(false)
    visible('visible')
    await nextFrame()
    assert.equal(sent.length, enabled ? 1 : 0)
  }
})

test('自动检查默认开启，仅可见侧栏发起，显式关闭与不可识别偏好不联网', async (t) => {
  for (const updates of [undefined,{ auto: false },null,{ auto: 'yes' }]) {
    const sent:string[]=[]
    const w = new JSDOM(readFileSync('dist/panel.html','utf8'),{
      runScripts:'outside-only',pretendToBeVisual:true
    }).window
    t.after(()=>w.close())
    Object.assign(w, {
      chrome: {
        storage: { local: { get:async()=>({updates}) },onChanged:{ addListener(){},removeListener(){} } },
        runtime: { getManifest:()=>manifest,sendMessage:async(m:{channel:string;op:string})=>{
          sent.push(m.channel+'/'+m.op)
          return {ok:true}
        }}
      }
    })
    w.eval(readFileSync('dist/panel.js','utf8'))
    await nextFrame()
    assert.deepEqual(sent,updates === undefined ? ['watch-update/automatic'] : [])
  }
})

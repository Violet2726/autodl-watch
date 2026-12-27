import { scope } from '../src/authorization'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import { SITE, LIST, CLONE, CREATE_PROMPT, type State } from '../src/domain'
import { clone, list, plan, source, host } from './fixture'

type Msg = {
  op: string
  channel: string
  job?: string
  input?: unknown
  item?: unknown
  due?: number
  key?: string
  turn?: number
  revision?: number
}
type Sender = {
  tab?: { id: number }
  url: string
  id: string
  frameId: number
  documentId?: string
  documentLifecycle?: string
}
type Result = { ok?: boolean; message?: string; retry?: boolean }
type Listener = (msg: Msg, sender: Sender, reply: (r: Result) => void) => boolean | undefined
const target = { ...source, id: 'testtarget-87654321', machine: host.id, status: '运行中' }
const code = readFileSync('dist/worker.js', 'utf8')

function worker() {
  let receive!: Listener
  const alarms = new Map<string, { scheduledTime: number }>()
  type Update = (id: number, info: { status: string }) => void
  const updates = new Set<Update>()
  let removed!: (id: number) => void
  const actions: string[] = []
  const targets: [string, number, string | undefined][] = []
  const env = {
    tab: 2,
    pageOffset: 0,
    free: 0,
    armed: 0,
    key: '',
    list: structuredClone(list),
    session: true,
    failWrite: false,
    failVerify: false,
    failSession: false,
    lost: false,
    writes: 0,
    foreground: true,
    documentKey: 'page-one',
    rotating: false,
    switchDuringStart: false,
    waitForScan: false,
    offline: false,
    hold: false,
    loading: false,
    deferLoad: false,
    emptyTable: false,
    documentId: undefined as string | undefined
  }
  const testURL = 'chrome-extension://test/panel.html'
  let state: State = {
    presets: [],
    logs: [],
    revision: 1,
    bind: { tab: 2, at: 100, page: { ...clone, documentKey: env.documentKey } }
  }
  const ignore = async () => {}
  const stub = { addListener: () => {} }
  let reached!: () => void, unblock!: () => void
  const selecting = new Promise<void>((r) => {
    reached = r
  })
  const block = new Promise<void>((r) => {
    unblock = r
  })
  const chrome = {
    sidePanel: { setPanelBehavior: ignore },
    action: { setBadgeText: ignore, setBadgeBackgroundColor: ignore },
    alarms: {
      onAlarm: stub,
      clear: async (id: string) => alarms.delete(id),
      get: async (id: string) => alarms.get(id),
      create: async (id: string, o: { when?: number }) => {
        alarms.set(id, { scheduledTime: o.when ?? Date.now() + 120000 })
      }
    },
    storage: {
      session: {
        get: async () => {
          if (env.failSession) throw new Error('session unavailable')
          return { active: env.session }
        },
        set: async () => {
          env.session = true
        }
      },
      local: {
        setAccessLevel: ignore,
        get: async () => ({ state: structuredClone(state) }),
        set: async (o: { state: State }) => {
          if (env.failWrite && o.state.job?.phase === 'CONFIRMING') throw new Error('storage full')
          if (env.failVerify && o.state.job?.phase === 'VERIFYING') throw new Error('storage full')
          env.writes++
          state = structuredClone(o.state)
        }
      }
    },
    runtime: {
      id: 'test',
      getURL: () => testURL,
      onInstalled: stub,
      onStartup: stub,
      onMessage: {
        addListener: (cb: Listener) => {
          receive = cb
        }
      },
      sendMessage: async () => true
    },
    offscreen: { hasDocument: async () => true },
    notifications: { create: ignore },
    tabs: {
      onRemoved: {
        addListener: (fn: typeof removed) => {
          removed = fn
        }
      },
      query: async (q: { active?: boolean }) =>
        q.active
          ? !env.foreground
            ? []
            : [
                {
                  id: env.tab,
                  url: SITE + (env.tab === 2 ? CLONE : LIST)
                }
              ]
          : [{ id: 1, url: SITE + LIST }],
      get: async (id: number) => {
        if (env.lost && id === 2) throw Error('tab closed')
        return {
          id,
          url: SITE + (id === 2 ? CLONE : LIST),
          active: id === env.tab,
          status: id === 2 && env.loading ? 'loading' : 'complete'
        }
      },
      create: async () => {
        actions.push('openList')
        return { id: 8 }
      },
      onUpdated: {
        addListener: (update: Update) => updates.add(update),
        removeListener: (update: Update) => updates.delete(update)
      },
      reload: async (id: number) => {
        actions.push('reload')
        env.loading = env.deferLoad
        for (const update of updates) {
          update(id, { status: 'loading' })
          if (!env.loading) update(id, { status: 'complete' })
        }
      },
      sendMessage: async (id: number, m: Msg, opts: { documentId?: string }) => {
        actions.push(m.op)
        targets.push([m.op, id, opts.documentId])
        if (m.op === 'cancel') {
          unblock()
          return true
        }
        if (m.op === 'select' && env.hold) {
          reached()
          await block
        }
        if (m.op === 'scan' && env.waitForScan) {
          reached()
          await block
        }
        if (m.op === 'scan' && env.switchDuringStart) env.tab = 3
        if (m.op === 'confirmOnce') {
          assert.equal(state.job?.phase, 'CONFIRMING')
          assert.ok(state.job?.attempted)
          if (env.offline) throw new Error('connection closed')
        }
        if (m.op === 'listen') {
          env.armed = m.due!
          env.key = m.key!
        }
        if (m.op === 'listen' || m.op === 'unlisten') return true
        const p = structuredClone(clone)
        p.hosts[0].free = env.free
        p.hosts[0].at = p.at = Date.now() + env.pageOffset
        if (env.loading && m.op === 'configure') {
          p.hosts = []
          p.loading = true
        }
        if (env.emptyTable) p.hosts = []
        const documentKey = env.documentKey
        if (env.rotating && m.op === 'scanReady') {
          for (const update of updates) update(id, { status: 'loading' })
          env.documentKey = 'another'
        }
        return { ok: true, page: { ...(id === 2 ? p : structuredClone(env.list)), documentKey } }
      }
    }
  }
  const restart = () =>
    runInNewContext(code, {
      chrome,
      structuredClone,
      crypto,
      URL,
      Date,
      clearTimeout,
      console,
      setTimeout: (fn: () => void, delay: number) => setTimeout(fn, delay).unref()
    })
  restart()
  function send(
    op: string,
    input?: unknown,
    tab?: number,
    job = state.job?.id,
    turn = state.job?.checks,
    revision = state.revision,
    key = env.key
  ) {
    return new Promise<Result>((resolve) => {
      const m: Msg = {
        op,
        input,
        item: op === 'catalog' ? input : undefined,
        job,
        turn,
        key,
        revision,
        due: typeof input === 'number' ? input : undefined,
        channel: tab ? 'watch-stock' : 'watch-panel'
      }
      if (
        !receive(
          m,
          {
            frameId: 0,
            tab: tab ? { id: tab } : undefined,
            url: tab ? SITE + CLONE : testURL,
            id: 'test',
            documentId: tab ? env.documentId : undefined
          },
          resolve
        )
      )
        resolve({})
    })
  }
  function request() {
    const authorization = {
      issued: Date.now(),
      platformAllowed: true,
      acceptPlatformRate: true,
      scope: scope(list.account, source.id, plan, true)
    }
    return {
      tab: 2,
      documentKey: state.bind?.page.documentKey ?? env.documentKey,
      mode: 'once',
      plan,
      permission: true,
      sourceId: source.id,
      authorization
    }
  }
  const start = () => send('start', request())
  const paid = () => actions.filter((a) => a === 'confirmOnce').length
  return {
    send,
    env,
    restart,
    actions,
    alarms,
    request,
    start,
    paid,
    selecting,
    unblock,
    targets,
    updates,
    closeTab: (id: number) => removed(id),
    loaded(fields: Partial<Sender> = {}) {
      let accepted = false
      receive(
        { op: 'loaded', channel: 'watch-stock' },
        {
          id: 'test',
          tab: { id: 2 },
          frameId: 0,
          url: SITE + CLONE,
          documentId: 'new',
          documentLifecycle: 'active',
          ...fields
        },
        () => {
          accepted = true
        }
      )
      return accepted
    },
    complete() {
      env.loading = false
      for (const update of updates) update(2, { status: 'complete' })
    },
    get state() {
      return state
    }
  }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
test('新文档可在整页完成前恢复筛选，必须等加载结束并重读，再向同一文档提交', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  w.env.documentId = 'old'
  w.env.deferLoad = true
  await w.start()
  t.mock.timers.tick(1000)
  const pending = w.send('due', w.env.armed, 2)
  await flush()
  assert.equal(w.actions.at(-1), 'reload')
  for (const invalid of [
    { documentId: 'old' },
    { documentId: undefined },
    { tab: { id: 7 } },
    { url: SITE + CLONE + '?x=1' },
    { frameId: 8 },
    { id: 'other' },
    { documentLifecycle: 'prerender' }
  ])
    assert.equal(w.loaded(invalid), false)
  await flush()
  assert.equal(w.actions.at(-1), 'reload')
  w.env.free = 2
  assert.equal(w.loaded(), true)
  await flush()
  assert.deepEqual(w.targets.at(-1), ['configure', 2, 'new'])
  assert.equal(w.paid(), 0)
  assert.equal(w.updates.size, 1)
  w.complete()
  await pending
  assert.equal(w.updates.size, 0)
  assert.equal(w.paid(), 1)
  assert.deepEqual(
    w.targets.filter((x) => x[2] === 'new').map((x) => x[0]),
    ['configure', 'inspect', 'select', 'confirmOnce']
  )
  assert.deepEqual(
    w.targets.filter((x) => x[2] === 'old'),
    [['reloadCheck', 2, 'old']]
  )
  assert.ok(w.targets.every(([, tab, doc]) => !doc || tab === 2))
  assert.equal(w.loaded(), false)
})
test('完整加载前出现的库存已经消失，拒绝使用提前返回的旧行', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  w.env.documentId = 'old'
  w.env.deferLoad = true
  await w.start()
  t.mock.timers.tick(1000)
  const pending = w.send('due', w.env.armed, 2)
  await flush()
  w.env.free = 2
  assert.equal(w.loaded(), true)
  await flush()
  w.env.free = 0
  w.complete()
  t.mock.timers.tick(250)
  await pending
  assert.equal(w.state.job?.phase, 'MONITORING')
  assert.equal(w.state.job?.checks, 2)
  assert.ok(!w.actions.includes('select'))
  assert.equal(w.paid(), 0)
})
test('提前恢复筛选后收到停止，立即结束等待，不再复读或创建', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  w.env.documentId = 'old'
  w.env.deferLoad = true
  await w.start()
  t.mock.timers.tick(1000)
  const attempt = w.send('due', w.env.armed, 2)
  await flush()
  w.env.free = 2
  assert.equal(w.loaded(), true)
  await flush()
  assert.equal(w.actions.at(-1), 'configure')
  const stopped = w.send('stop')
  t.mock.timers.tick(250)
  await Promise.all([attempt, stopped])
  w.complete()
  await flush()
  assert.equal(w.state.job?.phase, 'STOPPED')
  assert.equal(w.updates.size, 0)
  assert.ok(!w.actions.includes('inspect'))
  assert.equal(w.paid(), 0)
})
test('无文档标识时回到整页完成事件，加载超时清理监听、只退避不付费', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  for (const timeout of [false, true]) {
    const w = worker()
    w.env.deferLoad = true
    await w.start()
    t.mock.timers.tick(1000)
    const attempt = w.send('due', w.env.armed, 2)
    await flush()
    assert.equal(w.loaded(), false)
    assert.equal(w.actions.at(-1), 'reload')
    if (timeout) t.mock.timers.tick(15000)
    else w.complete()
    await attempt
    assert.equal(w.state.job?.phase, timeout ? 'BACKOFF' : 'MONITORING')
    assert.equal(w.updates.size, 0)
    assert.ok(w.targets.every(([, , doc]) => !doc))
    assert.equal(w.paid(), 0)
    await w.send('stop')
  }
})

test('已释放实例由本人确认成功，不猜 ID，不重发，不要求列表仍有这台实例', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  const j = w.state.job!
  const revision = w.state.revision
  assert.equal((await w.send('review', '已核实抢到', undefined, 'other')).ok, false)
  assert.equal((await w.send('review', '已核实抢到', undefined, j.id, undefined, revision - 1)).ok, false)
  assert.equal(w.state.job?.phase, 'VERIFYING')
  assert.equal((await w.send('review', '已核实抢到')).ok, true)
  w.restart()
  await w.send('changed', null, 2)
  assert.equal(w.state.job?.phase, 'RECORDED')
  assert.equal(w.state.job?.result?.id, undefined)
  assert.equal(w.state.job?.attempted, j.attempted)
  assert.equal((await w.send('review', '已核实抢到')).ok, false)
  assert.equal(w.paid(), 1)
})
test('核对期间可配置下一次任务，但未确认前新授权不能覆盖交易', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  const j = structuredClone(w.state.job!)
  assert.equal((await w.send('settings', { minutes: 7, failures: 2, interval: 0.5 })).ok, true)
  assert.equal((await w.send('presets', [{ name: '下次', plan }])).ok, true)
  assert.equal((await w.start()).ok, false)
  assert.deepEqual(w.state.job, j)
  await w.send('review', '已核实抢到')
  await w.send('autoScan')
  w.env.free = 0
  assert.equal((await w.start()).ok, true)
  assert.notEqual(w.state.job?.id, j.id)
  assert.equal(w.paid(), 1)
})
test('待核对期间可运行模拟或提醒，重启及停止后仍保留上次待核对订单', async () => {
  for (const mode of ['simulate', 'watch']) {
    const w = worker()
    w.env.free = 2
    await w.start()
    const old = structuredClone(w.state.job!)
    await w.send('autoScan')
    const r = { ...w.request(), authorization: undefined, mode }
    assert.equal((await w.send('start', r)).ok, true)
    assert.equal(w.state.job?.phase, 'READY')
    assert.deepEqual(w.state.pendingOrder, old)
    w.restart()
    assert.equal((await w.start()).ok, false)
    assert.equal((await w.send('forget')).ok, false)
    assert.equal((await w.send('stop')).ok, true)
    assert.deepEqual(w.state.pendingOrder, old)
    assert.equal((await w.send('autoScan')).ok, true)
    w.env.free = 0
    assert.equal((await w.send('start', r)).ok, true)
    if (mode === 'watch') await w.send('stop')
    assert.deepEqual(w.state.pendingOrder, old)
    assert.equal((await w.send('review', '已核实抢到', undefined, old.id)).ok, true)
    assert.equal(w.state.job?.id, old.id)
    assert.equal(w.state.job?.phase, 'RECORDED')
    assert.equal(w.state.pendingOrder, undefined)
    assert.equal(w.paid(), 1)
  }
})
test('生产后台拒绝未授权、错误来源及重复的启动意图，第一次提交前已锁定', async () => {
  const w = worker()
  await w.send('autoScan')
  assert.deepEqual(w.state.catalogs?.[0].choices, plan.models)
  assert.deepEqual(w.actions, ['scanReady'])
  const r = w.request()
  for (const bad of [
    null,
    { ...r, authorization: undefined },
    {
      ...r,
      authorization: { ...r.authorization, scope: r.authorization.scope.replace(CREATE_PROMPT, '只点击创建') }
    },
    { ...r, authorization: { ...r.authorization, platformAllowed: false } },
    { ...r, plan: { ...plan, count: 1 } },
    { ...r, sourceId: target.id }
  ]) {
    assert.equal((await w.send('start', bad)).ok, false)
  }
  w.env.free = 2
  const before = w.state.revision
  const results = await Promise.all([w.start(), w.start()])
  assert.deepEqual(
    results.map((x) => x.ok),
    [true, false]
  )
  assert.equal(w.paid(), 1)
  assert.equal(w.state.job?.phase, 'VERIFYING')
  assert.equal(w.alarms.size, 0)
  for (const op of ['start', 'stop', 'pause', 'forget', 'resume']) assert.equal((await w.send(op, r)).ok, false)
  assert.equal((await w.send('start', r, undefined, undefined, undefined, before)).ok, false)
  assert.equal(w.paid(), 1)
})

test('网页时间领先 1 毫秒，首次无卡只检查一轮时正常结束，持续等待时继续监听', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  for (const wait of [false, true]) {
    const w = worker()
    w.env.pageOffset = 1
    const r = w.request()
    r.permission = wait
    r.authorization.scope = scope(list.account, source.id, plan, wait)
    assert.ok((await w.send('start', r)).ok)
    const j = w.state.job!
    assert.equal(j.phase, wait ? 'MONITORING' : 'READY', j.reason)
    assert.equal(j.errors, 0)
    assert.equal(j.checks, 1)
    assert.equal(w.paid(), 0)
    if (wait) {
      w.env.free = 2
      await w.send('changed', null, 2)
      assert.equal(w.state.job?.phase, 'VERIFYING')
      assert.equal(w.state.job?.picked?.at, Date.now())
      assert.equal(w.paid(), 1)
    }
  }
})
test('持续抢一台时多轮缺货继续刷新，首次有货才提交，结束后忽略到期消息', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const w = worker()
  assert.ok((await w.start()).ok)
  for (let round = 1; round <= 4; round++) {
    const j = w.state.job!
    assert.equal(j.phase, 'MONITORING')
    assert.equal(j.checks, round)
    assert.match(j.reason, /暂无足够的空闲卡。继续等卡/)
    assert.equal(w.state.logs.filter((x) => x.message.includes('继续等卡')).length, 1)
    assert.equal(j.errors, 0)
    assert.equal(w.paid(), 0)
    assert.equal(w.env.armed, Date.now() + 1000)
    if (round === 4) w.env.free = 2
    t.mock.timers.tick(1000)
    await w.send('due', w.env.armed, 2)
  }
  assert.equal(w.state.job?.phase, 'VERIFYING')
  await w.send('due', w.env.armed, 2)
  // 第四次到期时页面已出现候选，直接复核这台，不能刷掉。
  assert.equal(w.actions.filter((x) => x === 'reload').length, 3)
  assert.equal(w.paid(), 1)
})
test('页面到期信号提前 1 毫秒或丢失时按原期限补查，两个来源不能双刷', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  await w.start()
  const due = w.env.armed
  t.mock.timers.tick(999)
  await w.send('due', due, 2)
  assert.equal(w.state.job?.checks, 1)
  t.mock.timers.tick(251)
  await w.send('autoScan')
  assert.equal(w.state.job?.checks, 2)
  await w.send('due', due, 2)
  assert.equal(w.actions.filter((a) => a === 'reload').length, 1)
  t.mock.timers.tick(1250)
  await w.send('autoScan')
  assert.equal(w.state.job?.checks, 3)
  assert.equal(w.paid(), 0)
  await w.send('pause')
  t.mock.timers.tick(60000)
  await w.send('autoScan')
  assert.equal(w.state.job?.phase, 'PAUSED')
  assert.equal(w.actions.filter((a) => a === 'reload').length, 2)
})
test('暂时加载异常按退避时间重试，恢复后首次有卡仅发送一次提交', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  await w.start()
  w.env.pageOffset = -26000
  await w.send('changed', null, 2)
  assert.equal(w.state.job?.phase, 'BACKOFF')
  w.env.pageOffset = 0
  w.env.free = 2
  t.mock.timers.tick(1999)
  await w.send('autoScan')
  assert.equal(w.paid(), 0)
  t.mock.timers.tick(1)
  await w.send('autoScan')
  assert.equal(w.paid(), 1)
  t.mock.timers.tick(30000)
  await w.send('changed', null, 2)
  assert.equal(w.paid(), 1)
})
test('仅当前任务的当前轮次和目标标签可唤醒，不改动刷新截止时间', async () => {
  const w = worker()
  assert.ok((await w.start()).ok)
  const { env, send, actions } = w
  assert.equal(actions.at(-1), 'listen')
  const deadline = w.alarms.get('watch-next')
  assert.equal(env.armed, w.state.job?.next)
  assert.equal(env.armed - w.state.job!.last, 1000)
  assert.ok(deadline && deadline.scheduledTime > env.armed)
  const n = actions.length
  env.tab = 1
  await send('autoScan')
  env.tab = 2
  assert.equal(w.state.bind, undefined)
  assert.equal(w.state.job?.tab, 2)
  await send('due', env.armed - 10000, 2)
  await send('changed', null, 3)
  await send('changed', null, 2, 'earlier')
  await send('changed', null, 2, w.state.job?.id, 0)
  assert.equal(actions.length, n)
  env.free = 1
  await Promise.all([send('changed', null, 2), send('changed', null, 2)])
  assert.equal(w.state.job?.checks, 2)
  assert.equal(w.alarms.get('watch-next'), deadline)
  env.free = 2
  await Promise.all([send('changed', null, 2), send('changed', null, 2)])
  assert.ok(!actions.includes('reload'))
  assert.equal(w.paid(), 1)
})
test('确认期间进程中断、网页断线或锁写入失败均不重放', async () => {
  for (const fault of ['offline', 'failWrite', 'crash'] as const) {
    const w = worker()
    w.env.free = 2
    if (fault !== 'crash') w.env[fault] = true
    await w.start()
    if (fault === 'crash') w.state.job!.phase = 'CONFIRMING'
    w.restart()
    await w.send('changed', null, 2)
    if (fault === 'failWrite') {
      assert.equal(w.paid(), 0)
      assert.equal(w.state.job?.phase, 'PAUSED')
      assert.equal(w.state.job?.attempted, undefined)
      assert.match(w.state.job!.reason, /未发送创建/)
      continue
    }
    assert.equal(w.state.job?.phase, 'VERIFYING')
    for (const op of ['start', 'stop', 'forget', 'resume']) assert.equal((await w.send(op, w.request())).ok, false)
    assert.equal(w.paid(), 1)
  }
})
test('恢复后允许同账号新标签核对唯一 ID，不把多条新增记录或不同账号误记为成功', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  w.restart()
  w.env.tab = 7
  w.env.list.account = 'b'.repeat(64)
  assert.equal((await w.send('scan')).ok, false)
  w.env.list.account = list.account
  w.env.list.sources.push(target, { ...source, id: 'anotherttt-87654321' })
  await w.send('autoScan')
  assert.equal((await w.send('review', target.id)).ok, false)
  w.env.list.sources.pop()
  await w.send('autoScan')
  assert.equal((await w.send('review', target.id, undefined, 'other')).ok, false)
  assert.equal((await w.send('review', target.id)).ok, true)
  assert.equal(w.state.job?.result?.id, target.id)
  assert.equal(w.state.job?.phase, 'RECORDED')
  await w.send('changed', null, 2)
  assert.equal(w.paid(), 1)
})
test('确认失败要求本任务读取及新列表复查，同毫秒操作不混用旧快照或授权', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const w = worker()
  w.env.free = 2
  const r = w.request(),
    revision = w.state.revision
  await w.start()
  assert.equal((await w.send('review', '确认失败')).ok, false)
  w.env.tab = 1
  await w.send('scan')
  assert.equal(w.state.bind?.reviewFor, w.state.job?.id)
  assert.equal(w.state.bind?.at, w.state.job?.attempted)
  w.env.list.sources.push(target)
  assert.equal((await w.send('review', '确认失败')).ok, false)
  assert.equal(w.state.job?.phase, 'VERIFYING')
  w.env.list.sources.pop()
  assert.equal((await w.send('review', '确认失败')).ok, true)
  assert.equal(w.state.job?.phase, 'REJECTED')
  assert.equal(w.actions.filter((x) => x === 'openList').length, 2)
  assert.equal((await w.send('start', r, undefined, undefined, undefined, revision)).ok, false)
  assert.equal(w.paid(), 1)
})
test('选机中可立即暂停，过期的停止消息不能中断其他任务', async () => {
  const w = worker()
  w.env.hold = true
  w.env.free = 2
  const start = w.start()
  await w.selecting
  await Promise.all([start, w.send('pause')])
  assert.equal(w.state.job?.phase, 'PAUSED')
  assert.equal(w.paid(), 0)
  assert.equal((await w.send('stop', null, undefined, 'other')).ok, false)
  await w.send('stop')
  assert.equal(w.state.job?.phase, 'STOPPED')
  await w.send('changed', null, 2)
  assert.equal(w.paid(), 0)
})
test('空闲回收重新监听，浏览器重启暂停，失效的页面回复不能提交', async () => {
  const w = worker()
  await w.start()
  w.restart()
  await w.send('autoScan')
  assert.equal(w.state.job?.phase, 'MONITORING')
  assert.ok(w.actions.filter((x) => x === 'listen').length >= 2)
  w.env.session = false
  w.restart()
  await w.send('changed', null, 2)
  assert.equal(w.state.job?.phase, 'PAUSED')
  w.env.free = NaN
  await w.send('resume')
  assert.equal(w.state.job?.phase, 'PAUSED')
  assert.match(w.state.job!.reason, /回复格式/)
  assert.equal(w.paid(), 0)
})
test('默认运行设置与预设由后台校验后写入，拒绝过期覆盖', async () => {
  const w = worker()
  const settings = { interval: 0.5, failures: 3, minutes: 12 }
  await w.send('settings', settings)
  await w.send('presets', [{ plan, name: '训练' }])
  assert.deepEqual(w.state.settings, settings)
  const result = await w.send('presets', [], undefined, undefined, undefined, 1)
  assert.equal(result.ok, false)
  assert.deepEqual(w.state.presets, [{ plan, name: '训练' }])
  await w.send('settings', null)
  assert.equal(w.state.settings, undefined)
})

test('提交回执连续写入失败，持久化锁与唤醒保留，存储恢复后仍不能重发', async () => {
  const w = worker()
  w.env.free = 2
  w.env.failVerify = true
  assert.equal((await w.start()).ok, false)
  assert.equal(w.state.job?.phase, 'CONFIRMING')
  assert.equal(w.paid(), 1)
  assert.ok(w.alarms.has('watch-next'))
  assert.equal((await w.send('forget')).ok, false)
  w.env.failVerify = false
  await w.send('autoScan')
  assert.equal(w.state.job?.phase, 'VERIFYING')
  assert.equal(w.alarms.size, 0)
  assert.equal((await w.start()).ok, false)
  assert.equal(w.paid(), 1)
})
test('会话读取失败时不能自动接管浏览器重启前的任务', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  await w.start()
  w.env.session = false
  w.env.failSession = true
  w.env.free = 2
  t.mock.timers.tick(1000)
  w.restart()
  await w.send('due', w.env.armed, 2)
  assert.equal(w.paid(), 0)
  w.env.failSession = false
  await w.send('autoScan')
  assert.equal(w.state.job?.phase, 'PAUSED')
  assert.equal(w.paid(), 0)
})
test('同任务同轮次重新挂载后，旧监听器不能触发选机', async () => {
  const w = worker()
  await w.start()
  const old = w.env.key
  await w.send('loaded', undefined, 2)
  assert.notEqual(w.env.key, old)
  w.env.free = 2
  await w.send('changed', undefined, 2, undefined, undefined, undefined, old)
  assert.equal(w.state.job?.checks, 1)
  assert.equal(w.paid(), 0)
  await w.send('changed', undefined, 2)
  assert.equal(w.paid(), 1)
})
test('刷新等待时停止立即移除监听，迟到的新文档不能继续', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  w.env.deferLoad = true
  await w.start()
  t.mock.timers.tick(1000)
  const next = w.send('due', w.env.armed, 2)
  await flush()
  assert.equal(w.updates.size, 1)
  await Promise.all([next, w.send('stop')])
  assert.equal(w.updates.size, 0)
  w.complete()
  assert.equal(w.state.job?.phase, 'STOPPED')
  assert.equal(w.alarms.size, 0)
  assert.equal(w.paid(), 0)
})
test('标签关闭、前台窗口变化会暂停，不能付费', async () => {
  for (const key of ['lost', 'foreground'] as const) {
    const w = worker()
    await w.start()
    w.env.free = 2
    w.env[key] = key === 'lost'
    await w.send('changed', undefined, 2)
    assert.equal(w.state.job?.phase, 'PAUSED')
    assert.equal(w.paid(), 0)
  }
})
test('连续 3600 轮模拟时间每轮只持久化一次，监听与日志有界，结束不重复下单', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  await w.start()
  const writes = w.env.writes
  for (let n = 0; n < 3600; n++) {
    t.mock.timers.tick(1000)
    await w.send('due', w.env.armed, 2)
  }
  assert.equal(w.state.job?.checks, 3601)
  assert.equal(w.env.writes - writes, 3600)
  assert.equal(w.actions.filter((a) => a === 'reload').length, 3600)
  assert.equal(w.updates.size, 0)
  assert.equal(w.alarms.size, 2)
  assert.ok(w.state.logs.length < 10)
  w.env.free = 2
  await Promise.all([w.send('changed', null, 2), w.send('changed', null, 2)])
  assert.equal(w.state.job?.phase, 'VERIFYING')
  assert.equal(w.alarms.size, 0)
  assert.equal(w.paid(), 1)
})

test('手动刷新后只向新文档应用一次条件，等待完整加载再读，不追加重载', async () => {
  const w = worker()
  await w.start()
  w.env.documentId = 'manual'
  const n = w.targets.length
  await Promise.all([w.send('loaded', null, 2), w.send('loaded', null, 2)])
  assert.equal(w.state.job?.checks, 2)
  assert.equal(w.state.job?.phase, 'MONITORING')
  assert.deepEqual(
    w.targets.slice(n).filter((x) => x[2]),
    [['configure', 2, 'manual']]
  )
  assert.ok(!w.actions.includes('reload'))
  assert.equal(w.paid(), 0)
})
test('关闭无关标签不打扰任务，关闭原列表即使长间隔仍能暂停并清理监听', async () => {
  const w = worker()
  await w.start()
  w.closeTab(3)
  await flush()
  assert.equal(w.state.job?.phase, 'MONITORING')
  w.closeTab(1)
  await flush()
  assert.equal(w.state.job?.phase, 'PAUSED')
  assert.match(w.state.job!.reason, /关闭/)
  assert.equal(w.alarms.size, 0)
  assert.equal((await w.send('resume')).ok, false)
  assert.equal(w.paid(), 0)
})
test('自动读取失败不保留旧绑定，无变化的完整列表不反复写入', async () => {
  const w = worker()
  w.env.tab = 1
  await w.send('autoScan')
  const n = w.env.writes
  await w.send('autoScan')
  assert.equal(w.env.writes, n)
  w.env.tab = 2
  w.env.free = NaN
  await w.send('autoScan')
  assert.equal(w.state.bind, undefined)
})

test('持久化订单损坏时拒绝覆盖、清除和再次授权，原记录不变', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  const r = w.request()
  delete w.state.job!.picked
  const original = structuredClone(w.state)
  for (const cmd of ['forget', 'start', 'stop', 'clear']) assert.equal((await w.send(cmd, r)).ok, false)
  assert.deepEqual(w.state, original)
  assert.equal(w.paid(), 1)
})

test('模拟与提醒命中后可直接开始下一轮，旧的启动消息不能重新执行', async () => {
  for (const mode of ['simulate', 'watch']) {
    const w = worker()
    w.env.free = 2
    const input = { ...w.request(), mode, authorization: undefined }
    const revision = w.state.revision
    assert.ok((await w.send('start', input)).ok)
    assert.equal(w.state.job?.phase, 'READY')
    const id = w.state.job?.id
    assert.ok(!(await w.send('start', input, undefined, id, undefined, revision)).ok)
    await w.send('autoScan')
    assert.ok((await w.send('start', { ...input, documentKey: w.state.bind!.page.documentKey })).ok)
    assert.notEqual(w.state.job?.id, id)
    assert.equal(w.paid(), 0)
  }
})

test('清空日志、型号缓存和自动同步不作废任务或设置，真实的并发编辑仍拒绝', async () => {
  const w = worker()
  const initial = w.state.revision
  await w.send('clear')
  await w.send('autoScan')
  assert.ok((await w.send('settings', { ...plan }, undefined, undefined, undefined, initial)).ok)
  assert.ok(!(await w.send('settings', null, undefined, undefined, undefined, initial)).ok)
  const revision = w.state.revision
  const req = w.request()
  await w.send('clear')
  assert.ok((await w.send('start', req, undefined, undefined, undefined, revision)).ok)
  await w.send('pause')
  const paused = w.state.revision
  await w.send('clear')
  assert.ok((await w.send('resume', undefined, undefined, w.state.job?.id, undefined, paused)).ok)
  await w.send('stop')
})

test('同地址换文档时旧读页不能绑定或启动，重新读取后才能继续', async () => {
  const w = worker()
  w.env.free = 2
  w.env.documentKey = 'replacement'
  assert.equal((await w.start()).ok, false)
  assert.ok(!w.actions.includes('select'))
  await w.send('autoScan')
  assert.equal(w.state.bind?.page.documentKey, 'replacement')
  w.env.rotating = true
  await w.send('autoScan')
  assert.equal(w.state.bind, undefined)
  assert.equal(w.updates.size, 0)
  assert.equal(w.paid(), 0)
})

test('暂停期间关闭实例列表会禁用继续并保留停止入口', async () => {
  const w = worker()
  await w.start()
  await w.send('pause')
  w.closeTab(1)
  await flush()
  assert.equal(w.state.job?.listTab, -1)
  assert.equal((await w.send('resume')).ok, false)
  assert.ok((await w.send('stop')).ok)
  assert.equal(w.paid(), 0)
})

test('自动读页遇到表头和空表体先返回型号，补读到真实行后停止，不重载或重复写空表', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const w = worker()
  w.env.emptyTable = true
  assert.equal((await w.send('autoScan')).retry, true)
  const writes = w.env.writes
  assert.equal(w.state.bind?.page.kind === 'clone' && w.state.bind.page.choices.length, plan.models.length)
  t.mock.timers.tick(5000)
  assert.equal((await w.send('autoScan')).retry, true)
  assert.equal(w.env.writes, writes)
  w.env.emptyTable = false
  assert.equal((await w.send('autoScan')).retry, false)
  assert.equal(w.state.bind?.page.kind === 'clone' && w.state.bind.page.hosts.length, 1)
  assert.deepEqual(w.actions, ['scanReady', 'scanReady', 'scanReady'])
})

test('启动读表期间切换活动页不创建任务，不改动网页选择', async () => {
  const w = worker()
  w.env.free = 2
  w.env.switchDuringStart = true
  assert.equal((await w.start()).ok, false)
  assert.equal(w.state.job, undefined)
  assert.ok(!w.actions.includes('configure'))
  assert.equal(w.paid(), 0)
})

test('上一轮的迟到停止请求不取消新一轮的首次读页', async () => {
  const w = worker()
  w.env.free = 2
  const r = { ...w.request(), mode: 'simulate', authorization: undefined }
  await w.send('start', r)
  const old = w.state.job!.id
  await w.send('autoScan')
  w.env.waitForScan = true
  const next = w.send('start', r)
  await w.selecting
  const stale = w.send('stop', null, undefined, old)
  w.unblock()
  assert.equal((await next).ok, true)
  assert.equal((await stale).ok, false)
  assert.notEqual(w.state.job!.id, old)
  assert.equal(w.state.job!.phase, 'READY')
  assert.ok(!w.actions.includes('cancel'))
  assert.equal(w.paid(), 0)
})
test('订单核对清单同址换文档时需重读，结果未明不解除锁', async () => {
  const w = worker()
  w.env.free = 2
  await w.start()
  w.env.tab = 1
  w.env.list.sources.push(target)
  await w.send('autoScan')
  w.env.documentKey = 'new-list'
  assert.equal((await w.send('review', target.id)).ok, false)
  assert.equal(w.state.job?.phase, 'VERIFYING')
  assert.equal((await w.start()).ok, false)
  await w.send('autoScan')
  assert.equal((await w.send('review', target.id)).ok, true)
  assert.equal(w.paid(), 1)
})

test('任务页上报型号不重复写入，无关标签的真实型号仍可缓存', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const w = worker()
  await w.send('autoScan')
  await w.start()
  const before = w.env.writes
  const item = { account: list.account, region: '其他区', choices: ['TEST Series'], at: Date.now() }
  await w.send('catalog', item, 2)
  assert.equal(w.env.writes, before)
  await w.send('catalog', item, 5)
  assert.equal(w.env.writes, before + 1)
  assert.equal(w.state.catalogs?.[0].region, '其他区')
  assert.equal(w.state.job?.phase, 'MONITORING')
  await w.send('stop')
})

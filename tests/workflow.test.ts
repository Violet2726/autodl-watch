import { scope } from '../src/authorization'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Fault, type Job, type Command, type Page, type Mode, locked } from '../src/domain'
import { Workflow, type Ports, reviewEvidence } from '../src/workflow'
import { list, clone, source, plan, host } from './fixture'

function mock() {
  const env = {
    now: 10000,
    document: 'clone',
    job: null as Job | null,
    calls: [] as string[],
    notes: [] as string[],
    list: structuredClone(list),
    clone: structuredClone(clone),
    fault: '',
    cancelled: false
  }
  const io: Ports = {
    now: () => env.now,
    cancelled: () => env.cancelled,
    save: async (job) => {
      env.job = structuredClone(job)
    },
    listSleeping: async () => false,
    activeClone: async () => env.fault !== 'background',
    readJob: async (verify) =>
      env.fault === 'noRecord' || !env.job || !verify(env.job) ? undefined : structuredClone(env.job),
    ask: async (tab: number, c: Command): Promise<Page> => {
      env.calls.push(c.op)
      if (c.op === 'confirmOnce') {
        assert.equal(env.job?.phase, 'CONFIRMING')
        assert.ok(env.job?.attempted)
        if (env.fault === 'unknown') throw new Fault('网络', '结果不明')
        if (env.fault === 'taken') throw new Fault('库存', '官网提示空闲 GPU 不足或已被占用')
      }
      if (env.fault === 'login') throw new Fault('登录', '需要登录')
      if (env.fault === 'offline') throw new Fault('网络', '断线')
      if (tab === 1 || c.op === 'enter')
        return { ...structuredClone(env.list), documentKey: 'list', documentAt: env.now }
      const p = structuredClone(env.clone)
      if (c.op === 'configure' && env.fault === 'slow') env.now += 25001
      if (c.op === 'configure' && env.fault === 'rollback') env.now -= 10
      if (c.op === 'configure' && env.fault === 'delayed') env.now += 400
      if (c.op === 'recheck') {
        if (env.fault === 'replaced') env.document = 'another'
        if (env.fault === 'other') p.hosts[0].id = 'Other机'
        if (env.fault === 'unselected') p.hosts[0].selected = false
        if (env.fault === 'expiredSource') env.now += 25000
        if (env.fault === 'updated') p.hosts[0].cents = 411
      }
      if (c.op === 'select' && env.fault === 'afterPick') p.hosts[0].cents = 320
      if (c.op === 'select' && env.fault === 'count') p.count++
      if (c.op === 'select' && env.fault === 'baseline') env.list.sources.push(target)
      for (const h of p.hosts) {
        if (c.op === 'select' && env.fault === 'spec') h.memory = 64
        h.at = env.fault === 'stale' ? env.now - 26000 : env.now
        if (env.fault === 'delayed') h.at += 15
        if (env.fault === 'ahead' || (env.fault === 'selectAhead' && c.op === 'select')) h.at += 1001
        if (c.op === 'select') h.selected = h.id === c.expected.id
        if ((c.op === 'select' || c.op === 'recheck') && env.fault === 'price') h.cents = 501
      }
      p.at = env.fault === 'stale' ? env.now - 26000 : env.now
      return { ...p, documentKey: env.document, documentAt: env.now }
    },
    notify: async (t) => {
      env.notes.push(t)
      if (env.fault === 'notification') throw new Error('channel disconnected')
    },
    waitTab: async () => {},
    openList: async () => 2,
    reload: async () => {
      env.document += 'x'
      env.calls.push('reload')
    }
  }
  const start = (mode: Mode = 'watch', permission = true, manual = false, authorized = true) =>
    new Workflow(io).start(
      {
        sourceId: source.id,
        mode,
        plan,
        permission,
        authorization:
          mode === 'once' && authorized
            ? {
                scope: scope(list.account, source.id, plan, permission),
                issued: env.now,
                platformAllowed: true,
                acceptPlatformRate: true
              }
            : undefined
      },
      manual
        ? { tab: 2, page: { ...clone, documentKey: 'clone' } }
        : { tab: 1, page: { ...list, documentKey: 'list' } },
      [1]
    )
  const resume = (why: 'alarm' | 'resume' | 'change' = 'alarm') =>
    new Workflow(io).cycle(structuredClone(env.job!), why)
  return { env, start, resume }
}
const target = { ...source, id: 'testtarget-87654321', machine: host.id }
const page = { ...list, sources: [source, target] }
test('未授权单次抢卡和监控在访问网页前拒绝', async () => {
  const { env, start } = mock()
  await assert.rejects(start('once', true, true, false))
  await assert.rejects(start('watch', false))
  assert.equal(env.calls.length, 0)
})
test('模拟从实例列表进入并复核，无提交，无第二轮', async () => {
  const { env, start, resume } = mock()
  await start('simulate')
  const n = env.calls.length
  assert.deepEqual(env.calls, ['scan', 'enter', 'configure', 'scan', 'select', 'scan', 'recheck'])
  assert.equal(env.job?.phase, 'READY')
  await resume()
  assert.equal(env.calls.length, n)
  assert.equal(env.notes.length, 0)
})
test('手动接管选机页，不重复导航，成功核对后只提醒一次', async () => {
  const { env, start, resume } = mock()
  await start('watch', true, true)
  await resume()
  assert.ok(!env.calls.includes('enter'))
  assert.equal(env.notes.length, 1)
  assert.deepEqual(reviewEvidence(env.job!, page).target, target)
  assert.equal(reviewEvidence(env.job!, { ...page, complete: false }).target, undefined)
})
test('忽略型号顺序、页面默认选中和报价高低，抢第一台满足硬条件的主机', async () => {
  const { env, start } = mock()
  env.clone.hosts = [
    { ...host, id: 'A1机', selected: false, free: 0 },
    { ...host, id: 'Z3机', selected: false, gpu: 'TEST Plus', cents: 890 },
    { ...host, id: 'A2机', selected: true, cents: 100, free: 4 }
  ]
  await start('once', false, true)
  assert.equal(env.job!.phase, 'VERIFYING')
  assert.equal(env.job!.picked?.id, 'Z3机')
  assert.equal(env.calls.filter((x) => x === 'select').length, 1)
})
test('源运行或地区改变均不允许进入', async () => {
  const { env, start } = mock()
  env.list.sources[0].status = '运行中 无卡模式'
  await assert.rejects(start())
  env.list.sources[0] = { ...source, region: '不同区' }
  await assert.rejects(start())
  assert.ok(!env.calls.includes('enter'))
})
test('刷新前刚出现合规主机时复用本轮读表，直接核对且不重载', async () => {
  const { env, start, resume } = mock()
  env.clone.hosts[0].free = 0
  await start()
  assert.equal(env.job!.phase, 'MONITORING')
  await resume()
  assert.equal(env.job!.checks, 1)
  env.now = env.job!.next
  env.clone.hosts[0].free = 2
  await resume()
  assert.equal(env.job!.checks, 2)
  assert.equal(env.calls.filter((x) => x === 'reload').length, 0)
  assert.equal(env.calls.filter((x) => x === 'configure').length, 1)
  assert.equal(env.notes.length, 1)
  assert.equal(env.job!.phase, 'READY')
})
test('刷新边界的候选仍须复核来源和单次授权，重复到期不重发', async () => {
  for (const changed of [true, false]) {
    const { env, start, resume } = mock()
    env.clone.hosts[0].free = 0
    await start('once', true, true)
    const before = env.calls.length
    env.now = env.job!.next
    env.clone.hosts[0].free = 2
    if (changed) env.list.sources[0].status = '运行中'
    await resume()
    await resume()
    assert.equal(env.job!.phase, changed ? 'PAUSED' : 'VERIFYING')
    assert.deepEqual(
      env.calls.slice(before),
      changed ? ['reloadCheck', 'scan'] : ['reloadCheck', 'scan', 'select', 'scan', 'confirmOnce']
    )
  }
})
test('新鲜无卡轮次无需反复扫描来源，定期复查和间隔较长时仍要验证', async () => {
  const { env, start, resume } = mock()
  env.clone.hosts[0].free = 0
  await start('once', true, true)
  const before = env.calls.length
  env.now = env.job!.next
  await resume()
  assert.deepEqual(env.calls.slice(before), ['reloadCheck', 'reload', 'configure'])
  env.now += 30000
  env.list.sources[0].status = '运行中'
  await resume()
  assert.equal(env.job!.phase, 'PAUSED')
  assert.ok(!env.calls.includes('confirmOnce'))
})
test('长时间挂起后的候选必须刷新，不能拿旧表直接备单', async () => {
  const { env, start, resume } = mock()
  env.clone.hosts[0].free = 0
  await start()
  env.now += 30000
  env.clone.hosts[0].free = 2
  await resume()
  assert.ok(env.calls.includes('reload'))
  assert.ok(env.calls.indexOf('reload') < env.calls.indexOf('select'))
})
test('暂停、继续、停止与超时唤醒不补刷', async () => {
  const { env, start, resume } = mock()
  env.clone.hosts[0].free = 0
  await start()
  const n = env.calls.length
  env.job!.phase = 'PAUSED'
  await resume()
  assert.equal(env.calls.length, n)
  assert.ok(locked(env.job!))
  await resume('resume')
  assert.equal(env.job!.phase, 'MONITORING')
  assert.ok(!env.calls.includes('reload'))
  env.now = env.job!.until + 1
  await resume()
  assert.equal(env.job!.phase, 'STOPPED')
  await resume()
  assert.ok(!locked(env.job!))
  assert.ok(!env.calls.includes('reload'))
})
test('登录失效或清单变化暂停，网络失败指数退避至上限', async () => {
  for (const cause of ['login', 'offline', 'changed']) {
    const { env, start, resume } = mock()
    env.clone.hosts[0].free = 0
    await start(cause === 'changed' ? 'once' : 'watch')
    env.fault = cause
    env.now = env.job!.next
    if (cause === 'changed') {
      env.list.sources.push(target)
      env.now += 30000
    }
    if (cause === 'offline') env.job!.plan.failures = 2
    await resume()
    if (cause === 'offline') {
      assert.equal(env.job!.phase, 'BACKOFF')
      assert.equal(env.job!.next - env.now, plan.interval * 2000)
      env.now = env.job!.next
      await resume()
    }
    assert.equal(env.job!.phase, cause === 'login' ? 'LOGIN_REQUIRED' : 'PAUSED')
    assert.equal(env.notes.length, 1)
  }
})
test('同机同配置变价经网页重新核对后，按新报价备单', async () => {
  const { env, start } = mock()
  env.fault = 'price'
  await start()
  assert.equal(env.job!.phase, 'READY')
  assert.equal(env.job!.picked?.cents, 501)
  assert.equal(env.notes.length, 1)
})
test('重试连续计数，无库存正常读表会清零，身份异常无需等到阈值', async () => {
  const { env, start, resume } = mock()
  env.clone.hosts[0].free = 0
  await start('once', true, true)
  env.fault = 'offline'
  env.now = env.job!.next
  await resume()
  assert.equal(env.job!.errors, 1)
  env.fault = ''
  env.now = env.job!.next
  await resume()
  assert.equal(env.job!.phase, 'MONITORING')
  assert.equal(env.job!.errors, 0)
  env.fault = 'login'
  env.now = env.job!.next
  await resume()
  assert.equal(env.job!.phase, 'LOGIN_REQUIRED')
  assert.equal(env.job!.errors, 0)
})
test('提交后断线必须锁定，不能退避、继续或发出第二次提交', async () => {
  const { env, start, resume } = mock()
  env.fault = 'unknown'
  await start('once', true, true)
  assert.equal(env.job!.phase, 'VERIFYING')
  assert.equal(env.job!.next, 0)
  await resume()
  await resume('change')
  await resume('resume')
  assert.equal(env.calls.filter((x) => x === 'confirmOnce').length, 1)
})
test('变更授权范围或延长监控时间会在提交前暂停', async () => {
  for (const mutate of [
    (j: Job) => {
      j.plan.copy = !j.plan.copy
    },
    (j: Job) => {
      j.plan.count++
    },
    (j: Job) => {
      j.until += 10000
    },
    (j: Job) => {
      j.account = 'other'
    },
    (j: Job) => {
      j.id = 'other'
    }
  ]) {
    const { env, start, resume } = mock()
    env.clone.hosts[0].free = 0
    await start('once', true, true)
    mutate(env.job!)
    env.clone.hosts[0].free = 2
    await resume('change')
    assert.equal(env.job!.phase, 'PAUSED')
    assert.ok(!env.calls.includes('confirmOnce'))
  }
})
test('单次抢卡预授权后命中直接提交一次，不重复授权或提交', async () => {
  const { env, start, resume } = mock()
  env.clone.hosts[0].free = 0
  await start('once', true, true)
  assert.equal(env.job!.phase, 'MONITORING')
  assert.equal(env.job!.next - env.now, 1000)
  const n = env.calls.length
  env.clone.hosts[0].free = 2
  env.now += 100
  await resume('change')
  assert.equal(env.job!.phase, 'VERIFYING')
  assert.deepEqual(env.calls.slice(n), ['inspect', 'scan', 'select', 'scan', 'confirmOnce'])
  await resume('change')
  await resume()
  assert.equal(env.calls.length, n + 5)
  assert.equal(env.notes.length, 1)
})
test('非命中 DOM 事件不提前、不推迟正常刷新，重启后保持原计划', async () => {
  const { env, start, resume } = mock()
  env.clone.hosts[0].free = 0
  await start()
  const deadline = env.job!.next
  for (let i = 0; i < 3; i++) {
    env.now += 250
    await resume('change')
    assert.equal(env.job!.next, deadline)
  }
  assert.ok(!env.calls.includes('reload'))
  env.now = deadline
  await resume()
  assert.equal(env.calls.filter((x) => x === 'reload').length, 1)
  assert.equal(env.job!.next, deadline + 1000)
})
test('未启用等待、模拟、已暂停、退避、提交不明时不响应库存信号', async () => {
  for (const mode of ['once', 'simulate'] as const) {
    const { env, start, resume } = mock()
    env.clone.hosts[0].free = 0
    await start(mode, false)
    const n = env.calls.length
    assert.equal(env.job!.phase, 'READY')
    await resume('change')
    assert.equal(n, env.calls.length)
  }
  const { env, start, resume } = mock()
  env.clone.hosts[0].free = 0
  await start()
  const n = env.calls.length
  for (const phase of ['PAUSED', 'BACKOFF', 'VERIFYING', 'READY', 'RECORDED'] as const) {
    env.job!.phase = phase
    await resume('change')
    assert.equal(n, env.calls.length)
  }
  env.job!.attempted = env.now
  env.job!.phase = 'MONITORING'
  await resume('change')
  env.now = env.job!.next
  await resume()
  assert.equal(n, env.calls.length)
})
test('空表持续等待，过期数据触发退避，缺失持久化凭证不能提交', async () => {
  const empty = mock()
  empty.env.clone.hosts = []
  await empty.start('watch', true, true)
  assert.equal(empty.env.job?.phase, 'MONITORING')
  assert.equal(empty.env.job?.errors, 0)
  assert.match(empty.env.job!.reason, /表为空/)
  const stale = mock()
  stale.env.fault = 'stale'
  await stale.start('once', true, true)
  assert.equal(stale.env.job?.phase, 'BACKOFF')
  assert.equal(stale.env.job?.last, 0)
  assert.equal(stale.env.job?.checks, 0)
  assert.deepEqual(stale.env.job?.hosts, [])
  assert.ok(!stale.env.calls.includes('select'))
  const locked = mock()
  locked.env.fault = 'noRecord'
  await locked.start('once', true, true)
  assert.equal(locked.env.job?.phase, 'VERIFYING')
  assert.ok(!locked.env.calls.includes('confirmOnce'))
})
test('主机时间轻微超前时采用发起读表的时间，选机复核不延长报价寿命', async () => {
  const { env, start } = mock()
  const sent = env.now
  env.fault = 'delayed'
  await start('once', false, true)
  assert.equal(env.job?.phase, 'VERIFYING')
  assert.equal(env.job?.last, sent + 400)
  assert.equal(env.job?.picked?.at, sent)
  assert.equal(env.calls.filter((c) => c === 'confirmOnce').length, 1)
})
test('时钟差过大、系统时间回拨、读取超过 25 秒均不可发出提交', async () => {
  for (const fault of ['ahead', 'selectAhead', 'rollback', 'slow']) {
    const { env, start } = mock()
    env.fault = fault
    await start('once', true, true)
    assert.equal(env.job?.phase, fault === 'slow' ? 'BACKOFF' : 'PAUSED')
    assert.match(env.job!.reason, fault === 'slow' ? /超过 25 秒/ : /时间/)
    assert.equal(env.job?.attempted, undefined)
    assert.ok(!env.calls.includes('confirmOnce'))
  }
})
test('前台、来源清单、主机规格、卡数任一不符均不发出创建', async () => {
  for (const fault of ['background', 'spec', 'count', 'baseline']) {
    const { env, start } = mock()
    env.fault = fault
    await start('once', false, true)
    assert.equal(env.job?.phase, 'PAUSED')
    assert.equal(env.job?.attempted, undefined)
    assert.ok(!env.calls.includes('confirmOnce'))
  }
})

test('长间隔睡眠后的库存变化不提前刷新或选机，原截止时间到后先刷新再核对', async () => {
  const { env, start, resume } = mock()
  env.clone.hosts[0].free = 0
  await start('watch')
  const j = env.job!
  j.plan.interval = 60
  j.next = env.now + 60000
  env.clone.hosts[0].free = 2
  env.now += 30000
  await resume('change')
  assert.equal(env.job?.phase, 'MONITORING')
  assert.ok(!env.calls.includes('select') && !env.calls.includes('reload'))
  env.now += 30000
  await resume('change')
  assert.equal(env.job?.phase, 'READY')
  assert.ok(env.calls.includes('reload') && env.calls.indexOf('reload') < env.calls.indexOf('select'))
})
test('两次读表之间时钟倒退即暂停，不延长付费授权', async () => {
  const { env, start, resume } = mock()
  env.clone.hosts[0].free = 0
  await start('once')
  env.now -= 1
  env.clone.hosts[0].free = 2
  await resume('change')
  assert.equal(env.job?.phase, 'PAUSED')
  assert.equal(env.job?.attempted, undefined)
})

test('模拟和提醒只要求来源不变，其他实例变动不拦截选机，付费仍须完整清单', async () => {
  for (const mode of ['simulate', 'watch', 'once'] as const) {
    const { env, start, resume } = mock()
    env.clone.hosts[0].free = 0
    if (mode === 'simulate') {
      env.clone.hosts[0].free = 2
      env.fault = 'baseline'
      await start(mode, true, true)
    } else {
      await start(mode, true, true)
      env.list.sources.push(target)
      env.clone.hosts[0].free = 2
      await resume('change')
    }
    assert.equal(env.job!.phase, mode === 'once' ? 'PAUSED' : 'READY')
    assert.ok(!env.calls.includes('confirmOnce'))
  }
})

test('长间隔任务暂停超过快照期限，继续不能把旧页中的行重新标为刚到货', async () => {
  const { env, start, resume } = mock()
  env.clone.hosts[0].free = 0
  await start('watch')
  const j = env.job!
  j.plan.interval = 60
  j.next = j.last + 60000
  j.phase = 'PAUSED'
  env.clone.hosts[0].free = 2
  env.now += 31000
  await resume('resume')
  assert.equal(env.job!.phase, 'MONITORING')
  assert.equal(env.job!.next, j.next)
  assert.equal(env.job!.last, j.last)
  assert.ok(!env.calls.includes('reload') && !env.calls.includes('select'))
  env.now = j.next
  await resume()
  assert.ok(env.calls.indexOf('reload') >= 0 && env.calls.indexOf('reload') < env.calls.indexOf('select'))
})

test('没有主机行也必须校验整张快照时间，过期不算本轮成功读取', async () => {
  const { env, start } = mock()
  env.clone.hosts = []
  env.fault = 'stale'
  await start('watch', true, true)
  assert.equal(env.job!.phase, 'BACKOFF')
  assert.equal(env.job!.checks, 0)
  assert.equal(env.job!.last, 0)
})

test('网页核对完成后通知通道拒绝也不改写命中结果、回执或再次下单', async () => {
  for (const mode of ['watch', 'once'] as const) {
    const { env, start } = mock()
    env.fault = 'notification'
    await start(mode, true, true)
    assert.equal(env.job!.phase, mode === 'once' ? 'VERIFYING' : 'READY')
    assert.equal(env.job!.lastError, '')
    assert.equal(env.notes.length, 1)
    assert.equal(env.calls.filter((x) => x === 'confirmOnce').length, mode === 'once' ? 1 : 0)
  }
})

test('提交前允许明确无关的增删，以最后一次完整列表为基线，同目标新增仍阻止创建', async () => {
  for (const reason of ['unrelated', 'same', 'incomplete']) {
    const { env, start, resume } = mock()
    const old = { ...source, id: 'otherthing-00000011', gpu: 'OTHER' }
    env.list.sources.push(old)
    env.clone.hosts[0].free = 0
    await start('once', true, true)
    const extra = { ...target, gpu: reason === 'same' ? plan.models[1] : 'OTHER', machine: 'T8机' }
    env.list.sources = [source, extra]
    env.list.complete = reason !== 'incomplete'
    env.clone.hosts[0].free = 2
    await resume('change')
    if (reason === 'unrelated') {
      assert.equal(env.job!.phase, 'VERIFYING')
      assert.deepEqual(env.job!.baseline, [source.id, extra.id])
      assert.equal(env.calls.filter((x) => x === 'confirmOnce').length, 1)
    } else {
      assert.equal(env.job!.phase, 'PAUSED')
      assert.ok(!env.calls.includes('confirmOnce'))
    }
  }
})

test('首行库存合格但单卡价缺失、为零或整机溢出时，选择其后首个可核价行，不按价格排序', async () => {
  for (const cents of [null, 0, Number.MAX_SAFE_INTEGER]) {
    const { env, start } = mock()
    env.clone.hosts = [
      { ...host, id: 'P1机', cents, selected: false },
      { ...host, id: 'P2机', cents: 9999 },
      { ...host, id: 'P3机', cents: 1, selected: false }
    ]
    await start('once', true, true)
    assert.equal(env.job?.picked?.id, 'P2机')
    assert.equal(env.job?.phase, 'VERIFYING')
    assert.equal(env.calls.filter((x) => x === 'select').length, 1)
    assert.equal(env.calls.filter((x) => x === 'confirmOnce').length, 1)
  }
})

test('只有未报价行时单轮解释原因，持续模式等报价更新，不点选或误报费用异常', async () => {
  for (const mode of ['watch', 'simulate'] as const) {
    const { env, start, resume } = mock()
    env.clone.hosts[0].cents = null
    await start(mode, true, true)
    assert.equal(env.job?.phase, mode === 'simulate' ? 'READY' : 'MONITORING')
    assert.match(env.job!.reason, /报价|核价/)
    assert.equal(env.notes.length, 0)
    assert.ok(!env.calls.includes('select'))
    if (mode === 'simulate') continue
    env.clone.hosts[0].cents = 1000
    await resume('change')
    assert.equal(env.job?.picked?.cents, 1000)
    assert.equal(env.job?.phase, 'READY')
  }
})

test('提醒命中前源盘容量改变不再按旧容量宣告可迁移', async () => {
  const { env, start, resume } = mock()
  env.clone.hosts[0].free = 0
  await start('watch', true, true)
  env.list.sources[0].diskGB = 60
  env.clone.hosts[0].free = 2
  await resume('change')
  assert.equal(env.job?.phase, 'PAUSED')
  assert.equal(env.job?.picked, undefined)
  assert.match(env.job!.reason, /源盘|容量/)
  assert.ok(!env.notes.includes('发现符合条件的主机'))
})

test('库存监听先到期而只有未报价的主机时，仍按期刷新，不消耗异常次数', async () => {
  const { env, start, resume } = mock()
  env.clone.hosts[0].free = 0
  await start('watch', true, true)
  env.now = env.job!.next
  Object.assign(env.clone.hosts[0], { free: 2, cents: null })
  await resume()
  assert.equal(env.job?.phase, 'MONITORING')
  assert.equal(env.calls.filter((x) => x === 'reload').length, 1)
  assert.equal(env.job?.errors, 0)
})

test('最终只读核对要求同一文档、同机同规格和有效时间，返回的最新费用用于提醒', async () => {
  for (const fault of ['replaced', 'other', 'unselected', 'expiredSource', 'updated']) {
    const { env, start } = mock()
    env.fault = fault
    await start('watch', true, true)
    assert.equal(env.calls.filter((s) => s === 'select').length, 1)
    assert.equal(env.calls.filter((s) => s === 'recheck').length, 1)
    assert.ok(!env.calls.includes('confirmOnce'))
    if (fault === 'updated') {
      assert.equal(env.job?.phase, 'READY')
      assert.equal(env.job?.picked?.cents, 411)
      assert.ok(env.notes.includes('发现符合条件的主机'))
    } else {
      assert.notEqual(env.job?.phase, 'READY', fault)
      assert.equal(env.job?.picked, undefined)
      assert.ok(!env.notes.includes('发现符合条件的主机'))
    }
  }
})

test('单次抢卡先点选只有库存未显示单价的主机，读取点选后生成的有效费用再提交', async () => {
  const { env, start } = mock()
  env.clone.hosts[0].cents = null
  env.fault = 'afterPick'
  await start('once', true, true)
  assert.equal(env.calls.filter(c => c === 'select').length, 1)
  assert.equal(env.calls.filter(c => c === 'confirmOnce').length, 1)
  assert.equal(env.job!.picked?.cents, 320)
  assert.equal(env.job!.phase, 'VERIFYING')
})
test('创建指令后出现明确缺货也只允许核对，不恢复监测或重复付费', async () => {
  const { env, start, resume } = mock()
  env.fault = 'taken'
  await start('once', true, true)
  assert.equal(env.job!.phase, 'VERIFYING')
  assert.match(env.job!.reason, /库存.*锁定/)
  assert.ok(env.job!.attempted && env.job!.picked)
  await resume('alarm')
  await resume('change')
  await resume('resume')
  assert.equal(env.calls.filter(c => c === 'confirmOnce').length, 1)
  assert.equal(env.notes.length, 1)
})

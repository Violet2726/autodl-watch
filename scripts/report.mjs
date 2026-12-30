// Rebuild every distribution from complete per-run observations. No network access or chart dependencies.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

const mode = process.argv[2]
const repeat = mode === '--latency' ? process.argv[3] : undefined
if (mode === '--latency') assert.ok(repeat, '请指定完整延迟组的复测目录')
const input = (!repeat && process.argv[3]) || 'docs/samples.json.gz'
const raw = gunzipSync(readFileSync(input))
if (mode === '--raw') {
  writeFileSync(1, raw)
  process.exit(0)
}
// 复测仅使用随包附带的配对清单和文件摘要，不复用任何测量值。
const current = JSON.parse(raw)
const data = current.benchmark
const sources = repeat ? current.sources : data.sources
function readRepeat(expected) {
  const { name, group, index, side } = expected
  const read = (suffix) => readFileSync(join(repeat, name + suffix), 'utf8')
  const lines = (suffix) =>
    read(suffix)
      .split(/\r?\n/)
      .filter(Boolean)
      .map((s) => JSON.parse(s))
  const info = JSON.parse(read('.info'))
  assert.equal(info.name, name)
  assert.equal(info.script, 'measure')
  assert.equal(info.side, side)
  assert.deepEqual(info.args, expected.args)
  assert.deepEqual(info.tools, current.tools)
  assert.deepEqual(info.dist, sources[side].dist)
  const [head, startup, ...cases] = lines('.jsonl')
  assert.equal(head.light, false)
  assert.equal(cases.length, expected.cases.length)
  return { ...info, ...head, ...startup, group, index, start: info.start, cases, memory: lines('.memory') }
}
const runs = repeat
  ? data.runs
      .filter((r) => r.script === 'measure')
      .map(readRepeat)
      .sort((a, b) => a.start - b.start)
  : data.runs
const lab = repeat ? [] : data.lab
const sides = ['before', 'after']
const versions = sides.map((side) => sources[side].version)
const fileHash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const paths = {
  sync: '只立即更新小时费',
  normal: '小时费未变',
  large: '小时费未变，大表',
  slow: '整机价延后约 180 毫秒',
  burst: '40 批单行不足量变化',
  noisy: '核价期间其他行更新 8 次',
  dense: '同时足量',
  invalid: '同时足量，首行待报价',
  tail: '末行唯一足量',
  storm: '40 批全表不足量变化后同时足量',
  billsync: '点选同步重绘两项费用',
  billdense: '重绘两项费用，同时足量',
  billinvalid: '重绘两项费用，首行待报价',
  billtail: '重绘两项费用，末行唯一足量',
  billstorm: '重绘两项费用，40 批全表变化后足量'
}
const timings = runs.filter((r) => r.script === 'measure')
const rows = timings.flatMap((r) =>
  r.cases.map((sample) => ({
    ...sample,
    side: r.side,
    group: r.group,
    index: r.index,
    load: sample.stamp
      ? r.memory.findLast((p) => p[10] <= sample.stamp && sample.stamp - p[10] < 1500)?.[7]
      : undefined
  }))
)
const transactions = rows.filter((r) => Object.hasOwn(paths, r.group))
const unique = (arr) => [...new Set(arr)]
const sum = (arr) => arr.reduce((a, b) => a + b, 0)
function stats(values) {
  const a = [...values].sort((x, y) => x - y)
  assert.ok(a.length && a.every(Number.isFinite))
  const rank = (p) => a[Math.ceil(a.length * p) - 1]
  const median = (a[Math.floor(a.length / 2)] + a[Math.floor((a.length - 1) / 2)]) / 2
  return [median, rank(0.95), rank(0.99), a[0], a.at(-1)].map((x) => +x.toFixed(3))
}
const fmt = ([m, p, q, a, b]) => [m, p, q, a + '–' + b].join(' / ')
const measured = (values) => fmt(stats(values))
const phaseCost = (r, key) => sum(r.storage.filter(([op]) => op === key).map((a) => a[2]))
const lastCall = (r, key) => r.wire.findLast(([op]) => op === key)
const readBetween = (r, start, end) =>
  sum(r.storage.filter(([op, t]) => op === 'read' && t >= start - 0.2 && t <= end + 0.2).map((a) => a[2]))
function lockGap(r) {
  const write = r.storage.find(([op]) => op === 'CONFIRMING')
  const read = r.storage.find(([op, t]) => op === 'read' && t >= write[1] && t <= r.lock)
  return read[1] - write[1] - write[2]
}
function foregroundSpan(r) {
  const events = r.api.filter(
    ([op, at]) => (op === 'tabs.get' || op.startsWith('windows.')) && at >= r.lock && at <= r.send
  )
  assert.equal(events.length, 2)
  return Math.max(...events.map(([, t, ms]) => t + ms)) - Math.min(...events.map(([, t]) => t))
}
const scans = (r, start, end) =>
  sum(
    r.wire
      .filter(([op, t]) => op === 'scan' && t - r.stockAt >= start - 0.2 && t - r.stockAt <= end + 0.2)
      .map((x) => x[2])
  )

// Source packages have no .git directory. Validate the actual code, build output and measurement tools.
if (mode === '--check') {
  assert.equal(versions[1], JSON.parse(readFileSync('manifest.json')).version)
  for (const [path, hash] of Object.entries({ ...current.tools, ...current.sources.after.files }))
    assert.equal(fileHash(path), hash, path + ' 已变化，须重新核对实验版本')
  for (const [name, hash] of Object.entries(current.sources.after.dist))
    assert.equal(fileHash('dist/' + name), hash, name + ' 不属于此次测量的构建')
}
assert.equal(sources.before.commit, 'bff5836262acfaee814eeda94e24b748a49743e2')
assert.match(sources.after.tree, /^[a-f0-9]{40}$/)
assert.deepEqual(versions, ['1.3.2', '1.4.0'])
assert.equal(sources.before.edge, '3db4fafc66a3c432c6364e7d74621f4f9697ee94131d680fecaab129ad372409')
for (const side of sides) {
  assert.equal(Object.keys(sources[side].dist).length, 14)
  assert.equal(timings.filter((r) => r.side === side).length, 134)
  assert.equal(transactions.filter((r) => r.side === side).length, 1360)
  assert.equal(rows.filter((r) => r.side === side).length, 3716)
}
assert.equal(new Set(runs.map((r) => r.name)).size, runs.length)
if (!repeat) {
  for (const [group, count] of Object.entries({
    soak: 4,
    extended: 4,
    idle: 2,
    page: 2,
    trace: 4,
    plain: 4,
    recovery: 2,
    race: 1,
    stale: 1,
    tailCheck: 1
  }))
    assert.equal(runs.filter((r) => r.group === group).length, count, group)
  assert.equal(lab.filter((r) => r.set === 'history').length, 4)
  assert.ok(data.upgrade.length === 9 && data.upgrade.every((r) => r[3] === r[4]))
  assert.equal(data.virtual.hours.at(-1)[0], 86400)
  assert.ok(
    data.panels.length === 9 &&
      data.panels.every((r) => !r.overflow.length && r.version === 'v' + versions[1])
  )
  assert.equal(runs.find((r) => r.group === 'race').phase, 'BACKOFF')
  assert.equal(runs.find((r) => r.group === 'stale').phase, 'READY')
  assert.equal(runs.find((r) => r.group === 'tailCheck').order[1], 'RECORDED')
}
for (let i = 1; i < runs.length; i++) assert.ok(runs[i].start >= runs[i - 1].finish, '正式测量进程不得重叠')
const frozenBaseline = (r) =>
  r.code === 2 &&
  r.side === 'before' &&
  ['extended', 'idle'].includes(r.group) &&
  r.phase === 'PAUSED' &&
  r.freezes &&
  r.listReplacements &&
  /休眠/.test(r.reason) &&
  !r.match &&
  !r.attempted &&
  r.selectMs === null &&
  r.lifecycle.some(([, event, status, , frozen]) => event === 'result' && status === 'complete' && frozen)
for (const run of runs) {
  assert.ok(run.code === 0 || frozenBaseline(run), run.name)
  assert.ok(run.memory.length > 1 && run.finish > run.start, run.name)
  if (run.group !== 'page') assert.equal(run.version, sources[run.side].version, run.name)
  if (run.script !== 'measure') continue
  assert.equal(run.fullBill, run.group.startsWith('bill'), run.name)
  const peer = timings.find((r) => r.group === run.group && r.index === run.index && r.side !== run.side)
  assert.ok(peer, run.name)
  const labels = (r) => r.cases.map((c) => [c.scenario, c.n, c.i, c.action])
  assert.deepEqual(labels(run), labels(peer), run.name)
  assert.deepEqual(run.args, peer.args)
  assert.equal(run.start < peer.start, (run.index % 2 === 1) === (run.side === 'before'))
}
for (const row of transactions) {
  if (row.side === 'after' && row.checks === 2 && row.scenario !== 'slow')
    assert.equal(row.prices, 2 * row.n + (row.scenario === 'invalid' ? 6 : 5))
  assert.equal(row.hidden, 0)
  assert.equal(row.messages, row.wire.length)
  assert.equal(row.messageBytes, sum(row.wire.map((m) => m[3])))
  assert.equal(row.wire.filter((m) => m[0] === 'confirmOnce').length, 1)
  assert.equal(row.storage.filter((a) => a[0] === 'CONFIRMING').length, 1)
  assert.ok(
    row.candidate <= row.select &&
      row.select <= row.quote &&
      row.quote <= row.lock &&
      row.lock <= row.send &&
      row.send <= row.create &&
      row.create <= row.confirm
  )
  assert.ok(row.create >= row.content.platform)
  if (
    ['normal', 'burst', 'noisy'].includes(row.scenario) ||
    (row.side === 'after' && !row.group.startsWith('bill'))
  )
    assert.ok(row.content.timer - row.select >= 118, row.group + ' 报价保护期过短')
}
function releaseTables(current) {
  const { runs, sources, supplement } = current
  assert.deepEqual(sources.before, data.sources.before)
  assert.notEqual(sources.after.tree, data.sources.after.tree)
  assert.deepEqual(
    Object.keys(sources.after.dist).filter((k) => sources.after.dist[k] !== data.sources.after.dist[k]),
    ['content.js']
  )
  assert.equal(runs.length, 28)
  assert.equal(new Set(runs.map((r) => r.name)).size, runs.length)
  assert.equal(current.upgrade.length, 9)
  assert.ok(current.upgrade.every((r) => r[3] === r[4]))
  assert.deepEqual(current.virtual.hours.at(-1).slice(0, 4), [86400, 'STOPPED', 0, 0])
  assert.equal(current.virtual.create, 0)
  assert.ok(
    current.panels.length === 9 && current.panels.every((r) => !r.overflow.length && r.button <= r.height)
  )
  assert.equal(supplement.endToEnd.order[1], 'RECORDED')
  assert.equal(supplement.forceCheck.listLoads, 2)
  assert.ok(
    supplement.restore.reopened &&
      supplement.restore.reservations === 1 &&
      supplement.restore.phase === 'READY'
  )
  const out = [
    '## 发行构建验证',
    '',
    'v1.3.2 与最终 v1.4.0。源码树 `' +
      sources.after.tree +
      '`。同一构建的两次独立配置按相反顺序配对，单元格是中位数 / P95 / P99 / 最小值–最大值。时间为毫秒。样本量小，P95 和 P99 在交易分组中均为最大值。',
    '',
    '| 条件 | 行数 | 每版 n | 指标 | v1.3.2 | v1.4.0 |',
    '|---|---:|---:|---|---|---|'
  ]
  const pair = (name, n, a, b, fields) => {
    assert.ok(a.length && a.length === b.length)
    for (const [title, f] of fields)
      out.push(
        '| ' +
          [
            name,
            n,
            a.length,
            title,
            ...[a, b].map((xs) => measured(xs.map((r) => (typeof f === 'function' ? f(r) : r[f]))))
          ].join(' | ') +
          ' |'
      )
  }
  const base = runs.filter((r) => r.script === 'measure' && !r.group.startsWith('late'))
  for (const [i, r] of runs.entries()) {
    assert.equal(r.version, sources[r.side].version)
    assert.ok(!i || runs[i - 1].finish <= r.start)
    if (r.script === 'measure') {
      const peer = runs.find((p) => p.group === r.group && p.index === r.index && p.side !== r.side)
      assert.deepEqual(r.args, peer.args)
      assert.equal(r.start < peer.start, (r.index === 1) === (r.side === 'before'))
      assert.equal(r.fullBill, ['billsync', 'latebill'].includes(r.group))
      assert.equal(r.cases.length, peer.cases.length)
      if (r.group.startsWith('late')) continue
      for (const c of r.cases) {
        if (r.group === 'probe') continue
        assert.ok(
          c.candidate <= c.select &&
            c.select <= c.quote &&
            c.quote <= c.lock &&
            c.lock <= c.send &&
            c.send <= c.create &&
            c.create <= c.confirm
        )
        assert.equal(c.wire.filter(([k]) => k === 'confirmOnce').length, 1)
        assert.equal(c.storage.filter(([k]) => k === 'CONFIRMING').length, 1)
        assert.equal(c.hidden, 0)
        if (r.side === 'after') assert.ok(c.content.timer - c.select >= 118)
      }
    }
    assert.equal(r.code, 0, r.name)
  }
  const rows = base.flatMap((r) => r.cases.map((c) => ({ ...c, group: r.group, side: r.side })))
  const both = (a) => sides.map((s) => a.filter((r) => r.side === s))
  for (const a of both(base)) assert.equal(a.length, 10)
  pair('新配置', '—', ...both(base), [
    ['冷启动', 'cold'],
    ['面板首渲染', 'panel']
  ])
  for (const group of ['normal', 'sync', 'billsync', 'dense']) {
    const sample = rows.filter((r) => r.group === group)
    for (const n of unique(sample.map((r) => r.n)).sort((a, b) => a - b)) {
      pair(paths[group], n, ...both(sample.filter((r) => r.n === n)), [
        ['首次读表', 'firstRead'],
        ['库存至后台', 'wake'],
        ['至候选', 'candidate'],
        ['至选中', 'select'],
        ['选中至核价', (r) => r.quote - r.select],
        ['核价至锁回读', (r) => r.lock - r.quote],
        ['至派发', 'send'],
        ['至模拟创建', 'create'],
        ['至继续', 'confirm'],
        ['消息次数', 'messages'],
        ['消息字节', 'messageBytes'],
        ['状态写入', 'writes'],
        ['状态字节', 'writeBytes'],
        ['价格解析', 'prices'],
        ['DOM 查询', 'queries']
      ])
    }
  }
  const probes = rows.filter((r) => r.group === 'probe')
  for (const side of sides) {
    assert.equal(rows.filter((r) => r.side === side && Number.isFinite(r.create)).length, 52)
    assert.equal(probes.filter((r) => r.side === side).length, 72)
  }
  for (const op of unique(probes.map((r) => r.action)))
    for (const n of [250, 1000])
      pair('页内 ' + op, n, ...both(probes.filter((r) => r.action === op && r.n === n)), [
        ['耗时', 'ms'],
        ['价格解析', 'prices'],
        ['DOM 查询', 'queries']
      ])
  out.push(
    '',
    '### 发行前收费反例',
    '',
    '在模拟网页上安排 80 毫秒后出现的非零日费。保留提前创建的失败，破折号表示没有点击。第三候选的四次额外诊断与发行对照独立。',
    '',
    '| 组别 | 状态 | 退出码 | 派发次数 | 点击 | 日费出现 |',
    '|---|---|---:|---:|---:|---:|'
  )
  for (const r of [...supplement.fullfee, ...runs.filter((r) => r.group.startsWith('late'))]) {
    const [c] = r.cases
    assert.ok(c.content.platform)
    if (r.side === 'after')
      assert.ok(
        r.code === 0 &&
          !c.dispatched &&
          !c.attempted &&
          c.phase === 'PAUSED' &&
          !c.counts.create &&
          !c.counts.continue
      )
    out.push(
      '| ' +
        [
          r.side ? r.name : '第三候选 ' + r.name,
          c.phase,
          r.code,
          c.dispatched,
          c.content.create ?? '—',
          c.content.platform
        ].join(' | ') +
        ' |'
    )
  }
  assert.equal(runs.find((r) => r.name === 'race').phase, 'BACKOFF')
  assert.equal(runs.find((r) => r.name === 'stale').phase, 'READY')
  out.push(
    '',
    '来源核实期间掉卡进入 BACKOFF，旧文档详情不响应时先刷新并进入 READY。已卸载列表补开一次，原标签保留。',
    '',
    '## 开发阶段完整矩阵',
    '',
    '**下文主表为第三份候选构建，不是发行版计时。** 源码树 `' +
      data.sources.after.tree +
      '`。测试面板保留了加载中的图片，整组 CPU 含额外开销。此版本允许根据节点更换提前核价，发行版已删除该分支。不能混用两份构建的创建时延、资源和成功状态。',
    ''
  )
  return out
}

const lines = [
  '# AutoDL Watch ' + versions[1] + ' 实测分布',
  '',
  repeat
    ? '独立复测。只统计指定目录的延迟组、面板和页内试验。'
    : '由 [原始样本](samples.json.gz) 经 `node scripts/report.mjs` 生成。请结合[实验方法及局限](test-report.md)阅读。只在隔离 Edge 与本机模拟站点运行。',
  '',
  repeat
    ? ''
    : '[交易路径](#从库存到确认) · [相邻批次](#相邻批次稳定性) · [最慢样本](#各场景最慢样本) · [非付费](#模拟和提醒) · [页内探测](#独立页面探测) · [面板](#面板更新) · [持续运行](#真实-edge-连续加载) · [时间线追踪](#追踪与开销) · [单项试验](#开发阶段的单项实验)',
  '',
  ...(!repeat ? releaseTables(current) : []),
  '各格均为 **中位数 / P95 / P99 / 最小值–最大值**。中位数取中间值或中间两项的平均值，P95、P99 用向上取整的经验秩。低于 100 次的 P99 等于样本最大值。相同配置内的试次并非独立样本。变化列按中位数，负数表示下降。时间单位为毫秒，另有注明的除外。零值可能小于计时分辨率，因此中位数为零时不报百分比。',
  '',
  '每版共 ' +
    timings.length / 2 +
    ' 个计时配置、' +
    transactions.length / 2 +
    ' 笔模拟创建与兼容确认。主表只汇总配对完成的批次。中断、追踪、失败与开发试验分组统计，避免跨工作量合并。',
  ''
]
function table(title, subset, metrics) {
  const groups = sides.map((side) => subset.filter((x) => x.side === side))
  assert.ok(groups[0].length, title)
  assert.equal(groups[0].length, groups[1].length, title)
  lines.push(
    '### ' + title + '（每版 n = ' + groups[0].length + '）',
    '',
    '| 指标 | ' + versions.join(' | ') + ' | 中位数变化 |',
    '|---|---:|---:|---:|'
  )
  for (const [label, field] of metrics) {
    const [before, after] = groups.map((g) =>
      stats(g.map((r) => (typeof field === 'string' ? r[field] : field(r))))
    )
    const diff = before[0] > 0 && after[0] > 0 ? ((after[0] / before[0] - 1) * 100).toFixed(1) + '%' : '—'
    lines.push('| ' + label + ' | ' + fmt(before) + ' | ' + fmt(after) + ' | ' + diff + ' |')
  }
  lines.push('')
}
const byGroup = (name) => runs.filter((r) => r.group === name)
function sizes(items) {
  return unique(items.map((x) => x.n)).sort((a, b) => a - b)
}
lines.push(
  '## 打开与交易路径',
  '',
  '冷启动包含独立 Edge 进程、新配置和测试引导。面板导航是其中一段。重开只创建新的面板文档，不计浏览器工具栏动画。',
  ''
)
table('启动', timings, [
  ['启动进程至首次状态渲染', 'cold'],
  ['扩展页导航至首次渲染', 'panel']
])
table(
  '同一配置重开面板',
  rows.filter((r) => r.group === 'reopen'),
  [['导航至首次渲染', 'reopen']]
)
lines.push(
  '## 从库存到确认',
  '',
  '没有写明重绘两项费用的同时足量、首行无报价、末行和全表变化，沿用原夹具，仅改变小时费。库存写入前记为零。累计时刻不可相加，分段先对每一笔作差再取分位数。消息按发起计，字节为 UTF-8 JSON，存储和消息均未含浏览器内部封装。读写计时含调度和排队。',
  ''
)
const milestones = [
  ['绑定请求至返回', 'bind'],
  ['绑定后读取存储', 'bindRead'],
  ['绑定记录字节', 'bindBytes'],
  ['首次读表', 'firstRead'],
  ['启动任务至页面收到监听指令', 'startToListen'],
  ['页面写入库存', 'stockWrite'],
  ['至观察器回调', (r) => r.content.mutation],
  ['回调至调用发送', (r) => r.content.posted - r.content.mutation],
  ['发送至后台收到', (r) => r.wake - r.content.posted],
  ['至后台收到信号', 'wake'],
  ['至识别候选', 'candidate'],
  ['至选中', 'select'],
  ['至核价回信', 'quote'],
  ['至锁回读', 'lock'],
  ['至发送创建指令', 'send'],
  ['至模拟创建', 'create'],
  ['至自动确认', 'confirm'],
  ['至面板收到待核对', 'verify'],
  ['信号后读状态', (r) => readBetween(r, r.wake, r.candidate)],
  ['命中探测往返', (r) => lastCall(r, 'inspect')[2]],
  ['命中探测页内执行', (r) => r.content.inspectEnd - r.content.inspectStart],
  ['点选请求至页面开始执行', (r) => r.content.selectStart - (lastCall(r, 'select')[1] - r.stockAt)],
  ['页面核价完成至调用回信', (r) => r.content.sentQuote - r.content.selectEnd],
  ['调用核价回信至后台收到', (r) => r.quote - r.content.sentQuote],
  ['候选至选中', (r) => r.select - r.candidate],
  ['复核阶段写入', (r) => phaseCost(r, 'VALIDATING')],
  ['写锁成功至开始回读', lockGap],
  ['选机前来源往返', (r) => scans(r, r.candidate, r.select)],
  ['选中至夹具报出金额', 'platformWait'],
  ['选中至稳定计时触发', (r) => r.content.timer - r.select],
  ['选中至核价回信', (r) => r.quote - r.select],
  ['核价至锁回读', (r) => r.lock - r.quote],
  ['最终来源往返', (r) => scans(r, r.quote, r.lock)],
  ['提交锁写入', (r) => phaseCost(r, 'CONFIRMING')],
  ['提交锁回读 API', (r) => readBetween(r, r.quote, r.lock)],
  ['回读至派发', (r) => r.send - r.lock],
  ['派发前两项前台检查的总历时', foregroundSpan],
  ['标签状态 API 次数', (r) => r.api.filter(([key]) => key === 'tabs.get').length],
  ['闹钟查询、设置及清理次数', (r) => r.api.filter(([key]) => key.startsWith('alarms.')).length],
  ['派发至页面开始执行', (r) => r.content.confirmOnceStart - r.send],
  ['页面开始执行至点击', (r) => r.create - r.content.confirmOnceStart],
  ['派发至点击', (r) => r.create - r.send],
  ['创建至确认', (r) => r.confirm - r.create],
  ['读表调用', (r) => r.reads.length],
  ['单价解析', 'prices'],
  ['DOM 查询', 'queries'],
  ['消息次数', 'messages'],
  ['消息字节', 'messageBytes'],
  ['状态写入次数', 'writes'],
  ['新值累计字节', 'writeBytes'],
  ['隐藏主机列表变更', 'hidden']
]
for (const [group, label] of Object.entries(paths)) {
  const selected = transactions.filter((r) => r.group === group)
  assert.ok(selected.length, group)
  for (const n of sizes(selected))
    table(
      label + '，' + n + ' 行',
      selected.filter((r) => r.n === n),
      milestones
    )
}

lines.push(
  '## 相邻批次稳定性',
  '',
  '按同场景同行数，在独立配置内取创建中位数，再看相邻测试中新版更快的对数。负差表示新版更快。系统负载取事件前 1.5 秒内最近采样，表中是这些采样的中位数。负载含并行应用，只作环境背景。额外列表读取以启动至提交期间超过 4 条 scan 指令为准，实际等待还可能包含来源导航。',
  '',
  '| 条件 | 行 | 较快对数 / 总对数 | 配对中位数差 ms | 系统负载 % 前 / 后 | 额外列表读取笔数 前 / 后 |',
  '|---|---:|---:|---:|---:|---:|'
)
for (const [key, label] of Object.entries(paths)) {
  const group = transactions.filter((r) => r.group === key)
  for (const n of sizes(group)) {
    const subset = group.filter((r) => r.n === n)
    const sets = sides.map((side) => subset.filter((r) => r.side === side))
    const delta = unique(subset.map((x) => x.index)).map((i) => {
      const [a, b] = sets.map((all) => stats(all.filter((r) => r.index === i).map((r) => r.create))[0])
      return b - a
    })
    const load = sets.map((all) =>
      all.some((x) => x.load !== undefined) ? stats(all.map((r) => r.load).filter(Number.isFinite))[0] : '—'
    )
    const extra = sets.map(
      (all) => all.filter((r) => r.wire.filter(([op]) => op === 'scan').length > 4).length
    )
    lines.push(
      '| ' +
        [
          label,
          n,
          delta.filter((d) => d < 0).length + ' / ' + delta.length,
          stats(delta)[0],
          load.join(' / '),
          extra.join(' / ')
        ].join(' | ') +
        ' |'
    )
  }
}
lines.push(
  '',
  '## 各场景最慢样本',
  '',
  '按版本、场景及行数分组，列出每组最慢一笔。定位方法是把该笔各个互不重叠的阶段与本组对应阶段的中位数比较，列出多耗时间最多的一段。它能定位等待发生在哪里，不能单独证明浏览器内部或操作系统的根因。',
  '',
  '| 场景 | 构建 | 批次及试次 | 行 | 创建 | 最大额外耗时阶段 | 该段耗时 | 比组内多 | 事前系统负载 % |',
  '|---|---|---|---:|---:|---|---:|---:|---:|'
)
function stages(r) {
  const write = r.storage.find(([op]) => op === 'CONFIRMING')
  const read = r.storage.find(([op, t]) => op === 'read' && t >= write[1] && t <= r.lock)
  return {
    库存至观察器: r.content.mutation,
    观察器至调用发送: r.content.posted - r.content.mutation,
    调用发送至后台收到: r.wake - r.content.posted,
    信号至页内检查: r.content.inspectStart - r.wake,
    检查候选: r.content.inspectEnd - r.content.inspectStart,
    候选回信: r.candidate - r.content.inspectEnd,
    来源与选机派发: r.content.selectStart - r.candidate,
    页面点选: r.select - r.content.selectStart,
    选中至稳定计时触发: r.content.timer - r.select,
    计时触发至调用回信: r.content.sentQuote - r.content.timer,
    调用回信至后台收到: r.quote - r.content.sentQuote,
    最终来源及前台: write[1] - r.quote,
    写提交锁: write[2],
    写入和回读间隙: lockGap(r),
    回读锁: read[2],
    回读校验: r.lock - read[1] - read[2],
    前台复核与派发: r.send - r.lock,
    派发至执行: r.content.confirmOnceStart - r.send,
    页面最终检查: r.create - r.content.confirmOnceStart
  }
}
for (const [key, label] of Object.entries(paths)) {
  const group = transactions.filter((r) => r.group === key)
  for (const n of sizes(group))
    for (const side of sides) {
      const cohort = group.filter((r) => r.side === side && r.n === n).sort((a, b) => b.create - a.create)
      const r = cohort[0]
      const timings = cohort.map(stages)
      for (let i = 0; i < cohort.length; i++)
        assert.ok(Math.abs(sum(Object.values(timings[i])) - cohort[i].create) < 0.01)
      const [phase, duration, excess] = Object.entries(timings[0])
        .map(([k, x]) => [k, x, x - stats(timings.map((v) => v[k]))[0]])
        .sort((a, b) => b[2] - a[2])[0]
      lines.push(
        '| ' +
          [
            label,
            sources[side].version,
            r.group + '-' + r.index + '-' + side + ' #' + r.i,
            n,
            r.create,
            phase,
            +duration.toFixed(3),
            +excess.toFixed(3),
            r.load ?? '—'
          ].join(' | ') +
          ' |'
      )
    }
}
lines.push(
  '',
  '## 模拟和提醒',
  '',
  '提醒模式在缺货时启动，起点是页面开始写入足量库存。模拟模式开始时全表已足量，起点是测试端发出启动指令。终点均为面板收到 READY，未测系统通知投递。两组保持原账单金额不变。只读核价时间是 recheck 指令的往返，包含最终诊断，不等于整笔净增时间。',
  ''
)
for (const mode of ['watch', 'simulate']) {
  const cases = rows.filter((x) => x.group === mode)
  assert.equal(cases.length, 144)
  for (const r of cases) {
    assert.equal(r.clicks, 1)
    assert.equal(r.hidden, 0)
    assert.equal(r.finalChecks, r.side === 'after' ? 1 : 0)
    assert.ok(!r.wire.some(([op]) => op === 'confirmOnce'))
    assert.ok(r.candidate <= r.selected && r.selected <= r.quote && r.quote <= r.ready)
  }
  for (const n of sizes(cases)) {
    const subset = cases.filter((r) => r.n === n)
    table((mode === 'watch' ? '监控提醒' : '模拟检查') + '，' + n + ' 行', subset, [
      ['至候选', 'candidate'],
      ['至选中', 'selected'],
      ['至首次核价回信', 'quote'],
      ['至命中', 'ready'],
      ['首次回信至命中', (r) => r.ready - r.quote],
      ['只读核价往返', 'finalRead'],
      ['单价解析', 'prices'],
      ['查询次数', 'queries'],
      ['点击次数', 'clicks'],
      ['消息数', (r) => r.wire.length],
      ['消息字节', 'bytes'],
      ['写入次数', 'writes']
    ])
  }
}
lines.push(
  '',
  '## 独立页面探测',
  '',
  '先完成库存写入并读取布局高度，再计内容脚本执行时间。密集变化包括安装观察器、夹具批量写入和回调，单列两种观察器在该段的累计回调耗时。每批更改 6 次，每次更新全部行。价格解析与查询按克隆页计。',
  ''
)
const probes = rows.filter((r) => r.group === 'probe')
const testNames = {
  empty: '全部缺货，到期前检查',
  single: '首行唯一足量',
  dense: '全表足量',
  unpriced: '全表足量，首行无报价',
  tail: '末行唯一足量',
  full: '全表缺货，需完整诊断',
  ready: '新文档直接有货',
  readyTail: '新文档仅末行足量',
  noise: '密集不足量更新'
}
for (const n of sizes(probes)) {
  for (const [key, label] of Object.entries(testNames)) {
    const fields = [
      ['页内耗时', 'ms'],
      ['前置布局', 'layout'],
      ['单价解析', 'prices'],
      ['DOM 查询', 'queries']
    ]
    if (key === 'noise') {
      for (const [id, name] of [
        ['watch', '库存'],
        ['catalog', '型号']
      ]) {
        fields.push(
          [name + '回调次数', (r) => r.callbacks[id][0]],
          [name + '记录数', (r) => r.callbacks[id][1]],
          [name + '回调累计', (r) => r.callbacks[id][2]]
        )
      }
    }
    table(
      label + '，' + n + ' 行',
      probes.filter((r) => r.n === n && r.action === key),
      fields
    )
  }
}
lines.push(
  '## 面板更新',
  '',
  '可见时读取列表高度，含同步布局，不含 GPU 呈现。隐藏时从拿到变更对象起计，排除浏览器反序列化和构造测试输入，包含应用层解码。每个配置重新激活后检查最新轮次和行数。',
  ''
)
const panels = rows.filter((r) => r.group === 'panel')
for (const n of sizes(panels)) {
  for (const [action, label] of [
    ['open', '首次挂载'],
    ['same', '相同快照'],
    ['row', '一行变化']
  ]) {
    table(
      label + '，' + n + ' 行',
      panels.filter((c) => c.n === n && c.action === action),
      [
        ['同步渲染', 'render'],
        ['含布局', 'layout'],
        ['子节点变化记录', 'mutations']
      ]
    )
  }
}
const hidden = rows.filter((r) => r.group === 'hidden')
for (const n of sizes(hidden))
  table(
    '隐藏，' + n + ' 行',
    hidden.filter((r) => r.n === n),
    [['处理监控快照', 'ms']]
  )

lines.push(
  '## 按进程组采样',
  '',
  '独立配置为统计单位。累计 CPU 含进程启动、浏览器自身、所有网页和测试驱动页面。总量取各进程最后可见时间之和。峰值为同刻私有内存合计的最大观测值。每半秒左右采样，短命进程和瞬时峰值可能遗漏。',
  ''
)
const resource = [
  ['采样时长 s', (r) => r.memory.at(-1)[0]],
  ['累计 CPU s', (r) => r.memory.at(-1)[1]],
  ['私有峰值 MiB', (r) => Math.max(...r.memory.map((v) => v[2]))],
  ['系统负载中位数 %', (r) => stats(r.memory.map((v) => v[7]))[0]]
]
for (const key of unique(timings.map((r) => r.group))) {
  const group = byGroup(key)
  table(key + '，每批 ' + group[0].cases.length + ' 项', group, resource)
}
if (repeat) {
  writeFileSync(1, lines.join('\n'))
  process.exit(0)
}
// Between the first and last complete no-stock reads. Bracket the window with in-range samples only.
function windowOf(r) {
  const lo = r.times[0],
    hi = r.times[r.round - 1]
  const m = r.memory.filter((a) => a[10] >= lo && a[10] <= hi)
  assert.ok(m.length > 10, r.name)
  const a = m[0],
    b = m.at(-1)
  const sec = b[0] - a[0]
  const count = r.round - 1
  const cpu = b[1] - a[1]
  const role = (i) => +(((b[i][0] - a[i][0]) * 1000) / count).toFixed(2)
  const level = (v) => stats(v.map((x) => x[2]))[0]
  return [
    r.name,
    r.version,
    count,
    +sec.toFixed(2),
    +cpu.toFixed(2),
    +((cpu * 1000) / count).toFixed(2),
    +((cpu / sec) * 100).toFixed(2),
    ...[3, 4, 5, 6].map(role),
    level(m.slice(0, Math.floor(m.length / 4))),
    level(m.slice(Math.floor((3 * m.length) / 4))),
    Math.max(...m.map((x) => x[2])),
    stats(m.map((x) => x[7]))[0],
    Math.min(...m.map((x) => x[8]))
  ]
}
const long = runs.filter((r) => ['soak', 'extended', 'idle', 'page'].includes(r.group))
const historical = lab.filter((r) => r.set === 'history')
const prior = data.firstCandidate
const second = data.secondCandidate
assert.equal(second.sources.after.tree, '7b54d11d8cbd1a75b838c7872221d4c4e877572a')
assert.equal(second.runs.length, 291)
assert.notEqual(second.sources.after.tree, sources.after.tree)
assert.deepEqual(second.sources.before, sources.before)
assert.notEqual(prior.sources.after.tree, sources.after.tree)
assert.deepEqual(prior.sources.before, sources.before)
assert.equal(prior.runs.length, 199)
for (const [name, count] of [
  ['timing', 32],
  ['fees', 24],
  ['mount', 24]
]) {
  const group = lab.filter((r) => r.set === name)
  assert.equal(group.length, count)
  for (const r of group) {
    const side = r.name.endsWith('-before') ? 'before' : 'after'
    assert.deepEqual(r.dist, sources[side].dist)
    for (const [key, digest] of Object.entries(r.tools))
      assert.equal(digest, data.tools[key], r.name + ' ' + key)
    if (!(side === 'before' && /^late(fee|hour)-/.test(r.name))) assert.equal(r.code, 0, r.name)
  }
}
lines.push(
  '## 真实 Edge 连续加载',
  '',
  '### 读表区间',
  '',
  '从首次读表至末份文档第一次读表，仅取区间内的采样点，不含最后一次库存事件、通知和后续核对。每轮按完整刷新间隔数折算，两端不作外推，两端各可能漏掉一个采样间隔。CPU % 相对于单核，可超过 100%。浏览器、渲染、GPU 进程、其他均为 **CPU 毫秒/轮**。私有内存前后分别取窗口首尾四分之一的中位数。系统负载是所有逻辑处理器的百分比。',
  '',
  '| 批次 | 构建 | 间隔 | 时长 s | CPU s | ms/轮 | 单核 % | 浏览器 | 渲染 | GPU 进程 | 其他 | 前 MiB | 后 MiB | 峰 MiB | 系统负载 | 系统最低可用 MiB |',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|'
)
for (const r of [...historical, ...long]) {
  assert.ok(r.code === 0 || frozenBaseline(r))
  if (r.group !== 'page') {
    assert.equal(r.checks, r.round + 1)
    assert.equal(r.errors, 0)
    assert.equal(r.hiddenRows, 0)
  }
  lines.push('| ' + windowOf(r).join(' | ') + ' |')
}
lines.push(
  '',
  '### 整批采样',
  '',
  '含启动和清理。50 行的订单演练还包括后续模拟提交、人工核对及取消。纯网页重放不运行扩展业务脚本，使用相同的 130 毫秒筛选和慢资源，人工安排等效空轮。该工作量仍存在差异，不能用两者直接相减来计算扩展 CPU。列表次数仅计第一次选中以前到达的加载，不包括选中后的来源刷新和核对。末轮选中时间来自网页夹具标记，包含实际发生的休眠恢复、来源刷新等处理，每批只有一个点。最后一列为采样器自身 CPU 秒数。',
  '',
  '| 批次 | 行 | 文档 | CPU s | 峰 MiB | 冻结 | 换号 | 选中前列表加载 | 末轮选中 ms | 监控写入 | 新值字节 | 采样 CPU s | 末轮阶段 |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|'
)
for (const r of [...historical, ...long]) {
  const end = r.memory.at(-1)
  lines.push(
    '| ' +
      [
        r.name,
        r.rowCount,
        r.round,
        end[1],
        Math.max(...r.memory.map((v) => v[2])),
        r.freezes,
        r.listReplacements,
        r.listLoads,
        r.selectMs,
        r.writes,
        r.bytes,
        end[11],
        r.phase
      ]
        .map((v) => v ?? '—')
        .join(' | ') +
      ' |'
  )
}
lines.push(
  '',
  '### 读表区间首尾变化',
  '',
  '读表区间内按采样点数等分四段。前两列按各段首末采样累计 CPU 之差除以墙钟秒，每 1,000 毫秒表示一个逻辑核心。系统 CPU 与私有内存均为段内中位数。采样最大间隔用秒表示。',
  '',
  '| 批次 | 起始 CPU ms/s | 末段 CPU ms/s | 系统 CPU % 首尾 | 渲染 MiB 首尾 | GPU 进程 MiB 首尾 | 浏览器 MiB 首尾 | 最大间隔 s |',
  '|---|---:|---:|---|---|---|---|---:|'
)
for (const r of long) {
  const samples = r.memory.filter((x) => x[10] >= r.times[0] && x[10] <= r.times[r.round - 1])
  const ends = [
    samples.slice(0, Math.floor(samples.length / 4)),
    samples.slice(Math.floor((samples.length * 3) / 4))
  ]
  const rate = (m) => +(((m.at(-1)[1] - m[0][1]) * 1000) / (m.at(-1)[0] - m[0][0])).toFixed(2)
  const medianPair = (get) => ends.map((m) => stats(m.map(get))[0]).join(' → ')
  const gap = Math.max(...samples.slice(1).map((x, i) => x[0] - samples[i][0]))
  lines.push(
    '| ' +
      [
        r.name,
        ...ends.map(rate),
        medianPair((x) => x[7]),
        ...[4, 5, 3].map((i) => medianPair((x) => x[i][1])),
        +gap.toFixed(3)
      ].join(' | ') +
      ' |'
  )
}
lines.push(
  '',
  '### 峰值时的进程分布',
  '',
  '取每次整批私有内存最大采样点。时间为采样器启动后的秒数。最后两列单独报告其他进程的最大值及超过 100 MiB 的采样点数。各组独立最大值不能相加。',
  '',
  '| 批次 | 秒 | 合计 MiB | 浏览器 | 渲染 | GPU 进程 | 其他 | 其他峰值 | 其他超过 100 MiB |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|'
)
const controls = lab.filter((r) => r.set === 'utilitycontrol' && !r.code)
for (const r of [...historical, ...long, ...controls]) {
  const peak = r.memory.reduce((best, v) => (v[2] > best[2] ? v : best))
  const other = r.memory.map((v) => v[6][1])
  lines.push(
    '| ' +
      [
        r.name,
        peak[0],
        peak[2],
        ...peak.slice(3, 7).map((v) => v[1]),
        Math.max(...other),
        other.filter((v) => v > 100).length
      ].join(' | ') +
      ' |'
  )
}
lines.push(
  '',
  '### 第三分钟附近的辅助进程采样',
  '',
  '这一轮采样在同一次枚举中单独记录 Chromium 的 OnDeviceModelService。它已经计入其他进程，不能重复相加。没有采到不代表从未启动。仅保留测试树内的数值。末列每个采样点减去该服务的私有内存后再取最大值，仅作归因。控制组仅驱动本地页面，不启动业务脚本。',
  '',
  '| 批次 | 行 | 有模型服务的点数 | 服务峰值 MiB | 峰值秒 | 同时整组 MiB | 整组最高时服务 MiB | 服务累计 CPU 秒 | 其余进程峰值 MiB |',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|'
)
if (mode === '--check') assert.equal(controls.length, 2)
for (const r of [...long, ...controls]) {
  const peak = r.memory.reduce((p, x) => (x[2] > p[2] ? x : p))
  const model = r.memory.reduce((p, x) => (x[12][1] > p[12][1] ? x : p))
  const points = r.memory.filter((x) => x[12][1] > 0).length
  assert.ok(r.memory.every((x) => x[12][1] <= x[6][1] + 0.01 && x[12][0] <= x[6][0] + 0.001))
  lines.push(
    '| ' +
      [
        r.name,
        r.rowCount,
        points,
        model[12][1],
        points ? model[0] : '—',
        points ? model[2] : '—',
        peak[12][1],
        r.memory.at(-1)[12][0],
        +Math.max(...r.memory.map((x) => x[2] - x[12][1])).toFixed(2)
      ].join(' | ') +
      ' |'
  )
}
lines.push(
  '',
  '### 第二份候选构建的辅助进程对照',
  '',
  '下面 4 次来自上一份候选构建的对照，另开约 48 秒的同频率观测，记录浏览器标注的进程种类。选取该进程私有内存最高的同一时刻，记录其用量、本窗口的分布、进程组总量与对应主采样时间差。',
  '',
  '| 批次 | 行 | 有模型服务的采样 / 总数 | 服务 MiB | 整组 MiB | 采样器时间 s | 主采样偏移 ms | 主采样同组 MiB |',
  '|---|---:|---:|---:|---:|---:|---:|---:|'
)
for (const [name, series] of Object.entries(second.supplement.utility)) {
  const r = second.runs.find((x) => x.name === name)
  if (!r) continue
  const seen = series
    .map(([at, procs]) => [
      at,
      sum(procs.filter((x) => x[2] === 'on_device_model.mojom.OnDeviceModelService').map((x) => x[3])),
      sum(procs.map((x) => x[3]))
    ])
    .filter((x) => x[1] > 0)
  const peak = seen.length ? seen.reduce((p, x) => (x[1] > p[1] ? x : p)) : null
  const hit =
    peak && r.memory.reduce((p, x) => (Math.abs(x[10] - peak[0]) < Math.abs(p[10] - peak[0]) ? x : p))
  lines.push(
    '| ' +
      [
        name,
        r.rowCount,
        seen.length + ' / ' + series.length,
        peak ? measured(seen.map((x) => x[1])) : '—',
        peak ? +peak[2].toFixed(2) : '—',
        hit?.[0] ?? '—',
        hit ? peak[0] - hit[10] : '—',
        hit?.[2] ?? '—'
      ].join(' | ') +
      ' |'
  )
}

lines.push(
  '',
  '### 长时任务与后台唤醒',
  '',
  '页面加载和活动状态分开记录。冻结和换号是来源列表的浏览器事件计数。500 轮编号 2 的对照在自然冻结后尝试卸载一次，编号 1 不干预。末轮因列表仍被标为冻结且未选机的结果保留失败码 2，只允许基线观察到这种结果。47 秒组通过临时副本的会话存储标记计算首次检查后观察到的后台启动次数。差值包含选机页正常导航、网页筛选及浏览器调度。',
  '',
  '| 批次 | 设置间隔 s | 后台重启 | 冻结后主动卸载 | 保留原列表并补开一次 | 复核仍用原列表标签 | 末次来源状态 | 选机页前台 | 末轮结果 |',
  '|---|---:|---:|---|---|---|---|---|---|'
)
for (const r of long.filter((r) => r.lifecycle)) {
  const src = r.lifecycle.findLast((x) => x[1] === 'result')
  const clone = r.lifecycle.findLast((x) => x[1] === 'clone')
  const restarts = r.group === 'idle' ? r.lifecycle.filter((x) => x[1] === 'boot').length : '—'
  assert.ok(src && clone?.[3] && r.writes === r.round + r.listReplacements)
  if (r.group === 'idle') assert.ok(restarts > 0)
  assert.equal(r.reopened, !r.reused)
  assert.equal(r.reservations, Number(r.reopened))
  if (r.reopened) assert.ok(r.totalListLoads === 2 && r.finalHovers === 1 && r.finalDiskMs >= r.finalHoverMs)
  if (r.phase === 'READY') assert.ok(r.resultMs >= r.finalHoverMs && r.finalHoverMs >= r.selectMs)
  if (r.reopened)
    assert.ok(r.listLoads === 2 && r.lifecycle.some((x) => x[1] === 'original' && x[5] && !x[3]))
  lines.push(
    '| ' +
      [
        r.name,
        r.interval,
        restarts,
        r.args.includes('--discard-frozen')
          ? r.lifecycle.some((x) => x[1] === 'forced' && x[5])
            ? '是'
            : '未触发'
          : '—',
        r.reopened ? '是' : '否',
        r.reused ? '是' : '否',
        [src[2], src[4] ? '冻结' : '', src[5] ? '卸载' : ''].filter(Boolean).join(' '),
        clone[3] ? '是' : '否',
        (r.code ? '未命中，退出码 ' + r.code + ' · ' : '') + r.phase + ' ' + r.reason
      ].join(' | ') +
      ' |'
  )
}
lines.push(
  '',
  '### 长测末轮来源与结果时刻',
  '',
  '相对于本机网页写入足量库存的毫秒数，每批只有一次。清单加载计本次监控全部请求，含初始页面。最后一次悬停与网页写入容量之间可能包含浏览器对隐藏页面定时器的延后。容量没有重新写入时留空。最后一列是收到状态的时刻，是否命中取决于阶段。',
  '',
  '| 批次 | 总清单加载 | 库存出现后悬停次数 | 选中 | 末次悬停 | 页面写入容量 | 阶段 | 收到结果 |',
  '|---|---:|---:|---:|---:|---:|---|---:|'
)
for (const r of long.filter((x) => x.lifecycle)) {
  lines.push(
    '| ' +
      [
        r.name,
        r.totalListLoads,
        r.finalHovers,
        r.selectMs,
        r.finalHoverMs,
        r.finalDiskMs,
        r.phase,
        r.resultMs
      ]
        .map((x) => x ?? '—')
        .join(' | ') +
      ' |'
  )
}
lines.push('')
for (const [group, index] of [['soak'], ['extended', 1], ['extended', 2], ['idle']]) {
  const all = byGroup(group).filter((r) => !index || r.index === index)
  const blocks = []
  const sampled = []
  for (const r of all) {
    const points = r.memory.filter((p) => p[10] >= r.times[0] && p[10] <= r.times[r.round - 1])
    for (const p of points) sampled.push({ side: r.side, private: p[2] })
    for (let i = 10; i < r.round; i += 10) {
      const from = r.memory.find((v) => v[10] >= r.times[i - 10])
      const to = r.memory.find((v) => v[10] >= r.times[i])
      assert.ok(from && to && to[0] > from[0] && to[1] >= from[1])
      const cpu = to[1] - from[1]
      blocks.push({ side: r.side, perRound: 100 * cpu, percent: (100 * cpu) / (to[0] - from[0]) })
    }
  }
  const size =
    all[0].rowCount + ' 行，间隔设置 ' + (all[0].interval ?? 1) + ' 秒' + (index === 2 ? '，冻结后卸载' : '')
  lines.push(
    '每 10 个完整间隔组成一个互不重叠的区段。边界使用读表后第一次采样。最后不足 10 个间隔的部分已计入上面的整窗均值，不放入区段分布。相邻区段及同进程内存观测有相关性。',
    ''
  )
  table(size + '，10 轮区段', blocks, [
    ['CPU 毫秒/轮', 'perRound'],
    ['单核百分比', 'percent']
  ])
  lines.push(
    '各配置的采样点数随调度而异。私有内存分布合并同侧全部读表区间样本，两侧的 n 分别标出。',
    '',
    '| 读表区间 | 构建 | 采样点 | 私有内存 MiB |',
    '|---|---|---:|---:|'
  )
  for (const side of sides) {
    const memory = sampled.filter((r) => r.side === side).map((r) => r.private)
    lines.push('| ' + [size, sources[side].version, memory.length, measured(memory)].join(' | ') + ' |')
  }
  lines.push('')
  for (const [idx, label] of [
    [0, '慢资源'],
    [1, '普通资源']
  ]) {
    table(
      label + '，' + size,
      all.flatMap((r) => r.intervals.filter((_, i) => i % 2 === idx).map((ms) => ({ ms, side: r.side }))),
      [['相邻读表间隔', 'ms']]
    )
  }
}

lines.push(
  '### 47 秒间隔内的进程成本',
  '',
  '每个区段以刚完成读表的时间为起点，使用区段内首末进程采样的差。下列各列均为 CPU 毫秒/秒，1000 表示占满一个逻辑核心。35 至 43 秒可能经历后台进程回收或闹钟唤醒，不能直接把整个区段当作休眠。未覆盖两个采样点的区段不估值。',
  '',
  '| 批次 | 时段 | 可测区段 / 全部 | 进程组 | 浏览器 | 渲染 | GPU 进程 | 其他 |',
  '|---|---|---:|---:|---:|---:|---:|---:|'
)
for (const r of byGroup('idle')) {
  for (const [from, to, tag] of [
    [5, 25, '5 至 25 秒'],
    [35, 43, '35 至 43 秒'],
    [46, 0, '第 46 秒至下一次读表']
  ]) {
    const sections = []
    for (let i = 0; i < r.round - 1; i++) {
      const t = r.times[i],
        until = Math.min(r.times[i + 1], to ? t + to * 1000 : Infinity)
      const a = r.memory.find((x) => x[10] >= t + from * 1000)
      const b = r.memory.findLast((x) => x[10] <= until)
      if (!a || !b || a[0] >= b[0]) continue
      const rate = (s) => (s * 1000) / (b[0] - a[0])
      sections.push([rate(b[1] - a[1]), ...[3, 4, 5, 6].map((k) => rate(b[k][0] - a[k][0]))])
    }
    lines.push(
      '| ' +
        [
          r.name,
          tag,
          sections.length + ' / ' + (r.round - 1),
          ...[0, 1, 2, 3, 4].map((k) => measured(sections.map((x) => x[k])))
        ].join(' | ') +
        ' |'
    )
  }
}
lines.push(
  '',
  '### 采集方式与空闲 CPU',
  '',
  '额外对照均为 250 行、间隔 47 秒，每批 5 份文档。完整应用组使用第三份候选构建，纯网页组只有测试壳与页面。独立新配置正反顺序各一次。旧测试驱动以未完成的本机图片等待记录和 DOM 导出，另外分别去掉导出命令与待加载图片。只统计读表之间的区间。分段以刚完成读表的第 5 至第 43 秒为准，取 4 段中位数，单位 CPU 毫秒/秒。',
  '',
  '| 批次 | 业务脚本 | 导出 DOM | 等待图片 | 读表区间 CPU ms/轮 | 空闲整组 | 空闲浏览器 | 空闲渲染 | 空闲 GPU 进程 | 系统负载 % |',
  '|---|---|---|---|---:|---:|---:|---:|---:|---:|'
)
const runners = lab.filter((r) => r.set === 'idlecontrol' && !r.code)
if (mode === '--check') assert.equal(runners.length, 10)
for (const r of runners) {
  const held = ['image', 'dump', 'empty'].includes(r.group)
  const dump = ['dump', 'empty'].includes(r.group)
  const app = !['play', 'empty'].includes(r.group)
  assert.equal(r.variant, r.group)
  assert.equal(r.round, 5)
  if (app) assert.ok(r.phase === 'READY' && r.checks === 6 && !r.attempted)
  const intervals = r.times.slice(0, 4).map((at) => {
    const a = r.memory.find((x) => x[10] >= at + 5000)
    const b = r.memory.findLast((x) => x[10] <= at + 43000)
    const scale = 1000 / (b[0] - a[0])
    return [(b[1] - a[1]) * scale, ...[3, 4, 5].map((i) => (b[i][0] - a[i][0]) * scale)]
  })
  const summary = windowOf(r)
  lines.push(
    '| ' +
      [
        r.name,
        ...[app, dump, held].map((v) => (v ? '有' : '无')),
        summary[5],
        ...[0, 1, 2, 3].map((k) => stats(intervals.map((x) => x[k]))[0]),
        summary[14]
      ].join(' | ') +
      ' |'
  )
}

lines.push(
  '',
  '## 追踪与开销',
  '',
  '同为 250 行、10 个文档的独立对照。追踪仅覆盖启动后约 18 秒。诊断批次不进入正式交易延迟。',
  ''
)
table('不启用追踪', byGroup('plain'), resource)
table('启用追踪', byGroup('trace'), resource)
lines.push(
  '下表仅限选机页进程。线程时间来自事件 tdur，缺失时不填补。wall 是事件在时间线上的持续时间。多个类别可能嵌套或重叠。GC、脚本和布局不能相加。',
  '',
  '| 批次 | 域 | 事件数 | 含线程时间 | wall ms | 线程 ms |',
  '|---|---|---:|---:|---:|---:|'
)
for (const r of byGroup('trace')) {
  for (const key of [
    'Layout',
    'UpdateLayoutTree',
    'Paint',
    'FunctionCall',
    'TimerFire',
    'MinorGC',
    'MajorGC'
  ]) {
    const [n, wall, cpu, valid] = r.traceData.totals['clone/' + key] ?? [0, 0, 0, 0]
    lines.push('| ' + [r.name, key, n, valid, wall / 1000, cpu / 1000].join(' | ') + ' |')
  }
}
lines.push(
  '',
  '### JavaScript 调用分布',
  '',
  '按 V8 采样栈归属，列出两版合计出现次数最多的 16 个函数。包括其子调用。采样次数受采样率、活动时间和浏览器状态影响，不能转换成毫秒或等同调用次数。',
  '',
  '| 脚本与函数 | ' +
    byGroup('trace')
      .map((r) => r.name)
      .join(' | ') +
    ' |',
  '|---|' +
    byGroup('trace')
      .map(() => '---:|')
      .join('')
)
const stacks = byGroup('trace').map((r) => r.traceData.inclusive)
const hits = (f) => sum(stacks.map((s) => s[f] ?? 0))
for (const fn of unique(stacks.flatMap(Object.keys))
  .sort((a, b) => hits(b) - hits(a) || (a < b ? -1 : a > b ? 1 : 0))
  .slice(0, 16))
  lines.push('| `' + fn + '` | ' + stacks.map((s) => s[fn] ?? 0).join(' | ') + ' |')
lines.push(
  '',
  '### 连续 160 份文档的分段追踪',
  '',
  '独立 50 行模拟订单实验，采集启动后约 330 秒的时间线。此处不采样 V8 调用栈和通用任务，结果与 18 秒追踪分开。每个区段从第一份文档的内联脚本执行起点到下一组起点。按事件开始时刻归组，选机页进程的各类事件可能嵌套。布局、绘制及 GC 列为有线程时间的事件合计除以 40，单位 CPU 毫秒/文档。GC 峰值为单个事件墙钟毫秒。进程组 CPU 采用相同序号的首次读表时间划窗，边界有少量偏移。',
  '',
  '| 批次 | 文档 | 布局次数 | 布局 | 更新布局树 | 绘制 | 小 / 大 GC 次数 | 小 / 大 GC | GC 峰值 | 进程组 CPU ms/轮 |',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|'
)
const steady = lab.filter((r) => r.set === 'steady' && !r.code)
if (mode === '--check') assert.equal(steady.length, 4)
for (const r of steady) {
  const starts = r.docStarts
  const records = r.traceData.events.filter((e) => e[0] === 'clone')
  const scripts = new Set(records.filter((e) => e[1] === 'EvaluateScript').map((e) => e[2]))
  assert.ok(starts.length >= 129 && starts.every((x) => scripts.has(x)))
  assert.equal(r.phase, 'READY')
  assert.equal(r.checks, 161)
  for (const i of [8, 48, 88]) {
    const events = records.filter((x) => x[2] >= starts[i] && x[2] < starts[i + 40])
    const ofType = (k) => events.filter((e) => e[1] === k)
    const perDoc = (k) => {
      const entries = ofType(k)
      return entries.every((e) => Number.isFinite(e[4]))
        ? +(sum(entries.map((e) => e[4])) / 40000).toFixed(3)
        : '—'
    }
    const short = ofType('MinorGC'),
      major = ofType('MajorGC')
    const maximum = Math.max(0, ...short.concat(major).map((x) => x[3])) / 1000
    const a = r.memory.find((x) => x[10] >= r.times[i])
    const b = r.memory.findLast((x) => x[10] <= r.times[i + 40])
    lines.push(
      '| ' +
        [
          r.name,
          i + 1 + '–' + (i + 40),
          ofType('Layout').length,
          perDoc('Layout'),
          perDoc('UpdateLayoutTree'),
          perDoc('Paint'),
          short.length + ' / ' + major.length,
          perDoc('MinorGC') + ' / ' + perDoc('MajorGC'),
          maximum,
          +((b[1] - a[1]) * 25).toFixed(2)
        ].join(' | ') +
        ' |'
    )
  }
}
lines.push(
  '',
  '### 消息投递与标签复用的独立对照',
  '',
  '同价 10、100、250 行各 9 次，每种条件 8 个新配置。每笔都使用新文档，分别测试新建标签和在原标签导航，不继承上笔库存或授权。额外标记调用发送后同步返回的时点，并在结果之外回收来源页时间。分段取每笔最后一次来源读取，字节统计不包含额外计时消息。发送调用和另一进程的接收可以重叠，时钟量化也可能产生局部负差。',
  ''
)
const transfers = lab.filter((r) => r.set === 'transfer' && !r.code)
if (mode === '--check') assert.equal(transfers.length, 32)
for (const kind of ['fresh', 'reuse']) {
  const all = transfers
    .filter((r) => r.group === kind)
    .flatMap((r) => r.cases.map((c) => ({ ...c, side: r.side })))
  if (!all.length) continue
  assert.equal(all.length, 432)
  for (const c of all) {
    assert.equal(c.sameTab, kind === 'reuse')
    assert.equal(c.wire.filter((x) => x[0] === 'confirmOnce').length, 1)
    assert.ok(c.create >= c.send && c.confirm >= c.create && !c.hidden)
  }
  const segment = (op, a, b) => (r) => r.transfer[op][b] - r.transfer[op][a]
  for (const n of sizes(all))
    table(
      (kind === 'fresh' ? '新建标签' : '复用标签') + '，' + n + ' 行',
      all.filter((c) => c.n === n),
      [
        ['库存至模拟创建', 'create'],
        ['库存信号调用至同步返回', (r) => r.content.postReturned - r.content.posted],
        ['信号同步返回至后台收到', (r) => r.wake - r.content.postReturned],
        ['候选回复调用至返回', segment('inspect', 4, 5)],
        ['候选回复返回至后台收到', segment('inspect', 5, 6)],
        ['核价回复调用至返回', segment('select', 4, 5)],
        ['核价回复返回至后台收到', segment('select', 5, 6)],
        ['来源检查调用至同步返回', segment('scan', 0, 1)],
        ['来源检查返回至页内开始', segment('scan', 1, 2)],
        ['来源页内执行', segment('scan', 2, 3)],
        ['来源回复调用至返回', segment('scan', 4, 5)],
        ['来源回复返回至后台收到', segment('scan', 5, 6)]
      ]
    )
}

lines.push(
  '',
  '## 开发阶段的单项实验',
  '',
  '阶段编号只表示同组内的临时构建，详见[单项取舍](test-report.md)。不与完整发行对照合并。',
  ''
)
function study(title, set, pattern, columns, where, metric) {
  const items = lab.filter((x) => x.set === set && x.code === 0 && pattern.test(x.name))
  lines.push(
    '### ' + title,
    '',
    '| 阶段 | ' + columns.join(' | ') + ' | n | 中位数 / P95 / P99 / 最小–最大 |',
    '|---|' + '---|'.repeat(columns.length) + '---:|---:|'
  )
  for (const tag of unique(items.map((r) => r.build))) {
    const group = items.filter((r) => r.build === tag).flatMap((x) => x.cases)
    for (const fields of where) {
      const values = group.filter((r) => Object.keys(fields).every((k) => r[k] === fields[k]))
      for (const [label, fn] of metric) {
        const numbers = values.map(fn)
        lines.push(
          '| ' + [tag, ...Object.values(fields), label, numbers.length, measured(numbers)].join(' | ') + ' |'
        )
      }
    }
  }
  lines.push('')
}
const actions = (...names) => names.map((action) => ({ n: 1000, action }))
const probeStats = [
  ['页内 ms', (r) => r.ms],
  ['价格次数', (r) => r.prices]
]
study(
  '逐项收窄候选和 DOM 读取',
  'ablate',
  /^p\d+s/,
  ['行', '条件', '指标'],
  actions('dense', 'unpriced', 'single', 'empty', 'tail', 'full', 'noise'),
  probeStats
)
study(
  '观察器与按需取列',
  'ab2',
  /^p\d+s/,
  ['行', '条件', '指标'],
  actions('dense', 'single', 'empty', 'tail', 'full', 'noise'),
  [['页内 ms', (r) => r.ms]]
)
study('不足量更新的回调计时', 'ab2', /^p\d+s/, ['行', '条件', '指标'], actions('noise'), [
  ['型号观察器 ms', (r) => r.callbacks.catalog[2]],
  ['库存观察器 ms', (r) => r.callbacks.watch[2]]
])
study(
  '核价时无关行持续变化',
  'ablate',
  /^n\d+s/,
  ['行', '指标'],
  [{ n: 10 }, { n: 250 }],
  [
    ['至创建 ms', (r) => r.create],
    ['选中至核价 ms', (r) => r.quote - r.select]
  ]
)
const binding = [
  ['绑定字节', (r) => r.bindBytes],
  ['绑定 ms', (r) => r.bind],
  ['读取 ms', (r) => r.bindRead],
  ['至创建 ms', (r) => r.create]
]
for (const [set, title] of [
  ['ab2', '绑定记录'],
  ['alt', '绑定记录复跑']
])
  study(title, set, /^b\d+s/, ['行', '指标'], [{ n: 250 }, { n: 1000 }], binding)
study(
  '新文档有货时的返回范围',
  'alt',
  /^p\d+s/,
  ['行', '条件', '指标'],
  actions('full', 'ready', 'readyTail'),
  probeStats
)
study(
  '等待快照编码',
  'alt',
  /^m\d+s/,
  ['行', '指标'],
  [{ n: 10 }, { n: 250 }, { n: 1000 }],
  [
    ['信号后读状态 ms', (r) => readBetween(r, r.wake, r.candidate)],
    ['至候选 ms', (r) => r.candidate],
    ['至创建 ms', (r) => r.create],
    ['状态累计字节', (r) => r.writeBytes]
  ]
)
study(
  '标签和窗口核实',
  'extra',
  /^a\d+s/,
  ['行', '指标'],
  [{ n: 10 }, { n: 250 }],
  [
    ['锁后前台检查 ms', foregroundSpan],
    ['回读至派发 ms', (r) => r.send - r.lock],
    ['至创建 ms', (r) => r.create]
  ]
)
study(
  '初次有货时推迟缺货行的明细',
  'extra',
  /^e\d+s/,
  ['行', '条件', '指标'],
  actions('full', 'ready', 'readyTail', 'empty', 'dense', 'tail'),
  probeStats
)
study(
  '延后处理缺货行，事件到创建',
  'extra',
  /^t\d+s/,
  ['行', '指标'],
  [{ n: 250 }, { n: 1000 }],
  [
    ['至候选 ms', (r) => r.candidate],
    ['至创建 ms', (r) => r.create],
    ['单价解析', (r) => r.prices]
  ]
)
study(
  '共同字段和等待快照编码',
  'extra',
  /^c\d+s/,
  ['行', '指标'],
  [{ n: 10 }, { n: 250 }, { n: 1000 }],
  [
    ['信号后读状态 ms', (r) => readBetween(r, r.wake, r.candidate)],
    ['等待状态写入 ms', (r) => r.storage.filter((x) => x[0] === 'MONITORING').at(-1)[2]],
    ['至候选 ms', (r) => r.candidate],
    ['至创建 ms', (r) => r.create],
    ['状态累计字节', (r) => r.writeBytes]
  ]
)
for (const [label, pattern, where] of [
  ['同步报价与锁保护', /^l\d+s/, [{ n: 10 }, { n: 250 }]],
  ['同价与锁保护', /^g\d+s/, [{ n: 100 }]]
])
  study(label, 'lock', pattern, ['行', '指标'], where, [
    ['写锁至回读间隙 ms', lockGap],
    ['核价至锁回读 ms', (r) => r.lock - r.quote],
    ['至选中 ms', (r) => r.select],
    ['至创建 ms', (r) => r.create],
    ['闹钟查询及设置次数', (r) => r.api.filter(([op]) => op.startsWith('alarms.')).length]
  ])
for (const old of ['13b', '15'])
  study(
    '同一 DOM 交替读取，对照 ' + old,
    'lock',
    new RegExp('^s[0-9]+s' + old + '$'),
    ['行', '条件', '指标'],
    [250, 1000].flatMap((n) =>
      ['empty', 'full', 'ready', 'readyTail', 'dense', 'tail', 'eventTail'].map((action) => ({ n, action }))
    ),
    [
      ['对照 ms', (r) => r.peer],
      ['去重可见性检查后 ms', (r) => r.test],
      ['逐对差值 ms', (r) => r.test - r.peer]
    ]
  )
for (const [label, pattern] of [
  ['已放弃的逐节点筛选和价格改写', /^d/],
  ['已放弃的价格解析试验与基线同页对照', /^r/]
])
  study(
    label,
    'dom',
    pattern,
    ['行', '条件', '指标'],
    [250, 1000].flatMap((n) =>
      ['empty', 'full', 'ready', 'readyTail', 'dense', 'tail', 'eventTail'].map((action) => ({ n, action }))
    ),
    [
      ['对照 ms', (r) => r.peer],
      ['试验 ms', (r) => r.test],
      ['逐对差值 ms', (r) => r.test - r.peer]
    ]
  )
lines.push(
  '### 诊断记录编码与还原',
  '',
  '同进程交叉顺序。每次测量用连续操作的总耗时除以次数，表内为微秒/次。每个条件 24 个计时区段，另有 4 个预热区段保留在原始样本。A 还原时逐行插入两个字段，B 直接读取共同字段，C 另改为分段追加字段编码，D 另将编号去重改为显式循环。正式代码采用 B。只计本地 JavaScript，未含 WebExtension API。',
  '',
  '| 引擎 | 行 | 步骤 | A | B | C | D | B 快于 A 的区段 |',
  '|---|---:|---|---|---|---|---|---:|'
)
for (const engine of ['node', 'edge']) {
  const { files, cases } = data.supplement.codec[engine]
  assert.equal(files.b, sources.after.files['src/protocol.ts'])
  for (const n of [10, 250, 1000, 2000]) {
    for (const [op, title] of Object.entries({
      snapshot: '保存格式编码',
      restore: '监控记录还原及校验',
      send: '消息字段组装',
      receive: '消息 JSON 解析及校验',
      validate: '已解码状态校验'
    })) {
      const series = ['a', 'b', 'c', 'd'].map((label) =>
        cases
          .filter((r) => r.n === n && r.action === op && r.label === label && r.i >= 0)
          .map((r) => r.ms * 1000)
      )
      assert.ok(series.every((a) => a.length === 24))
      const faster = series[1].filter((ms, i) => ms < series[0][i]).length
      lines.push('| ' + [engine, n, title, ...series.map(measured), faster + ' / 24'].join(' | ') + ' |')
    }
  }
}
lines.push('')
study(
  '闹钟清单合并前后',
  'alarm',
  /^g/,
  ['行', '指标'],
  [10, 250].map((n) => ({ n })),
  [
    ['查询调用数', (r) => r.api.filter(([key]) => key.startsWith('alarms.get')).length],
    ['设置调用数', (r) => r.api.filter(([key]) => key === 'alarms.create').length],
    ['清理调用数', (r) => r.api.filter(([key]) => key.startsWith('alarms.clear')).length],
    [
      '首次查询至收到该批结果 ms',
      (r) => {
        const items = r.api
          .filter(([key]) => key.startsWith('alarms.get'))
          .slice(0, r.api.some(([key]) => key === 'alarms.getAll') ? 1 : 2)
        return Math.max(...items.map(([, t, ms]) => t + ms)) - Math.min(...items.map(([, t]) => t))
      }
    ],
    ['启动至监听 ms', (r) => r.startToListen],
    ['库存至创建 ms', (r) => r.create]
  ]
)
lines.push(
  '### 分批更新的源数据盘容量',
  '',
  '每次从卸载后的新清单读盘。网页先写入完整的 20 GB，分批组随后再补 10 GB 付费容量。直接组在第一次读到正数时尝试通过，保留组沿用变更后的复读。终点是收到业务状态，未等待额外探针。两种 40 毫秒延迟都是测试页面自己的控制，记录实际触发延迟。',
  '',
  '| 组别 | 最后阶段 | 选中 | 悬停 | 首次正值 | 追加付费容量 | 业务结果 | 正值至结果 | 计时器 | 调度任务 |',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|'
)
const disks = lab.filter((r) => r.set === 'disk')
if (mode === '--check') assert.equal(disks.length, 16)
for (const r of disks) {
  if (r.build === 'diskkeeper') {
    assert.deepEqual(r.dist, sources.after.dist)
    assert.equal(r.phase, r.staged ? 'PAUSED' : 'READY')
    assert.equal(r.code, 0)
  }
  assert.ok(!r.attempted && r.finalHovers === 1)
  const lag = (v) => (Number.isFinite(v) ? v - r.finalDiskMs : '—')
  lines.push(
    '| ' +
      [
        r.name,
        r.phase,
        r.selectMs,
        r.finalHoverMs,
        r.finalDiskMs,
        r.second ?? '—',
        r.resultMs,
        lag(r.resultMs),
        lag(r.alarm40),
        lag(r.task40)
      ].join(' | ') +
      ' |'
  )
}
lines.push('')
lines.push('## 独立补测', '', '下列配置单独启动，没有混入前面的配对分布。时间单位为毫秒。', '')
for (const [group, tag, sizes] of [
  ['burst', '库存波动', [250]],
  ['normal', '同价', [10, 100]]
]) {
  study(
    tag + '的信号与回信',
    'timing',
    new RegExp('^' + group + '-'),
    ['行', '指标'],
    sizes.map((n) => ({ n })),
    [
      ['变更至观察器', (r) => r.content.mutation],
      ['观察器至调用发送', (r) => r.content.posted - r.content.mutation],
      ['发送至后台收到', (r) => r.wake - r.content.posted],
      ['核价开始回信至后台收到', (r) => r.quote - r.content.sentQuote],
      ['至创建', (r) => r.create]
    ]
  )
}
study(
  '每次新开面板且只挂载一种规模',
  'mount',
  /./,
  ['行', '操作', '指标'],
  [250, 2000].flatMap((n) => ['open', 'same', 'row'].map((action) => ({ n, action }))),
  [
    ['面板同步渲染', (r) => r.render],
    ['含布局', (r) => r.layout],
    ['子节点变化记录', (r) => r.mutations]
  ]
)
study(
  '主动关闭 DOM 包装与额外时钟标记的对照',
  'timing',
  /^light-/,
  ['行', '指标'],
  [10, 100, 250].map((n) => ({ n })),
  [
    ['至后台信号', (r) => r.wake],
    ['至创建', (r) => r.create]
  ]
)
study(
  '页面预选同一主机且小时费和日费不变，未重复点击',
  'fees',
  /^preselected-/,
  ['行', '指标'],
  [10, 250].map((n) => ({ n })),
  [
    ['选机指令页内执行', (r) => r.content.selectEnd - r.content.selectStart],
    ['库存至创建', (r) => r.create]
  ]
)
lines.push(
  '### 额外日费延迟出现',
  '',
  'latefee 在库存出现时预选，latehour 仅在点选时立即改变小时费。分别在这两个动作后安排 80 毫秒的延迟日费。下表保留拦截和误放行，所有操作仅在本机模拟。时间相对于库存事件，单位为毫秒。',
  '',
  '| 批次 | 结果 | 日费显示 | 调用创建指令次数 | 创建 | 继续 | 进入提交保护 |',
  '|---|---|---:|---:|---:|---:|---|'
)
for (const r of lab.filter((r) => r.set === 'fees' && /^late(fee|hour)-/.test(r.name))) {
  const [c] = r.cases
  assert.ok(c.content.platform && !c.counts.repeatClick)
  assert.equal(c.counts.select ?? 0, c.scenario === 'latehour' ? 1 : 0)
  if (r.name.endsWith('-after'))
    assert.ok(
      !r.code &&
        c.phase === 'PAUSED' &&
        !c.attempted &&
        !c.dispatched &&
        !c.counts.create &&
        !c.counts.continue
    )
  lines.push(
    '| ' +
      [
        r.name,
        c.phase,
        c.content.platform,
        c.dispatched,
        c.content.create ?? '—',
        c.content.continue ?? '—',
        c.attempted ? '是' : '否'
      ].join(' | ') +
      ' |'
  )
}
lines.push(
  '',
  '## 模拟按钮的顺序核验',
  '',
  '先保留服务器收到两条消息的原顺序，再检查同一网页按钮处理器按执行次序产生的序号和单调时间。漏报、重复、跨文档或处理器顺序错误都会失败。刻意反转组只改变本机测试端存放日志的次序。',
  '',
  '| 批次 | 本机接收顺序 | 创建序号 | 继续序号 | 两次点击间隔 ms |',
  '|---|---|---:|---:|---:|'
)
const receiptData = data.supplement.receiptProbe
const verifySequence = (r, name) => {
  const pair = r.clicks.toSorted((a, b) => a.step - b.step)
  assert.deepEqual(
    pair.map((c) => [c.key, c.step, c.round]),
    [
      ['create', 1, r.round],
      ['continue', 2, r.round]
    ]
  )
  assert.ok(pair.every((c) => Number.isFinite(c.at)) && pair[1].at >= pair[0].at)
  assert.equal(r.order[0], 'VERIFYING')
  assert.equal(r.order[1], 'RECORDED')
  lines.push(
    '| ' +
      [
        name,
        r.clicks.map((c) => c.key).join(' → '),
        pair[0].step,
        pair[1].step,
        +(pair[1].at - pair[0].at).toFixed(3)
      ].join(' | ') +
      ' |'
  )
}
verifySequence(receiptData.direct, '独立复跑')
verifySequence(receiptData.reverse, '刻意反转')
assert.equal(receiptData.reverse.clicks[0].step, 2)
for (const r of [...runs, ...steady].filter((r) => r.args.includes('--order'))) verifySequence(r, r.name)
const earlyOrder = lab.filter((r) => r.set === 'receipttrial')
assert.equal(earlyOrder.length, 8)
assert.equal(earlyOrder.find((r) => r.name === 'soak-2-after').code, 1)
lines.push(
  '',
  '### 加入动作序号前的运行',
  '',
  '基线和第三份候选扩展，测试脚本的日志顺序判据不同。未把它们混入最终配对。保留原测试失败码。',
  '',
  '| 批次 | 退出码 | 最终业务状态 | 检查数 | CPU 秒 | CPU ms/轮 | 峰值 MiB | 选中 ms | 收到结果 ms |',
  '|---|---:|---|---:|---:|---:|---:|---:|---:|'
)
for (const r of earlyOrder) {
  assert.deepEqual(r.dist, sources[r.side].dist)
  lines.push(
    '| ' +
      [
        r.name,
        r.code,
        r.phase ?? '纯网页',
        r.checks ?? '—',
        r.memory.at(-1)[1],
        windowOf(r)[5],
        Math.max(...r.memory.map((x) => x[2])),
        r.selectMs ?? '—',
        r.resultMs ?? '—'
      ].join(' | ') +
      ' |'
  )
}

function earlier(candidate, title) {
  const cases = candidate.runs
    .filter((r) => Object.hasOwn(paths, r.group))
    .flatMap((r) => r.cases.map((c) => ({ ...c, side: r.side, group: r.group })))
  lines.push(
    '',
    '## ' + title,
    '',
    '该轮源码树为 `' +
      candidate.sources.after.tree +
      '`，与第三份候选构建的 `' +
      sources.after.tree +
      '` 分开统计。创建时延单位为毫秒。',
    '',
    '| 场景 | 行 | 各版 n | 1.3.2 | ' + title + ' |',
    '|---|---:|---:|---:|---:|'
  )
  for (const [group, label] of Object.entries(paths)) {
    const sample = cases.filter((x) => x.group === group)
    for (const n of sizes(sample)) {
      const subsets = sides.map((side) =>
        sample.filter((x) => x.n === n && x.side === side).map((x) => x.create)
      )
      assert.equal(subsets[0].length, subsets[1].length)
      lines.push('| ' + [label, n, subsets[0].length, ...subsets.map(measured)].join(' | ') + ' |')
    }
  }
  lines.push(
    '',
    '| 连续试验 | 退出码 | 检查数 | CPU 秒 | 峰值 MiB | CPU ms/轮 | 命中阶段 | 原因 |',
    '|---|---:|---:|---:|---:|---:|---|---|'
  )
  for (const r of candidate.runs.filter((r) => ['soak', 'extended'].includes(r.group))) {
    lines.push(
      '| ' +
        [
          r.name,
          r.code,
          r.checks,
          r.memory.at(-1)[1],
          Math.max(...r.memory.map((x) => x[2])),
          windowOf(r)[5],
          r.phase,
          r.reason
        ].join(' | ') +
        ' |'
    )
  }
  return cases
}
const priorRows = earlier(prior, '第一份候选构建')
earlier(second, '第二份候选构建')
lines.push('', '## 验收与例外', '', '| 批次 | 结果 |', '|---|---|')
for (const r of runs.filter((r) => ['recovery', 'race', 'stale', 'tailCheck'].includes(r.group))) {
  if (r.group === 'recovery') {
    assert.ok(r.idle && r.restarted && r.cleanup && r.network === 'BACKOFF')
    if (r.side === 'after') assert.equal(r.reopened, true)
    lines.push('| ' + r.name + ' | 唤醒 ' + r.wakeMs + ' ms，退避、标签回收、重载、单轮恢复和清理通过 |')
  } else lines.push('| ' + r.name + ' | ' + [r.phase, r.reason, '检查 ' + r.checks + ' 次'].join('，') + ' |')
}
lines.push('', '保留在原始记录中的开发阶段失败批次如下。详情见[验收说明](test-report.md)。', '')
for (const r of lab.filter((x) => x.code !== 0)) lines.push('- ' + r.set + '/' + r.name + ' · ' + r.failure)
const interrupted = lab.filter(
  (r) => r.set.startsWith('failed') && r.script === 'edge-check' && r.times?.length >= r.round
)
if (interrupted.length) {
  lines.push(
    '',
    '### 未完成末轮选机的整次监控',
    '',
    '这些批次达到了文档数，但命中或恢复没有满足预期。这里保留资源成本和最终业务状态，不把它们当作成功对照。',
    '',
    '| 批次 | 构建 | 检查 | 阶段 | 冻结 | 换号 | 整批 CPU 秒 | 读表 CPU ms/轮 | 单核 % | 峰值 MiB | 前 MiB | 后 MiB |',
    '|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|'
  )
  for (const r of interrupted) {
    const w = windowOf(r)
    lines.push(
      '| ' +
        [
          r.set + '/' + r.name,
          r.version,
          r.checks,
          r.phase,
          r.freezes,
          r.listReplacements,
          r.memory.at(-1)[1],
          w[5],
          w[6],
          Math.max(...r.memory.map((v) => v[2])),
          w[11],
          w[12]
        ].join(' | ') +
        ' |'
    )
  }
}
const partial = lab.filter((r) => r.set.startsWith('failed') && r.script === 'measure')
if (partial.length) {
  lines.push(
    '',
    '### 未完成配对的敏感性检查',
    '',
    '按相同构建、场景和行数把未完成批次中已结束的模拟交易一起算入。中止前未启动的交易不虚构时长。对应的完整配对保留在主表。',
    '',
    '| 未完成批次 | 行 | 已完成笔数 | 这些样本的创建 ms | 合并笔数 | 全部完成样本的创建 ms |',
    '|---|---:|---:|---:|---:|---:|'
  )
  for (const r of partial)
    for (const n of sizes(r.cases)) {
      const extra = r.cases.filter((x) => x.n === n && Number.isFinite(x.create))
      if (!extra.length) continue
      const first = r.set === 'failed1'
      const group = (first ? priorRows : transactions).filter(
        (x) => x.n === n && x.group === r.group && x.side === r.side
      )
      const merged = group.concat(
        partial.flatMap((t) =>
          t.group === r.group && t.side === r.side && (t.set === 'failed1') === first
            ? t.cases.filter((x) => x.n === n && Number.isFinite(x.create))
            : []
        )
      )
      assert.ok(
        extra.every(
          (x) =>
            x.confirm >= x.create &&
            x.create >= x.send &&
            x.send >= x.lock &&
            x.wire.filter(([op]) => op === 'confirmOnce').length === 1
        )
      )
      lines.push(
        '| ' +
          [
            r.set + '/' + r.name,
            n,
            extra.length,
            measured(extra.map((x) => x.create)),
            merged.length,
            measured(merged.map((x) => x.create))
          ].join(' | ') +
          ' |'
      )
    }
}
lines.push('')
const result = lines.join('\n')
if (mode === '--write') writeFileSync('docs/metrics.md', result)
else if (mode === '--check') assert.equal(readFileSync('docs/metrics.md', 'utf8'), result)
else process.stdout.write(result)

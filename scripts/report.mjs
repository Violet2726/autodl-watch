// 从两版同一测量脚本的原始记录重算 Markdown 分位表。保留慢样本，避免合并不同表规模。
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'

const option = process.argv[2]
const input = process.argv[3] ?? 'docs/samples.json.gz'
const data = JSON.parse(gunzipSync(readFileSync(input)))
if (option === '--raw') {
  writeFileSync(1, JSON.stringify(data, null, 2))
  process.exit(0)
}
const { runs, soak } = data
const versions = ['1.2.0', '1.3.0']
const names = {
  normal: '原金额区未变',
  sync: '点选时同步报价',
  slow: '整机价延后更新',
  burst: '40 批不足量变化',
  large: '原金额区未变，2000 行',
  panel: '可见面板'
}
// 每个批次应有同规模、同场景、同顺序的对应版本，且每条任务只派发一次模拟创建。
for (const run of runs) {
  const peer = runs.find(
    (x) => x.name === run.name.replace(/-(before|after)$/, run.version === versions[0] ? '-after' : '-before')
  )
  assert.ok(peer && versions.includes(run.version) && peer.version !== run.version, run.name)
  const labels = (entry) => entry.cases.map((c) => [c.scenario, c.n, c.i, c.action])
  assert.deepEqual(labels(run), labels(peer))
  for (const row of run.cases) {
    if (row.scenario === 'panel') continue
    assert.equal(row.hidden, 0)
    assert.equal(row.messages, row.wire.length)
    assert.equal(
      row.messageBytes,
      row.wire.reduce((sum, v) => sum + v[3], 0)
    )
    assert.equal(row.wire.filter((v) => v[0] === 'confirmOnce').length, 1)
    assert.ok(
      row.select <= row.quote &&
        row.quote <= row.lock &&
        row.lock <= row.send &&
        row.send <= row.create &&
        row.create <= row.confirm
    )
  }
}
function stats(items) {
  const a = [...items].sort((x, y) => x - y)
  assert.ok(a.length && a.every(Number.isFinite))
  const rank = (p) => a[Math.ceil(a.length * p) - 1]
  const median = (a[Math.floor(a.length / 2)] + a[Math.floor((a.length - 1) / 2)]) / 2
  return [median, rank(0.95), rank(0.99), a[0], a.at(-1)].map((n) => +n.toFixed(3))
}
const lines = [
  '# AutoDL Watch 1.3.2 附录 · 1.2.0 与 1.3.0 的性能分布',
  '',
  '由 [原始记录](samples.json.gz) 通过 `node scripts/report.mjs` 重算。阅读前请先看[实验口径、样本数与限制](test-report.md)。',
  '',
  '每格依次给出 **中位数 / P95 / P99 / 最小值–最大值**。变化按中位数计算，负值表示降低。中位数取中间值或中间两值的均值，P95 与 P99 取向上取整的经验秩。小样本 P99 常等于最大值，不推断总体尾部。',
  '',
  '延迟单位为毫秒，大小为 UTF-8 JSON 字节。事件时刻为零，报价等待从选中起算。唤醒时间若为负数，表示最后一次页面信号已经发出，后台复读时赶上了有效库存。',
  ''
]
const fmt = ([m, p, q, a, b]) => [m, p, q, a + '–' + b].join(' / ')
function table(title, rows, metrics) {
  const groups = versions.map((v) => rows.filter((r) => r.version === v))
  assert.equal(groups[0].length, groups[1].length, title)
  if (!groups[0].length) return
  lines.push(
    '### ' + title + '（每版 n = ' + groups[0].length + '）',
    '',
    '| 指标 | 1.2.0 | 1.3.0 | 变化 |',
    '|---|---:|---:|---:|'
  )
  for (const [label, key] of metrics) {
    const [before, after] = groups.map((g) =>
      stats(g.map((row) => (typeof key === 'string' ? row[key] : key(row))))
    )
    const diff = before[0] > 0 ? ((after[0] / before[0] - 1) * 100).toFixed(1) + '%' : '—'
    lines.push('| ' + label + ' | ' + fmt(before) + ' | ' + fmt(after) + ' | ' + diff + ' |')
  }
  lines.push('')
}
const cases = runs.flatMap(({ version, cases }) => cases.map((c) => ({ ...c, version })))
lines.push(
  '## 冷启动',
  '',
  '每个新建浏览器配置只取一次首屏。扩展页导航包含在进程冷启动中，两项不能相加。',
  ''
)
table('冷启动与面板', runs, [
  ['启动 Edge 至首次状态渲染', 'cold'],
  ['面板导航至首次状态渲染', 'panel']
])
if (data.reopen?.length) {
  lines.push(
    '在已启动的隔离配置内新建同源面板文档。每次加载空状态，渲染后移除，测量不包括 Edge 工具栏操作。',
    ''
  )
  table(
    '重复打开面板',
    data.reopen.flatMap((run) => run.cases.map((c) => ({ ...c, version: run.version }))),
    [['面板文档导航至首次状态渲染', 'reopen']]
  )
}
lines.push(
  '## 库存事件与单次任务',
  '',
  '首次读表在绑定阶段。消息、查询和写入按[测量窗口](test-report.md)计数。延迟行中含累计值，不能逐行求和。',
  ''
)
const paths = [
  ['首次主机表解析', 'firstRead'],
  ['开始任务至监听', 'startToListen'],
  ['事件至后台收到信号', 'wake'],
  ['事件至识别候选', 'candidate'],
  ['事件至选中', 'select'],
  ['选中至页面更新报价', 'platformWait'],
  ['事件至核价回信', 'quote'],
  ['事件至锁回读', 'lock'],
  ['事件至派发创建', 'send'],
  ['事件至点击创建', 'create'],
  ['事件至兼容确认', 'confirm'],
  ['事件至面板收到待核对状态', 'verify'],
  ['识别至选中', (x) => x.select - x.candidate],
  ['选中至核价回信', (x) => x.quote - x.select],
  ['核价回信至锁回读', (x) => x.lock - x.quote],
  ['锁回读至点击创建', (x) => x.create - x.lock],
  ['点击创建至兼容确认', (x) => x.confirm - x.create],
  ['主机表解析调用', (x) => x.reads.length],
  ['单价解析', 'prices'],
  ['DOM 查询', 'queries'],
  ['任务检查', 'checks'],
  ['页面消息', 'messages'],
  ['消息字节', 'messageBytes'],
  ['监测到的状态写入', 'writes'],
  ['状态字节', 'writeBytes'],
  ['隐藏列表变更', 'hidden']
]
for (const sc of ['sync', 'normal', 'slow', 'burst']) {
  const subset = cases.filter((c) => c.scenario === sc)
  for (const n of [...new Set(subset.map((c) => c.n))].sort((x, y) => x - y))
    table(
      names[sc] + '，' + n + ' 行',
      subset.filter((x) => x.n === n),
      paths
    )
}
lines.push(
  '## 可见主机列表',
  '',
  '渲染包括面板接收状态到同步 DOM 更新。布局列再强制读取列表高度，未包含 GPU 合成与呈现。',
  ''
)
for (const n of [10, 250, 1000, 2000])
  for (const [k, label] of [
    ['open', '打开列表'],
    ['same', '同一快照'],
    ['row', '更新一行']
  ])
    table(
      label + '，' + n + ' 行',
      cases.filter((c) => c.action === k && c.n === n),
      [
        ['渲染', 'render'],
        ['含布局', 'layout'],
        ['子节点变更记录', 'mutations']
      ]
    )
lines.push(
  '## 进程组资源',
  '',
  '以独立浏览器配置为统计单位。CPU 是各进程最后观测到的用户与内核时间之和。内存是一次采样内各进程私有字节之和，报告各批次的峰值。不要跨不同工作量比较。',
  ''
)
for (const [key, label] of Object.entries(names)) {
  const subset = runs.filter((r) => r.name.startsWith(key + '-'))
  table(label + '，每批 ' + subset[0]?.cases.length + ' 条样本', subset, [
    ['采样至末次观测（秒）', (x) => x.memory.at(-1)[0]],
    ['累计 CPU（秒）', (x) => x.memory.at(-1)[1]],
    ['私有内存峰值（MiB）', (x) => Math.max(...x.memory.map((p) => p[2]))]
  ])
}
if (soak.length >= 2) {
  lines.push('## 连续加载', '', '每次读完等 1 秒。偶数文档带慢资源，不包含最后一次库存变更唤醒。', '')
  const pair = soak.filter((s) => s.round === 160)
  if (pair.length === 2)
    for (const [idx, label] of [
      [1, '普通文档'],
      [0, '慢资源文档']
    ])
      table(
        label,
        pair.flatMap((s) =>
          s.intervals.filter((_, i) => i % 2 === idx).map((ms) => ({ ms, version: s.version }))
        ),
        [['读表间隔', 'ms']]
      )
}
const result = lines.join('\n')
if (option === '--write') writeFileSync('docs/metrics.md', result)
else if (option === '--check') assert.equal(readFileSync('docs/metrics.md', 'utf8'), result)
else process.stdout.write(result)

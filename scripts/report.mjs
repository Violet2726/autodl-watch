// 复核实际产物与逐批观测。仅 --collect 把独立测量目录中的记录写入发行样本。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { cpus, release } from 'node:os'
import { join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'

const [mode, directory] = process.argv.slice(2)
const archive = 'docs/samples.json.gz'
const report = 'docs/metrics.md'
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const digest = (name) => sha(readFileSync(name))
const hashes = (names) => Object.fromEntries(names.sort().map((n) => [n, digest(n)]))
const version = JSON.parse(readFileSync('manifest.json')).version
const scenarios = ['off', 'ok', 'timeout', 'error']
const names = ['关闭', '正常受理', '超时', 'HTTP 503']
const sides = ['before', 'after']
const controlOrder = ['before','after','button','button','after','before']
const baseline = {
  version: '1.7.0',
  commit: 'b51c790decd1c1f1ced5c5caa492328cc3d081d9',
  edge: 'a14b9888b4e4cb50c25a95450acab9983c548f95b2da8310d5ffb91f82cb917f'
}
const definitions = {
  paid: ['measure', '250', 5, 'normal'],
  watch: ['edge-check', 4, '--watch', 250],
  cards: ['edge-ui', '--timing'],
  panel: ['measure', '250,1000', 12, 'panel'],
  hidden: ['measure', '250,1000', 30, 'hidden'],
  open: ['measure', '1', 15, 'reopen']
}
const timingFiles = [
  'scripts/sample.py',
  'scripts/trace.py',
  'scripts/measure.mjs',
  'scripts/edge-check.mjs',
  'scripts/edge-lab.mjs',
  'scripts/edge-ui.mjs',
  'tests/fixture.ts',
  'src/authorization.ts'
]
const files = () =>
  hashes([
    'manifest.json',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'scripts/build.mjs',
    ...readdirSync('src', { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => join(f.parentPath, f.name).replaceAll('\\', '/'))
  ])
const dist = () =>
  Object.fromEntries(
    readdirSync('dist')
      .sort()
      .map((n) => [n, digest('dist/' + n)])
  )
const sorted = (obj) => Object.fromEntries(Object.entries(obj).sort())
const median = (arr) => (arr[Math.floor((arr.length - 1) / 2)] + arr[Math.floor(arr.length / 2)]) / 2
const round = (v) => +v.toFixed(3)
function distribution(values) {
  assert.ok(values.length && values.every(Number.isFinite))
  const a = values.toSorted((x, y) => x - y),
    rank = (q) => a[Math.ceil(a.length * q) - 1]
  return [median(a), rank(0.95), rank(0.99), a[0], a.at(-1)].map(round)
}
const format = (values) => {
  const [m, p, q, a, b] = distribution(values)
  return [m, p, q, a + '–' + b].join(' / ')
}
// 两个版本相邻运行，换序控制热机效应。任何缺失、重复或失败批次均不得生成正式报告。
function expectedOrder() {
  const result = []
  for (const [task, blocks] of [
    ['paid', 4],
    ['watch', 2]
  ]) {
    for (const [i, sequence] of ['0132', '1203', '2310', '3021'].slice(0, blocks).entries()) {
      for (const k of sequence) {
        for (const side of (i + Number(k)) % 2 === 0 ? sides : sides.toReversed())
          result.push([task, i + 1, side, scenarios[k]])
      }
    }
  }
  for (let i = 1; i <= 4; i++)
    for (const task of ['cards', 'panel', 'hidden', 'open'])
      for (const side of i % 2 ? sides : sides.toReversed()) result.push([task, i, side, null])
  return result
}
function collect(directory) {
  assert.ok(directory, '请指定本机原始测量目录')
  const runs = [],
    builds = {}
  const read = (name) => readFileSync(join(directory, name), 'utf8').trim()
  // 只采集有版本、参数和完成码的独立会话，原始文件不含网络正文。
  const tools = hashes(timingFiles)
  for (const file of readdirSync(directory).filter((x) => x.endsWith('.info'))) {
    const info = JSON.parse(read(file))
    const [task, index, side, mail = null] = info.name.split('-')
    assert.equal(info.name + '.info', file)
    assert.equal(info.mail, mail)
    assert.equal(info.side, side)
    assert.ok(sides.includes(side))
    assert.equal(info.code, 0, file)
    assert.deepEqual([info.script, ...info.args], definitions[task])
    assert.deepEqual(info.tools, tools, info.name + ' 测量脚本不一致')
    builds[side] ??= sorted(info.dist)
    assert.deepEqual(builds[side], info.dist)
    const lines = (suffix) =>
      read(info.name + suffix)
        .split(/\r?\n/)
        .map((v) => JSON.parse(v))
    const raw = lines('.jsonl')
    const record = {
      task,
      index: +index,
      side,
      mail,
      code: info.code,
      start: info.start,
      finish: info.finish,
      memory: lines('.memory')
    }
    if (mail) {
      const probe = raw.find((x) => x.stats)
      assert.equal(probe.mode, mail)
      Object.assign(record, { stats: probe.stats, receipts: probe.receipts, cancelled: probe.cancelled })
    }
    if (task === 'watch') {
      const watch = raw.find((v) => v.phase)
      Object.assign(record, { version: watch.version, watch })
    } else if (task === 'cards') {
      assert.equal(raw.length, 1)
      Object.assign(record, raw[0])
    } else {
      const [head, open, ...cases] = raw.filter((x) => !x.stats)
      assert.equal(head.scenario, definitions[task].at(-1))
      assert.equal(head.light, false)
      Object.assign(record, { version: head.version, open, cases })
    }
    runs.push(record)
  }
  // 进程清理失败的尝试也保留数字记录。不得把其退出码改为成功或混进完整配对。
  const interrupted = []
  const leftovers = join(directory, 'interrupted')
  if (existsSync(leftovers)) {
    for (const name of readdirSync(leftovers).filter((f) => f.endsWith('.info'))) {
      const info = JSON.parse(read('interrupted/' + name))
      const prefix = 'interrupted/' + info.name
      assert.equal(name, info.name + '.info')
      assert.ok(
        runs.some(
          (r) =>
            [r.task, r.index, r.side, r.mail].filter(Boolean).join('-') === info.name &&
            r.start >= info.finish
        ),
        '清理失败会话没有同条件完整重测'
      )
      assert.equal(info.side, info.name.split('-')[2])
      assert.equal(info.code, 1)
      assert.deepEqual(info.dist, builds[info.side])
      assert.deepEqual([info.script, ...info.args], definitions[info.name.split('-')[0]])
      assert.deepEqual(info.tools, tools, info.name + ' 测量脚本不一致')
      assert.match(read(prefix + '.log'), /EPERM[\s\S]*watch-trial-[\s\S]+rmSync[\s\S]+edge-lab\.mjs/)
      const load = (suffix) =>
        read(prefix + suffix)
          .split(/\r?\n/)
          .map((l) => JSON.parse(l))
      const raw = load('.jsonl'),
        memory = load('.memory')
      interrupted.push({
        name: info.name,
        start: info.start,
        finish: info.finish,
        code: info.code,
        error: 'EPERM',
        raw,
        memory
      })
    }
  }
  const repeat = []
  for (let i = 1; i <= 4; i++)
    for (const side of i % 2 ? sides.toReversed() : sides) {
      const prefix = 'repeat-' + i + '-' + side
      const lines = (ext) =>
        read(prefix + ext)
          .split(/\r?\n/)
          .map((line) => JSON.parse(line))
      const [head, open, ...rows] = lines('.jsonl')
      const { stats, receipts, cancelled, mode } = rows.pop()
      assert.equal(mode, 'timeout')
      assert.equal(head.scenario, 'normal')
      assert.equal(head.light, false)
      repeat.push({
        task: 'paid',
        side,
        mail: mode,
        index: i,
        code: JSON.parse(read(prefix + '.exit')),
        start: head.start / 1000,
        finish: stats.finish / 1000,
        version: head.version,
        memory: lines('.memory'),
        stats,
        receipts,
        cancelled,
        open,
        cases: rows
      })
    }
  const ui = JSON.parse(read('ui.json'))
  const navigation = JSON.parse(read('refresh.json'))
  const images = hashes([
    'docs/preview.png',
    'docs/preview-dark.png',
    'docs/preview-order.png',
    'docs/preview-narrow.png',
    'docs/preview-mini.png', 'docs/preview-folded.png', 'docs/preview-update.png'
  ])
  const steady = sides.map((side) => {
    const prefix = side === 'before' ? 'initial-soak' : 'final-soak'
    const memory = read(prefix + '.memory')
      .split(/\r?\n/)
      .map((l) => JSON.parse(l))
    const watch = JSON.parse(
      read(prefix + '.jsonl')
        .split(/\r?\n/)
        .at(-1)
    )
    return { side, watch, memory }
  })
  return {
    environment: { os: process.platform + ' ' + release(), cpu: cpus()[0].model, node: process.version },
    baseline,
    version,
    files: files(),
    tools,
    builds,
    runs: runs.sort((a, b) => a.start - b.start),
    steady,
    control: controlOrder.map((mode, i) => {
      const prefix = 'control/' + (i+1) + '-' + mode
      return {
        mode,
        code: JSON.parse(read(prefix + '.exit')),
        watch: JSON.parse(read(prefix + '.jsonl').split(/\r?\n/).at(-1)),
        memory: read(prefix + '.memory').split(/\r?\n/).map((line) => JSON.parse(line))
      }
    }),
    navigation,
    inventory: [0.1, 0.5, 1].map((interval) => JSON.parse(read('inventory-' + interval + '.json'))),
    orders: read('order.jsonl').split(/\r?\n/).map((row) => JSON.parse(row)),
    orderTool: digest('scripts/edge-order.mjs'),
    mini: JSON.parse(read('mini.json')),
    miniTool: digest('scripts/edge-mini.mjs'),
    ui,
    images,
    interrupted,
    repeat
  }
}
function validate(data) {
  const { runs, builds, tools, steady } = data
  const { ui, images } = data
  assert.deepEqual(
    images,
    hashes([
      'docs/preview.png',
      'docs/preview-dark.png',
      'docs/preview-order.png',
      'docs/preview-narrow.png',
      'docs/preview-mini.png', 'docs/preview-folded.png', 'docs/preview-update.png'
    ])
  )
  assert.deepEqual(ui.errors, [])
  for (const selector of ['nav button', '#copySwitch', '#filterEntry', '#modelOrigin', '#start']) {
    assert.ok(ui.fonts[selector]?.length, '缺少实际字体检查')
  }
  assert.equal(ui.results.length, 200)
  const dimensions = new Set(ui.results.map((r) => [r.width, r.height, r.scale, r.theme].join('/')))
  assert.equal(dimensions.size, 10)
  assert.equal(new Set(ui.results.map((r) => [r.width, r.theme, r.name].join('/'))).size, 200)
  for (const r of ui.results) {
    assert.ok(!r.overflow.length && !r.authorized && r.footer <= r.height + 1)
    assert.ok(
      r.fontSizes.length === 7 && r.fontSizes[0] === 14 && r.fontSizes.every((v) => v >= 13),
      '面板字体过小'
    )
    if (r.modal) assert.ok(r.inside && r.access)
    assert.equal(r.versionVisible, true)
    assert.equal(r.showDownload, r.name === 'updates' && r.theme === 'dark')
    if (r.name === 'order') assert.ok(r.order)
  }
  assert.equal(ui.results.filter((r) => r.modal).length, 60)
  assert.deepEqual(
    ui.zoom.map((v) => v.factor),
    [1.25, 1.5, 1]
  )
  assert.ok(ui.zoom.every((v) => v.overflow.length === 0))
  for (const r of data.interrupted) {
    assert.equal(r.code, 1)
    assert.equal(r.error, 'EPERM')
    assert.ok(r.finish > r.start && r.raw.length && r.memory.length)
    const repeated = runs.find((q) => [q.task, q.index, q.side, q.mail].filter(Boolean).join('-') === r.name)
    assert.ok(repeated && r.finish <= repeated.start)
    if (repeated.task === 'paid') {
      assert.equal(r.raw[0].version, repeated.version)
      assert.equal(r.raw.length, 8)
      assert.ok(
        r.raw
          .slice(2, -1)
          .every(
            (c) =>
              Number.isFinite(c.create) &&
              c.n === 250 &&
              c.messages > 0 &&
              c.storage.filter((e) => e[0] === 'CONFIRMING').length === 1
          )
      )
      const probe = r.raw.at(-1)
      assert.ok(
        probe.stats?.settled &&
          probe.mode === repeated.mail &&
          probe.receipts.length === repeated.receipts.length
      )
    }
  }
  assert.equal(data.version, version)
  assert.deepEqual(data.baseline, baseline)
  assert.deepEqual(data.files, files(), '源码或构建配置发生变化，请重测')
  assert.deepEqual(tools, hashes(timingFiles))
  assert.deepEqual(builds.after, dist(), '受测扩展与发行目录不一致')
  assert.equal(
    sha(JSON.stringify(sorted(builds.before))),
    '0da564badfbc44883b91dc254c54d4c0efe5eee5fc714649ff34ac862dae2c12'
  )
  assert.deepEqual(
    runs.map((r) => [r.task, r.index, r.side, r.mail]),
    expectedOrder()
  )
  assert.ok(runs.every((r, i) => !i || r.start >= runs[i - 1].finish))
  assert.deepEqual(data.inventory.map((r) => r.interval), [0.1, 0.5, 1])
  for (const r of data.inventory) {
    const n = r.interval === 0.1 ? 32 : 12
    assert.equal(r.version, version)
    assert.ok(r.round === 1 && r.rowCount === 10 && r.checks === n && r.writes === n - 1)
    assert.ok(!r.attempted && !r.errors && r.matched === 'Z2机')
    assert.equal(r.requests.length, n - 1)
    assert.equal(r.painted.length, n - 1)
    assert.ok(r.enabled.length >= n - 2 && r.enabled.length <= n - 1)
    assert.equal(r.gaps.length, n - 2)
    assert.ok(r.requests.every((t, i) =>
      Number.isSafeInteger(t) && r.painted[i] >= t &&
      (!i || (r.gaps[i - 1] === t - r.requests[i - 1] && t >= r.enabled[i - 1] &&
        t >= r.painted[i - 1] + r.interval * 1000 - 2))))
    assert.ok(r.selectMs >= 0 && r.selectMs < 600)
  }
  assert.equal(data.miniTool, digest('scripts/edge-mini.mjs'))
  const mini = data.mini
  assert.equal(mini.version, version)
  assert.ok(mini.restored && mini.paused && mini.returned && !mini.attempted)
  assert.ok(mini.width === 980 && mini.moved.x < mini.card.x && mini.moved.y > mini.card.y)
  assert.ok(mini.folded.width < mini.card.width && mini.folded.height < mini.card.height)
  assert.ok(mini.small.x + mini.small.width/2 <= 260 && mini.small.y + mini.small.height/2 <= 425)
  assert.equal(data.orderTool, digest('scripts/edge-order.mjs'))
  assert.deepEqual(data.orders.map((r) => r.stage), ['create', 'continue'])
  for (const r of data.orders) {
    const t = r.trace
    assert.equal(r.version, version)
    assert.ok(r.phase === 'VERIFYING' && r.locked && r.clicksProtected && r.stock && r.checks === 2)
    for (const k of ['refresh','available','selected','create','shortage']) assert.equal(t[k].length, 1)
    assert.equal(t.continue?.length ?? 0, r.stage === 'continue' ? 1 : 0)
    const events = [t.refresh, t.available, t.selected, t.create, t.continue ?? [], t.shortage].flat()
    assert.ok(events.every((v,i) => Number.isSafeInteger(v) && (!i || v >= events[i-1])))
  }
  assert.deepEqual(data.control.map((r) => r.mode), controlOrder)
  let end = 0
  for (const r of data.control) {
    const w = r.watch
    memory(r)
    assert.equal(r.code, 0)
    assert.equal(w.version, r.mode === 'before' ? baseline.version : version)
    assert.ok(r.memory[0][10] >= end && !w.attempted && w.rowCount === 250 && !w.errors)
    end = r.memory.at(-1)[10]
    if (r.mode === 'button') {
      assert.ok(w.interval === 1 && w.round === 1 && w.checks === 12 &&
        w.requests.length === 11 && w.painted.length === 11 && w.writes === 11 && w.matched === 'Z2机')
    } else {
      assert.ok(w.interval === 1 && w.round === 12 && w.checks === 13 &&
        w.writes === 12 && !w.clicks.length && w.phase === 'READY')
    }
  }
  const nav = data.navigation
  assert.equal(nav.version, version)
  assert.ok(nav.round === 2 && nav.listLoads === 2 && nav.clone === 'R2机' && nav.list === '刷新后')
  assert.ok(
    Number.isInteger(nav.waitMs) &&
      Number.isInteger(nav.totalMs) &&
      nav.waitMs >= 1900 &&
      nav.totalMs > nav.waitMs
  )
  function memory(r) {
    assert.ok(
      r.memory.length > 1 &&
        r.memory.every(
          (p, i) => p[1] >= 0 && p[2] > 0 && p[7] >= 0 && p[7] <= 100 && (!i || p[0] > r.memory[i - 1][0])
        )
    )
  }
  assert.deepEqual(
    steady.map((s) => s.side),
    sides
  )
  for (const r of steady) {
    const w = r.watch
    memory(r)
    assert.equal(w.version, r.side === 'before' ? baseline.version : version)
    assert.ok(
      w.round === 160 &&
        w.rowCount === 250 &&
        w.checks === 161 &&
        w.writes === 160 &&
        !w.hiddenRows &&
        !w.clicks.length &&
        !w.attempted &&
        w.phase === 'READY' &&
        !w.errors
    )
    assert.ok(r.memory.at(-1)[0] >= 155)
  }
  assert.deepEqual(
    data.repeat.map((r) => [r.index, r.side, r.mail]),
    [1, 2, 3, 4].flatMap((i) => (i % 2 ? sides.toReversed() : sides).map((side) => [i, side, 'timeout']))
  )
  const all = [...runs, ...data.repeat].sort((a, b) => a.start - b.start)
  for (const [i, r] of all.entries()) {
    assert.ok(r.finish > r.start && (!i || r.start >= all[i - 1].finish), '会话重叠或计时异常')
    memory(r)
    assert.equal(r.code, 0)
    assert.equal(r.version, r.side === 'before' ? baseline.version : version)
    if (r.task === 'cards') {
      assert.equal(r.draft.values.length, 20)
      assert.equal(r.draft.changes.length, 20)
      assert.equal(r.draft.messages, 20)
      assert.deepEqual(Object.keys(r.dialogs).sort(), [
        'email',
        'filters',
        'help',
        'plans',
        'run',
        'updates'
      ])
      for (const xs of Object.values(r.dialogs)) assert.equal(xs.length, 30)
      continue
    }
    if (!r.mail) {
      const count = { hidden: 60, open: 15, panel: 50 }[r.task]
      assert.equal(r.cases.length, count)
      if (r.task === 'panel')
        for (const row of r.cases) {
          if (row.action === 'same') assert.equal(row.mutations, 0)
          if (row.action === 'row') assert.equal(row.mutations, 1)
        }
      continue
    }
    const n = r.task === 'paid' ? 5 : 1,
      on = r.mail !== 'off',
      a = r.stats
    assert.ok(a.settled && (r.task === 'paid' ? a.results.length === n : a.results.length >= 1))
    assert.equal(r.receipts.length, on ? n : 0)
    assert.equal(r.cancelled.length, r.mail === 'timeout' ? n : 0)
    assert.equal(a.requests.length, r.receipts.length)
    assert.ok(
      a.requests.every(
        ([ordinal, t], i) =>
          ordinal === i + 1 && t >= a.results[i] && (!i || t - a.requests[i - 1][1] >= 1000)
      )
    )
    assert.ok(a.mailReads.concat(a.mailWrites).every((t) => t >= a.results[0]))
    // 关闭组没有回执可等待。计数截止于结果事件，最后一次异步读取可能在采样后开始。
    if (on) {
      assert.ok(a.mailReads.length >= 2 * n && a.mailWrites.length >= n)
    } else {
      assert.ok(a.mailReads.length >= n - 1 && a.mailReads.length <= n)
      assert.equal(a.mailWrites.length, 0)
    }
    if (r.task === 'paid') {
      assert.equal(r.cases.length, n)
      for (const c of r.cases) {
        assert.ok(c.n === 250 && c.checks === 2 && c.hidden === 0)
        assert.ok(
          c.wake <= c.candidate &&
            c.candidate <= c.select &&
            c.select <= c.quote &&
            c.quote <= c.lock &&
            c.lock <= c.send &&
            c.send <= c.create &&
            c.create <= c.confirm
        )
        assert.equal(c.wire.filter((v) => v[0] === 'confirmOnce').length, 1)
        assert.equal(c.storage.filter((v) => v[0] === 'CONFIRMING').length, 1)
        assert.ok(c.content.timer - c.select >= 118)
        assert.equal(c.messages, c.wire.length)
        assert.equal(
          c.messageBytes,
          c.wire.reduce((sum, v) => sum + v[3], 0)
        )
      }
    } else {
      const w = r.watch
      assert.ok(
        w.phase === 'READY' &&
          w.checks === 5 &&
          w.writes === 4 &&
          !w.hiddenRows &&
          !w.attempted &&
          !w.errors &&
          !w.clicks.length
      )
      assert.ok(w.round === 4 && w.times.length === 5 && w.rowCount === 250)
    }
  }
}

function summary(data) {
  validate(data)
  const out = [
    '# AutoDL Watch ' + version + ' 性能分布',
    '',
    '基线为 v' + baseline.version + ' 正式安装包（提交 `' + baseline.commit.slice(0, 7) + '`）。每行比较同一条件下的两个版本，均由[脱敏原始记录](samples.json.gz)复算。详细口径见[测试报告](test-report.md)。',
    '',
    '隔离 Edge 主动延迟了实例列表。侧栏在测试端观测到的 ' +
      data.navigation.waitMs +
      ' 毫秒内进入等待，重复点击仍只请求一次刷新。测试端随后放行网页，在 ' +
      data.navigation.totalMs +
      ' 毫秒时观察到新文档结果。计时含测试端和隐藏页调度，仅作一次流程核实，不能据此估计官网加载速度。',
    '',
    '每格为 **P50 / P95 / P99 / 最小值–最大值**，时间为毫秒，其余单位见行名。差值为新版中位数减去基线中位数。P50 取中位数，P95、P99 取向上取整的经验秩。n 为每个版本的观测数，同一配置内的重复读数相关。n 小于 100 时 P99 等于最大值。',
    ''
  ]
  out.push(
    '## 官网按钮时序的隔离回放',
    '',
    '每组只载入一个 10 行选机文档。夹具在点击后约 400 毫秒结束表内加载，约 1 秒才再次启用按钮。加载中制造临时假库存，末轮放出真实可选行。这里的计时从模拟网页控件回调开始，无法推断官网服务器刷新频率。',
    '',
    '| 读完后等待 | 点击 / 完成 | 实际点击间隔 n | 实际间隔分布 | 点击到表格完成分布 | 末轮有卡到选中 |',
    '|---|---:|---:|---|---|---:|'
  )
  for (const r of data.inventory) {
    out.push('| ' + [r.interval + ' 秒', r.requests.length + ' / ' + r.painted.length,
      r.gaps.length, format(r.gaps), format(r.painted.map((t,i) => t-r.requests[i])), r.selectMs].join(' | ') + ' |')
  }
  out.push('', '## 提交阶段掉卡的隔离回放', '',
    '| 网页报错时机 | 有卡至点选 | 有卡至模拟创建 | 创建 / 继续次数 | 最终状态 |',
    '|---|---:|---:|---|---|')
  for (const r of data.orders) {
    const t = r.trace
    out.push('| ' + [r.stage === 'create' ? '创建后立即' : '继续后异步', t.selected[0]-t.available[0],
      t.create[0]-t.available[0], '1 / ' + (t.continue?.length ?? 0), '已锁定，待核对'].join(' | ') + ' |')
  }
  out.push('', '每种报错只做功能验证，不能据此估计成功率或尾延迟。', '')
  const mini = data.mini
  const size = (c) => c.width + ' × ' + c.height
  out.push('## 网页内悬浮窗', '',
    '展开 ' + size(mini.card) + '，收起 ' + size(mini.folded) +
    '，窄窗口展开 ' + size(mini.small) + '，单位为 CSS 像素。挂载前后测试页面的视口宽度保持 ' +
    mini.width + '。验证了拖动、换文档恢复、暂停、隐藏和返回侧栏。' +
    (mini.closeAPI ? '本机支持自动收起侧栏。' : '本机需要手动收起侧栏。'), '')
  out.push('## 重载与原地刷新短组复核', '',
    '每组 250 行、等待 1 秒，独立启动，六次会话按表内顺序串行。整页组含首次加载及 11 次重载，收到最后一次库存变化后另读一次。原地组含首次加载及 11 次刷新，末轮直接出现候选。两种模拟页的资源、加载延迟和事件不同，只在相同页面内作版本比较。', '',
    '| 顺序 | 版本 | 模拟页 | 文档数 | 读表 | CPU 秒 | 墙钟秒 | 峰值私有 MiB | 系统 CPU 中位数 % |',
    '|---:|---|---|---:|---:|---:|---:|---:|---:|')
  for (const [i,r] of data.control.entries()) {
    const { watch:w, memory:m } = r
    out.push('| ' + [
      i+1,w.version, r.mode === 'button' ? '原地刷新' : '整页重载', w.round, w.checks, m.at(-1)[1], m.at(-1)[0],
      Math.max(...m.map((x) => x[2])), distribution(m.map((x) => x[7]))[0]
    ].join(' | ') + ' |')
  }
  out.push('')
  function heading(title) {
    out.push(
      '## ' + title,
      '',
      '| 指标 | 条件 | n | v' + baseline.version + ' | v' + version + ' | P50 差 |',
      '|---|---|---:|---:|---:|---:|'
    )
  }
  function table(task, title, fields, items = (x) => [x], modes = scenarios) {
    heading(title)
    for (const [label, value, condition] of fields)
      for (const mode of modes) {
        if (condition && !condition(mode)) continue
        const byVersion = sides.map((side) =>
          data.runs
            .filter((r) => r.task === task && r.side === side && r.mail === mode)
            .flatMap(items)
            .flatMap((x) => (typeof value === 'string' ? x[value] : value(x)))
        )
        const [a, b] = byVersion
        const n = b.length
        assert.ok(n && (!a.length || a.length === n), label + ' ' + mode)
        const diff = a.length ? round(distribution(b)[0] - distribution(a)[0]) : '—'
        out.push(
          '| ' +
            [
              label,
              mode ? names[scenarios.indexOf(mode)] : '本机',
              n,
              a.length ? format(a) : '—',
              format(b),
              diff
            ].join(' | ') +
            ' |'
        )
      }
    out.push('')
  }
  function sourceTiming(c) {
    const [, click, selection] = c.wire.findLast((item) => item[0] === 'select')
    const [, from, duration] = c.wire.findLast((item) => item[0] === 'scan')
    assert.ok([click, selection, from, duration].every(Number.isFinite))
    return {
      start: from-click,
      duration,
      overlap: Math.max(0, Math.min(click+selection, from+duration) - Math.max(click,from))
    }
  }
  table(
    'paid',
    '250 行同价，库存出现至模拟订单',
    [
      ['已加载页面发起自动读取至后台回信', 'bind'],
      ['首次读表', 'firstRead'],
      ['到货至观察器响应', (c) => c.content.mutation],
      ['页面准备通知至后台记录', (c) => c.wake - c.content.posted],
      ['到货至后台信号', 'wake'],
      ['至候选', 'candidate'],
      ['至选中', 'select'],
      ['点选指令至最终来源请求发起', (c) => sourceTiming(c).start],
      ['最终来源请求耗时', (c) => sourceTiming(c).duration],
      ['点选与最终来源请求重叠', (c) => sourceTiming(c).overlap],
      ['至核价回信', 'quote'],
      ['选中至核价回信', (c) => c.quote - c.select],
      ['页面发出报价至后台收到', (c) => c.quote - c.content.sentQuote],
      ['核价回信至提交锁回读', (c) => c.lock - c.quote],
      ['至锁回读', 'lock'],
      ['至指令派发', 'send'],
      ['指令派发至模拟创建', (c) => c.create - c.send],
      ['至模拟创建', 'create'],
      ['至模拟继续', 'confirm'],
      ['至待核对事件', 'verify'],
      ['业务消息数', 'messages'],
      ['消息字节', 'messageBytes'],
      ['业务写入', 'writes'],
      ['新值字节', 'writeBytes'],
      ['内容脚本查询', 'queries'],
      ['价格读取', 'prices'],
      ['隐藏列表变动', 'hidden']
    ],
    (r) => r.cases
  )
  table('paid', '首次打开及重复交易', [
    ['新进程启动至面板首轮渲染', (r) => r.open.cold],
    ['面板文档至首轮渲染', (r) => r.open.panel],
    ['首笔模拟创建', (r) => r.cases[0].create],
    ['后四笔模拟创建', (r) => r.cases.slice(1).map((c) => c.create)]
  ])
  table(
    'watch',
    '无卡等待至最终命中',
    [
      ['检查次数', 'checks'],
      ['监控写入次数', 'writes'],
      ['监控写入字节', 'bytes'],
      ['隐藏列表变动', 'hiddenRows'],
      ['读表间隔，含交替慢资源', 'intervals'],
      ['末轮到货至选中', 'selectMs']
    ],
    (r) => [r.watch]
  )
  const on = (m) => m !== 'off'
  for (const [task, name] of [
    ['paid', '五次模拟提交'],
    ['watch', '四份选机文档']
  ]) {
    table(task, name + '的后台与进程计数', [
      ['状态读取', (r) => r.stats.reads],
      ['状态写入', (r) => r.stats.writes],
      ['后台至网页消息', (r) => r.stats.tabMessages],
      ['闹钟创建', (r) => r.stats.alarms],
      ['后台计时器，含邮件', (r) => r.stats.timers],
      ['首个结果落盘前读邮箱', (r) => r.stats.mailReads.filter((t) => t < r.stats.results[0]).length],
      ['邮箱读取调用', (r) => r.stats.mailReads.length],
      ['邮箱写入调用', (r) => r.stats.mailWrites.length],
      ['实际回环 POST', (r) => r.receipts.length],
      ['实际取消', (r) => r.cancelled.length],
      ['结果落盘至发起', (r) => r.stats.requests.map(([, t], i) => t - r.stats.results[i]), on],
      ...(task === 'paid'
        ? [
            [
              '实际派发间隔',
              (r) => r.stats.requests.slice(1).map(([, t], i) => t - r.stats.requests[i][1]),
              on
            ]
          ]
        : []),
      ['服务器观察到的超时取消', (r) => r.cancelled.map((t, i) => t - r.receipts[i]), (m) => m === 'timeout'],
      ['累计 CPU 秒', (r) => r.memory.at(-1)[1]],
      ['峰值私有 MiB', (r) => Math.max(...r.memory.map((p) => p[2]))],
      ['系统 CPU 中位数 %', (r) => distribution(r.memory.map((p) => p[7]))[0]],
      ['测试端收尾等待', (r) => r.stats.finish - r.stats.end]
    ])
  }
  table(
    'cards',
    '草稿与原生弹窗',
    [
      ['8 次输入事件', (r) => r.draft.values.map((v) => v[0])],
      ['编辑完成至存储通知', (r) => r.draft.values.map((v) => v[1])],
      ['每次草稿字节', (r) => r.draft.changes],
      ['20 项编辑的累计写入', (r) => r.draft.changes.length],
      ['20 项编辑的草稿消息', (r) => r.draft.messages],
      ...Object.entries({
        email: '邮箱',
        plans: '方案',
        filters: '高级筛选',
        run: '运行设置',
        help: '使用与隐私',
        updates: '版本更新'
      }).flatMap(([key, title]) =>
        ['打开', '关闭'].map((op, i) => [title + op, (r) => (r.dialogs[key] ?? []).map((v) => v[i])])
      )
    ],
    undefined,
    [null]
  )
  table(
    'open',
    '同一浏览器重新打开面板',
    [['新建面板文档至渲染返回', (r) => r.cases.map((c) => c.reopen)]],
    undefined,
    [null]
  )
  table(
    'hidden',
    '隐藏侧栏更新',
    [250, 1000].map((n) => [n + ' 行接收并暂存', (r) => r.cases.filter((c) => c.n === n).map((c) => c.ms)]),
    undefined,
    [null]
  )
  table(
    'panel',
    '主机列表布局与变动',
    [250, 1000].flatMap((n) =>
      ['open', 'same', 'row'].flatMap((act, i) =>
        ['render', 'layout', 'mutations'].map((key, j) => [
          n + ' 行' + ['打开', '相同', '改一行'][i] + ['处理', '含布局', '变动次数'][j],
          (r) => r.cases.filter((c) => c.n === n && c.action === act).map((c) => c[key])
        ])
      )
    ),
    undefined,
    [null]
  )
  out.push(
    '## 连续 160 轮真实 Edge 进程组',
    '',
    '每版一次连续运行。累计 CPU 含启动，监控区间按首尾读表之间的有效采样单独折算。私有内存是同一时刻被采到的进程之和。首尾区间各取 15% 的样本。',
    '',
    '| 版本 | 实耗秒 | CPU 秒 | CPU 毫秒/监控间隔 | 单核 % | 私有峰值 MiB | 首段 / 末段私有中位 MiB | 写入 / 检查 | 冻结 | 到货至选中 | 到货至结果 |',
    '|---|---:|---:|---:|---:|---:|---|---|---:|---:|---:|'
  )
  for (const { watch: w, memory } of data.steady) {
    const active = memory.filter((p) => p[10] >= w.times[0] && p[10] <= w.times[w.round - 1])
    const a = active[0],
      b = active.at(-1),
      sec = b[1] - a[1],
      k = Math.floor(active.length * 0.15)
    assert.ok(k > 5)
    const mem = (xs) => distribution(xs.map((p) => p[2]))[0]
    out.push(
      '| ' +
        [
          w.version,
          memory.at(-1)[0],
          memory.at(-1)[1],
          round((sec * 1000) / (w.round - 1)),
          round((sec * 100) / (b[0] - a[0])),
          Math.max(...memory.map((p) => p[2])),
          mem(active.slice(0, k)) + ' / ' + mem(active.slice(-k)),
          w.writes + ' / ' + w.checks,
          w.freezes,
          w.selectMs,
          w.resultMs
        ].join(' | ') +
        ' |'
    )
  }
  out.push(
    '',
    '### 长时间采样中的峰值与区间',
    '',
    '下面列出峰值时各进程的实际分项和分时段的全组私有内存。设备模型服务已计入其他进程。最后一段截止至第 160 份文档首次读取，排除收尾的邮件与核对。',
    '',
    '| 版本 | 峰值时刻（秒） | 浏览器 | 渲染器 | GPU | 其他 | 其中设备模型 | 第 1–40 / 41–80 / 81–120 / 121–160 轮区间中位数（MiB） |',
    '|---|---:|---:|---:|---:|---:|---:|---|'
  )
  for (const { watch: w, memory } of data.steady) {
    const peak = memory.reduce((a, b) => (a[2] >= b[2] ? a : b))
    const parts = [0, 40, 80, 120].map((start) => {
      const samples = memory.filter(
        (p) => p[10] >= w.times[start] && p[10] < w.times[Math.min(start + 40, 159)]
      )
      return distribution(samples.map((p) => p[2]))[0]
    })
    out.push(
      '| ' +
        [w.version, peak[0], ...[3, 4, 5, 6, 12].map((i) => peak[i][1]), parts.join(' / ')].join(' | ') +
        ' |'
    )
  }
  out.push(
    '',
    '### 连续监控 CPU 分项',
    '',
    '分段列出起始轮次至截止轮次之间的 CPU 增量，不包含截止轮次。区间之间有采样空隙，不能直接相加。系统 CPU 包含所有应用。全场取本次独立 Edge 进程组的最后一份累计值，含启动和收尾。',
    '',
    '| 版本 | 轮次 | 时长（秒） | 总 CPU 秒 | 浏览器 | 渲染器 | GPU | 其他 | 系统 CPU 中位数 % |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|'
  )
  for (const { watch: w, memory } of data.steady) {
    for (const first of [0, 40, 80, 120, null]) {
      const last = first === null ? 0 : Math.min(159, first + 40)
      const samples =
        first === null ? memory : memory.filter((p) => p[10] >= w.times[first] && p[10] < w.times[last])
      const a = first === null ? null : samples[0]
      const b = samples.at(-1)
      const cells = [
        w.version,
        first === null ? '全场' : first + 1 + ' 至 ' + (last + 1),
        round(b[0] - (a?.[0] ?? 0)),
        round(b[1] - (a?.[1] ?? 0)),
        ...[3, 4, 5, 6].map((i) => round(b[i][0] - (a?.[i][0] ?? 0))),
        distribution(samples.map((p) => p[7]))[0]
      ]
      out.push('| ' + cells.join(' | ') + ' |')
    }
  }
  out.push('')
  heading('超时复核，独立反向顺序追加')
  for (const cohort of [data.runs.filter((r) => r.task === 'paid' && r.mail === 'timeout'), data.repeat]) {
    for (const [label, field] of [
      ['库存至模拟创建', (r) => r.cases.map((x) => x.create)],
      ['至核价', (r) => r.cases.map((x) => x.quote)],
      ['核价至锁回读', (r) => r.cases.map((x) => x.lock - x.quote)],
      ['浏览器进程组累计 CPU 秒', (r) => r.memory.at(-1)[1]],
      ['私有内存峰值 MiB', (r) => Math.max(...r.memory.map((p) => p[2]))],
      [
        '观察到取消与本笔创建前区间重叠的次数',
        (r) => r.cases.filter((x) => r.cancelled.some((t) => t >= x.stamp && t <= x.stamp + x.create)).length
      ]
    ]) {
      const [a, b] = sides.map((side) => cohort.filter((r) => r.side === side).flatMap(field))
      out.push(
        '| ' +
          [
            label,
            cohort === data.repeat ? '追加' : '主实验',
            a.length,
            format(a),
            format(b),
            round(distribution(b)[0] - distribution(a)[0])
          ].join(' | ') +
          ' |'
      )
    }
  }
  out.push(
    '',
    '追加组另列，未与主实验合并。重叠按回环服务观察到连接关闭和模拟页面时间比较，不能定位浏览器内部取消时刻。',
    ''
  )
  out.push(
    '',
    '## 按运行顺序复核',
    '',
    '点击、等待、网络异常和系统负载均保留在样本中。每行代表一个独立配置。',
    '',
    '| 序号 | 组别 | 版本 | 邮箱 | 创建中位数或命中选中 | CPU 秒 | 峰值私有 MiB | 服务收到 / 取消 |',
    '|---:|---|---|---|---:|---:|---:|---|'
  )
  for (const [i, r] of [...data.runs, ...data.repeat].sort((a, b) => a.start - b.start).entries()) {
    out.push(
      '| ' +
        [
          i + 1,
          (data.repeat.includes(r) ? '追加' : r.task) + ' ' + r.index,
          r.version,
          names[scenarios.indexOf(r.mail)] ?? '—',
          r.task === 'paid' ? distribution(r.cases.map((c) => c.create))[0] : (r.watch?.selectMs ?? '—'),
          r.memory.at(-1)[1],
          Math.max(...r.memory.map((p) => p[2])),
          r.mail ? r.receipts.length + ' / ' + r.cancelled.length : '—'
        ].join(' | ') +
        ' |'
    )
  }
  if (data.interrupted.length) {
    out.push('', '## 未计入配对的异常退出', '')
    for (const r of data.interrupted) {
      const rows = r.raw.filter((x) => Number.isFinite(x.reopen)).map((x) => x.reopen)
      const extra = r.raw.filter((x) => Number.isFinite(x.create)).map((x) => x.create)
      out.push(
        '- ' +
          r.name +
          ' 在清理临时目录时出现 ' +
          r.error +
          '，退出码 ' +
          r.code +
          '。原始数据单独保留。' +
          (rows.length ? '重开 ' + rows.length + ' 次，分布为 ' + format(rows) + ' 毫秒。' : '')
      )
      if (extra.length) {
        const [, index, side, mail] = r.name.split('-')
        const matched = data.runs.filter((q) => q.task === 'paid' && q.side === side && q.mail === mail)
        const values = (rs) => rs.flatMap((q) => q.cases.map((c) => c.create))
        out.push(
          '  - 本批模拟创建原始耗时为 ' + extra.join('、') + ' 毫秒。',
          '  - 如果用原批替换补测，分布为 ' +
            format([...values(matched.filter((q) => q.index !== +index)), ...extra]) +
            ' 毫秒。',
          '  - 如果同时计入原批与补测，分布为 ' +
            format([...values(matched), ...extra]) +
            ' 毫秒。样本数量不同，仅用于核实异常退出对结果的影响。'
        )
      }
    }
  }
  return out.join('\n') + '\n'
}

if (mode === '--collect' || mode === '--directory') {
  const data = collect(directory),
    text = summary(data)
  if (mode === '--collect') {
    const bytes = JSON.stringify(data)
    assert.doesNotMatch(
      bytes,
      /emailKey|user_id|service_id|template_id|chrome-extension:|https?:\/\/|[A-Z]:\\\\|\uFFFD/i
    )
    writeFileSync(archive, gzipSync(bytes, { level: 9 }))
    writeFileSync(report, text)
  } else writeFileSync(1, text)
} else {
  const raw = gunzipSync(readFileSync(archive))
  if (mode === '--raw') writeFileSync(1, raw)
  else {
    const result = summary(JSON.parse(raw))
    if (mode === '--write') writeFileSync(report, result)
    else if (mode === '--check') assert.equal(sha(readFileSync(report)), sha(result), '指标分布与样本不一致')
    else {
      assert.equal(mode, undefined)
      writeFileSync(1, result)
    }
  }
}

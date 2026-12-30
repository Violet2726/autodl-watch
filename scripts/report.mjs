// 复核实际产物与逐批观测。仅 --collect 把独立测量目录中的记录写入发行样本。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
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
const scenarios = ['base', 'off', 'ok', 'timeout']
const names = ['v1.4.0', '关闭', '正常受理', '超时']
const definitions = { paid: ['measure', '250', 5, 'normal'], watch: ['edge-check', 4, '--watch', 250] }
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
function collect(directory) {
  assert.ok(directory, '指定 scripts/sample.py compare 的 mail 目录')
  const runs = [],
    builds = {}
  let tools
  for (const file of readdirSync(directory).filter((f) => f.endsWith('.info'))) {
    const base = join(directory, file.slice(0, -5))
    const info = JSON.parse(readFileSync(base + '.info'))
    const [task, index, mail] = info.name.split('-')
    if (!definitions[task] || !scenarios.includes(mail)) continue
    assert.equal(info.name + '.info', file)
    assert.equal(info.mail, mail)
    assert.equal(info.code, 0, file)
    assert.equal(info.side, mail === 'base' ? 'before' : 'after')
    assert.deepEqual([info.script, ...info.args], definitions[task])
    tools ??= info.tools
    assert.deepEqual(info.tools, tools)
    builds[info.side] ??= sorted(info.dist)
    assert.deepEqual(info.dist, builds[info.side])
    const rows = (suffix) =>
      readFileSync(base + suffix, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((s) => JSON.parse(s))
    const raw = rows('.jsonl'),
      memory = rows('.memory')
    const probe = raw.find((x) => x.stats)
    assert.equal(probe?.mode, mail)
    const record = {
      task,
      code: info.code,
      index: +index,
      mail,
      start: info.start,
      finish: info.finish,
      memory,
      ...probe
    }
    delete record.mode
    if (task === 'paid') {
      const [head, open, ...cases] = raw.filter((x) => !x.stats)
      assert.equal(head.scenario, 'normal')
      assert.equal(head.light, false)
      Object.assign(record, { version: head.version, open, cases })
    } else {
      const watch = raw.find((v) => v.phase)
      Object.assign(record, { version: watch.version, watch })
    }
    runs.push(record)
  }
  return {
    environment: { os: process.platform + ' ' + release(), cpu: cpus()[0].model, node: process.version },
    baseline: {
      version: '1.4.0',
      commit: '5be5e3ed870378f8bcc9c2a4259d4b0f54b5e605',
      edge: '13b126f3910b2210216a8e5d91da52934b06ecdd9baaaab85ed5082d2e561db8'
    },
    version,
    files: files(),
    tools,
    builds,
    runs: runs.sort((a, b) => a.start - b.start)
  }
}

function validate(data) {
  const { runs, builds, tools } = data
  assert.equal(data.version, version)
  assert.deepEqual(data.files, files(), '源码或构建配置发生变化，请重新测量')
  assert.deepEqual(
    tools,
    hashes([
      'scripts/sample.py',
      'scripts/trace.py',
      'scripts/measure.mjs',
      'scripts/edge-check.mjs',
      'scripts/edge-lab.mjs',
      'tests/fixture.ts',
      'src/authorization.ts'
    ])
  )
  assert.deepEqual(builds.after, dist(), '受测扩展与 dist 不一致')
  assert.equal(
    sha(JSON.stringify(sorted(builds.before))),
    'f7d8bac4fa1a73e1cb5515de77513508ce7796dbae15cd8593d73b479f4c8566'
  )
  assert.equal(builds.before['content.js'], builds.after['content.js'])
  const order = ['0132', '1203', '2310', '3021']
  const expected = Object.keys(definitions).flatMap((task) =>
    order.flatMap((seq, i) => [...seq].map((x) => [task, i + 1, scenarios[x]]))
  )
  assert.deepEqual(
    runs.map((r) => [r.task, r.index, r.mail]),
    expected
  )
  for (const [i, r] of runs.entries()) {
    assert.ok(r.finish > r.start && (!i || r.start >= runs[i - 1].finish), '进程重叠或时间异常')
    assert.ok(r.memory.length > 1 && r.memory.every((p) => p[1] >= 0 && p[2] > 0 && p[7] >= 0 && p[7] <= 100))
    assert.equal(r.version, r.mail === 'base' ? data.baseline.version : version)
    const n = r.task === 'paid' ? 5 : 1
    const on = ['ok', 'timeout'].includes(r.mail)
    const a = r.stats
    assert.equal(r.code, 0)
    // 监控完成后侧栏还可能重新绑定同一结果。实际请求仍只能有一个。
    assert.ok(a.settled && (r.task === 'paid' ? a.results.length === n : a.results.length >= 1))
    assert.equal(r.receipts.length, on ? n : 0)
    assert.equal(r.cancelled.length, r.mail === 'timeout' ? n : 0)
    assert.equal(a.requests.length, r.receipts.length)
    assert.ok(a.requests.every(([count, t], i) => count === i + 1 && t >= a.results[i]))
    assert.ok(a.mailReads.concat(a.mailWrites).every((t) => t >= a.results[0]))
    if (!on) assert.equal(a.mailWrites.length, 0)
    if (r.mail === 'base') assert.equal(a.mailReads.length, 0)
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
    '由 [原始记录](samples.json.gz) 复算。旧版为 [v1.4.0 发行包](https://github.com/Violet2726/autodl-watch/releases/tag/v1.4.0)，另三组使用同一份 v' +
      version +
      '。邮件服务只在回环地址运行。[方法和局限](test-report.md)说明测量范围。',
    '',
    '各格按 **P50 / P95 / P99 / 最小值–最大值** 排列，时间为毫秒，其他单位见行名。P50 取中间值或两者均值，P95 和 P99 按向上取整的经验秩。n 是每组观测数，4 个独立配置内的多笔交易相关。少于 100 个点时 P99 等于最大值。',
    ''
  ]
  function table(title, task, items, fields) {
    const groups = scenarios.map((key) =>
      data.runs.filter((r) => r.mail === key && r.task === task).flatMap(items)
    )
    const n = groups[0].length
    assert.ok(groups.every((a) => a.length === n))
    out.push(
      '## ' + title + '（每组 n = ' + n + '）',
      '',
      '| 指标 | ' + names.join(' | ') + ' |',
      '|---|---:|---:|---:|---:|'
    )
    for (const [label, f] of fields) {
      const col = groups.map((g) => format(g.map((x) => (typeof f === 'string' ? x[f] : f(x)))))
      out.push('| ' + label + ' | ' + col.join(' | ') + ' |')
    }
    out.push('')
  }
  table('250 行同价，库存出现至模拟订单', 'paid', (r) => r.cases, [
    ['首次读表', 'firstRead'],
    ['库存至后台信号', 'wake'],
    ['至候选', 'candidate'],
    ['至选中', 'select'],
    ['至核价回信', 'quote'],
    ['选中至核价回信', (c) => c.quote - c.select],
    ['核价回信至保护锁回读', (c) => c.lock - c.quote],
    ['至锁回读', 'lock'],
    ['至指令派发', 'send'],
    ['至模拟创建', 'create'],
    ['至模拟继续', 'confirm'],
    ['至待核对状态通知', 'verify'],
    ['消息次数', 'messages'],
    ['消息字节', 'messageBytes'],
    ['业务写入次数', 'writes'],
    ['业务写入字节', 'writeBytes'],
    ['内容脚本查询次数', 'queries'],
    ['价格读取次数', 'prices'],
    ['隐藏列表变动', 'hidden']
  ])
  // 启用组的首笔交易没有前一封邮件在途。后四笔才可能与慢请求重叠。
  table('模拟创建，按同一配置中的先后区分', 'paid', (r) => [r.cases], [
    ['首笔', (c) => c[0].create],
    ['后四笔的中位数', (c) => distribution(c.slice(1).map((x) => x.create))[0]]
  ])
  table('首次打开面板', 'paid', (r) => [r.open], [
    ['配置冷启动', 'cold'],
    ['文档创建至首次渲染返回', 'panel']
  ])
  table('无卡等待和最后一次命中', 'watch', (r) => [r.watch], [
    ['检查次数', 'checks'],
    ['监控状态写入', 'writes'],
    ['监控状态新值字节', 'bytes'],
    ['隐藏列表变动', 'hiddenRows'],
    ['末轮页面到货至选中', 'selectMs']
  ])
  table('读表间隔，含交替慢资源', 'watch', (r) => r.watch.intervals, [['读表到下一次读表', (x) => x]])
  for (const [task, title] of [
    ['paid', '五次模拟订单'],
    ['watch', '四份选机文档']
  ]) {
    table(title + '的进程与后台计数', task, (r) => [r], [
      ['业务状态读取', (r) => r.stats.reads],
      ['业务状态写入', (r) => r.stats.writes],
      ['后台至网页消息', (r) => r.stats.tabMessages],
      ['创建闹钟', (r) => r.stats.alarms],
      ['后台计时器，含邮件', (r) => r.stats.timers],
      ['首次结果落盘前读邮箱', (r) => r.stats.mailReads.filter((t) => t < r.stats.results[0]).length],
      ['邮箱读取，含凭据', (r) => r.stats.mailReads.length],
      ['邮箱状态写入', (r) => r.stats.mailWrites.length],
      ['实际邮件 POST', (r) => r.receipts.length],
      ['取消的请求', (r) => r.cancelled.length],
      ['浏览器进程组累计 CPU 秒', (r) => r.memory.at(-1)[1]],
      ['浏览器进程组峰值私有 MiB', (r) => Math.max(...r.memory.map((p) => p[2]))],
      ['整批系统 CPU 中位数 %', (r) => distribution(r.memory.map((x) => x[7]))[0]],
      ['测试端收尾等待', (r) => r.stats.finish - r.stats.end]
    ])
  }
  function idle(r) {
    const times = r.watch.times
    const rows = r.memory.filter((p) => p[10] >= times[0] && p[10] <= times[r.watch.round - 1])
    assert.ok(rows.length > 2)
    const a = rows[0],
      b = rows.at(-1)
    return {
      cpu: b[1] - a[1],
      ms: ((b[1] - a[1]) * 1000) / (r.watch.round - 1),
      load: ((b[1] - a[1]) * 100) / (b[0] - a[0]),
      private: distribution(rows.map((row) => row[2]))[0],
      peak: Math.max(...rows.map((p) => p[2]))
    }
  }
  table('无卡区间，排除末轮到货和发信', 'watch', (r) => [idle(r)], [
    ['CPU 秒', 'cpu'],
    ['CPU 毫秒/间隔', 'ms'],
    ['折合单核 %', 'load'],
    ['私有内存中位数 MiB', 'private'],
    ['峰值私有 MiB', 'peak']
  ])
  const enabled = (mode) => data.runs.filter((r) => r.mail === mode)
  const dispatch = (mode) =>
    enabled(mode).flatMap((r) => r.stats.requests.map(([, t], i) => t - r.stats.results[i]))
  const aborts = enabled('timeout').flatMap((r) => r.cancelled.map((t, i) => t - r.receipts[i]))
  out.push(
    '## 邮箱请求时序',
    '',
    '每种启用条件含 20 次待核对、4 次监控命中。发起时间和落盘时间使用同一后台单调时钟。取消时间由本机服务从收到请求计至连接关闭。',
    '',
    '| 测量 | n | P50 / P95 / P99 / 最小值–最大值（毫秒） |',
    '|---|---:|---:|',
    ...[
      ['结果落盘至发起，正常受理', dispatch('ok')],
      ['结果落盘至发起，超时', dispatch('timeout')],
      ['服务观察到取消', aborts]
    ].map(([name, values]) => '| ' + name + ' | ' + values.length + ' | ' + format(values) + ' |'),
    '',
    '## 逐批核对',
    '',
    '监控区间只使用两次边界读表之间的进程样本。整批资源含浏览器启动及测试端等候最后一封邮件结束的时间。下表中邮件开始是业务结果持久化至工作进程发起请求的中位间隔。取消间隔从服务收到请求算起，包含网络及浏览器调度。',
    '',
    '| 顺序 | 条件 | 工作量 | 模拟创建中位数或命中选中 | 邮件开始 | 取消间隔 | 收尾等待 | CPU 秒 | 私有峰值 MiB |',
    '|---:|---|---|---:|---:|---:|---:|---:|---:|'
  )
  for (const [i, r] of data.runs.entries()) {
    const med = (xs) => (xs.length ? distribution(xs)[0] : '—')
    out.push(
      '| ' +
        [
          i + 1,
          names[scenarios.indexOf(r.mail)],
          r.task === 'paid' ? '订单' : '监控',
          r.cases ? med(r.cases.map((c) => c.create)) : r.watch.selectMs,
          med(r.stats.requests.map(([, v], j) => v - r.stats.results[j])),
          med(r.cancelled.map((v, j) => v - r.receipts[j])),
          r.stats.finish - r.stats.end,
          r.memory.at(-1)[1],
          Math.max(...r.memory.map((p) => p[2]))
        ].join(' | ') +
        ' |'
    )
  }
  return out.join('\n') + '\n'
}

if (mode === '--collect' || mode === '--mail') {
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

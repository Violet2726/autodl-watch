import {
  check,
  defaults,
  MIN_REFRESH_SECONDS,
  type Host,
  type Plan,
  type Preset,
  type RunSettings
} from './domain'

export function runSettings(input: unknown): RunSettings {
  check(
    input && typeof input === 'object' && 'interval' in input && 'minutes' in input && 'failures' in input,
    '运行设置不完整',
    '配置'
  )
  const { interval, minutes, failures } = input
  check(
    typeof interval === 'number' &&
      Number.isInteger(interval * 10) &&
      interval >= MIN_REFRESH_SECONDS &&
      interval <= 86400,
    '刷新间隔须为 0.1 至 86400 秒，最多一位小数',
    '配置'
  )
  check(
    typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 1 && minutes <= 10080,
    '最长时长须为 1 至 10080 分钟的整数',
    '配置'
  )
  check(
    typeof failures === 'number' && Number.isInteger(failures) && failures >= 1 && failures <= 100,
    '连续异常次数须为 1 至 100 的整数',
    '配置'
  )
  return { interval, minutes, failures }
}

// 金额按分存储，解析时拒绝指数形式、隐式舍入和异常单位。
export function money(raw: string): number | null {
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(raw.trim())
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null
}
export function checkLimit(cents: unknown): asserts cents is number {
  check(
    typeof cents === 'number' && Number.isSafeInteger(cents) && cents > 0 && cents <= 99999999,
    '请填写整机每小时报价上限，范围 0.01 至 999999.99 元',
    '费用'
  )
}
export const validModel = (x: unknown): x is string =>
  typeof x === 'string' && x.trim() === x && x.length > 0 && x.length <= 64 && !/[\p{C}<>,，、]/u.test(x)
export function validate(input: unknown): Plan {
  check(input && typeof input === 'object' && !Array.isArray(input), '配置格式不正确', '配置')
  const p = input as Plan
  const valid = (v: unknown, msg = '配置格式不正确') => check(v, msg, '配置')
  valid(
    Object.keys(p).length === Object.keys(defaults).length &&
      Object.keys(defaults).every((k) => Object.hasOwn(p, k))
  )
  runSettings(p)
  for (const [key, max, min] of [
    ['count', 64, 1],
    ['minExpand', 1000000, 0]
  ] as const) {
    valid(Number.isSafeInteger(p[key]) && p[key] >= min && p[key] <= max, '请检查 GPU 数量及可扩容空间')
  }
  valid(p.billing === '按量计费' && typeof p.copy === 'boolean' && typeof p.extraPage === 'boolean')
  valid(
    typeof p.region === 'string' && p.region.trim() === p.region && /^[\p{L}\d][\p{L}\d -]{0,31}$/u.test(p.region),
    '请读取源实例所在地区'
  )
  for (const v of [p.cuda, p.driver])
    valid(typeof v === 'string' && (!v || /^\d{1,4}(\.\d{1,4}){0,3}$/.test(v)), '版本号格式有误')
  valid(Array.isArray(p.models) && p.models.length >= 1 && p.models.length <= 8, '请填写 1 至 8 种 GPU 型号')
  valid(p.models.every(validModel), '请按网页型号填写，多个型号用逗号分隔')
  valid(new Set(p.models).size === p.models.length, '请去掉重复型号')
  return p
}
export function presets(input: unknown): Preset[] {
  check(Array.isArray(input) && input.length <= 50, '最多保存 50 个方案', '配置')
  const seen = new Set<string>()
  return input.map((x) => {
    check(
      x &&
        typeof x.name === 'string' &&
        x.name.trim() === x.name &&
        /^[^\p{C}<>]{1,40}$/u.test(x.name) &&
        !seen.has(x.name),
      '方案名无效或重复',
      '配置'
    )
    seen.add(x.name)
    return { name: x.name, plan: validate(x.plan) }
  })
}
export function versionOK(v: string, min: string) {
  if (!/^[1-9]\d{0,3}(\.\d{1,4}){0,3}$/.test(v)) return false
  if (!min) return true
  const a = v.split('.').map(Number),
    b = min.split('.').map(Number)
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0)
  return true
}
export const FRESH = 25000
export function reasons(h: Host, p: Plan, now: number, hourLimit?: number): string[] {
  const r: string[] = []
  if (!Number.isSafeInteger(h.at) || h.at <= 0 || now < h.at || now - h.at > FRESH) r.push('快照已过期')
  if (!p.models.includes(h.gpu)) r.push('型号不符')
  if (!h.region || h.region !== p.region) r.push('地区不符')
  if (h.billing !== p.billing) r.push('计费不符')
  if (
    !Number.isSafeInteger(h.free) ||
    !Number.isSafeInteger(h.total) ||
    h.free < 0 ||
    h.free > h.total ||
    h.total < 1 ||
    h.total > 64
  )
    r.push('库存无效')
  else if (h.free < p.count) r.push('空闲不足')
  if (!h.enabled) r.push('页面不可选')
  if (!h.cents || h.cents > 99999999 || !Number.isSafeInteger(h.cents) || h.cents < 0) r.push('单价或单位未知')
  else if (hourLimit !== undefined && h.cents * p.count > hourLimit) r.push('超过整机报价上限')
  if (h.vram === null || !Number.isFinite(h.vram) || h.vram <= 0) r.push('显存未知')
  if (!h.cpuModel.trim() || /^[-—]+$|^未知$/.test(h.cpuModel)) r.push('CPU 型号未知')
  for (const [v, name, min] of [
    [h.cpu, 'CPU', 1],
    [h.memory, '内存', 1],
    [h.disk, '数据盘', 1],
    [h.expand, '可扩容', 0]
  ] as const)
    if (v === null || !Number.isSafeInteger(v) || v < min || !Number.isSafeInteger(v * p.count))
      r.push(name + '未知')
  if (h.expand !== null && h.expand < p.minExpand) r.push('可扩容不足')
  if (/^99(?:\.|$)/.test(h.cuda)) r.push('CUDA 99 无法核实')
  else if (!versionOK(h.cuda, p.cuda))
    r.push(h.cuda && p.cuda ? 'CUDA ' + h.cuda + ' 不满足 ≥ ' + p.cuda : 'CUDA 版本未知')
  if (!versionOK(h.driver, p.driver)) r.push(h.driver && p.driver ? '驱动不符' : '驱动版本未知')
  if (!/^[A-Za-z0-9-]+机$/.test(h.id)) r.push('主机编号未知')
  return r
}
export function sameOffer(a: Host, b: Host) {
  return (
    a.id === b.id &&
    a.gpu === b.gpu &&
    a.cents === b.cents &&
    a.region === b.region &&
    a.billing === b.billing &&
    a.vram === b.vram &&
    a.cpu === b.cpu &&
    a.cpuModel === b.cpuModel &&
    a.memory === b.memory &&
    a.disk === b.disk &&
    a.expand === b.expand &&
    a.driver === b.driver &&
    a.cuda === b.cuda &&
    a.total === b.total
  )
}
export function verifyQuote(
  h: Host,
  p: Plan,
  now: number,
  q: {
    hour: number | null
    day: number | null
    gpu: string
    cpu: string
    memory: string
    disk: string
    extra: string
  },
  hourLimit?: number
) {
  if (hourLimit !== undefined) {
    checkLimit(hourLimit)
    check(q.hour !== null && q.hour <= hourLimit, '整机报价未知或超过本次授权上限，未继续', '费用')
  }
  check(!reasons(h, p, now, hourLimit).length && h.selected, '主机已变化，请重新核对', '库存')
  check(h.cents !== null && q.hour === h.cents * p.count && q.day === 0, '整机报价不符、缺失或有额外日费', '费用')
  check(
    h.cpu !== null &&
      h.memory !== null &&
      q.gpu === h.gpu + ' * ' + p.count + '卡' &&
      q.cpu === h.cpu * p.count + '核心' &&
      q.memory === h.memory * p.count + 'GB',
    '实例规格与主机行不符',
    '库存'
  )
  check(
    (q.extra === '' || q.extra === '0') &&
      (q.disk === '免费' + h.disk + 'GB' || q.disk === '免费' + h.disk + 'GB SSD'),
    '未确认免费数据盘，禁止付费扩容',
    '费用'
  )
}

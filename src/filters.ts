import {
  check,
  defaults,
  MIN_REFRESH_SECONDS,
  type Host,
  type Mode,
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
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim())
  if (!m) return null
  const cents = Number(m[1] + (m[2] ?? '').padEnd(2, '0'))
  return Number.isSafeInteger(cents) ? cents : null
}
export function hourly(h: Pick<Host, 'cents' | 'discount'>, count: number) {
  if (h.cents === null || !Number.isSafeInteger(h.cents) || h.cents <= 0) return null
  // 会员价可能由整机原价一次打折。百分之一分只用于精确运算，最终金额按分比较。
  if (h.discount) {
    const [original, percent] = h.discount
    const unit = original * percent
    if (!Number.isSafeInteger(original) || original <= h.cents ||
        !Number.isInteger(percent) || percent < 1 || percent >= 100 ||
        !Number.isSafeInteger(unit * count + 50) || Math.floor((unit + 50) / 100) !== h.cents)
      return null
    return Math.floor((unit * count + 50) / 100)
  }
  const total = h.cents * count
  return Number.isSafeInteger(total) && total > 0 ? total : null
}
export const validModel = (x: unknown): x is string =>
  typeof x === 'string' && x.trim() === x && x.length > 0 && x.length <= 64 && !/[\p{C}<>,，、]/u.test(x)
export const MAX_MODELS = 8
// 限制目标数和需取消的旧选项，替换一个型号可能要两次点击。
export function modelChanges(current: string[], target: string[]) {
  const remove = current.filter((x) => !target.includes(x))
  check(remove.length <= MAX_MODELS, '请先在网页缩小型号范围，最多自动取消 8 个旧型号', '配置')
  return [...target.filter((x) => !current.includes(x)), ...remove]
}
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
    typeof p.region === 'string' &&
      p.region.trim() === p.region &&
      /^[\p{L}\d][\p{L}\d -]{0,31}$/u.test(p.region),
    '请读取源实例所在地区'
  )
  for (const v of [p.cuda, p.driver])
    valid(typeof v === 'string' && (!v || /^\d{1,4}(\.\d{1,4}){0,3}$/.test(v)), '版本号格式有误')
  valid(
    Array.isArray(p.models) && p.models.length >= 1 && p.models.length <= MAX_MODELS,
    '请填写 1 至 8 种 GPU 型号'
  )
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
export function reasons(h: Host, p: Plan, now: number, sourceDiskGB?: number, mode?: Mode): string[] {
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
  if (!/^[A-Za-z0-9-]+机$/.test(h.id)) r.push('主机编号未知')
  if (p.minExpand && (h.expand === null || h.expand < p.minExpand)) r.push('可扩容不足或未知')
  if (p.cuda && (/^99(?:\.|$)/.test(h.cuda) || !versionOK(h.cuda, p.cuda))) r.push('CUDA 不符或未知')
  if (p.driver && !versionOK(h.driver, p.driver)) r.push('驱动不符或未知')
  if (mode === 'watch') return r
  if (p.copy && sourceDiskGB !== undefined && h.disk !== null && h.disk < sourceDiskGB)
    r.push('免费盘小于源数据盘 ' + sourceDiskGB + ' GB')
  // 只有这三项要与整机配置摘要逐项相符。兼容性弹窗有自己的显存和版本检查。
  for (const [v, name] of [[h.cpu, 'CPU'], [h.memory, '内存'], [h.disk, '数据盘']] as const)
    if (v === null || v < 1 || !Number.isSafeInteger(v) || !Number.isSafeInteger(v * p.count))
      r.push(name + '未知')
  return r
}
// 热路径先排除空闲不足和禁用行。详细诊断只在需要显示或可能命中时计算。
export function matches(h: Host, p: Plan, now: number, diskGB?: number, mode?: Mode) {
  return h.enabled && h.free >= p.count && !reasons(h, p, now, diskGB, mode).length
}
export function quotable(h: Host, p: Plan, now: number, diskGB?: number) {
  return matches(h, p, now, diskGB) && hourly(h, p.count) !== null
}
export function sameMachine(a: Host, b: Host) {
  return (
    a.id === b.id &&
    a.gpu === b.gpu &&
    a.region === b.region &&
    a.billing === b.billing &&
    a.cpu === b.cpu &&
    a.memory === b.memory &&
    a.disk === b.disk &&
    a.total === b.total
  )
}
// 已锁定的记录和弹窗仍须与当时看到的完整报价相同。
export const sameOffer = (a: Host, b: Host) =>
  sameMachine(a, b) && a.cents === b.cents &&
  a.discount?.[0] === b.discount?.[0] && a.discount?.[1] === b.discount?.[1] && a.vram === b.vram && a.cpuModel === b.cpuModel &&
  a.expand === b.expand && a.driver === b.driver && a.cuda === b.cuda
// 仅用于展示去重，不参与时效、库存或交易核实。
export const sameRow = (a: Host, b: Host) =>
  a.free === b.free && a.enabled === b.enabled && a.selected === b.selected && sameOffer(a, b)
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
  }
) {
  check(matches(h, p, now) && h.selected, '主机库存、规格或时间已变化，请重新核对', '配置')
  check(q.day === 0, '日费非零或无法核实，请核对磁盘及其他费用', '费用')
  const total = hourly(h, p.count)
  check(q.hour !== null && total !== null, '当前价格或计费单位不明确，请核对网页', '费用')
  check(q.hour === total, '单卡现价和整机报价尚未同步，请重新核价', '费用')
  check(
    h.cpu !== null &&
      h.memory !== null &&
      q.gpu === h.gpu + ' * ' + p.count + '卡' &&
      q.cpu === h.cpu * p.count + '核心' &&
      q.memory === h.memory * p.count + 'GB',
    '实例规格与主机行不符',
    '配置'
  )
  check(
    q.disk === '免费' + h.disk + 'GB' || q.disk === '免费' + h.disk + 'GB SSD',
    '未确认免费数据盘，禁止付费扩容',
    '费用'
  )
}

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
export function reasons(h: Host, p: Plan, now: number): string[] {
  const r: string[] = []
  if (!Number.isSafeInteger(h.at) || h.at <= 0 || now < h.at || now - h.at > FRESH) r.push('快照已过期')
  if (!p.models.includes(h.gpu)) r.push('型号不符')
  if (!h.region || h.region !== p.region) r.push('地区不符')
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
  return r
}
export function matches(h: Host, p: Plan, now: number) {
  return h.enabled && h.free >= p.count && !reasons(h, p, now).length
}
export const sameMachine = (a: Host, b: Host) =>
  a.id === b.id && a.gpu === b.gpu && a.region === b.region
// 页面按当前余量和用户条件判断。只有持久记录、凭据和展示去重需要比较完整快照。
export const sameRow = (a: Host, b: Host) =>
  sameMachine(a, b) && a.free === b.free && a.total === b.total &&
  a.enabled === b.enabled && a.selected === b.selected &&
  a.expand === b.expand && a.driver === b.driver && a.cuda === b.cuda

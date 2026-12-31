import {
  check,
  defaults,
  continuous,
  locked,
  CREATE_PROMPT,
  instancePattern,
  issues,
  phases,
  type Plan,
  type State,
  type Job,
  type Command,
  type Host,
  type Page,
  type Reply,
  type Source,
  type Catalog
} from './domain'
import { hourly, matches, presets, reasons, runSettings, sameOffer, validModel, validate } from './filters'
import type { Start } from './workflow'

export function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
const text = (v: unknown, max = 128): v is string => typeof v === 'string' && v.length <= max
const nonempty = (v: unknown, max = 128): v is string => text(v, max) && !!v.trim()
const id = (v: unknown) => text(v) && instancePattern.test(v)
const int = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
const machine = (v: unknown) => text(v) && /^[A-Za-z0-9-]+机$/.test(v)
const names = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= 150 && new Set(v).size === v.length && v.every(validModel)
const account = (v: unknown) => nonempty(v, 64) && /^[\da-f]{64}$/.test(v)
function source(v: unknown): v is Source {
  return (
    object(v) &&
    id(v.id) &&
    text(v.name, 256) &&
    nonempty(v.status) &&
    machine(v.machine) &&
    (v.diskGB === undefined || int(v.diskGB, 1)) &&
    validModel(v.gpu) &&
    int(v.count, 1, 64) &&
    nonempty(v.region, 32)
  )
}
function host(v: unknown): v is Host {
  return (
    object(v) &&
    machine(v.id) &&
    validModel(v.gpu) &&
    nonempty(v.region, 32) &&
    nonempty(v.billing) &&
    typeof v.enabled === 'boolean' &&
    typeof v.selected === 'boolean' &&
    int(v.at, 1) &&
    int(v.free) &&
    int(v.total, 1, 64) &&
    v.free <= v.total &&
    text(v.driver) &&
    text(v.cuda) &&
    text(v.cpuModel) &&
    (v.vram === null || (typeof v.vram === 'number' && Number.isFinite(v.vram) && v.vram > 0)) &&
    [v.cpu, v.memory, v.disk, v.expand, v.cents].every((n) => n === null || int(n)) &&
    (v.discount === undefined || (v.selected && Array.isArray(v.discount) && v.discount.length === 2 &&
      int(v.cents, 1) && int(v.discount[0], 1) && int(v.discount[1], 1, 99) &&
      hourly({ cents: v.cents, discount: [v.discount[0], v.discount[1]] }, 1) !== null))
  )
}
function rows<T extends { id: string }>(v: unknown, isRow: (r: unknown) => r is T): v is T[] {
  return (
    Array.isArray(v) && v.length <= 2000 && v.every(isRow) && new Set(v.map((x) => x.id)).size === v.length
  )
}
// 网页回复保留每行的完整证据。单行及订单锁使用具名字段。
function tuple(h: Host) {
  return [
    h.id,
    h.gpu,
    h.vram,
    h.free,
    h.total,
    h.enabled,
    h.selected,
    h.region,
    h.billing,
    h.cpu,
    h.memory,
    h.cpuModel,
    h.disk,
    h.expand,
    h.driver,
    h.cuda,
    h.cents,
    h.at
  ]
}
export function batch<T extends { hosts: Host[] }>(value: T) {
  return value.hosts.length < 2 ? value : { ...value, hosts: value.hosts.map(tuple) }
}

// 保存前已通过 savedState 验证整表与任务的地区、计费方式相同。
// 只给多行诊断使用单个 JSON 值，避免浏览器存储逐个转换成千上万个字段。
const regionIndex = 7
export function jobSnapshot(j: Job) {
  if (j.hosts.length < 2 || j.attempted !== undefined) return j
  const rows = j.hosts.map(tuple)
  for (const row of rows) row.splice(regionIndex, 2)
  return { ...j, hosts: JSON.stringify([j.plan.region, j.plan.billing, rows]) }
}
function hostList(value: unknown, shared?: Pick<Host, 'region' | 'billing'>): value is Host[] {
  if (!Array.isArray(value) || value.length > 2000) return false
  if (shared || Array.isArray(value[0])) {
    for (let i = 0; i < value.length; i++) {
      const row: unknown = value[i]
      if (!Array.isArray(row) || row.length !== (shared ? 16 : 18)) return false
      let field = 0
      value[i] = {
        id: row[field++],
        gpu: row[field++],
        vram: row[field++],
        free: row[field++],
        total: row[field++],
        enabled: row[field++],
        selected: row[field++],
        region: shared ? shared.region : row[field++],
        billing: shared ? shared.billing : row[field++],
        cpu: row[field++],
        memory: row[field++],
        cpuModel: row[field++],
        disk: row[field++],
        expand: row[field++],
        driver: row[field++],
        cuda: row[field++],
        cents: row[field++],
        at: row[field]
      } satisfies Host
    }
  }
  return rows(value, host)
}
export function catalog(v: unknown): v is Catalog {
  return (
    object(v) &&
    account(v.account) &&
    nonempty(v.region, 32) &&
    names(v.choices) &&
    v.choices.length > 0 &&
    int(v.at, 1)
  )
}
export function page(v: unknown): v is Page {
  if (
    !object(v) ||
    !account(v.account) ||
    (v.documentKey !== undefined && !nonempty(v.documentKey, 64)) ||
    (v.documentAt !== undefined && !int(v.documentAt, 1))
  )
    return false
  if (v.kind === 'list') return typeof v.complete === 'boolean' && rows(v.sources, source)
  return (
    v.kind === 'clone' &&
    catalog(v) &&
    (v.loading === undefined || (v.loading === true && Array.isArray(v.hosts) && !v.hosts.length)) &&
    (v.preparedAt === undefined || int(v.preparedAt, 1)) &&
    (v.inventoryAt === undefined || (int(v.inventoryAt, 1) && int(v.at, v.inventoryAt))) &&
    (v.refreshed === undefined || (v.refreshed === true && !v.loading && v.inventoryAt !== undefined)) &&
    id(v.sourceId) &&
    text(v.name, 256) &&
    typeof v.copy === 'boolean' &&
    nonempty(v.billing) &&
    int(v.count, 1, 64) &&
    (v.counts === undefined ||
      (Array.isArray(v.counts) &&
        new Set(v.counts).size === v.counts.length &&
        v.counts.every((n) => int(n, 1, 64)))) &&
    names(v.models) &&
    v.models.every((x) => v.choices.includes(x)) &&
    hostList(v.hosts) &&
    (v.scanned === undefined || int(v.scanned, v.hosts.length, 2000)) &&
    v.hosts.every((h) => h.billing === v.billing && h.region === v.region && h.at <= v.at) &&
    v.hosts.filter((h) => h.selected).length <= 1
  )
}
// 任务记录以这些字段为准。授权凭据原样留作订单证据，不从它反推任务参数。
function jobFields(v: unknown): v is Job {
  if (!object(v) || !int(v.started, 1) || !int(v.until, v.started + 1) || !Array.isArray(v.baseline))
    return false
  let shared: Pick<Host, 'region' | 'billing'> | undefined
  if (typeof v.hosts === 'string') {
    const group: unknown = JSON.parse(v.hosts)
    if (v.attempted !== undefined || !Array.isArray(group) || group.length !== 3) return false
    const [region, billing, rows] = group
    if (!Array.isArray(rows) || rows.length < 2 || rows.length > 2000) return false
    shared = { region, billing }
    v.hosts = rows
  }
  const a = v.authorization,
    result = v.result
  const fields = {
    id: nonempty(v.id),
    phase: text(v.phase) && Object.hasOwn(phases, v.phase),
    mode: v.mode === 'simulate' || v.mode === 'watch' || v.mode === 'once',
    source: v.source === undefined ? v.mode === 'watch' && v.listTab === -1 && v.baselineComplete === false
      : source(v.source) && v.source.id === v.sourceId,
    sourceId: id(v.sourceId),
    account: account(v.account),
    plan: !!validate(v.plan),
    tab: int(v.tab, -1),
    listTab: int(v.listTab, -1),
    started: int(v.started, 1),
    until: int(v.until, v.started + 1),
    ended: v.ended === undefined || int(v.ended, 1),
    next: int(v.next),
    last: int(v.last),
    checks: int(v.checks),
    errors: int(v.errors, 0, 100),
    lastError: text(v.lastError, 256),
    reason: nonempty(v.reason, 512),
    waitForStock: typeof v.waitForStock === 'boolean',
    baseline:
      v.baseline.length <= 2000 &&
      (v.baseline.length ? !!v.source && v.baseline.includes(v.sourceId) : !v.baselineComplete && v.mode !== 'once') &&
      v.baseline.every(id) &&
      new Set(v.baseline).size === v.baseline.length,
    baselineComplete: typeof v.baselineComplete === 'boolean',
    hosts: hostList(v.hosts, shared),
    picked: v.picked === undefined || host(v.picked),
    attempted: v.attempted === undefined || int(v.attempted, v.started, v.until - 1),
    result:
      result === undefined ||
      (object(result) &&
        nonempty(result.status) &&
        (result.id === undefined || (id(result.id) && !v.baseline.includes(result.id)))),
    authorization:
      a === undefined ||
      (object(a) &&
        nonempty(a.scope, 2048) &&
        a.task === v.id &&
        int(a.issued, 1, v.started) &&
        a.platformAllowed === true &&
        a.acceptPlatformRate === true)
  } satisfies Record<keyof Job, boolean>
  if (!Object.values(fields).every(Boolean)) return false
  for (const key of Object.keys(v)) if (!Object.hasOwn(fields, key)) delete v[key]
  return true
}
function storedJob(j: unknown): j is Job {
  if (!jobFields(j)) return false
  const { phase, source, plan, picked, attempted, mode, authorization } = j
  const paid = mode === 'once'
  const recorded = phase === 'RECORDED'
  const transaction =
    phase === 'CONFIRMING' || phase === 'VERIFYING' || phase === 'REJECTED' || (paid && recorded)
  if (
    (source && (source.region !== plan.region || source.status !== '已关机')) ||
    (j.tab >= 0 && j.tab === j.listTab) ||
    (j.checks === 0) !== (j.last === 0) ||
    (j.last && j.last < j.started) ||
    (!j.last && j.hosts.length) ||
    (j.next && (!continuous(j) || !['MONITORING', 'BACKOFF', 'PAUSED', 'LOGIN_REQUIRED'].includes(phase))) ||
    (phase === 'BACKOFF' && (!j.next || !j.errors)) ||
    (j.ended === undefined) !== locked(j) ||
    transaction !== (attempted !== undefined) ||
    (transaction && (!paid || !picked)) ||
    recorded !== !!j.result ||
    (recorded && (!picked || mode === 'simulate' || (!paid && !j.result?.id))) ||
    (!paid && authorization) || (mode === 'watch' && j.waitForStock) ||
    (paid &&
      (!j.baselineComplete ||
        !authorization ||
        j.until !== authorization.issued + plan.minutes * 60000 ||
        j.started - authorization.issued > 30000)) ||
    j.hosts.filter((x) => x.selected).length > 1 ||
    !j.hosts.every(
      (h) => h.billing === plan.billing && h.region === plan.region && plan.models.includes(h.gpu)
    )
  )
    return false
  // 存档是核对证据。可执行授权仅由工作流在启动、恢复与提交时核实。
  if (mode === 'watch' && phase === 'READY' && !picked)
    return j.hosts.length === 1 && matches(j.hosts[0], plan, j.last, undefined, mode)
  if (picked) {
    const row = j.hosts.find((h) => h.selected)
    if (
      (!transaction && !recorded && !(phase === 'READY' && !paid)) ||
      !source ||
      !picked.selected ||
      !row ||
      !sameOffer(row, picked) ||
      row.free !== picked.free ||
      row.enabled !== picked.enabled ||
      !j.checks
    )
      return false
    if (
      hourly(picked, plan.count) === null ||
      reasons(picked, plan, attempted ?? picked.at, source.diskGB).length
    )
      return false
  }
  return !attempted || attempted >= j.last
}
function validState(s: unknown) {
  if (
    !object(s) ||
    !int(s.revision) ||
    !Array.isArray(s.logs) ||
    s.logs.length > 300 ||
    !s.logs.every(
      (e) =>
        object(e) &&
        int(e.time, 1) &&
        nonempty(e.message, 220) &&
        issues.some((k) => k === e.kind) &&
        ['信息', '警告', '错误'].some((l) => l === e.level)
    ) ||
    (s.catalogs !== undefined &&
      (!Array.isArray(s.catalogs) ||
        s.catalogs.length > 12 ||
        !s.catalogs.every(catalog) ||
        new Set(s.catalogs.map((c) => c.region)).size !== s.catalogs.length ||
        new Set(s.catalogs.map((c) => c.account)).size > 1))
  )
    return false
  presets(s.presets)
  if (s.settings !== undefined) {
    if (!object(s.settings) || Object.keys(s.settings).length !== 3) return false
    runSettings(s.settings)
  }
  return (
    (s.job === undefined || storedJob(s.job)) &&
    (s.pendingOrder === undefined ||
      (storedJob(s.pendingOrder) &&
        s.pendingOrder.phase === 'VERIFYING' &&
        s.job &&
        s.job.mode !== 'once' &&
        s.pendingOrder.id !== s.job.id)) &&
    (s.bind === undefined ||
      (object(s.bind) &&
        int(s.bind.at, 1) &&
        int(s.bind.tab) &&
        page(s.bind.page) &&
        (s.bind.reviewFor === undefined || nonempty(s.bind.reviewFor))))
  )
}
// 只接受完整的任务与订单组合。读取失败不会用空状态覆盖现有记录。
export function savedState(s: unknown): asserts s is State {
  try {
    if (validState(s)) return
  } catch {
    // 配置与授权校验失败时，同样保留原始记录。
  }
  check(false, '本地任务记录不完整，请先核对官网订单，禁止清除记录', '任务')
}
export function reply(v: unknown): v is Reply {
  return (
    object(v) &&
    (v.ok === true
      ? page(v.page) && nonempty(v.page.documentKey, 64) && int(v.page.documentAt, 1)
      : v.ok === false && issues.some((x) => x === v.kind) && nonempty(v.message, 256) &&
        (v.notClicked === undefined || (v.kind === '库存' && Array.isArray(v.notClicked) &&
          v.notClicked.length === 2 && nonempty(v.notClicked[0]) && nonempty(v.notClicked[1], 64))))
  )
}
export function command(v: unknown): asserts v is Command {
  const error = '网页指令不完整，已拒绝'
  check(object(v), error)
  if (v.op === 'scan') {
    check(
      (v.diskFor === undefined || id(v.diskFor)) &&
        (v.contextOnly === undefined || (v.contextOnly === true && v.diskFor === undefined)),
      error
    )
    return
  }
  if (v.op === 'scanReady') {
    check(v.summary === undefined || v.summary === true, error)
    return
  }
  check(account(v.account) && id(v.sourceId) && int(v.until, 1) && v.plan, error)
  validate(v.plan)
  if (v.op === 'configure' || v.op === 'inspect' || v.op === 'reloadCheck') {
    check(v.diskGB === undefined || int(v.diskGB, 1), error)
    check(v.mode === undefined || v.mode === 'watch' || v.mode === 'once' || v.mode === 'simulate', error)
    check(v.refresh === undefined || (v.op === 'reloadCheck' && (v.refresh === 'due' || v.refresh === 'expired')), error)
    check(v.documentKey === undefined || (v.op === 'reloadCheck' && nonempty(v.documentKey, 64)), error)
    return
  }
  if (v.op === 'enter') return
  check(
    nonempty(v.documentKey, 64) &&
      host(v.expected) &&
      ((v.op === 'select' && (v.taskId === undefined || nonempty(v.taskId))) ||
        (v.op === 'recheck' && v.taskId === undefined && v.expected.selected) ||
        (v.op === 'confirmOnce' &&
          nonempty(v.taskId) &&
          v.expected.selected &&
          v.prompt === CREATE_PROMPT)),
    error
  )
}
export function startRequest(v: unknown): asserts v is Start & { tab: number; documentKey: string } {
  check(
    object(v) &&
      int(v.tab) &&
      nonempty(v.documentKey, 64) &&
      id(v.sourceId) &&
      typeof v.permission === 'boolean' &&
      (v.mode === 'once' || v.mode === 'watch' || v.mode === 'simulate'),
    '启动参数不完整',
    '配置'
  )
  validate(v.plan)
  const a = v.authorization
  if (v.mode === 'once') {
    check(
      object(a) &&
        a.platformAllowed === true &&
        a.acceptPlatformRate === true &&
        int(a.issued, 1) &&
        nonempty(a.scope, 2048),
      '请确认本次付费授权',
      '权限'
    )
  } else check(a === undefined, '非付费任务不能携带创建授权', '权限')
}

export interface LastDraft {
  account: string
  sourceId: string
  plan: Plan
  spec?: string
}
// 草稿只能提供已校验的输入，不能携带授权、快照或订单。
export function readDraft(value: unknown): LastDraft | undefined {
  if (
    !object(value) ||
    !account(value.account) ||
    !id(value.sourceId) ||
    !Object.keys(value).every((k) => ['account', 'sourceId', 'plan', 'spec'].includes(k)) ||
    (value.spec !== undefined && !nonempty(value.spec, 256))
  )
    return
  try {
    return {
      account: String(value.account),
      sourceId: String(value.sourceId),
      plan: { ...defaults, ...validate(value.plan) },
      ...(value.spec && { spec: value.spec })
    }
  } catch {
    return
  }
}

// 未完成的读页只在侧栏存活期间跟随，不写入业务状态。
export interface PendingPage {
  tab: number
  previous?: string
  started?: number
}

// 独立于任务和方案。只有启用或替换时才需传入公钥，回执不携带服务端原文。
export const EMAIL_ORIGIN = 'https://api.emailjs.com/*'
export const emailId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9_-]{1,80}$/i.test(v)
export const publicKey = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9_-]{8,128}$/i.test(v)
export const emailResults = {
  ready: '已启用。可发送测试邮件确认收件。',
  off: '已关闭，配置保留在本机。',
  revoked: '网站权限已撤销，请重新启用。',
  unknown: '尚未取得回执，请先检查邮箱，勿重复发送。',
  accepted: 'EmailJS 已受理，请到邮箱确认送达。',
  invalid: '服务未接受请求，请核对配置和模板收件人后重新启用。',
  denied: '服务拒绝请求，请检查账号、服务授权和访问限制后重新启用。',
  quota: '服务要求核对付费条件，请检查套餐或额度后重新启用。',
  limited: '发送过于频繁，本次已跳过。请稍后再试。',
  rate: '服务已限流，请检查额度，等待冷却后再试。',
  network: '网络异常，受理情况未知，未重试。',
  timeout: '请求超时，受理情况未知，未重试。',
  server: '邮件服务异常，未重试。',
  format: '无法确认服务回执，请先检查收件箱。'
}
export type EmailResult = keyof typeof emailResults
export type EmailReply = {
  ok: boolean
  result?: EmailResult | 'cancelled'
  dispatched?: boolean
  message?: string
  email?: EmailStatus
}
export interface EmailStatus {
  service: string
  template: string
  enabled: boolean
  result: EmailResult
  stamp?: string
  at?: number
  next?: number
}
export function emailStatus(v: unknown): v is EmailStatus {
  return (
    object(v) &&
    Object.keys(v).every((k) =>
      ['enabled', 'service', 'template', 'result', 'at', 'next', 'stamp'].includes(k)
    ) &&
    emailId(v.service) &&
    emailId(v.template) &&
    typeof v.enabled === 'boolean' &&
    typeof v.result === 'string' &&
    Object.hasOwn(emailResults, v.result) &&
    (v.stamp === undefined || nonempty(v.stamp, 64)) &&
    (v.next === undefined || int(v.next)) &&
    (v.at === undefined || int(v.at, 0, 8640000000000000))
  )
}

// 更新只接受本项目使用的正式数字版本，按 Edge 的分段数值顺序比较。
export function releaseVersion(v: unknown): v is string {
  if (!text(v, 23)) return false
  const parts = v.split('.')
  return (
    (parts.length === 3 || parts.length === 4) &&
    parts.every((n) => /^(?:0|[1-9]\d{0,4})$/.test(n) && Number(n) <= 65535) &&
    parts.some((n) => n !== '0')
  )
}
export function compareVersion(a: string, b: string) {
  const x = a.split('.'),
    y = b.split('.')
  for (let i = 0; i < 4; i++) {
    const gap = Number(x[i] ?? 0) - Number(y[i] ?? 0)
    if (gap) return gap
  }
  return 0
}
export const updateErrors = {
  interrupted: '上次检查没有完成，可手动重试。',
  unavailable: '暂时无法确认可下载的正式版，请稍后再试。',
  network: '无法连接 GitHub，请检查网络后重试。',
  timeout: '连接 GitHub 超时，请稍后再试。',
  rate: 'GitHub 请求受限，请稍后再试。'
}
export interface Updates {
  auto: boolean
  at?: number
  version?: string
  notes?: string
  error?: keyof typeof updateErrors
  retryAt?: number
}
export function updateSettings(v: unknown): Updates | undefined {
  if (v === undefined) return { auto: true }
  if (
    !object(v) ||
    typeof v.auto !== 'boolean' ||
    !Object.keys(v).every((k) => ['auto', 'at', 'version', 'notes', 'error', 'retryAt'].includes(k))
  )
    return
  if (v.at === undefined) return Object.keys(v).length === 1 ? { auto: v.auto } : undefined
  if (!int(v.at, 1, 8640000000000000)) return
  if (v.error !== undefined) {
    if (
      typeof v.error !== 'string' ||
      !Object.hasOwn(updateErrors, v.error) ||
      v.version !== undefined ||
      v.notes !== undefined
    )
      return
    if (v.retryAt !== undefined && (v.error !== 'rate' || !int(v.retryAt, v.at, 8640000000000000))) return
  } else if (
    !releaseVersion(v.version) ||
    v.retryAt !== undefined ||
    (v.notes !== undefined && !text(v.notes, 480))
  )
    return
  return v as unknown as Updates
}
export const updateDue = (v: Updates, now: number) =>
  !v.at || (now - v.at >= 86400000 && now >= (v.retryAt ?? 0))
export type UpdateReply = { ok: boolean; message?: string }

import {
  check,
  continuous,
  locked,
  CREATE_PROMPT,
  instancePattern,
  issues,
  phases,
  type State,
  type Job,
  type Command,
  type Host,
  type Page,
  type Reply,
  type Source,
  type Catalog
} from './domain'
import { checkLimit, presets, reasons, runSettings, sameOffer, validModel, validate } from './filters'
import { assertAuthorized } from './authorization'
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
    [v.cpu, v.memory, v.disk, v.expand, v.cents].every((n) => n === null || int(n))
  )
}
function rows<T extends { id: string }>(v: unknown, isRow: (r: unknown) => r is T): v is T[] {
  return Array.isArray(v) && v.length <= 2000 && v.every(isRow) && new Set(v.map((x) => x.id)).size === v.length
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
    rows(v.hosts, host) &&
    v.hosts.every((h) => h.billing === v.billing && h.region === v.region && h.at <= v.at) &&
    v.hosts.filter((h) => h.selected).length <= 1
  )
}
function jobFields(v: unknown): v is Job {
  if (
    !object(v) ||
    !nonempty(v.id) ||
    !text(v.phase) ||
    !Object.hasOwn(phases, v.phase) ||
    (v.mode !== 'simulate' && v.mode !== 'watch' && v.mode !== 'once') ||
    !source(v.source) ||
    v.source.id !== v.sourceId ||
    !account(v.account) ||
    !int(v.tab, -1) ||
    !int(v.listTab, -1) ||
    !int(v.started, 1) ||
    !int(v.until, v.started + 1) ||
    !nonempty(v.reason, 512) ||
    !text(v.lastError, 256) ||
    (v.ended !== undefined && !int(v.ended, 1)) ||
    (v.sourceCheckedAt !== undefined && !int(v.sourceCheckedAt, 1)) ||
    (v.nextRefresh !== undefined && !int(v.nextRefresh, 1)) ||
    !int(v.last) ||
    !int(v.next) ||
    !int(v.checks) ||
    !int(v.errors, 0, 100) ||
    typeof v.waitForStock !== 'boolean' ||
    !Array.isArray(v.baseline) ||
    v.baseline.length > 2000 ||
    !v.baseline.includes(v.sourceId) ||
    !v.baseline.every(id) ||
    new Set(v.baseline).size !== v.baseline.length ||
    typeof v.baselineComplete !== 'boolean' ||
    !rows(v.hosts, host) ||
    (v.picked !== undefined && !host(v.picked)) ||
    (v.attempted !== undefined && !int(v.attempted, v.started, v.until - 1)) ||
    (v.result !== undefined &&
      (!object(v.result) ||
        !nonempty(v.result.status) ||
        (v.result.id !== undefined && (!id(v.result.id) || v.baseline.includes(v.result.id))))) ||
    (v.authorization !== undefined &&
      (!object(v.authorization) ||
        !nonempty(v.authorization.scope, 2048) ||
        v.authorization.task !== v.id ||
        !int(v.authorization.issued, 1, v.started) ||
        v.authorization.platformAllowed !== true ||
        v.authorization.acceptPlatformRate !== true))
  )
    return false
  validate(v.plan)
  if (v.hourLimit !== undefined) checkLimit(v.hourLimit)
  return true
}
function storedJob(j: unknown): j is Job {
  if (!jobFields(j)) return false
  const { phase, source, plan, picked, attempted, mode, authorization } = j
  const paid = mode === 'once'
  const recorded = phase === 'RECORDED'
  const transaction = phase === 'CONFIRMING' || phase === 'VERIFYING' || phase === 'REJECTED' || (paid && recorded)
  if (
    source.region !== plan.region ||
    source.status !== '已关机' ||
    (j.tab >= 0 && j.tab === j.listTab) ||
    (j.checks === 0) !== (j.last === 0) ||
    (j.last && j.last < j.started) ||
    (!j.last && j.hosts.length) ||
    (j.next && (!continuous(j) || !['MONITORING', 'BACKOFF'].includes(phase))) ||
    (phase === 'BACKOFF' && (!j.next || !j.errors)) ||
    (j.ended === undefined) !== locked(j) ||
    transaction !== (attempted !== undefined) ||
    (transaction && (!paid || !picked)) ||
    recorded !== !!j.result ||
    (recorded && (!picked || mode === 'simulate' || (!paid && !j.result?.id))) ||
    (!paid && (authorization || j.waitForStock || j.hourLimit !== undefined)) ||
    (paid && (!j.baselineComplete || !authorization)) ||
    j.hosts.filter((x) => x.selected).length > 1 ||
    !j.hosts.every((h) => h.billing === plan.billing && h.region === plan.region && plan.models.includes(h.gpu))
  )
    return false
  // 已尝试的订单只提供核对证据，永远不能从存档恢复创建权限。
  if (paid && (j.hourLimit !== undefined || (!transaction && phase !== 'READY' && phase !== 'STOPPED')))
    assertAuthorized(j, j.started)
  if (picked) {
    const row = j.hosts.find((h) => h.selected)
    if (
      (!transaction && !recorded && !(phase === 'READY' && !paid)) ||
      !picked.selected ||
      !row ||
      !sameOffer(row, picked) ||
      row.free !== picked.free ||
      row.enabled !== picked.enabled ||
      !j.checks
    )
      return false
    if (j.hourLimit !== undefined && reasons(picked, plan, attempted ?? picked.at, j.hourLimit).length)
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
      : v.ok === false && issues.some((x) => x === v.kind) && nonempty(v.message, 256))
  )
}
export function command(v: unknown): asserts v is Command {
  const error = '网页指令不完整，已拒绝'
  check(object(v), error)
  if (v.op === 'scan' || v.op === 'scanReady') return
  check(account(v.account) && id(v.sourceId) && int(v.until, 1) && v.plan, error)
  validate(v.plan)
  if (v.hourLimit !== undefined) checkLimit(v.hourLimit)
  if (v.op === 'enter' || v.op === 'configure' || v.op === 'inspect' || v.op === 'reloadCheck') return
  check(
    nonempty(v.documentKey, 64) &&
      host(v.expected) &&
      ((v.op === 'select' &&
        (v.taskId === undefined ? v.hourLimit === undefined : nonempty(v.taskId) && v.hourLimit !== undefined)) ||
        (v.op === 'confirmOnce' &&
          nonempty(v.taskId) &&
          v.hourLimit !== undefined &&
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
    checkLimit(v.hourLimit)
    check(
      object(a) &&
        a.platformAllowed === true &&
        a.acceptPlatformRate === true &&
        int(a.issued, 1) &&
        nonempty(a.scope, 2048),
      '请确认本次付费授权',
      '权限'
    )
  } else check(a === undefined && v.hourLimit === undefined, '非付费任务不能携带创建授权', '权限')
}

import {
  check,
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
import { validate } from './filters'
import type { Start } from './workflow'

export function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
const text = (v: unknown, max = 128): v is string => typeof v === 'string' && v.length <= max
const nonempty = (v: unknown, max = 128): v is string => text(v, max) && !!v.trim()
const id = (v: unknown) => text(v) && instancePattern.test(v)
const int = (v: unknown, min = 0) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min
const machine = (v: unknown) => text(v) && /^[A-Za-z0-9-]+机$/.test(v)
const names = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= 150 && new Set(v).size === v.length && v.every((x) => nonempty(x, 64))
const account = (v: unknown) => nonempty(v, 64) && /^[\da-f]{64}$/.test(v)
function source(v: unknown): v is Source {
  return (
    object(v) &&
    id(v.id) &&
    text(v.name, 256) &&
    nonempty(v.status) &&
    machine(v.machine) &&
    nonempty(v.gpu, 64) &&
    int(v.count, 1) &&
    nonempty(v.region, 32)
  )
}
function host(v: unknown): v is Host {
  return (
    object(v) &&
    machine(v.id) &&
    nonempty(v.gpu, 64) &&
    nonempty(v.region, 32) &&
    nonempty(v.billing) &&
    typeof v.enabled === 'boolean' &&
    typeof v.selected === 'boolean' &&
    int(v.at, 1) &&
    typeof v.free === 'number' &&
    typeof v.total === 'number' &&
    int(v.free) &&
    int(v.total, 1) &&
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
  if (!object(v) || !account(v.account) || (v.documentKey !== undefined && !nonempty(v.documentKey, 64)))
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
    int(v.count, 1) &&
    (v.counts === undefined || (Array.isArray(v.counts) && v.counts.every((n) => int(n, 1)))) &&
    names(v.models) &&
    v.models.every((x) => v.choices.includes(x)) &&
    rows(v.hosts, host) &&
    v.hosts.every((h) => h.billing === v.billing && h.region === v.region && h.at <= v.at) &&
    v.hosts.filter((h) => h.selected).length <= 1
  )
}
function storedJob(v: unknown): v is Job {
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
    !int(v.until, 1) ||
    !int(v.last) ||
    !int(v.next) ||
    !int(v.checks) ||
    !int(v.errors) ||
    typeof v.waitForStock !== 'boolean' ||
    !Array.isArray(v.baseline) ||
    !v.baseline.includes(v.sourceId) ||
    !v.baseline.every(id) ||
    new Set(v.baseline).size !== v.baseline.length ||
    typeof v.baselineComplete !== 'boolean' ||
    !rows(v.hosts, host) ||
    (v.picked !== undefined && !host(v.picked))
  )
    return false
  const plan = validate(v.plan)
  if (
    v.attempted !== undefined ||
    v.phase === 'CONFIRMING' ||
    v.phase === 'VERIFYING' ||
    v.phase === 'REJECTED' ||
    (v.phase === 'RECORDED' && v.mode === 'once')
  )
    return (
      v.mode === 'once' &&
      int(v.attempted, 1) &&
      v.baselineComplete &&
      host(v.picked) &&
      v.picked.selected &&
      v.picked.region === plan.region &&
      plan.models.includes(v.picked.gpu) &&
      (v.phase !== 'RECORDED' ||
        (object(v.result) && nonempty(v.result.status) && (v.result.id === undefined || id(v.result.id))))
    )
  return true
}
// 只接受完整的任务与订单组合。读取失败不会用空状态覆盖现有记录。
export function savedState(s: unknown): asserts s is State {
  check(
    object(s) &&
      int(s.revision) &&
      Array.isArray(s.logs) &&
      Array.isArray(s.presets) &&
      (s.job === undefined || storedJob(s.job)) &&
      (s.pendingOrder === undefined ||
        (storedJob(s.pendingOrder) &&
          s.pendingOrder.phase === 'VERIFYING' &&
          s.job &&
          s.job.mode !== 'once' &&
          s.pendingOrder.id !== s.job.id)) &&
      (s.bind === undefined || (object(s.bind) && int(s.bind.at) && int(s.bind.tab) && page(s.bind.page))),
    '本地任务记录不完整，请先核对官网订单，禁止清除记录',
    '任务'
  )
}
export function reply(v: unknown): v is Reply {
  return (
    object(v) &&
    (v.ok === true ? page(v.page) : v.ok === false && issues.some((x) => x === v.kind) && nonempty(v.message, 256))
  )
}
export function command(v: unknown): asserts v is Command {
  const error = '网页指令不完整，已拒绝'
  check(object(v), error)
  if (v.op === 'scan' || v.op === 'scanReady') return
  check(account(v.account) && id(v.sourceId) && int(v.until, 1) && v.plan, error)
  validate(v.plan)
  if (v.op === 'enter' || v.op === 'configure' || v.op === 'inspect' || v.op === 'reloadCheck') return
  check(
    host(v.expected) &&
      ((v.op === 'select' && (v.taskId === undefined || nonempty(v.taskId))) ||
        (v.op === 'confirmOnce' && nonempty(v.taskId) && v.prompt === CREATE_PROMPT)),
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
  if (v.mode === 'once')
    check(
      object(a) &&
        a.platformAllowed === true &&
        a.acceptPlatformRate === true &&
        int(a.issued, 1) &&
        nonempty(a.scope, 2048),
      '请确认本次付费授权',
      '权限'
    )
}

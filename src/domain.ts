export const SITE = 'https://www.autodl.com'
export const LIST = '/console/instance/list',
  CLONE = '/cloneInstance'
export const MIN_REFRESH_SECONDS = 0.1
export const CREATE_PROMPT = '仅对本单已核实的 GPU 兼容提示自动继续一次'
export const instancePattern = /^[a-z0-9]{10}-[a-z0-9]{8}$/
export const issues = [
  '登录',
  '权限',
  '网页',
  '网络',
  '加载',
  '配置',
  '库存',
  '费用',
  '身份',
  '任务'
] as const
export type Issue = (typeof issues)[number]
export class Fault extends Error {
  constructor(
    public kind: Issue,
    message: string
  ) {
    super(message)
  }
}
// 仅由后台消息投递失败产生，网页返回的业务错误不能伪造这一类型。
export class ReaderDisconnected extends Fault {}
// 只由当前执行栈构造。尚未发送，或同任务同文档明确证实点击前掉卡。
export class BeforeClick extends Fault {}
export function check(ok: unknown, message: string, kind: Issue = '网页'): asserts ok {
  if (!ok) throw new Fault(kind, message)
}
export interface Source {
  id: string
  name: string
  region: string
  machine: string
  status: string
  gpu: string
  count: number
  diskGB?: number
}
export interface Host {
  id: string
  gpu: string
  vram: number | null
  free: number
  total: number
  enabled: boolean
  selected: boolean
  region: string
  billing: string
  cpu: number | null
  memory: number | null
  cpuModel: string
  disk: number | null
  expand: number | null
  driver: string
  cuda: string
  cents: number | null
  discount?: [originalCents: number, percent: number]
  at: number
}
export type Mode = 'simulate' | 'watch' | 'once'
export interface Plan {
  models: string[]
  count: number
  region: string
  billing: '按量计费'
  copy: boolean
  minExpand: number
  cuda: string
  driver: string
  interval: number
  minutes: number
  failures: number
  extraPage: boolean
}
export interface Preset {
  name: string
  plan: Plan
}
export interface Authorization {
  scope: string
  issued: number
  platformAllowed: true
  acceptPlatformRate: true
}
export interface MiniLayout {
  x: number
  y: number
  folded: boolean
}
export interface MiniView extends MiniLayout {
  job: string
  mode: Mode
  phase: Phase
  checks: number
  last: number
  model: string
  count: number
}
export type RunSettings = Pick<Plan, 'minutes' | 'interval' | 'failures'>
export const defaults: Plan = {
  models: [],
  count: 1,
  region: '',
  billing: '按量计费',
  copy: true,
  minExpand: 0,
  cuda: '',
  driver: '',
  interval: 1,
  minutes: 120,
  failures: 5,
  extraPage: false
}
export type InstancePage = { kind: 'list'; account: string; sources: Source[]; complete: boolean }
export type ClonePage = {
  kind: 'clone'
  account: string
  sourceId: string
  name: string
  region: string
  copy: boolean
  billing: string
  count: number
  models: string[]
  choices: string[]
  counts?: number[]
  hosts: Host[]
  loading?: true
  scanned?: number
  preparedAt?: number
  inventoryAt?: number
  refreshed?: true
  at: number
}
export type Page = (InstancePage | ClonePage) & { documentKey?: string; documentAt?: number }
export interface Guard {
  account: string
  sourceId: string
  plan: Plan
  until: number
}
export interface Probe extends Guard {
  diskGB?: number
  mode?: Mode
}
export type Command =
  | { op: 'scan'; diskFor?: string; contextOnly?: true }
  | { op: 'scanReady'; summary?: true }
  | ({ op: 'enter' } & Guard)
  | ({ op: 'configure' } & Probe)
  | ({ op: 'inspect' } & Probe)
  | ({ op: 'reloadCheck'; refresh?: 'due' | 'expired'; documentKey?: string } & Probe)
  | ({ op: 'recheck'; expected: Host; documentKey: string } & Guard)
  | ({ op: 'select'; expected: Host; taskId?: string; documentKey: string } & Guard)
  | ({
      op: 'confirmOnce'
      expected: Host
      taskId: string
      documentKey: string
      prompt: typeof CREATE_PROMPT
    } & Guard)
export type Reply =
  | { ok: true; page: Page }
  | { ok: false; kind: Issue; message: string; notClicked?: [string, string] }
export const phases = {
  PRECHECK: '检查源实例',
  NAVIGATING: '进入克隆页',
  MONITORING: '监控中',
  VALIDATING: '正在选机',
  READY: '检查完成',
  PAUSED: '已暂停',
  STOPPED: '已停止',
  BACKOFF: '等待重试',
  LOGIN_REQUIRED: '请重新登录',
  CONFIRMING: '已锁定提交',
  VERIFYING: '待人工核对',
  RECORDED: '已记录核对结果',
  REJECTED: '已确认创建失败'
}
export type Phase = keyof typeof phases
export interface Job extends Guard {
  id: string
  mode: Mode
  phase: Phase
  listTab: number
  tab: number
  source?: Source
  baseline: string[]
  started: number
  ended?: number
  next: number
  last: number
  checks: number
  errors: number
  reason: string
  hosts: Host[]
  picked?: Host
  result?: { id?: string; status: string }
  baselineComplete: boolean
  lastError: string
  attempted?: number
  waitForStock: boolean
  authorization?: Authorization & { task: string }
}
export interface Entry {
  time: number
  level: '信息' | '警告' | '错误'
  kind: Issue
  message: string
}
export interface Binding {
  reviewFor?: string
  tab: number
  page: Page
  at: number
}
export interface Catalog {
  account: string
  region: string
  choices: string[]
  at: number
}
export interface State {
  job?: Job
  pendingOrder?: Job
  bind?: Binding
  logs: Entry[]
  presets: Preset[]
  revision: number
  catalogs?: Catalog[]
  settings?: RunSettings
}
export const busy = (j?: Job) =>
  !!j && ['PRECHECK', 'NAVIGATING', 'MONITORING', 'VALIDATING', 'BACKOFF'].includes(j.phase)
export const resumable = (j?: Job) =>
  !!j && j.tab >= 0 && ['PAUSED', 'LOGIN_REQUIRED'].includes(j.phase)
export const unresolved = (j?: Job) =>
  !!j &&
  (j.phase === 'CONFIRMING' ||
    j.phase === 'VERIFYING' ||
    (j.attempted !== undefined && j.phase !== 'REJECTED' && !(j.phase === 'RECORDED' && j.result)))
export const locked = (j?: Job) =>
  !!j && (unresolved(j) || !['READY', 'STOPPED', 'RECORDED', 'REJECTED'].includes(j.phase))
export const editable = (j?: Job) => !locked(j) || j?.phase === 'VERIFYING'
export function reviewTarget({ pendingOrder, job }: State) {
  if (pendingOrder) return pendingOrder
  if (job?.phase === 'VERIFYING') return job
}
// 提醒命中仅保留该行快照。picked 始终表示已经选中并核过价的主机。
export const resultHost = (j?: Job) =>
  j?.picked ?? (j?.mode === 'watch' && j.phase === 'READY' ? j.hosts[0] : undefined)
export const continuous = (j: Job) => j.mode === 'watch' || j.waitForStock
export const listening = (j: Job) =>
  continuous(j) && j.phase === 'MONITORING' && j.next > 0 && j.attempted === undefined && !j.picked
export const formatMoney = (c: number | null) => (c === null ? '未知' : '¥' + (c / 100).toFixed(2))
export const diagnostic = (message: string) =>
  message
    .replace(/https?:\/\/\S+/gi, '[网址]')
    .replace(/[a-z0-9]{10}-[a-z0-9]{8}/gi, '[实例]')
    .replace(/[0-9a-f]{64}/gi, '[账号摘要]')
    .replace(/[\r\n\t]+/g, ' ')
let timeFormat: Intl.DateTimeFormat | undefined
export function formatTime(v: number) {
  if (!v) return '—'
  timeFormat ??= new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false })
  return timeFormat.format(v)
}
export function sameList(a: string[], b: string[]) {
  if (a.length !== b.length) return false
  const remaining = new Set(a)
  return remaining.size === a.length && b.every((item) => remaining.delete(item))
}

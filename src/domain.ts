export const SITE = 'https://www.autodl.com'
export const LIST = '/console/instance/list',
  CLONE = '/cloneInstance'
export const MIN_REFRESH_SECONDS = 0.1
export const CREATE_PROMPT = '创建后不判断正文，自动点击一次继续'
export const instancePattern = /^[a-z0-9]{10}-[a-z0-9]{8}$/
export const issues = ['登录', '权限', '网页', '网络', '加载', '配置', '库存', '费用', '身份', '任务'] as const
export type Issue = (typeof issues)[number]
export class Fault extends Error {
  constructor(
    public kind: Issue,
    message: string
  ) {
    super(message)
  }
}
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
export type RunSettings = Pick<Plan, 'minutes' | 'interval' | 'failures'>
export const defaults: Plan = {
  models: [],
  count: 1,
  region: '',
  billing: '按量计费',
  copy: false,
  minExpand: 0,
  cuda: '13.0',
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
  hosts: Host[]
  at: number
}
export type Page = InstancePage | ClonePage
export interface Guard {
  account: string
  sourceId: string
  plan: Plan
  until: number
}
export type Command =
  | { op: 'scan' }
  | { op: 'scanReady' }
  | ({ op: 'enter' | 'configure' | 'inspect' | 'reloadCheck' } & Guard)
  | ({ op: 'select'; expected: Host; taskId?: string } & Guard)
  | ({ op: 'confirmOnce'; expected: Host; taskId: string; prompt: typeof CREATE_PROMPT } & Guard)
export type Reply = { ok: true; page: Page } | { ok: false; kind: Issue; message: string }
export type Phase =
  | 'PRECHECK'
  | 'NAVIGATING'
  | 'MONITORING'
  | 'MATCH_FOUND'
  | 'VALIDATING'
  | 'READY'
  | 'PAUSED'
  | 'STOPPED'
  | 'BACKOFF'
  | 'LOGIN_REQUIRED'
  | 'CONFIRMING'
  | 'VERIFYING'
  | 'RECORDED'
  | 'REJECTED'
export interface Job extends Guard {
  id: string
  mode: Mode
  phase: Phase
  listTab: number
  tab: number
  source: Source
  baseline: string[]
  started: number
  ended?: number
  next: number
  last: number
  sourceCheckedAt?: number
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
  nextRefresh?: number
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
  !!j && ['PRECHECK', 'NAVIGATING', 'MONITORING', 'MATCH_FOUND', 'VALIDATING', 'BACKOFF'].includes(j.phase)
export const resumable = (j?: Job) => !!j && ['PAUSED', 'LOGIN_REQUIRED'].includes(j.phase)
export const pendingReview = (j?: Job) =>
  !!j && (j.phase === 'VERIFYING' || (j.phase === 'READY' && j.mode === 'watch'))
export const unresolved = (j?: Job) =>
  !!j &&
  (j.phase === 'CONFIRMING' ||
    j.phase === 'VERIFYING' ||
    (j.attempted !== undefined && j.phase !== 'REJECTED' && !(j.phase === 'RECORDED' && j.result)))
export const locked = (j?: Job) => !!j && (unresolved(j) || !['STOPPED', 'RECORDED', 'REJECTED'].includes(j.phase))
export const editable = (j?: Job) => !locked(j) || j?.phase === 'VERIFYING'
export const continuous = (j: Job) => j.mode === 'watch' || (j.mode === 'once' && j.waitForStock === true)
export const listening = (j: Job) =>
  continuous(j) && j.phase === 'MONITORING' && j.next > 0 && j.attempted === undefined && !j.picked
// 扩展消息和本地存储均可能重排对象属性，固定字段顺序避免自触发。
export const inventoryKey = (hosts: Host[]) =>
  JSON.stringify(
    hosts.map((h) => [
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
      h.cents
    ])
  )
export const formatMoney = (c: number | null) => (c === null ? '未知' : '¥' + (c / 100).toFixed(2))
export const formatTime = (v: number) => (v ? new Date(v).toLocaleTimeString('zh-CN', { hour12: false }) : '—')
export const sameList = (a: string[], b: string[]) =>
  a.length === b.length && new Set(a).size === a.length && a.every((x) => b.includes(x))

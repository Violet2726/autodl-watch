import { continuous, resultHost, type Job } from '../domain'
import {
  EMAIL_ORIGIN,
  emailId,
  emailResults,
  emailStatus,
  publicKey,
  object,
  type EmailReply,
  type EmailStatus
} from '../protocol'
import type { TaskNotice } from '../workflow'

const permission = { origins: [EMAIL_ORIGIN] }
const messages = {
  stock: ['发现匹配库存', '已停止刷新，扩展未点选或创建。请到官网确认库存、迁移条件和费用。'],
  submitted: ['请核对新实例', '已点击创建和继续，平台是否受理尚未确认。请查看官网订单和实例列表。'],
  uncertain: ['创建结果不明', '本次提交已锁定，可能已经计费。请先核对官网，勿重复提交。'],
  pause: ['持续任务已暂停', '请在侧栏查看暂停原因，核对官网页面后再决定是否继续。'],
  login: ['需要重新登录', '持续任务已暂停。请在官网重新登录，并核对账号和来源。'],
  test: ['扩展邮箱测试', '这是 AutoDL Watch 扩展发出的测试邮件。未启动监控，未提交订单，也未修改任何实例。']
}
type Event = keyof typeof messages
type Outcome = { result: EmailStatus['result']; stop?: true; delay?: number }
const gap = 1100
// 同一工作进程按单调时钟约束实际派发。持久记录仅包含冷却截止和长度。
const now = () => performance.timeOrigin + performance.now()
let gate = { until: 0, delay: gap }
function reserve(delay: number) {
  const until = Math.ceil(now() + delay)
  if (until > gate.until) gate = { until, delay }
}
function restore(limit: unknown) {
  if (gate.until || limit === undefined) return
  // 请求进行中断开，无法知道派发时间。新工作进程先保留完整间隔。
  if (limit === 0) {
    gate = { until: performance.timeOrigin + gap, delay: gap }
    return
  }
  if (
    !object(limit) ||
    !Number.isSafeInteger(limit.until) ||
    !Number.isSafeInteger(limit.delay) ||
    Number(limit.delay) < gap ||
    Number(limit.until) < 0 ||
    Number(limit.delay) > 8640000000000000
  ) {
    // 故障只影响邮箱。损坏的冷却记录按保守等待处理，避免配置永久不可用。
    reserve(60000)
    return
  }
  const delay = Number(limit.delay)
  gate = { until: Math.ceil(Math.min(Number(limit.until), now() + delay)), delay }
}
function save(email: EmailStatus, key?: string) {
  // 更换配置会中断旧请求。用同一次写入将占位替换为已知的实际期限。
  return chrome.storage.local.set({
    email,
    ...(key && { emailKey: key }),
    ...(gate.until && { emailLimit: gate })
  })
}

// 只串行处理配置、派发和回执，网络与短暂的订单等待均在序列之外。
let edits = Promise.resolve()
function edit<T>(fn: () => Promise<T>) {
  const pending = edits.then(fn)
  edits = pending.then(
    () => {},
    () => {}
  )
  return pending
}
const active = new Set<AbortController>()
let last: AbortController | undefined
let generation = 0
function cancel() {
  generation++
  for (const request of active) request.abort()
  active.clear()
  last = undefined
}
const failure = (message: string): EmailReply => ({ ok: false, message })
const cancelled = (dispatched: boolean): EmailReply => ({
  ok: false,
  result: 'cancelled',
  dispatched,
  message: dispatched ? '设置已改变，已停止等待。此前请求可能已被接收。' : '邮箱设置已改变，未发送。'
})
function receipt(result: EmailStatus['result'], dispatched: boolean): EmailReply {
  return { ok: result === 'accepted', result, dispatched, message: emailResults[result] }
}
async function read() {
  const { email, emailLimit } = await chrome.storage.local.get(['email', 'emailLimit'])
  if (email !== undefined && !emailStatus(email)) throw Error()
  restore(
    emailLimit ??
      (email?.next
        ? { until: email.next, delay: Math.max(gap, email.next - (email.at ?? email.next)) }
        : undefined)
  )
  return email as EmailStatus | undefined
}
async function disable(result: EmailStatus['result'], revoke = true, current?: EmailStatus) {
  cancel()
  try {
    current ??= await read()
    let email = current
    if (current?.enabled) {
      email = { ...current, enabled: false, result, at: Date.now(), stamp: crypto.randomUUID() }
      await save(email)
    }
    return email
  } finally {
    if (revoke) await chrome.permissions.remove(permission)
  }
}
export function permissionRemoved(change: chrome.permissions.Permissions) {
  if (!change.origins?.includes(EMAIL_ORIGIN)) return
  void edit(async () => {
    if (!(await chrome.permissions.contains(permission))) await disable('revoked', false)
  }).catch(() => {})
}

// 成功回执很短。只接受约定的 OK，不展示、存储或记录第三方正文。
async function accepted(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) return false
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return /^(?:OK|"OK")$/.test(text.trim())
    if (value.byteLength + text.length > 128) {
      void reader.cancel().catch(() => {})
      return false
    }
    text += decoder.decode(value)
  }
}

async function deliver(
  config: EmailStatus,
  key: string,
  event: Event,
  details: string,
  request: AbortController
): Promise<Outcome> {
  const timer = setTimeout(() => request.abort(), 6000)
  try {
    const [title, action] = messages[event]
    const message =
      event === 'test'
        ? action
        : details + new Date().toLocaleString('zh-CN', { hour12: false }) + '（本机时间）\n' + action
    const response = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: config.service,
        template_id: config.template,
        user_id: key,
        template_params: { title, message }
      }),
      signal: request.signal
    })
    const code = response.status
    if (code === 200) return { result: (await accepted(response)) ? 'accepted' : 'format' }
    void response.body?.cancel().catch(() => {})
    if (code === 429) {
      const header = response.headers.get('retry-after') ?? ''
      const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()
      return { result: 'rate', delay: Math.min(8640000000000000, Math.max(60000, delay || 0)) }
    }
    if (code === 401 || code === 403 || code === 412) return { stop: true, result: 'denied' }
    if (code === 402) return { stop: true, result: 'quota' }
    if (code === 400 || code === 404 || code === 422) return { stop: true, result: 'invalid' }
    return { result: code >= 500 ? 'server' : 'format' }
  } catch {
    return { result: request.signal.aborted ? 'timeout' : 'network' }
  } finally {
    clearTimeout(timer)
  }
}

async function finish(request: AbortController, outcome: Outcome): Promise<EmailReply> {
  if (!active.delete(request)) return cancelled(true)
  const reply = receipt(outcome.result, true)
  if (last !== request && !outcome.stop && !outcome.delay) return reply
  if (last === request) last = undefined
  if (outcome.stop) {
    await disable(outcome.result)
    return reply
  }
  const current = await read()
  if (!current?.enabled) return cancelled(true)
  // 稍早的 429 同样作用于本配置，之后的普通回执不能解除冷却。
  if (gate.delay > gap && gate.until > now() && !outcome.delay) return reply
  const email = { ...current, result: outcome.result, at: Date.now() }
  await save(email)
  return reply
}

async function start(
  event: Event,
  details: string,
  version: number,
  expected: string | undefined,
  canWait: boolean
): Promise<EmailReply | { done: Promise<EmailReply> } | { wait: number }> {
  if (version !== generation) return cancelled(false)
  const email = await read()
  if (!email?.enabled) return failure('请先保存并启用邮箱提醒')
  if (event === 'test' && email.stamp !== expected) return cancelled(false)
  const remaining = Math.ceil(gate.until - now())
  if (remaining > 0) {
    if (gate.delay > gap) return receipt('rate', false)
    if (canWait && remaining <= gap + 1) return { wait: remaining }
    return receipt('limited', false)
  }
  const { emailKey } = await chrome.storage.local.get('emailKey')
  if (!publicKey(emailKey)) {
    await disable('invalid', true, email)
    return receipt('invalid', false)
  }
  if (version !== generation) return cancelled(false)
  if (gate.until > now()) return receipt('rate', false)
  await chrome.storage.local.set({ email: { ...email, result: 'unknown', at: Date.now() }, emailLimit: 0 })
  if (!(await chrome.permissions.contains(permission))) {
    await disable('revoked', false, email)
    return receipt('revoked', false)
  }
  if (version !== generation) return cancelled(false)
  if (gate.until > now()) return receipt('rate', false)
  const request = new AbortController()
  active.add(request)
  last = request
  // deliver 同步调用 fetch 后才第一次让出执行权。预检和持久化再慢也不消耗间隔。
  const network = deliver(email, emailKey, event, details, request)
  reserve(gap)
  const done = network.then((result) => {
    if (active.has(request)) {
      if (result.delay) reserve(result.delay)
      if (result.stop) generation++
    }
    return edit(() => finish(request, result)).catch(() => ({
      ...receipt(result.result, true),
      message: emailResults[result.result] + ' 本机回执未能保存。'
    }))
  })
  return { done }
}

async function sendEmail(event: Event, details = '', expected?: string): Promise<EmailReply> {
  const version = generation
  const run = (wait: boolean) => edit(() => start(event, details, version, expected, wait))
  let attempt = await run(event === 'submitted' || event === 'uncertain')
  if ('wait' in attempt) {
    // 只给尚未派发的订单提醒让出一次本地间隔，不重试网络或服务限流。
    const { wait } = attempt
    await new Promise((resolve) => setTimeout(resolve, wait))
    attempt = await run(false)
  }
  if ('done' in attempt) return attempt.done
  if ('wait' in attempt) return receipt('limited', false)
  return attempt
}

export async function emailCommand(m: Record<string, unknown>): Promise<EmailReply> {
  const { op, service, template, key, stamp } = m
  if (
    (stamp !== undefined && typeof stamp !== 'string') ||
    !Object.keys(m).every(
      (k) =>
        ['channel', 'op', 'stamp'].includes(k) ||
        (op === 'enable' && ['service', 'template', 'key'].includes(k))
    )
  )
    return failure('邮箱设置参数无效')
  if (op === 'test') return sendEmail('test', '', stamp)
  return edit(async () => {
    if (op === 'clear') {
      const { email } = await chrome.storage.local.get('email')
      if (emailStatus(email) && email.stamp !== stamp) return cancelled(false)
      try {
        await chrome.storage.local.remove(['email', 'emailKey'])
      } finally {
        cancel()
        await chrome.permissions.remove(permission)
      }
      return { ok: true }
    }
    const saved = await read()
    if (saved?.stamp !== stamp) return cancelled(false)
    if (op === 'disable') return { ok: true, email: await disable('off', true, saved) }
    if (op !== 'enable' || !emailId(service) || !emailId(template) || (key !== undefined && !publicKey(key)))
      return failure('请核对服务 ID、模板 ID 和 Public Key')
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
    if (!key && (!saved || !publicKey((await chrome.storage.local.get('emailKey')).emailKey)))
      return failure('请填写 Public Key')
    if (!(await chrome.permissions.contains(permission))) return failure('请允许访问 EmailJS')
    const email: EmailStatus = {
      enabled: true,
      service,
      template,
      result: 'ready',
      stamp: crypto.randomUUID()
    }
    await save(email, key)
    cancel()
    return { ok: true, email }
  })
}

export function alertByEmail(job: Job, event: TaskNotice) {
  if (job.mode === 'simulate' || (event === 'pause' && !continuous(job))) return
  const kind = event === 'pause' && job.phase === 'LOGIN_REQUIRED' ? 'login' : event
  // 限定可外发的字段和格式。绝不转发整条任务、网页原文、错误、价格或实例标识。
  const { region, count } = job.plan
  const gpu = resultHost(job)?.gpu
  const lines: string[] = []
  if (/^[\u4e00-\u9fff]{1,7}[A-Z0-9]{0,2}区$/.test(region)) lines.push(region)
  if (
    gpu &&
    /^(?:(?:NVIDIA )?(?:RTX(?: PRO)? ?|[AHBLTV])\d{1,4}(?: ?[A-Z])?(?:[ -]\d{1,3}GB)?|vGPU-\d{1,3}GB)$/i.test(
      gpu
    )
  )
    lines.push(gpu + ' × ' + count)
  void sendEmail(kind, lines.length ? lines.join(' · ') + ' · ' : '').catch(() => {})
}

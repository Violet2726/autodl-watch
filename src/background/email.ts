import { continuous, type Job } from '../domain'
import { EMAIL_ORIGIN, emailId, emailResults, emailStatus, publicKey, type EmailStatus } from '../protocol'
import type { TaskNotice } from '../workflow'

const permission = { origins: [EMAIL_ORIGIN] }
const messages = {
  stock: ['发现符合条件的主机', '已复核库存和费用，尚未创建。请回到选机页核对当前报价。'],
  submitted: ['请核对新实例', '已点击创建和继续，平台是否受理尚未确认。请查看官网订单和实例列表。'],
  uncertain: ['创建结果不明', '本次提交已锁定，可能已经计费。请先核对官网，勿重复提交。'],
  pause: ['持续任务已暂停', '请在侧栏查看暂停原因，核对官网页面后再决定是否继续。'],
  login: ['需要重新登录', '持续任务已暂停。请在官网重新登录，并核对账号和来源。'],
  test: ['扩展邮箱测试', '这是 AutoDL Watch 扩展发出的测试邮件。未启动监控，未提交订单，也未修改任何实例。']
}
type Event = keyof typeof messages
type Outcome = { result: EmailStatus['result']; stop?: true; next?: number }

// 只串行处理邮箱设置和回执，不在业务队列中，也不在这里等待网络。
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

async function read() {
  const { email } = await chrome.storage.local.get('email')
  if (email === undefined) return
  if (!emailStatus(email)) throw Error()
  return email
}
async function disable(result: EmailStatus['result'], revoke = true) {
  cancel()
  try {
    const current = await read()
    if (current?.enabled)
      await chrome.storage.local.set({ email: { ...current, enabled: false, result, at: Date.now() } })
  } finally {
    if (revoke) await chrome.permissions.remove(permission)
  }
}
export function permissionRemoved(change: chrome.permissions.Permissions) {
  if (!change.origins?.includes(EMAIL_ORIGIN)) return
  cancel()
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
      const at = /^\d{1,8}$/.test(header) ? Date.now() + Number(header) * 1000 : Date.parse(header)
      return { result: 'rate', next: Math.max(Date.now() + 60000, at || 0) }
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

async function finish(request: AbortController, outcome: Outcome) {
  // 旧配置的回执失效。普通结果只更新最近一次，同一配置的停用或限流全局生效。
  if (!active.delete(request) || (last !== request && !outcome.stop && !outcome.next)) return
  if (last === request) last = undefined
  if (outcome.stop) return disable(outcome.result)
  const email = await read()
  if (!email?.enabled) return
  await chrome.storage.local.set({
    email: {
      ...email,
      result: outcome.result,
      at: Date.now(),
      next: Math.max(email.next ?? 0, outcome.next ?? 0)
    }
  })
}

async function start(event: Event, details: string, version: number) {
  if (version !== generation) return '邮箱配置已改变，未发送'
  const email = await read()
  if (!email?.enabled) return '请先保存并启用邮箱提醒'
  const now = Date.now()
  if ((email.next ?? 0) > now) {
    if (email.result === 'rate') return emailResults.rate
    if (email.result !== 'limited')
      await chrome.storage.local.set({ email: { ...email, result: 'limited', at: now } })
    return emailResults.limited
  }
  const { emailKey } = await chrome.storage.local.get('emailKey')
  if (!publicKey(emailKey)) {
    await disable('invalid')
    return emailResults.invalid
  }
  if (version !== generation) return '邮箱配置已改变，未发送'
  // 先记录限频时间。后台回收后不会重发一笔结果不明的请求。
  await chrome.storage.local.set({ email: { ...email, result: 'unknown', at: now, next: now + 1100 } })
  if (!(await chrome.permissions.contains(permission))) {
    await disable('revoked', false)
    return emailResults.revoked
  }
  if (version !== generation) return '邮箱配置已改变，未发送'
  const request = new AbortController()
  last = request
  active.add(request)
  const done = deliver(email, emailKey, event, details, request).then((result) =>
    edit(() => finish(request, result))
  )
  return { done }
}
async function sendEmail(event: Event, details = ''): Promise<string | undefined> {
  const version = generation
  const started = await edit(() => start(event, details, version))
  if (typeof started === 'string') return started
  await started.done
}

export async function emailCommand(m: Record<string, unknown>): Promise<string | undefined> {
  const { op, service, template, key } = m
  if (
    !Object.keys(m).every(
      (k) => k === 'channel' || k === 'op' || (op === 'enable' && ['service', 'template', 'key'].includes(k))
    )
  )
    return '邮箱设置参数无效'
  if (op === 'test') return sendEmail('test')
  if (op === 'disable' || op === 'clear' || (op === 'enable' && publicKey(key))) cancel()
  return edit(async () => {
    if (op === 'disable') {
      await disable('off')
      return
    }
    if (op === 'clear') {
      try {
        await chrome.storage.local.remove(['email', 'emailKey'])
      } finally {
        await chrome.permissions.remove(permission)
      }
      return
    }
    if (op !== 'enable' || !emailId(service) || !emailId(template) || (key !== undefined && !publicKey(key)))
      return '请核对服务 ID、模板 ID 和 Public Key'
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
    if (!(await chrome.permissions.contains(permission))) return '请允许访问 EmailJS'
    const saved = await read()
    if (!key && (!saved || !publicKey((await chrome.storage.local.get('emailKey')).emailKey)))
      return '请填写 Public Key'
    cancel()
    const email: EmailStatus = { enabled: true, service, template, result: 'ready', next: saved?.next }
    await chrome.storage.local.set({ email, ...(key && { emailKey: key }) })
  })
}

export function alertByEmail(job: Job, event: TaskNotice) {
  if (job.mode === 'simulate' || (event === 'pause' && !continuous(job))) return
  const kind = event === 'pause' && job.phase === 'LOGIN_REQUIRED' ? 'login' : event
  // 限定可外发的字段和格式。绝不转发整条任务、网页原文、错误、价格或实例标识。
  const { region, count } = job.plan
  const gpu = job.picked?.gpu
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

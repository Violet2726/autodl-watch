import { locked, type State } from '../domain'
import {
  compareVersion,
  object,
  releaseVersion,
  updateDue,
  updateErrors,
  updateSettings,
  type Updates,
  type UpdateReply
} from '../protocol'

const releases = 'https://github.com/Violet2726/autodl-watch/releases'
const installer = 'AutoDL-Watch-edge.zip'
const zip = (version: string) => releases + '/download/v' + version + '/' + installer
const refuse = (message: string): UpdateReply => ({ ok: false, message })

function parseRelease(raw: unknown) {
  if (
    !object(raw) ||
    raw.draft !== false ||
    raw.prerelease !== false ||
    typeof raw.tag_name !== 'string' ||
    !raw.tag_name.startsWith('v') ||
    !Array.isArray(raw.assets)
  )
    return
  const version = raw.tag_name.slice(1)
  if (!releaseVersion(version) || raw.html_url !== releases + '/tag/v' + version) return
  const files = raw.assets.filter((a) => object(a) && a.name === installer)
  const file = files[0]
  if (
    files.length !== 1 ||
    file.state !== 'uploaded' ||
    !Number.isSafeInteger(file.size) ||
    file.size <= 0 ||
    file.browser_download_url !== zip(version)
  )
    return
  const notes: string[] = []
  if (typeof raw.body === 'string')
    for (const line of raw.body.split(/\r?\n/)) {
      if (notes.length === 3 || (notes.length && /^#{1,6}\s/.test(line))) break
      const item = line.match(/^\s*[-*+]\s+(.+)/)?.[1]
      if (!item) continue
      const note = item
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .replace(/[*\x60]/g, '')
        .trim()
      if (note) notes.push(note.length > 150 ? note.slice(0, 149) + '…' : note)
    }
  return { version, notes: notes.join('\n') }
}

// 只取一个公开对象。限制实际读取的字节数，服务端返回的链接不会用于跳转。
async function checkLatest(request: AbortController): Promise<Omit<Updates, 'auto' | 'at'>> {
  const timer = setTimeout(() => request.abort(), 8000)
  try {
    const response = await fetch('https://api.github.com/repos/Violet2726/autodl-watch/releases/latest', {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: request.signal
    })
    if (response.status === 429 || response.status === 403) {
      const seconds = Number(response.headers.get('retry-after'))
      const reset = Number(response.headers.get('x-ratelimit-reset'))
      const now = Date.now()
      const retryAt = Math.max(now + 60000, now + seconds * 1000, reset * 1000)
      return {
        error: 'rate',
        retryAt: Number.isSafeInteger(retryAt) && retryAt <= 8640000000000000 ? retryAt : now + 60000
      }
    }
    if (
      response.status !== 200 ||
      !response.body ||
      !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')
    )
      return { error: 'unavailable' }
    const reader = response.body.getReader(),
      decoder = new TextDecoder()
    let size = 0,
      json = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 131072) return { error: 'unavailable' }
      json += decoder.decode(value, { stream: true })
    }
    try {
      return parseRelease(JSON.parse(json + decoder.decode())) ?? { error: 'unavailable' }
    } catch {
      return { error: 'unavailable' }
    }
  } catch {
    return { error: request.signal.aborted ? 'timeout' : 'network' }
  } finally {
    clearTimeout(timer)
    request.abort()
  }
}

type Check = { request: AbortController; done: Promise<UpdateReply> }
let checking: Check | undefined
export function cancelUpdate() {
  checking?.request.abort()
  checking = undefined
}
const write = (updates: Updates) => chrome.storage.local.set({ updates })

// 入口和落盘复用已有队列。交回包裹的 Promise，让队列立即继续，不等 GitHub。
export async function updateCommand(
  msg: Record<string, unknown>,
  state: State,
  queue: <T>(fn: () => Promise<T>) => Promise<T>
): Promise<UpdateReply | Check> {
  const { op } = msg
  const install = op === 'download' || op === 'reload'
  if (
    !Object.keys(msg).every(
      (k) => ['op', 'channel', 'revision'].includes(k) || (install && k === 'version')
    ) ||
    (!install && op !== 'enable' && op !== 'disable' && op !== 'check' && op !== 'automatic')
  )
    return refuse('无效的更新操作。')
  if (op !== 'disable' && (state.pendingOrder || locked(state.job) || msg.revision !== state.revision))
    return refuse('请先核对订单并结束任务，再操作更新。')
  const current = updateSettings((await chrome.storage.local.get('updates')).updates)
  if (op === 'disable') {
    cancelUpdate()
    await write({ ...current, auto: false })
    return { ok: true }
  }
  if (install) {
    if (
      !current?.version ||
      current.version !== msg.version ||
      checking ||
      compareVersion(current.version, chrome.runtime.getManifest().version) <= 0 ||
      !current.at ||
      current.at > Date.now() ||
      updateDue(current, Date.now())
    )
      return refuse('版本信息已变更或过期，请重新检查。')
    if (op === 'reload') chrome.runtime.reload()
    else await chrome.tabs.create({ url: zip(current.version), active: false })
    return { ok: true }
  }
  if (op === 'automatic' && !current?.auto) return { ok: true }
  const auto = op === 'enable' || !!current?.auto
  const at = Date.now()
  if (checking || (op !== 'check' && current && !updateDue(current, at))) {
    if (op === 'enable' && !current?.auto) await write({ ...current, auto })
    return checking ?? { ok: true }
  }
  if (current?.retryAt && current.retryAt > at) return refuse(updateErrors.rate)
  // 先登记尝试，异常退出后不因多开侧栏反复请求。禁用或启动任务均可取消。
  await write({ auto, at, error: 'interrupted' })
  const request = new AbortController()
  const done = checkLatest(request)
    .then(async (result) => {
      if (checking?.request !== request) return refuse('检查已取消。')
      return queue(async () => {
        if (checking?.request !== request) return refuse('检查已取消。')
        const saved = updateSettings((await chrome.storage.local.get('updates')).updates)
        if (saved?.at !== at) return refuse('更新设置已经变化。')
        const record = { auto: saved.auto, at, ...result }
        await write(record)
        return result.error ? refuse(updateErrors[result.error]) : { ok: true }
      })
    })
    .finally(() => {
      if (checking?.request === request) checking = undefined
    })
  return (checking = { request, done })
}

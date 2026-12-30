import { CLONE, Fault, StockLossBeforeClick, type Command, type Reply, type MiniView } from '../domain'
import { FRESH, sameOffer } from '../filters'
import { scope } from '../authorization'
import { batch, command, object } from '../protocol'
import { execute } from './actions'
import { observeInventory } from './watch'
import { observeOrderNotice, onTakeover } from './confirmation'
import { observeCatalog } from './catalog'
import { documentAt, inventoryAt } from './dom'
import { markSelecting, showMini } from './mini'

let running: AbortController | undefined
const documentKey = crypto.randomUUID()
type Selection = Extract<Command, { op: 'select' }>
let prepared: { request: Selection; url: string; clear: () => void } | undefined

function expireSelection() {
  prepared?.clear()
  prepared = undefined
}
function remember(request: Selection) {
  const stop = onTakeover(expireSelection)
  const timeout = setTimeout(expireSelection, FRESH)
  prepared = {
    request,
    url: location.href,
    clear: () => {
      clearTimeout(timeout)
      stop()
    }
  }
}
function selectionKey(c: Selection | Extract<Command, { op: 'confirmOnce' }>) {
  return scope(c.account, c.sourceId, c.plan, false)
}
let disconnect: (() => void) | undefined
function post(message: object) {
  if (chrome.runtime?.id)
    void chrome.runtime.sendMessage({ channel: 'watch-stock', ...message }).catch(() => {})
}
function miniSource(source: unknown) {
  if (location.pathname !== CLONE) return false
  const ids = new URL(location.href).searchParams.getAll('id')
  return ids.length === 1 && ids[0] === source
}
function cancel() {
  expireSelection()
  disconnect?.()
  disconnect = undefined
  running?.abort()
}

chrome.runtime.onMessage.addListener(
  (
    msg: unknown,
    sender,
    send: (r: Reply | boolean | { ok: true; page: ReturnType<typeof batch> }) => void
  ) => {
    if (sender.id !== chrome.runtime.id || sender.tab || !object(msg) || msg.channel !== 'watch-page') return
    if (msg.op === 'mini') {
      try {
        if (msg.mini && !miniSource(msg.sourceId)) {
          showMini()
          return send(false)
        }
        showMini(msg.mini as MiniView | undefined)
        send(true)
      } catch { send(false) }
      return
    }
    if (msg.op === 'cancel') {
      cancel()
      send(true)
      return
    }
    if (msg.op === 'listen' || msg.op === 'unlisten') {
      disconnect?.()
      disconnect = undefined
      const { job, turn, due, key } = msg
      if (
        msg.op === 'listen' &&
        typeof job === 'string' &&
        typeof key === 'string' &&
        !!key &&
        Number.isSafeInteger(turn) &&
        typeof due === 'number' &&
        Number.isSafeInteger(due)
      ) {
        const guard = { ...msg, op: 'inspect' as const }
        try {
          command(guard)
        } catch {
          send(false)
          return
        }
        disconnect = observeInventory(guard, () => post({ op: 'changed', job, turn, key }), {
          due,
          run: () => post({ op: 'due', job, turn, due, key })
        })
      }
      if (msg.mini) {
        const same = miniSource(msg.sourceId)
        try { showMini(same ? msg.mini as MiniView : undefined) } catch { /* 不影响库存监听。 */ }
      }
      send(msg.op === 'unlisten' || !!disconnect)
      return
    }
    if (running) {
      send({ ok: false, kind: '加载', message: '网页操作进行中' })
      return
    }
    const controller = (running = new AbortController())
    const release =
      msg.op === 'select' || msg.op === 'recheck' || msg.op === 'confirmOnce'
        ? onTakeover(() => controller.abort())
        : undefined
    void (async () => {
      try {
        const request: unknown = msg
        command(request)
        // 仅同一文档中紧接本次选机的提交有效。刷新、取消、其他指令都使凭据失效。
        const last = prepared
        expireSelection()
        if ('documentKey' in request && request.documentKey !== documentKey)
          throw new Fault('身份', '选机文档已更换，请重新检查库存')
        if (
          request.op === 'confirmOnce' &&
          (!last ||
            last.request.taskId !== request.taskId ||
            last.url !== location.href ||
            last.request.until !== request.until ||
            selectionKey(last.request) !== selectionKey(request) ||
            !sameOffer(last.request.expected, request.expected) ||
            last.request.expected.at !== request.expected.at)
        )
          throw new Fault('任务', '本次选机已失效或被接管，请核对官网')
        if (request.op === 'select' || request.op === 'confirmOnce') markSelecting(request.op === 'confirmOnce')
        const page = await execute(request, controller.signal)
        if (controller.signal.aborted) throw new Fault('任务', '网页操作已取消')
        if (request.op === 'select' && request.taskId && page.kind === 'clone') {
          const selected = page.hosts.find((h) => h.selected)
          if (selected) remember({ ...request, expected: { ...selected, at: request.expected.at } })
        }
        if (request.op === 'confirmOnce')
          observeOrderNotice((kind) => post({ op: 'orderNotice', job: request.taskId, kind }))
        page.documentKey = documentKey
        page.documentAt = documentAt()
        if (page.kind === 'clone') {
          const at = inventoryAt()
          if (page.refreshed || at !== page.documentAt) page.inventoryAt = at
        }
        send({ ok: true, page: page.kind === 'clone' ? batch(page) : page })
      } catch (error) {
        const e = error instanceof Fault ? error : new Fault('网页', '网页结构异常，请检查后重试')
        if (e instanceof StockLossBeforeClick && !controller.signal.aborted &&
            msg.op === 'confirmOnce' && typeof msg.taskId === 'string')
          send({ ok: false, kind: e.kind, message: e.message, notClicked: [msg.taskId, documentKey] })
        else send({ ok: false, kind: e.kind, message: e.message })
      } finally {
        release?.()
        running = undefined
      }
    })()
    return true
  }
)

function attach() {
  if (location.pathname === CLONE) post({ op: 'loaded' })
  const stop = observeCatalog((item) => post({ op: 'catalog', item }))
  window.addEventListener(
    'pagehide',
    () => {
      stop()
      showMini()
      cancel()
    },
    { once: true }
  )
}
attach()
window.addEventListener('pageshow', (event) => {
  if (event.persisted) attach()
})

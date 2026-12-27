import { CLONE, Fault, type Reply } from '../domain'
import { command, object } from '../protocol'
import { execute } from './actions'
import { observeInventory } from './watch'
import { observeCatalog } from './catalog'

let running: AbortController | undefined
let prepared = ''
let disconnect: (() => void) | undefined
function post(message: object) {
  if (chrome.runtime?.id) void chrome.runtime.sendMessage({ channel: 'watch-stock', ...message }).catch(() => {})
}
function cancel() {
  prepared = ''
  disconnect?.()
  disconnect = undefined
  running?.abort()
}

chrome.runtime.onMessage.addListener((msg: unknown, sender, send: (r: Reply | boolean) => void) => {
  if (sender.id !== chrome.runtime.id || sender.tab || !object(msg) || msg.channel !== 'watch-page') return
  if (msg.op === 'cancel') {
    cancel()
    send(true)
    return
  }
  if (msg.op === 'listen' || msg.op === 'unlisten') {
    disconnect?.()
    disconnect = undefined
    const { job, turn, due, baseline } = msg
    if (
      msg.op === 'listen' &&
      typeof job === 'string' &&
      Number.isSafeInteger(turn) &&
      typeof due === 'number' &&
      Number.isSafeInteger(due) &&
      typeof baseline === 'string'
    ) {
      disconnect = observeInventory(baseline, () => post({ op: 'changed', job, turn }), {
        due,
        run: () => post({ op: 'due', job, turn, due })
      })
    }
    send(true)
    return
  }
  if (running) {
    send({ ok: false, kind: '加载', message: '网页操作进行中' })
    return
  }
  const controller = (running = new AbortController())
  void (async () => {
    try {
      const request: unknown = msg
      command(request)
      // 仅同一文档中紧接本次选机的提交有效。刷新、取消、其他指令都使凭据失效。
      const last = prepared
      prepared = ''
      if (request.op === 'confirmOnce' && last !== request.taskId)
        throw new Fault('任务', '本页没有对应的选机记录，请核对官网')
      const page = await execute(request, controller.signal)
      if (controller.signal.aborted) throw new Fault('任务', '网页操作已取消')
      if (request.op === 'select') prepared = request.taskId ?? ''
      send({ ok: true, page })
    } catch (error) {
      const e = error instanceof Fault ? error : new Fault('网页', '网页结构异常，请检查后重试')
      send({ ok: false, kind: e.kind, message: e.message })
    } finally {
      running = undefined
    }
  })()
  return true
})

function attach() {
  if (location.pathname === CLONE) post({ op: 'loaded' })
  const stop = observeCatalog((item) => post({ op: 'catalog', item }))
  window.addEventListener(
    'pagehide',
    () => {
      stop()
      cancel()
    },
    { once: true }
  )
}
attach()
window.addEventListener('pageshow', (event) => {
  if (event.persisted) attach()
})

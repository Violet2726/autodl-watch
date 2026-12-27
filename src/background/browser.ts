import { check, Fault, SITE, CLONE, LIST, type Command, type Page } from '../domain'
import { reply } from '../protocol'
export async function limit<T>(work: Promise<T>, ms: number, error: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        t = setTimeout(() => reject(new Fault('加载', error)), ms)
      })
    ])
  } finally {
    clearTimeout(t)
  }
}
let interruptReload: (() => void) | undefined
export function cancel(id: number) {
  interruptReload?.()
  if (id >= 0)
    void chrome.tabs.sendMessage(id, { channel: 'watch-page', op: 'cancel' }, { frameId: 0 }).catch(() => {})
}
export async function tabInfo(id: number) {
  const tab = await chrome.tabs.get(id).catch(() => undefined)
  check(tab, '受控标签页已关闭，请停止任务后重新读取', '网页')
  check(tab.url?.startsWith(SITE + '/'), '请切换到 www.autodl.com 的实例列表或克隆页面')
  const path = new URL(tab.url!).pathname
  check(path !== '/login', '请在官网重新登录', '登录')
  check(!tab.discarded && !tab.frozen, '受控标签页已休眠，请激活后继续', '网页')
  return { path, tab }
}
export async function ask(
  tab: number,
  command: Command,
  documentId?: string,
  cancelled?: () => boolean
): Promise<Page> {
  const { path, tab: info } = await tabInfo(tab)
  if (command.op === 'reloadCheck' && info.status === 'loading') await waitTab(tab, 'clone', cancelled)
  if (command.op === 'confirmOnce') {
    const [front] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
    check(
      info.active && info.status === 'complete' && path === CLONE && front?.id === tab,
      '选机页已切换，未发送创建，请核对官网',
      '任务'
    )
  }
  check(!cancelled?.(), '操作已取消', '任务')
  check(path === LIST || path === CLONE, '请打开容器实例列表或克隆选机页')
  let result: unknown
  try {
    result = await limit(
      chrome.tabs.sendMessage(
        tab,
        { ...command, channel: 'watch-page' },
        documentId ? { documentId } : { frameId: 0 }
      ),
      26000,
      '等待页面超时'
    )
  } catch (e) {
    cancel(tab)
    if (e instanceof Fault) throw e
    throw new Fault('加载', '网页脚本未连接，请刷新 AutoDL 标签页后重试')
  }
  check(reply(result), '网页回复格式异常，请刷新 AutoDL 页面')
  if (!result.ok) throw new Fault(result.kind, result.message)
  if (command.op === 'scan' || command.op === 'scanReady')
    check(result.page.documentKey, '网页脚本尚未更新，请刷新 AutoDL 页面后重试', '网页')
  return result.page
}
export async function waitTab(tab: number, kind: 'list' | 'clone', cancelled?: () => boolean) {
  const start = Date.now()
  let wake: (() => void) | undefined
  function updated(id: number, change: chrome.tabs.OnUpdatedInfo) {
    if (id === tab && (change.url || change.status === 'complete')) wake?.()
  }
  chrome.tabs.onUpdated.addListener(updated)
  try {
    for (;;) {
      check(!cancelled?.(), '已取消', '任务')
      const t = await chrome.tabs.get(tab).catch(() => undefined)
      check(t, '受控标签页已关闭')
      if (t.url?.startsWith(SITE + '/')) {
        const path = new URL(t.url).pathname
        check(path !== '/login', '请在官网重新登录', '登录')
        if (t.status === 'complete' && path === (kind === 'list' ? LIST : CLONE)) return
      }
      check(Date.now() - start < 15000, '导航未完成，请核对页面', '加载')
      // 导航完成事件直接唤醒，漏接事件或单页路由无通知时再补查。
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 250)
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
      wake = undefined
    }
  } finally {
    chrome.tabs.onUpdated.removeListener(updated)
  }
}
export async function openList(active = false, cancelled?: () => boolean) {
  check(!cancelled?.(), '已取消', '任务')
  const tab = await chrome.tabs.create({ url: SITE + LIST, active })
  check(tab.id !== undefined, '无法打开新的实例列表')
  await waitTab(tab.id, 'list', cancelled)
  return tab.id
}
// 一次只刷新一个标签。新文档的就绪消息须先于队列处理，避免队列等待自身。
let waiting: ((sender: chrome.runtime.MessageSender) => boolean) | undefined
export function acceptDocument(sender: chrome.runtime.MessageSender) {
  return waiting?.(sender) === true
}
export async function reload(id: number, previousDocument?: string, cancelled?: () => boolean) {
  const { path, tab } = await tabInfo(id)
  check(path === CLONE, '标签页不再是克隆页面')
  check(!cancelled?.(), '已取消', '任务')
  let finish!: (documentId?: string) => void
  const loaded = new Promise<string | undefined>((resolve) => {
    finish = resolve
  })
  let started = false
  function updated(tabId: number, change: chrome.tabs.OnUpdatedInfo) {
    if (tabId !== id) return
    if (change.status === 'loading') started = true
    if (started && change.status === 'complete') finish()
  }
  waiting = (sender) => {
    if (
      !started ||
      !previousDocument ||
      !sender.documentId ||
      sender.documentId === previousDocument ||
      sender.documentLifecycle !== 'active' ||
      sender.tab?.id !== id ||
      sender.frameId !== 0 ||
      sender.id !== chrome.runtime.id ||
      !sender.url ||
      sender.url !== tab.url
    )
      return false
    finish(sender.documentId)
    return true
  }
  chrome.tabs.onUpdated.addListener(updated)
  interruptReload = () => finish()
  try {
    await chrome.tabs.reload(id)
    const documentId = await limit(loaded, 15000, '等待选机页刷新超时')
    check(!cancelled?.(), '操作已取消', '任务')
    check((await tabInfo(id)).path === CLONE, '刷新后选机页发生变化')
    return documentId
  } finally {
    interruptReload = undefined
    waiting = undefined
    chrome.tabs.onUpdated.removeListener(updated)
  }
}

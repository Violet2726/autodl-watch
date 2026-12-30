import { check, Fault, SITE, CLONE, LIST, type Command, type Page } from '../domain'
import { reply } from '../protocol'
import { FRESH } from '../filters'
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
export async function tabInfo(id: number, allowSleeping = false) {
  const tab = await chrome.tabs.get(id).catch(() => undefined)
  check(tab, '受控标签页已关闭，请停止任务后重新读取', '网页')
  check(tab.url?.startsWith(SITE + '/'), '请切换到 www.autodl.com 的实例列表或克隆页面')
  const path = new URL(tab.url!).pathname
  check(path !== '/login', '请在官网重新登录', '登录')
  check(
    allowSleeping || (!tab.discarded && !tab.frozen),
    path === LIST ? '实例列表已休眠，请先激活列表并等待加载后继续' : '选机页已休眠，请激活后继续',
    '网页'
  )
  return { path, tab }
}
export function sleepingList(tab: chrome.tabs.Tab) {
  return (
    !tab.active &&
    !tab.pendingUrl &&
    (tab.discarded ? tab.status === 'unloaded' : !!tab.frozen && tab.status === 'complete')
  )
}
export async function foreground(id: number) {
  const info = await tabInfo(id)
  const { tab, path } = info
  if (path !== CLONE || !tab.active || tab.pendingUrl || tab.status !== 'complete') return
  const win = await chrome.windows.get(tab.windowId)
  if (win.id === tab.windowId && win.focused && win.state !== 'minimized') return info
}
export async function ask(
  tab: number,
  command: Command,
  documentId?: string,
  cancelled?: () => boolean,
  replaceList?: (previous: chrome.tabs.Tab) => Promise<number>
): Promise<Page> {
  const context = command.op === 'confirmOnce' ? await foreground(tab) : await tabInfo(tab, !!replaceList)
  check(context, '选机页已切换，未发送创建，请核对官网', '任务')
  const { path, tab: info } = context
  if (command.op === 'reloadCheck' && path === LIST)
    throw new Fault('网页', '此标签仍在实例列表。请在此页从同一来源进入克隆页，核对复制选项后继续')
  if (replaceList) check(command.op === 'scan' && path === LIST, '原实例列表已切换，请核对页面后继续')
  if (replaceList && info.discarded) {
    check(sleepingList(info), '原实例列表状态已变化，请核对后继续')
    const started = Date.now()
    const page = await ask(await replaceList(info), command, undefined, cancelled)
    check(
      page.kind === 'list' && page.documentKey && page.documentAt && page.documentAt >= started - 1000,
      '未能确认新的来源列表文档，请核对页面后继续',
      '身份'
    )
    return page
  }
  if (replaceList && info.frozen) await reload(tab, { cancelled, expected: LIST })
  else if (path === LIST && command.op === 'scan')
    check(
      info.status === 'complete' && !info.discarded && !info.pendingUrl,
      '实例列表正在加载或跳转，请核对页面后继续'
    )
  check(!cancelled?.(), '操作已取消', '任务')
  check(path === LIST || path === CLONE, '请打开容器实例列表或克隆选机页')
  if (command.op === 'confirmOnce')
    check(
      Date.now() < Math.min(command.until, command.sourceUntil, command.expected.at + FRESH),
      '前台核实已超过提交时限，未派发创建，请核对官网',
      '任务'
    )
  const scanning = command.op === 'scan' || command.op === 'scanReady'
  let replaced = false
  // 清单在消息途中新冻结时脚本无法回信，不必等到整个操作超时。
  let rejectRead: ((error: Fault) => void) | undefined
  const blocked =
    path === LIST && command.op === 'scan'
      ? new Promise<never>((_, reject) => {
          rejectRead = reject
        })
      : undefined
  function changed(id: number, update: chrome.tabs.OnUpdatedInfo) {
    if (id !== tab) return
    if (update.status === 'loading' || update.url) replaced = true
    if (update.frozen || update.discarded)
      rejectRead?.(new Fault('网页', '读取实例列表时页面已休眠，请激活后继续'))
  }
  const bound = scanning || 'documentKey' in command
  if (bound) chrome.tabs.onUpdated.addListener(changed)
  let result: unknown
  try {
    const response = chrome.tabs.sendMessage(
      tab,
      { ...command, channel: 'watch-page' },
      documentId ? { documentId } : { frameId: 0 }
    )
    result = await limit(
      blocked ? Promise.race([blocked, response]) : response,
      command.op === 'scanReady' ? 2000 : 26000,
      '等待页面超时'
    )
  } catch (e) {
    if (command.op !== 'scanReady' || e instanceof Fault) cancel(tab)
    if (e instanceof Fault) throw e
    throw new Fault(
      '加载',
      scanning
        ? '此页还未连接扩展。点「读取当前页」刷新一次，之后打开侧栏会自动读取。'
        : '网页脚本未连接，请刷新 AutoDL 标签页后重试'
    )
  } finally {
    if (bound) chrome.tabs.onUpdated.removeListener(changed)
  }
  check(!replaced, '页面发生切换或刷新，请等待读取新页面', '加载')
  check(reply(result), '网页回复格式异常，请刷新 AutoDL 页面')
  if (!result.ok) throw new Fault(result.kind, result.message)
  return result.page
}
export async function waitTab(tab: number, kind: 'list' | 'clone', cancelled?: () => boolean) {
  const start = Date.now()
  let wake: (() => void) | undefined
  let changed = false
  function updated(id: number, change: chrome.tabs.OnUpdatedInfo) {
    if (id === tab && (change.url || change.status === 'complete')) {
      changed = true
      wake?.()
    }
  }
  chrome.tabs.onUpdated.addListener(updated)
  try {
    for (;;) {
      check(!cancelled?.(), '已取消', '任务')
      changed = false
      const t = await chrome.tabs.get(tab).catch(() => undefined)
      check(t, '受控标签页已关闭')
      if (t.url?.startsWith(SITE + '/')) {
        const path = new URL(t.url).pathname
        check(path !== '/login', '请在官网重新登录', '登录')
        if (t.status === 'complete' && path === (kind === 'list' ? LIST : CLONE)) return
      }
      check(Date.now() - start < 15000, '导航未完成，请核对页面', '加载')
      if (changed) continue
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
export async function openList(active = false, cancelled?: () => boolean, windowId?: number) {
  check(!cancelled?.(), '已取消', '任务')
  const tab = await chrome.tabs.create({ url: SITE + LIST, active, windowId })
  check(tab.id !== undefined, '无法打开新的实例列表')
  await waitTab(tab.id, 'list', cancelled)
  return tab.id
}
// 列表和选机页同一时间只刷新一个。新文档的就绪消息须先于队列处理，避免队列等待自身。
let waiting: ((sender: chrome.runtime.MessageSender) => boolean) | undefined
export function acceptDocument(sender: chrome.runtime.MessageSender) {
  return waiting?.(sender) === true
}
export async function reload(
  id: number,
  {
    previousDocument,
    cancelled,
    expected = CLONE,
    refreshList,
    activeUrl
  }: {
    previousDocument?: string
    cancelled?: () => boolean
    expected?: string
    refreshList?: boolean
    activeUrl?: string
  }
) {
  const { path, tab } = await tabInfo(id, expected === LIST && !activeUrl)
  check(path === expected, '待刷新标签已切换，请先核对网页')
  check(!tab.pendingUrl, '受控页面正在跳转，请核对网页', activeUrl ? '加载' : '网页')
  if (activeUrl) {
    check(
      tab.active && tab.url === activeUrl && tab.status === 'complete',
      '当前网页已切换或正在加载，请稍后重试',
      '加载'
    )
  } else if (expected === LIST)
    check(
      !tab.discarded && !tab.active && tab.status === 'complete' && (tab.frozen || refreshList),
      '原实例列表状态已变化，请激活列表后继续'
    )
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
    const requested = chrome.tabs.reload(id).catch(() => {
      throw new Fault('加载', '无法刷新网页，请检查当前标签页和网络后重试')
    })
    // 手动读页只短等。慢导航交给侧栏的完成事件继续，不让后台队列等待网络。
    const documentId = await limit(
      requested.then(() => loaded),
      activeUrl ? 2000 : 15000,
      '等待网页刷新超时'
    )
    check(!cancelled?.(), '操作已取消', '任务')
    const current = await tabInfo(id)
    check(current.path === expected, '刷新后页面发生变化，请重新核对')
    if (expected === LIST && !activeUrl)
      check(
        current.tab.status === 'complete' && !current.tab.discarded && !current.tab.pendingUrl,
        '实例列表仍在加载或跳转，请核对页面后继续'
      )
    if (activeUrl)
      check(
        current.tab.active &&
          current.tab.url === activeUrl &&
          current.tab.status === 'complete' &&
          !current.tab.pendingUrl,
        '刷新过程中页面已切换，请重新读取当前页',
        '加载'
      )
    return documentId
  } finally {
    interruptReload = undefined
    waiting = undefined
    chrome.tabs.onUpdated.removeListener(updated)
  }
}

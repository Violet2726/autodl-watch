import { CLONE, inventoryKey, sameList, type Guard } from '../domain'
import { account, context, documentAt, hostRows, inspectSafety } from './dom'
import { FRESH } from '../filters'

const warnings =
  '[role=dialog],[role=alert],[role=alertdialog],dialog,[aria-modal=true],.el-overlay,.el-message-box,.el-message,.el-notification,input[type=password],iframe,[id*=captcha i],[class*=captcha i]'
const relevantNode = '.machine-table,.filter-item,.user-info,.create-wrap .card > .value,' + warnings

// 只在后台已绑定的克隆页上运行。每次信号只唤醒一次，后台重新检查后才重新布防。
export function observeInventory(
  baseline: string,
  wake: () => void,
  deadline?: { due: number; run: () => void },
  guard?: Guard
) {
  let stopped = false
  const url = location.href
  const expires = documentAt() + FRESH
  let timer: ReturnType<typeof setTimeout> | undefined
  const observer = new MutationObserver((mutations) => {
    if (location.href !== url) return signal()
    let relevant = false
    for (const change of mutations) {
      const el = change.target.nodeType === 1 ? (change.target as Element) : change.target.parentElement
      let old = change.oldValue,
        value = change.target.nodeValue
      if (
        change.type === 'childList' &&
        change.addedNodes.length === 1 &&
        change.removedNodes.length === 1 &&
        change.addedNodes[0].nodeType === 3 &&
        change.removedNodes[0].nodeType === 3
      ) {
        old = change.removedNodes[0].nodeValue
        value = change.addedNodes[0].nodeValue
      }
      if (value != null && value === old) continue
      // 明确的库存文本变化只发一次信号。后台会读完整页面，不在观察器内再解析一遍。
      if (
        change.type === 'attributes' &&
        (change.attributeName === 'class' || change.attributeName === 'style') &&
        !el?.matches(warnings)
      )
        continue
      if (
        el?.closest('.user-info,.instanceID') ||
        (Date.now() <= expires &&
          value &&
          /^\s*\d+\s*\/\s*\d+\s*$/.test(value) &&
          el?.closest('.machine-table tbody td'))
      )
        return signal()
      if (el?.closest(relevantNode)) relevant = true
      if (relevant || change.type !== 'childList') continue
      relevant = [...change.addedNodes, ...change.removedNodes].some((node) => {
        if (node.nodeType !== 1) return false
        const elem = node as Element
        return elem.matches(relevantNode) || !!elem.querySelector(relevantNode)
      })
    }
    if (relevant) compare()
  })
  function signal() {
    if (stopped) return
    stop()
    wake()
  }
  function filterChanged(event: Event) {
    if (event.target instanceof window.Element && event.target.closest('.select-server .filter-item')) signal()
  }
  function stop() {
    stopped = true
    clearTimeout(timer)
    observer.disconnect()
    document.removeEventListener('change', filterChanged, true)
    window.removeEventListener('popstate', signal)
    window.removeEventListener('hashchange', signal)
    window.removeEventListener('offline', signal)
    window.removeEventListener('pageshow', compare)
  }
  function compare() {
    if (stopped) return
    try {
      if (location.pathname === CLONE && location.href === url) {
        inspectSafety()
        const c = context(guard?.account ?? '', guard)
        if (guard && (c.count !== guard.plan.count || !sameList(c.models, guard.plan.models))) return signal()
        if (guard)
          void account().then((key) => {
            if (key !== guard.account) signal()
          }, signal)
        // 过期后监听安全事件，保留原截止时间，不再把旧行当作新库存。
        if (Date.now() > expires || inventoryKey(hostRows(c).map((x) => x.host)) === baseline) return
      }
    } catch {
      // 空表、弹窗及异步切页交给正常读表链路检查，不把异常当成有库存。
    }
    signal()
  }
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    characterDataOldValue: true,
    attributes: true,
    attributeFilter: [
      'aria-disabled',
      'disabled',
      'aria-checked',
      'aria-busy',
      'hidden',
      'aria-hidden',
      'class',
      'style'
    ]
  })
  document.addEventListener('change', filterChanged, true)
  window.addEventListener('popstate', signal)
  window.addEventListener('hashchange', signal)
  window.addEventListener('offline', signal)
  window.addEventListener('pageshow', compare)
  // 填补后台刚完成快照到注册观察器之间的窗口。
  compare()
  // 使用单次计时器。主机表先变化时取消，下一轮由后台校验任务后再安排。
  function arm() {
    if (stopped || !deadline || !Number.isFinite(deadline.due)) return
    const left = deadline.due - Date.now()
    if (left > 0) {
      timer = setTimeout(arm, left)
      return
    }
    // 到期后后台先读一次当前表，再决定是否重载。
    stop()
    deadline.run()
  }
  arm()
  return stop
}

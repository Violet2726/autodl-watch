import { CLONE, inventoryKey } from '../domain'
import { inspectSafety, readClone } from './dom'

// 只在后台已绑定的克隆页上运行。每次信号只唤醒一次，后台重新检查后才重新布防。
export function observeInventory(baseline: string, wake: () => void, deadline?: { due: number; run: () => void }) {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const observer = new MutationObserver((mutations) => {
    if (
      mutations.some((change) => {
        const el = change.target.nodeType === 1 ? (change.target as Element) : change.target.parentElement
        // 替换等值纯文本没有改变库存。元素替换仍须核对，不能跳过禁用或选中状态。
        if (change.type === 'characterData' && change.oldValue === change.target.nodeValue) return false
        if (
          change.type === 'childList' &&
          change.addedNodes.length === 1 &&
          change.removedNodes.length === 1 &&
          change.addedNodes[0].nodeType === 3 &&
          change.removedNodes[0].nodeType === 3 &&
          change.addedNodes[0].nodeValue === change.removedNodes[0].nodeValue
        )
          return false
        if (
          el?.closest(
            '.machine-table,.filter-item,.user-info,.instanceID,[role=alert],[role=dialog],[aria-modal=true],.el-message,.el-overlay'
          )
        )
          return true
        if (change.type !== 'childList') return false
        const relevant =
          '.machine-table,[role=dialog],[role=alert],[role=alertdialog],[aria-modal=true],.el-overlay,.el-message,.el-notification,input[type=password],iframe'
        return [...change.addedNodes, ...change.removedNodes].some((node) => {
          if (node.nodeType !== 1) return false
          const elem = node as Element
          return elem.matches(relevant) || !!elem.querySelector(relevant)
        })
      })
    )
      compare()
  })
  function stop() {
    stopped = true
    clearTimeout(timer)
    observer.disconnect()
    window.removeEventListener('popstate', compare)
    window.removeEventListener('pageshow', compare)
  }
  function compare() {
    if (stopped) return
    try {
      if (location.pathname === CLONE) {
        inspectSafety()
        if (inventoryKey(readClone('').hosts) === baseline) return
      }
    } catch {
      // 空表、弹窗及异步切页交给正常读表链路检查，不把异常当成有库存。
    }
    stop()
    wake()
  }
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    characterDataOldValue: true,
    attributes: true,
    attributeFilter: ['aria-disabled', 'disabled', 'aria-checked', 'aria-busy', 'hidden']
  })
  window.addEventListener('popstate', compare)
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

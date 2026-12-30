import { CLONE, Fault, sameList, type Probe } from '../domain'
import { account, context, inventoryAt, hostRows, inspectSafety } from './dom'
import { FRESH } from '../filters'

const warnings =
  '[aria-live=assertive],[role=dialog],[role=alert],[role=alertdialog],dialog,[aria-modal=true],.el-overlay,.el-message-box,.el-message,.el-notification,input[type=password],iframe,[id*=captcha i],[class*=captcha i]'
const relevantNode = '.machine-table,.filter-item,.user-info,.create-wrap .card > .value,' + warnings

// 只在后台已绑定的克隆页上运行。每次信号只唤醒一次，后台重新检查后才重新布防。
export function observeInventory(
  guard: Probe,
  wake: () => void,
  deadline?: { due: number; run: () => void }
) {
  let stopped = false
  const url = location.href
  const expires = inventoryAt() + FRESH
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
      if (change.type === 'attributes' && el?.matches('button.refresh-inventory')) continue
      // 明确的库存文本变化只发一次信号。后台会读完整页面，不在观察器内再解析一遍。
      if (
        change.type === 'attributes' &&
        (change.attributeName === 'class' || change.attributeName === 'style') &&
        !el?.matches(warnings + ',label[role=radio],input[type=radio],.is-disabled') &&
        !el?.closest('.machine-table tbody,.filter-item') &&
        !change.oldValue?.includes('is-disabled')
      )
        continue
      const stock = value && /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(value)
      if (stock && el?.closest('.machine-table tbody td')) {
        if (Date.now() >= expires) continue
        const free = Number(stock[1]),
          total = Number(stock[2])
        // 已确认本轮不存在可选主机。单纯的不足量变化不可能产生新候选。
        if (total > 0 && total <= 64 && free <= total && free < guard.plan.count) continue
        return signal()
      }
      if (el?.closest('.user-info,.instanceID')) return signal()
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
    if (event.target instanceof window.Element && event.target.closest('.select-server .filter-item'))
      signal()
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
        const c = context(guard.account, guard)
        if (
          c.count !== guard.plan.count ||
          !c.counts?.includes(c.count) ||
          !sameList(c.models, guard.plan.models)
        )
          return signal()
        void account().then((key) => {
          if (key !== guard.account) signal()
        }, signal)
        // 监听只在无匹配候选时启用。接管窗口和整表替换只查是否变得可选，无需回传整表基线。
        if (Date.now() >= expires || !hostRows(c, { probe: guard }).rows.length) return
      }
    } catch (error) {
      // 缺货提示尚未消失时只等变更或原定截止时间，避免每次重新布防都立即唤醒。
      if (error instanceof Fault && error.kind === '库存') return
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
    attributeOldValue: true,
    attributeFilter: [
      'aria-disabled',
      'disabled',
      'aria-checked',
      'aria-busy',
      'aria-live',
      'aria-modal',
      'role',
      'inert',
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

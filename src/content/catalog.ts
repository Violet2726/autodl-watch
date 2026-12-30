import { CLONE, type Catalog } from '../domain'
import { account, context } from './dom'

// 只发布已渲染的型号和地区。库存汇总变化不重复发事件，不触碰任何网页控件。
export function observeCatalog(announce: (item: Catalog) => void) {
  let last = '',
    timer: ReturnType<typeof setTimeout> | undefined,
    generation = 0
  async function read() {
    timer = undefined
    if (location.pathname !== CLONE) {
      last = ''
      return
    }
    const version = ++generation
    try {
      const accountKey = await account()
      if (version !== generation || location.pathname !== CLONE) return
      const { choices, region } = context(accountKey)
      const signature = JSON.stringify([accountKey, region, choices])
      if (signature !== last) {
        last = signature
        announce({ account: accountKey, region, choices, at: Date.now() })
      }
    } catch {
      /* SPA 异步渲染期间不发布残缺的选项。 */
    }
  }
  function schedule() {
    clearTimeout(timer)
    timer = setTimeout(() => void read(), 100)
  }
  const observer = new MutationObserver((events) => {
    if (location.pathname !== CLONE) {
      last = ''
      return
    }
    if (
      (!last && timer === undefined) ||
      events.some((m) => {
        const el = m.target.nodeType === 1 ? (m.target as Element) : m.target.parentElement
        if (el?.closest('.user-info,.filter-item,.instanceID')) return true
        // 文本替换是表内最常见的更新，不为每个 MutationRecord 复制节点集合。
        for (let i = 0; i < m.addedNodes.length; i++) {
          const node = m.addedNodes[i]
          if (node.nodeType !== 1) continue
          const item = node as Element
          if (
            item.matches('.select-server,.filter-item,.user-info') ||
            item.querySelector('.st-checkbox,.user-info')
          )
            return true
        }
        return false
      })
    )
      schedule()
  })
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['aria-checked']
  })
  if (location.pathname === CLONE) schedule()
  return () => {
    ++generation
    clearTimeout(timer)
    observer.disconnect()
  }
}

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
        return (
          el?.closest('.user-info,.filter-item,.instanceID') ||
          [...m.addedNodes].some(
            (n) =>
              n.nodeType === 1 &&
              ((n as Element).matches('.select-server,.filter-item,.user-info') ||
                !!(n as Element).querySelector('.st-checkbox,.user-info'))
          )
        )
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

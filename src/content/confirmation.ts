import { check, CLONE, Fault, type Command } from '../domain'
import { hourly, versionOK } from '../filters'
import { all, compact, enabled, exact, inspectSafety, one, stockNotice, visibleDialogs } from './dom'

type Confirm = Extract<Command, { op: 'confirmOnce' }>
const boxSelector = '.el-overlay.is-message-box > .el-message-box[aria-modal=true][aria-label=dialog]'

// 仅匹配有样本依据的整条文案和型号。费用、条款和其他型号交由本人处理。
function permitted(text: string, cmd: Confirm) {
  const normalized = text.replaceAll('（', '(').replaceAll('）', ')').replaceAll('，', ',').replace(/。$/, '')
  const { gpu, vram, cuda, driver } = cmd.expected
  if (!versionOK(driver, '') || /^99(?:\.|$)/.test(cuda)) return false
  if (normalized === '您当前选择的为Ada架构的GPU(40系列、H800等),该架构的GPU需使用CUDA11.3及以上版本的CUDA')
    return ((gpu === 'RTX 4090' && vram === 24) || (gpu === 'vGPU-32GB' && vram === 32)) && versionOK(cuda, '11.3')
  return (
    normalized === '您当前选择的为Blackwell架构的GPU(如50系列等),该架构的GPU需使用CUDA12.8及以上版本的CUDA' &&
    gpu === 'RTX 5090' &&
    vram === 32 &&
    versionOK(cuda, '12.8')
  )
}

export function continueButton(box: HTMLElement, cmd: Confirm) {
  const unknown = '无法确认这是本次创建弹窗，请在官网核对，未自动继续'
  check(all(document, '.el-overlay').length === 1 && box.matches(boxSelector), unknown)
  const message = one(box, ':scope > .el-message-box__content .el-message-box__message', '确认说明')
  const actions = one(box, ':scope > .el-message-box__btns', '创建弹窗操作区')
  const confirm = exact(actions, ':scope > button[type=button]', '继续')
  const buttons = all(actions, ':scope > button[type=button]')
  check(
    buttons.length === 2 &&
      buttons[1] === confirm &&
      compact(buttons[0]) === '重新选择' &&
      enabled(buttons[0]) &&
      all(box, 'button,[role=button]').every(
        (e) => buttons.includes(e) || e.matches('button.el-message-box__headerbtn[type=button][aria-label=Close]')
      ) &&
      !all(box, 'a,input,textarea,select,[role=checkbox],[role=radio],iframe,form,[contenteditable=true]')
        .length &&
      compact(box) === compact(message) + compact(buttons[0]) + '继续' &&
      all(actions, 'button.el-button--primary').length === 1 &&
      confirm.matches('.el-button--primary') &&
      enabled(confirm),
    unknown
  )
  const h = cmd.expected
  check(
    hourly(h, cmd.plan.count) !== null && cmd.plan.models.includes(h.gpu) && permitted(compact(message), cmd),
    '型号、兼容提示或费用与授权范围不符，请在官网核对，未自动继续',
    '权限'
  )
  return confirm
}

export function onTakeover(intervene: () => void) {
  const events = ['pointerdown', 'keydown', 'pagehide', 'visibilitychange', 'popstate', 'hashchange'] as const
  const manualClick = (event: MouseEvent) => {
    if (event.isTrusted) intervene()
  }
  window.addEventListener('click', manualClick, true)
  for (const event of events) window.addEventListener(event, intervene, true)
  window.addEventListener('blur', intervene)
  return () => {
    window.removeEventListener('click', manualClick, true)
    for (const event of events) window.removeEventListener(event, intervene, true)
    window.removeEventListener('blur', intervene)
  }
}
// 先监听再点击。首个弹窗被撤换、页面切换或人接管后，不接受后来的弹窗。
export function waitForPrompt(signal: AbortSignal, deadline: number, click: () => void) {
  return new Promise<HTMLElement>((resolve, reject) => {
    const previous = new Set(document.querySelectorAll('.el-message-box'))
    const original = location.href
    let first: HTMLElement | undefined
    let firstText = ''
    let finished = false
    const observer = new MutationObserver(probe)
    const timer = setTimeout(
      () => finish(new Fault('任务', '未等到可核实的二次确认，请检查官网')),
      Math.max(0, deadline - Date.now())
    )
    const stop = onTakeover(intervene)
    function intervene() {
      finish(new Fault('任务', '已切换页面或用户接管，未自动确认'))
    }
    function finish(value: HTMLElement | Error) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      observer.disconnect()
      signal.removeEventListener('abort', intervene)
      stop()
      if (value instanceof Error) reject(value)
      else resolve(value)
    }
    function probe(changes: MutationRecord[] = []) {
      if (finished) return
      try {
        check(
          !signal.aborted &&
            document.visibilityState === 'visible' &&
            location.pathname === CLONE &&
            location.href === original &&
            Date.now() < deadline,
          '页面、任务或确认时限变化，请核对官网',
          '任务'
        )
        const dialogs = visibleDialogs()
        check(dialogs.length <= 1, '出现多个弹窗，未自动确认')
        for (const m of changes) {
          for (const node of m.removedNodes)
            if (node.nodeType === 1) {
              const e = node as Element
              check(
                !e.matches('.el-message-box,[role=dialog],.el-overlay') &&
                  !e.querySelector('.el-message-box,[role=dialog]'),
                '弹窗已撤换，未自动确认'
              )
            }
        }
        if (first) check(dialogs[0] === first, '弹窗已变化，未自动确认')
        if (!dialogs.length) {
          if (all(document, '.el-overlay.is-message-box').length === 1) return
          try {
            inspectSafety()
          } catch (e) {
            if (!(e instanceof Fault && e.kind === '加载')) throw e
          }
          return
        }
        const box = dialogs[0]
        check(box.matches(boxSelector) && !previous.has(box), '出现无关或先前的弹窗，未自动确认')
        first = box
        inspectSafety(box)
        const message = all(box, '.el-message-box__message')
        if (message.length) {
          const text = compact(message[0])
          check(!firstText || firstText === text, '确认内容已变化，请在官网核对')
          firstText = text
        }
        if (!all(box, ':scope > .el-message-box__btns button').length) return
        finish(box)
      } catch (error) {
        finish(error instanceof Error ? error : new Fault('网页', '请在官网核实二次确认'))
      }
    }
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'aria-hidden', 'hidden', 'aria-modal']
    })
    signal.addEventListener('abort', intervene, { once: true })
    try {
      check(!signal.aborted && Date.now() < deadline, '已取消或超时，未点击创建', '任务')
      click()
      probe(observer.takeRecords())
    } catch (e) {
      finish(e instanceof Error ? e : new Fault('任务', '创建时出现异常，请核对官网'))
    }
  })
}

// 「继续」回执不等待平台网络。只补充本页紧随其后的提示，不凭提示解除提交锁。
export function observeOrderNotice(report: (kind: 'stock' | 'error') => void) {
  const url = location.href
  const observer = new MutationObserver(probe)
  const timer = setTimeout(stop, 8000)
  function stop() {
    clearTimeout(timer)
    observer.disconnect()
    window.removeEventListener('pagehide', stop)
  }
  function probe() {
    if (location.href !== url) return stop()
    const alerts = all(document, '.el-message,.el-notification,[role=alert]')
    const lost = alerts.some(stockNotice)
    if (!lost && !alerts.some((e) => e.matches('.el-message--error,.el-notification--error'))) return
    stop()
    report(lost ? 'stock' : 'error')
  }
  window.addEventListener('pagehide', stop, { once: true })
  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  probe()
}

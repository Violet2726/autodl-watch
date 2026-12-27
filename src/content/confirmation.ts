import { check, CLONE, Fault } from '../domain'
import { account, all, enabled, exact, inspectSafety, one, visibleDialogs } from './dom'

// 只识别本次创建弹窗及其操作区，不根据提示正文、架构或 CUDA 版本判断。
export function continueButton(box: HTMLElement) {
  inspectSafety(box)
  const unknown = '创建弹窗结构或按钮异常，未点击「继续」'
  check(
    all(document, '.el-overlay').length === 1 &&
      box.matches('.el-overlay.is-message-box > .el-message-box[aria-modal=true][aria-label=dialog]'),
    unknown
  )
  const actions = one(box, ':scope > .el-message-box__btns', '创建弹窗操作区')
  const confirm = exact(actions, ':scope > button[type=button]', '继续')
  const buttons = all(actions, ':scope > button[type=button]')
  check(
    buttons.length <= 2 &&
      all(box, 'button,[role=button]').every(
        (e) => buttons.includes(e) || e.matches('button.el-message-box__headerbtn[type=button][aria-label=Close]')
      ) &&
      all(box, 'input,textarea,select,[role=checkbox],[role=radio],iframe,form,[contenteditable=true]').length ===
        0 &&
      all(actions, 'button.el-button--primary').length === 1 &&
      confirm.matches('.el-button--primary') &&
      enabled(confirm),
    unknown
  )
  return confirm
}

// 只监听当前文档中本次创建引发的首个弹窗；超时、换页、人工介入均不得补点。
export function waitForPrompt(signal: AbortSignal, deadline: number) {
  type Prompt = { box: HTMLElement; button: HTMLElement; current: string }
  return new Promise<Prompt>((resolve, reject) => {
    let first: HTMLElement | undefined
    const observer = new MutationObserver(probe)
    const timer = setTimeout(
      () => finish(new Fault('任务', '未等到可核实的二次确认，请检查官网')),
      Math.max(0, deadline - Date.now())
    )
    const events = ['pointerdown', 'keydown', 'pagehide', 'visibilitychange'] as const
    function intervene() {
      finish(new Fault('任务', '已切换页面或用户接管，未自动确认'))
    }
    function finish(value: Prompt | Error) {
      clearTimeout(timer)
      observer.disconnect()
      signal.removeEventListener('abort', intervene)
      for (const type of events) window.removeEventListener(type, intervene, true)
      if (value instanceof Error) reject(value)
      else resolve(value)
    }
    async function probe() {
      try {
        check(
          !signal.aborted &&
            document.visibilityState === 'visible' &&
            location.pathname === CLONE &&
            Date.now() < deadline,
          '页面、任务或确认时限变化',
          '任务'
        )
        const dialogs = visibleDialogs()
        check(dialogs.length <= 1, '出现多个弹窗，未自动确认')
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
        first = box
        if (
          box.matches('.el-overlay.is-message-box > .el-message-box') &&
          !all(box, ':scope > .el-message-box__btns button').length
        )
          return
        const button = continueButton(box)
        observer.disconnect()
        // 账号复核期间仍保留用户接管、取消和超时监听。
        const current = await account()
        finish({ box, button, current })
      } catch (error) {
        finish(error instanceof Error ? error : new Fault('网页', '未能核实二次确认'))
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
    for (const type of events) window.addEventListener(type, intervene, true)
    probe()
  })
}

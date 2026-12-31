import {
  check,
  Fault,
  BeforeClick,
  CLONE,
  LIST,
  CREATE_PROMPT,
  sameList,
  type Command,
  type Guard,
  type Host,
  type Page
} from '../domain'
import { FRESH, hourly, modelChanges, reasons, verifyQuote, sameOffer, sameMachine } from '../filters'
import { continueButton, waitForPrompt } from './confirmation'
import {
  account,
  accountLabel,
  all,
  compact,
  context,
  inventoryAt,
  loadingSelector,
  markInventory,
  memberRate,
  price,
  enabled,
  exact,
  gpuLabelsReady,
  gpuOptions,
  hostRows,
  inspectSafety,
  one,
  options,
  readClone,
  readList,
  listReady,
  tableMatches,
  sourceRows,
  sourceDisk,
  summary,
  txt,
  unique,
  visible,
  loading
} from './dom'

function active(signal: AbortSignal) {
  check(!signal.aborted, '操作已取消', '任务')
}
// 只对相关 DOM 变化响应。上限超时与静默窗口分开，避免把点击后的旧行当作新结果。
export function until(
  test: () => boolean,
  signal: AbortSignal,
  timeout = 9000,
  quiet: number | ((records?: MutationRecord[]) => number | undefined) = 100,
  scope: Node = document.body,
  label: string | Fault = '页面',
  readyOnMutation = false
) {
  active(signal)
  const page = scope === document.body
  if (page && test()) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>,
      done = false
    let urgent = false
    // 网页就绪由 DOM 变化唤醒，定时器只补查没有 DOM 事件的变化。
    // 选机区内的连续变化仍要等最后一次更新稳定后再读取。
    const observer = new MutationObserver((records) => {
      // 登录、库存解禁等有明确 DOM 条件的变化直接检查，不等后台计时器。
      if (readyOnMutation) {
        try {
          active(signal)
          if (test()) finish()
        } catch (error) { finish(error) }
      } else if (!urgent) changed(page, records)
    })
    const limit = setTimeout(
      () => finish(label instanceof Fault ? label : new Fault('加载', label + '响应超时，未继续操作')),
      timeout
    )
    const cancel = () => finish(new Fault('任务', '操作已取消'))
    function finish(error?: unknown) {
      if (done) return
      done = true
      observer.disconnect()
      clearTimeout(timer)
      clearTimeout(limit)
      signal.removeEventListener('abort', cancel)
      if (error) reject(error)
      else resolve()
    }
    function changed(early = false, records?: MutationRecord[]) {
      let delay: number | undefined
      try {
        delay = early ? 40 : typeof quiet === 'number' ? quiet : quiet(records)
        if (delay === 0) {
          active(signal)
          if (test()) return finish()
          delay = 100
        }
      } catch (error) {
        return finish(error)
      }
      if (delay === undefined) return
      clearTimeout(timer)
      urgent = early
      timer = setTimeout(() => {
        try {
          active(signal)
          if (test()) finish()
          else changed()
        } catch (e) {
          finish(e)
        }
      }, delay)
    }
    observer.observe(scope, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-checked', 'disabled', 'aria-disabled', 'aria-busy', 'hidden', 'aria-hidden', 'class', 'style']
    })
    signal.addEventListener('abort', cancel, { once: true })
    changed()
  })
}
function safeClick(
  node: HTMLElement,
  signal: AbortSignal,
  dialog: boolean | HTMLElement = false,
  deadline?: number
) {
  active(signal)
  inspectSafety(dialog)
  check(
    node.isConnected &&
      visible(node) &&
      enabled(node) &&
      getComputedStyle(node).pointerEvents !== 'none' &&
      !node.closest('a,form') &&
      !node.matches('button:not([type=button])'),
    '控件不可用或类型已变'
  )
  // DOM 与样式核实本身可能耗尽最后的有效期。两个付费按钮都在调用前最后检查。
  if (deadline !== undefined) check(Date.now() < deadline, '已过确认时限，未继续点击', '任务')
  active(signal)
  node.click()
}
function hover(element: HTMLElement, show: boolean) {
  for (const type of show ? ['mouseenter', 'mouseover'] : ['mouseout', 'mouseleave'])
    element.dispatchEvent(new MouseEvent(type, { view: window, bubbles: type === 'mouseover' || type === 'mouseout' }))
}
async function scanList(key: string, diskFor: string, signal: AbortSignal) {
  const rows = sourceRows()
  const initial = rows.find(({ source }) => source.id === diskFor)
  if (!initial || initial.source.status !== '已关机') return readList(key, rows)
  const button = exact(initial.spec, 'button[type=button]', '查看详情')
  check(enabled(button), '源实例详情不可用，请在官网核对')
  const owner = accountLabel()
  let diskGB: number | undefined
  try {
    hover(button, true)
    await until(
      () => {
        inspectSafety(false, true)
        check(button.isConnected && accountLabel() === owner, '来源行或账号已切换，请重新读取', '身份')
        if (loading()) return false
        diskGB = sourceDisk(button)
        return diskGB !== undefined
      },
      signal,
      3500,
      120,
      document.body,
      new Fault('加载', '源数据盘详情未返回有效容量，请悬停官网「查看详情」核对后重试')
    )
    active(signal)
    const checked = sourceRows()
    const current = checked.find((r) => r.source.id === diskFor)
    check(
      current &&
        current.spec.contains(button) &&
        current.source.status === '已关机' &&
        accountLabel() === owner &&
        diskGB &&
        sourceDisk(button) === diskGB,
      '无法确认数据盘属于当前来源，请重新读取',
      '身份'
    )
    current.source.diskGB = diskGB
    return readList(key, checked)
  } finally {
    hover(button, false)
  }
}
async function enter(g: Guard, signal: AbortSignal) {
  const find = (rows = sourceRows()) => {
    const r = unique(
      rows.filter((x) => x.source.id === g.sourceId),
      '源实例'
    )
    check(
      r.source.status === '已关机' && r.source.region === g.plan.region,
      '源实例必须已关机且在指定地区',
      '身份'
    )
    return r
  }
  const initial = sourceRows()
  const before = readList(g.account, initial)
  const button = exact(find(initial).actions, 'button[aria-controls]', '更多')
  const id = button.getAttribute('aria-controls')
  check(id && /^dropdown-menu-[\w-]+$/.test(id), '未找到归属菜单')
  const dropdown = button.closest<HTMLElement>('.el-dropdown')
  check(dropdown && button.getAttribute('aria-haspopup') === 'list' && enabled(button), '更多菜单结构变化')
  active(signal)
  inspectSafety()
  // AutoDL 的菜单由指针进入触发，button.click() 本身不会打开它。
  for (const el of [dropdown, button]) {
    el.dispatchEvent(new MouseEvent('mouseenter', { view: window }))
  }
  button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, view: window }))
  await until(
    () => !!document.getElementById(id) && visible(document.getElementById(id)!),
    signal,
    5000,
    120,
    document.body,
    '更多菜单'
  )
  check(exact(find().actions, 'button[aria-controls]', '更多') === button, '源实例行已变化')
  const menu = one(document, 'ul.el-dropdown-menu#' + CSS.escape(id), '源实例菜单')
  const item = exact(menu, 'li > span', '克隆实例').parentElement!
  check(
    item.getAttribute('aria-disabled') === 'false' && /^克隆实例新?$/.test(compact(item)),
    '克隆入口不可用'
  )
  safeClick(item, signal)
  await until(
    () => all(document, '[role=dialog].copy-dialog').length === 1,
    signal,
    5000,
    150,
    document.body,
    '克隆弹窗'
  )
  function dialog() {
    inspectSafety(true)
    const root = one(document, '[role=dialog].copy-dialog', '克隆弹窗')
    exact(root, '.el-dialog__title', '克隆实例')
    check(
      txt(root).includes('克隆后源实例不受影响') &&
        Number(compact(root).match(/今天剩余克隆次数：(\d+)次/)?.[1]) > 0,
      '请核对当日剩余克隆次数',
      '权限'
    )
    const disk = (s: string) => {
      const label = exact(root, 'label', s)
      const input = unique([...label.querySelectorAll<HTMLInputElement>('input[type=checkbox]')], s)
      return { label, input }
    }
    const sys = disk('系统盘'),
      data = disk('数据盘')
    const sparse = one(root, '.el-switch[role=switch]', '稀疏文件优化开关')
    const sparseInput = unique(
      [...sparse.querySelectorAll<HTMLInputElement>('input[type=checkbox]')],
      '稀疏文件优化'
    )
    check(
      txt(root).includes('优化稀疏文件拷贝') &&
        sparse.getAttribute('aria-checked') === 'false' &&
        !sparseInput.checked &&
        root.querySelectorAll('input[type=checkbox]').length === 3,
      '请核对克隆选项，关闭优化稀疏文件拷贝后重新开始',
      '配置'
    )
    check(
      sys.input.checked && sys.input.disabled && !data.input.disabled && all(root, 'label').length === 2,
      '磁盘选项发生变化'
    )
    check(
      all(root, '.el-dialog__footer button').length === 2 &&
        !!exact(root, '.el-dialog__footer button', '取消'),
      '按钮结构已变'
    )
    return { root, data }
  }
  let d = dialog()
  if (d.data.input.checked !== g.plan.copy) {
    safeClick(d.data.label, signal, true)
    await until(() => dialog().data.input.checked === g.plan.copy, signal)
  }
  check((await account()) === g.account, '账号显示发生变化', '身份')
  find()
  d = dialog()
  check(d.data.input.checked === g.plan.copy && Date.now() < g.until, '磁盘选项不符或已超时')
  safeClick(exact(d.root, '.el-dialog__footer button', '继续'), signal, true)
  return before
}
async function settled(signal: AbortSignal, quiet: number | (() => number) = 650) {
  const scope = one(document, '.select-server', '选机区')
  let started = false
  await until(
    () =>
      !all(scope, loadingSelector).length &&
      all(scope, '.machine-table table.el-table__body').length === 1,
    signal,
    10000,
    () => {
      // 只认表内加载从出现到消失。没有这组信号时仍需防止沿用旧筛选的行。
      if (loading('.machine-table')) {
        started = true
        return 950
      }
      return started ? 0 : typeof quiet === 'number' ? quiet : quiet()
    },
    scope
  )
  inspectSafety()
}
function assertCriteria(g: Guard, c = context(g.account, g)) {
  check(
    c.count === g.plan.count && c.counts?.includes(c.count) && sameList(c.models, g.plan.models),
    '网页筛选条件已变化，请恢复后继续或停止并重新配置',
    '配置'
  )
  return c
}
async function configure(g: Extract<Command, { op: 'configure' }>, signal: AbortSignal) {
  const { plan } = g
  const owner = accountLabel()
  let c = context(g.account, g)
  const offered = () => plan.models.every((x) => c.choices.includes(x))
  if (!offered()) {
    // 选项可能分批挂载。只在缺少目标时等 DOM 信号，不能将合法的首批标签当成全部。
    await until(
      () => {
        inspectSafety(false, true)
        check(accountLabel() === owner, '等待型号期间账号变化', '身份')
        if (loading() || !gpuLabelsReady()) return false
        c = context(g.account, g)
        return offered()
      },
      signal,
      2500,
      2500,
      document.body,
      new Fault('配置', '未等到该地区的目标型号，请核对网页选项'),
      true
    )
    active(signal)
  }
  check(c.counts?.includes(plan.count), '该卡数在官网不可选，请停止并调整卡数', '配置')
  if (!plan.extraPage && c.count === plan.count && sameList(c.models, plan.models)) return
  const amount = unique(
    options('GPU数量:').filter((x) => txt(x.label) === String(plan.count)),
    'GPU 卡数'
  )
  if (!amount.input.checked) {
    safeClick(amount.label, signal)
    await settled(signal)
    c = context(g.account, g)
    check(c.count === plan.count, '网页未应用卡数', '配置')
  }
  // 先加后减，防止短暂清空全部型号。
  for (const name of modelChanges(c.models, plan.models)) {
    check(accountLabel() === owner, '切换型号期间账号变化，已停止操作', '身份')
    if (c.models.includes(name) === plan.models.includes(name)) continue
    const o = unique(
      gpuOptions().filter((x) => x.input.value === name),
      'GPU 型号'
    )
    check(enabled(o.input), '该型号已禁用', '配置')
    // 只接受表内新编号或表内可见的加载开始及结束。勾选框本身不代表库存更新。
    const machineIds = () => all(document, '.machine-table tbody .machineId').map(txt)
    const previous = new Set(machineIds())
    safeClick(o.label, signal)
    await settled(signal, () => {
      const ids = machineIds()
      return previous.size && ids.length >= previous.size &&
        ids.every((id) => /^[A-Za-z0-9-]+机$/.test(id)) && ids.some((id) => !previous.has(id)) ? 100 : 950
    })
    c = context(g.account, g)
    check(
      c.models.includes(name) === plan.models.includes(name),
      '网页未应用型号',
      '配置'
    )
  }
  if (plan.extraPage && Date.now() < inventoryAt() + FRESH && !hostRows(assertCriteria(g), { probe: g }).rows.length) {
    const body = one(document, '.machine-table .el-table__body-wrapper', '主机滚动区域')
    if (body.scrollHeight > body.clientHeight && body.scrollTop + body.clientHeight < body.scrollHeight - 2) {
      active(signal)
      body.scrollTop = body.scrollHeight
      await settled(signal, 1100)
    }
  }
}
// 只识别官网 GPU 数量旁的独立按钮。存在疑似控件但结构异常时，不能改用整页刷新绕过。
function inventoryButton() {
  const items = document.querySelectorAll<HTMLElement>('.create-wrap .select-server .refresh-inventory')
  if (!items.length) return
  const button = unique([...items], '刷新库存')
  const group = button.parentElement
  check(
    group?.matches('.filter-item') &&
      txt(one(group, ':scope > .filter-label', '库存刷新所属栏')) === 'GPU数量:' &&
      button.matches('button[type=button]') &&
      !button.closest('form,a') &&
      visible(button) &&
      txt(button) === '刷新库存',
    '无法唯一核实官网刷新库存按钮，已停止操作'
  )
  return button
}

type Reload = Extract<Command, { op: 'reloadCheck' }>

async function refreshInventory(g: Reload, button: HTMLElement, signal: AbortSignal) {
  const table = one(document, '.create-wrap .select-server .machine-table', '主机表')
  const owner = accountLabel(),
    url = location.href
  const verify = () => {
    check(
      button.isConnected && table.isConnected && location.href === url && accountLabel() === owner,
      '刷新库存期间选机页或账号发生变化',
      '身份'
    )
    check(Date.now() < g.until, '已超过操作时限', '任务')
  }
  // 冷却不阻塞库存变化。出现可选候选时直接交还后台，避免刷新掉刚出现的卡。
  const ready = () => enabled(button) && button.getAttribute('aria-busy') !== 'true' && getComputedStyle(button).pointerEvents !== 'none'
  if (!ready()) {
    let found: ReturnType<typeof readClone> | undefined
    await until(() => {
      inspectSafety(false, true)
      verify()
      if (loading()) return false
      if (ready()) return true
      if (Date.now() >= inventoryAt() + FRESH) return false
      const probe = readClone(g.account, g, { probe: g })
      if (probe.hosts.length) found = probe
      return !!found
    }, signal, 9000, 1500, document.body, new Fault('加载', '官网刷新库存仍不可用，等待控件恢复'), true)
    active(signal)
    verify()
    inspectSafety()
    check(inventoryButton() === button, '刷新库存按钮已更换')
    if (found) return found
    if (Date.now() < inventoryAt() + FRESH) {
      const probe = readClone(g.account, g, { probe: g })
      if (probe.hosts.length) return probe
    }
  }
  assertCriteria(g)
  check(ready(), '官网刷新控件状态已变化', '加载')
  const at = Date.now()
  // 先监听再点击。必须看到本表加载并结束，单独按钮变灰、恢复、汇总变化都不足以续期。
  await new Promise<void>((resolve, reject) => {
    let started = false,
      busy = false
    const observer = new MutationObserver(checkTable)
    const timer = setTimeout(
      () => finish(new Fault('加载', '未确认官网库存刷新完成，本轮未采用原表')),
      8000
    )
    function cancel() {
      finish(new Fault('任务', '库存刷新已取消'))
    }
    function finish(error?: unknown) {
      observer.disconnect()
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (error) reject(error)
      else resolve()
    }
    function checkTable() {
      try {
        active(signal)
        verify()
        inspectSafety(false, true)
        if (button.getAttribute('aria-busy') === 'true') busy = true
        if (loading('.machine-table')) started = true
        else if (started && busy && !loading()) finish()
      } catch (error) {
        finish(error)
      }
    }
    observer.observe(document.body, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['aria-busy', 'hidden', 'style', 'class']
    })
    signal.addEventListener('abort', cancel, { once: true })
    try {
      safeClick(button, signal, false, g.until)
      checkTable()
    } catch (error) {
      finish(error)
    }
  })
  active(signal)
  verify()
  inspectSafety()
  check(inventoryButton() === button && document.readyState === 'complete', '选机页正在跳转', '加载')
  assertCriteria(g)
  check(Date.now() >= at && Date.now() - at < FRESH, '刷新库存超时或时间异常', '加载')
  markInventory(table, at)
  return true
}

function selectedRow(id: string) {
  const labels = all(document, '.machine-table tbody label[role=radio][aria-checked=true]')
  if (labels.length !== 1 || !labels[0].querySelector('input[type=radio]:checked')) return
  const row = labels[0].closest('tr')
  if (row && txt(one(row, '.machineId', '已选主机编号')) === id) return row
}
const QUOTE_QUIET = 120
// 报价可能分批重绘。只忽略刷新按钮及其他行，替换目标行或整份账单都要重新计时。
function quoteDelay(row: Element | null) {
  return (records?: MutationRecord[]) => {
    if (row?.isConnected && records?.every(({ target }) => {
      const el = target.nodeType === 1 ? (target as Element) : target.parentElement
      if (el?.closest('.filter-item > button.refresh-inventory')) return true
      const other = el?.closest('.machine-table tbody tr')
      return other?.isConnected && other !== row
    })) return
    return QUOTE_QUIET
  }
}
type Selection = Extract<Command, { op: 'select' | 'recheck' | 'confirmOnce' }>
async function selectHost(g: Selection, h: Host, signal: AbortSignal) {
  const c = assertCriteria(g)
  const [target] = hostRows(c, { target: h.id }).rows
  check(target && target.host.enabled && target.host.free >= g.plan.count, '候选主机已不可选或空闲不足', '库存')
  check(
    sameMachine(h, target.host) &&
      !reasons(h, g.plan, Date.now()).length &&
      !reasons(target.host, g.plan, Date.now()).length,
    '主机规格、时间或筛选条件发生变化',
    '配置'
  )
  // 网页可能整块复制旧账单，稍后才更新日费。预选时只省去点击，核价规则保持一致。
  const row = target.label.closest('tr')
  const scope = one(document, '.create-wrap', '创建区域')
  if (!target.host.selected) safeClick(target.label, signal, false, Math.min(g.until, h.at + FRESH))
  else inspectSafety()
  await until(
    () => {
      const busy = loading()
      if (!busy && selectedRow(h.id)) return true
      inspectSafety(false, true)
      if (busy) return false
      const [current] = hostRows(assertCriteria(g), { target: h.id }).rows
      check(current && current.host.enabled && current.host.free >= g.plan.count,
        '点选时主机已不可用或空闲不足', '库存')
      return false
    },
    signal,
    10000,
    quoteDelay(row),
    scope,
    '主机选中'
  )
  check((await account()) === g.account, '账号显示发生变化', '身份')
  return selectedPage(g, h, signal)
}
async function selectedPage(g: Selection, h: Host, signal: AbortSignal) {
  const { page: final } = await checkedSelection(g, h, signal)
  const action = exact(document, '.pay-wrap .operation button', '创建并开机')
  check(
    action.matches('button[type=button]') && !action.closest('a,form') && enabled(action),
    '网页当前不允许创建，请人工检查',
    '网页'
  )
  return final
}
function preview(key: string, summary = false): Page {
  if (location.pathname === LIST) return readList(key)
  if (!all(document, '.machine-table table.el-table__body').length)
    return { ...context(key), hosts: [], loading: true, at: Date.now() }
  // 自动绑定只给任务页准备来源、筛选和行数。详情在查看主机时读取，交易从不使用这份预览。
  if (summary) {
    const body = one(document, '.machine-table table.el-table__body tbody', '主机表')
    return { ...context(key), hosts: [], scanned: body.children.length, at: Date.now() }
  }
  const page = readClone(key)
  return page.models.length && page.hosts.some((h) => !page.models.includes(h.gpu))
    ? { ...page, loading: true, hosts: [] }
    : page
}

export async function execute(cmd: Command, signal: AbortSignal): Promise<Page> {
  if (cmd.op === 'confirmOnce' || cmd.op === 'recheck') return checkAndSubmit(cmd, signal)
  // 只在刚读过的同一文档点选。控件、账号、库存与安全拦截在本次同步访问内核实。
  if (cmd.op === 'select') {
    check(!used.has(document), '此页面已尝试过创建，请核对订单并刷新后再开始', '任务')
    check((await account()) === cmd.account, '账号发生变化，未选机', '身份')
    active(signal)
    return selectHost(cmd, cmd.expected, signal)
  }
  // 旧文档可能仍卡在加载遮罩中。先核实页面、账号和选择范围，不能等旧表恢复才允许刷新。
  if (cmd.op === 'reloadCheck' && Date.now() - inventoryAt() >= FRESH && (!cmd.refresh || !inventoryButton())) {
    inspectSafety(false, true)
    const key = await account()
    active(signal)
    inspectSafety(false, true)
    const button = inventoryButton()
    if (button) {
      check(enabled(button) && button.getAttribute('aria-busy') !== 'true', '库存控件尚未就绪，暂不重载', '加载')
    }
    return { ...context(key, cmd), hosts: [], at: Date.now() }
  }
  if (cmd.op === 'reloadCheck') check(document.readyState === 'complete', '选机页尚未加载完成', '加载')
  if (cmd.op === 'scanReady') {
    inspectSafety()
    check(
      location.pathname === LIST ? listReady() : all(document, '.select-server .filter-item label').length,
      '页面尚未就绪',
      '加载'
    )
    const key = await account()
    active(signal)
    inspectSafety()
    return preview(key, cmd.summary)
  }
  await until(
    () => {
      if (all(document, '.navigator .user-info > div > span').some((node) => !!txt(node))) return true
      inspectSafety(false, true)
      return false
    },
    signal,
    7000,
    150,
    document.body,
    '登录状态',
    true
  )
  let emptySince: number | undefined
  await until(
    () => {
      const ready =
        !loading() &&
        (location.pathname === LIST
          ? listReady()
          : location.pathname === CLONE &&
            all(document, '.machine-table table.el-table__body').some((t) => !!t.querySelector('tbody')) &&
            gpuLabelsReady())
      if (!ready) {
        emptySince = undefined
        inspectSafety(false, true)
        return false
      }
      if (location.pathname !== LIST || document.querySelector('.el-table.instance-table tbody tr'))
        return true
      inspectSafety()
      emptySince ??= performance.now()
      return performance.now() - emptySince >= 1500
    },
    signal,
    12500,
    350,
    document.body,
    location.pathname === CLONE ? 'GPU 型号和主机表加载' : '实例列表加载',
    true
  )
  const key = await account()
  active(signal)
  inspectSafety()
  if (cmd.op === 'scan' && cmd.contextOnly) return { ...context(key), hosts: [], at: Date.now() }
  if (cmd.op === 'scan')
    return cmd.diskFor && location.pathname === LIST
      ? scanList(key, cmd.diskFor, signal)
      : preview(key)
  check(key === cmd.account && Date.now() < cmd.until, '账号发生变化或已超时', '身份')
  if (cmd.op === 'enter') {
    check(location.pathname === LIST, '实例列表已切换')
    return enter(cmd, signal)
  }
  if (cmd.op === 'configure') {
    await configure(cmd, signal)
    check((await account()) === key, '操作期间账号变化，请重新读取', '身份')
    active(signal)
    inspectSafety()
    // 整页尚未完成时只报告筛选已应用，不解析会在 load 时被替换的表行。
    if (document.readyState !== 'complete')
      return { ...assertCriteria(cmd), hosts: [], at: Date.now(), loading: true }
  }
  if (cmd.op === 'reloadCheck') {
    const button = inventoryButton()
    if (Date.now() < inventoryAt() + FRESH || !button || !cmd.refresh) {
      const probe = readClone(key, cmd, { probe: cmd })
      if (probe.hosts.length || cmd.refresh) assertCriteria(cmd, probe)
      if (!button || !cmd.refresh || ((cmd.refresh === 'expired' || probe.hosts.length) && Date.now() < inventoryAt() + FRESH)) return probe
    } else if (cmd.documentKey) {
      // 仅启动指令带有绑定文档键，日常监控绝不重设用户改动的条件。
      await configure({ ...cmd, op: 'configure' }, signal)
      check(await account() === key, '同步筛选期间账号变化', '身份')
      active(signal)
      inspectSafety()
    }
    const refreshed = await refreshInventory(cmd, button, signal)
    if (refreshed !== true) return refreshed
    if (cmd.plan.extraPage) await configure({ ...cmd, op: 'configure' }, signal)
    check((await account()) === key, '刷新期间账号变化', '身份')
    active(signal)
    inspectSafety()
  }
  const page = readClone(key, cmd, { probe: cmd, diagnostics: true })
  if (cmd.op === 'reloadCheck') page.refreshed = true
  assertCriteria(cmd, page)
  if (page.scanned) return page
  // 异步挂载或筛选后可能短暂显示空表、旧行。只等待 DOM，不再点击或刷新。
  emptySince = undefined
  await until(
    () => {
      inspectSafety(false, true)
      if (loading() || !document.querySelector('.machine-table table.el-table__body tbody')) {
        emptySince = undefined
        return false
      }
      if (document.querySelector('.machine-table tbody tr')) {
        emptySince = undefined
        return tableMatches(cmd.plan.models)
      }
      emptySince ??= performance.now()
      return performance.now() - emptySince >= 2500
    },
    signal,
    4500,
    250,
    document.body,
    '主机表未同步筛选条件，'
  )
  check((await account()) === key, '操作期间账号变化，请重新读取', '身份')
  active(signal)
  inspectSafety()
  const settledPage = readClone(key, cmd, { probe: cmd, diagnostics: true })
  if (cmd.op === 'reloadCheck') settledPage.refreshed = true
  assertCriteria(cmd, settledPage)
  check(
    settledPage.hosts.every((h) => cmd.plan.models.includes(h.gpu)),
    '主机表未同步筛选条件，请等待加载完成',
    '加载'
  )
  return settledPage
}

// 后台校验本次启动授权并写入防重记录后才会发送此指令。
const used = new WeakSet<Document>()
type ConfirmCommand = Extract<Command, { op: 'confirmOnce' }>
// 选机与创建之间允许平台正常变价。只复读同一行及费用摘要，不重复点击。
async function checkedSelection(g: Selection, expected: Host, signal: AbortSignal, modal?: HTMLElement) {
  const owner = accountLabel()
  let detail: HTMLElement | undefined
  function read() {
    active(signal)
    inspectSafety(modal)
    check(owner === accountLabel(), '核价时账号已变化', '身份')
    const page = readClone(g.account, g, { target: expected.id })
    assertCriteria(g, page)
    const [selected] = page.hosts
    check(selected && selected.enabled && selected.free >= g.plan.count, '已选主机不可用或库存不足', '库存')
    check(selected.selected, '选中主机已变化，请在官网核对', '网页')
    const now = Date.now()
    check(sameMachine(expected, selected), '选中主机或规格已变化', '配置')
    const mismatch = reasons(expected, g.plan, now)[0]
    if (mismatch) throw new Fault('配置', '库存复核未通过，' + mismatch)
    const bills = all(document, '.pay-wrap .sum')
    const quote = bills.length ? summary(unique(bills, '费用摘要')) : undefined
    if (quote && quote.day !== null) check(quote.day === 0, '日费非零，请核对磁盘及其他费用', '费用')
    const count = g.plan.count
    // 舍入范围只决定是否值得查明细。没有原价和完整公式证明，不接受任何金额误差。
    if (count > 1 && selected.cents && quote?.hour && quote.hour !== selected.cents * count &&
        Math.abs(quote.hour - selected.cents * count) * 2 <= count) {
      const row = selectedRow(selected.id)
      const original = row && price(row, true)
      if (original && original > selected.cents) {
        if (g.op === 'select') {
          const [trigger] = all(bills[0], 'span.price-tooltip')
          if (trigger && !detail) {
            detail = trigger
            hover(trigger, true)
          }
          const percent = trigger && trigger === detail && memberRate(trigger, original * count, quote.hour)
          if (percent) selected.discount = [original, percent]
        } else if (expected.discount?.[0] === original && expected.cents === selected.cents) {
          // 本次点选已核准折扣。终检重新读取同机原价、单价、整机价和零日费。
          selected.discount = expected.discount
        }
      }
    }
    if (modal) check(sameOffer(expected, selected), '点击创建后报价变化，请本人核对，不再自动继续', '费用')
    return { page, selected, quote }
  }
  try {
    let current = read()
    const aligned = () => {
      const total = hourly(current.selected, g.plan.count)
      return total !== null && current.quote?.hour === total && current.quote.day === 0
    }
    if (!modal && (!aligned() || (g.op !== 'select' && !sameOffer(expected, current.selected)))) {
      // 已选中但单价、整单或两者还没同步。只在变化后复读，首个窗口也覆盖终检时的变价。
      const quiet = quoteDelay(selectedRow(expected.id) ?? null)
      // 点选已经通过稳定窗口。仅浮层在选机区外出现，不必重复等待整单。
      let stable = g.op === 'select' ? detail?.closest('.create-wrap') : undefined
      let first = true
      await until(
        () => {
          first = false
          current = read()
          return aligned()
        },
        signal,
        1600,
        (records) => {
          if (!records) return first ? QUOTE_QUIET : undefined
          if (!quiet(records)) return
          if (stable?.isConnected && detail?.isConnected && records.every(r => !stable!.contains(r.target))) return 0
          stable = undefined
          return QUOTE_QUIET
        },
        document.documentElement,
        new Fault('费用', '报价未同步或折扣明细不符，请核对官网费用')
      )
      const seen = current.selected
      current = read()
      check(sameOffer(current.selected, seen), '网页报价仍在变化，请重新核价', '费用')
    }
    active(signal)
    check(current.quote, '缺少费用摘要，请在官网核对', '费用')
    verifyQuote(current.selected, g.plan, Date.now(), current.quote)
    return current
  } finally {
    if (detail) hover(detail, false)
  }
}
async function checkAndSubmit(cmd: ConfirmCommand | Extract<Command, { op: 'recheck' }>, signal: AbortSignal) {
  const owner = accountLabel()
  const key = await account()
  check(owner === accountLabel() && key === cmd.account, '账号发生变化，未点击创建', '身份')
  check(!used.has(document), '本页已尝试提交，禁止重复操作', '任务')
  if (cmd.op === 'confirmOnce')
    check(cmd.expected.selected && cmd.prompt === CREATE_PROMPT && cmd.taskId, '未核实本次选机凭据', '任务')
  const { selected, page: checked } = await checkedSelection(cmd, cmd.expected, signal).catch((error) => {
    // 只有这里能证明本次没有走到创建按钮。点击过程、弹窗和迟到的报错一律没有这份回执。
    if (cmd.op === 'confirmOnce' && error instanceof Fault && error.kind === '库存' &&
        !signal.aborted && !used.has(document) && accountLabel() === owner &&
        document.visibilityState === 'visible' && document.readyState === 'complete')
      throw new BeforeClick('库存', error.message)
    throw error
  })
  check(
    accountLabel() === owner && document.visibilityState === 'visible' && document.readyState === 'complete',
    '选机页面已切换或未加载完成',
    '任务'
  )
  const button = exact(document, '.pay-wrap .operation button', '创建并开机')
  check(
    button.matches('button[type=button]') &&
      !button.closest('form,a') &&
      enabled(button) && getComputedStyle(button).pointerEvents !== 'none' &&
      Date.now() < cmd.until,
    '提交按钮不可用或已过期'
  )
  // 模拟与实单共用点击前的最后一次读表，模拟在任何付费动作和标记之前返回。
  active(signal)
  const preparedAt = Date.now()
  const deadline = Math.min(
    preparedAt + 8000,
    cmd.until,
    cmd.expected.at + FRESH,
    inventoryAt() + FRESH
  )
  check(preparedAt < deadline, '时限或库存已过期，未继续点击', '任务')
  if (cmd.op === 'recheck') return { ...checked, preparedAt }
  used.add(document)
  const here = location.href
  const box = await waitForPrompt(signal, deadline, () => safeClick(button, signal, false, deadline))
  check(accountLabel() === owner && location.href === here, '账号或页面发生变化，未自动继续', '身份')
  const { page } = await checkedSelection(cmd, selected, signal, box)
  const confirm = continueButton(box, { ...cmd, expected: selected })
  check(
    document.visibilityState === 'visible' &&
      document.readyState === 'complete' &&
      accountLabel() === owner &&
      location.href === here &&
      Date.now() < deadline &&
      button === exact(document, '.pay-wrap .operation button', '创建并开机') &&
      button.matches('.is-loading:disabled'),
    '创建操作已变化，未自动确认',
    '任务'
  )
  safeClick(confirm, signal, box, deadline)
  return { ...page, preparedAt }
}

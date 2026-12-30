import {
  busy,
  diagnostic,
  check,
  Fault,
  locked,
  editable,
  unresolved,
  reviewTarget,
  listening,
  LIST,
  CLONE,
  SITE,
  sameList,
  type State,
  type Entry,
  type Issue,
  continuous,
  type MiniLayout,
  type MiniView,
  type Job
} from '../domain'
import { presets, runSettings, sameRow } from '../filters'
import { Workflow, reviewEvidence, type Ports } from '../workflow'
import {
  acceptDocument,
  ask,
  cancel,
  sleepingList,
  foreground,
  limit,
  openList,
  reload,
  waitTab,
  tabInfo
} from './browser'
import { notify } from './notify'
import { cancelUpdate, updateCommand } from './updates'
import { alertByEmail, emailCommand, permissionRemoved } from './email'
import { addCatalog, pagePath } from '../catalog'
import {
  batch,
  catalog,
  jobSnapshot,
  object,
  readDraft,
  savedState,
  startRequest,
  type PendingPage
} from '../protocol'

const WAKE = 'watch-next',
  WATCHDOG = 'watch-guard'
let wakeTimer: ReturnType<typeof setTimeout> | undefined
let listener: { key: string; tab: number } | undefined
let badgeText: string | undefined
let epoch = 0,
  working: Job | undefined
// 只有选中与来源复核可能同时进行。停止操作同时中断原列表与选机页。
const activeReads = new Set<number>()
function cancelReads() {
  if (!activeReads.size) cancel(-1)
  for (const tab of activeReads) cancel(tab)
}
const stopping = new Set<string>()
let chain = Promise.resolve(),
  initialized = false
let lastRevision = 0
let pauseOnRecovery = false
// 只有此队列写入本地状态。停止信号可立即中断正在等待的页面操作。
function queue<T>(run: () => Promise<T>) {
  const task = chain
    .then(async () => {
      // 会话标记或保护记录读写失败时，不允许后续唤醒跳过启动检查。
      if (!initialized) {
        await initialize()
        initialized = true
      }
      return run()
    })
    .finally(() => {
      working = undefined
      activeReads.clear()
    })
  chain = task.then(
    () => {},
    () => {}
  )
  return task
}
async function suspendRecovery() {
  pauseOnRecovery = true
  initialized = false
  await chrome.storage.session.set({ active: false }).catch(() => {})
}
async function load(): Promise<State> {
  try {
    const { state } = await chrome.storage.local.get('state')
    if (state === undefined && !lastRevision) return { presets: [], logs: [], revision: 0 }
    savedState(state)
    check(state.revision >= lastRevision, '本地记录回退，请先核对官网订单，勿重复启动', '任务')
    lastRevision = state.revision
    return state
  } catch (error) {
    // 取消请求即使在读取原记录时失败，也不得由下一次唤醒沿用原授权继续执行。
    if (stopping.size) await suspendRecovery()
    throw error
  }
}
function log(s: State, message: string, kind: Issue = '任务', level: Entry['level'] = '信息') {
  s.logs.unshift({ time: Date.now(), message: diagnostic(message).slice(0, 220), kind, level })
  s.logs.length = Math.min(300, s.logs.length)
}
// 仅在用户主动切换后，记住本次任务、本标签的位置。工作进程回收可恢复，浏览器重启不继承。
type Mini = MiniLayout & { job: string; tab: number }
let mini: Mini | undefined
function validLayout(v: unknown): v is MiniLayout {
  const fraction = (n: unknown) => typeof n === 'number' && n >= 0 && n <= 1
  return object(v) && fraction(v.x) && fraction(v.y) && typeof v.folded === 'boolean'
}
function miniView(j: Job, layout: Mini): MiniView {
  return {
    x: layout.x, y: layout.y, folded: layout.folded, job: j.id, paid: j.mode === 'once',
    phase: j.phase, checks: j.checks, last: j.last, count: j.plan.count,
    model: j.plan.models.length === 1 ? j.plan.models[0] : j.plan.models[0] + ' 等 ' + j.plan.models.length + ' 种'
  }
}
function showMini(tab: number, view?: MiniView, sourceId?: string) {
  return chrome.tabs.sendMessage(tab, { channel: 'watch-page', op: 'mini', mini: view, sourceId }, { frameId: 0 })
}
async function hideMini() {
  const old = mini
  if (!old) return
  mini = undefined
  void showMini(old.tab).catch(() => {})
  await chrome.storage.session.set({ mini: null })
}

async function observe(j: Job) {
  if (j.tab < 0) {
    listener = undefined
    return
  }
  const enabled = listening(j)
  if (!listener && !enabled) {
    if (mini && j.phase !== 'VALIDATING')
      void showMini(j.tab, miniView(j, mini), j.sourceId).catch(() => {})
    return
  }
  listener = enabled ? { key: crypto.randomUUID(), tab: j.tab } : undefined
  const cmd = listener
    ? {
        op: 'listen',
        key: listener.key,
        job: j.id,
        turn: j.checks,
        onStock: j.mode === 'once' ? true : undefined,
        diskGB: j.source.diskGB,
        account: j.account,
        sourceId: j.sourceId,
        plan: j.plan,
        until: j.until,
        due: Math.min(j.until, j.next)
      }
    : { op: 'unlisten' }
  await limit(
    chrome.tabs.sendMessage(j.tab, {
      channel: 'watch-page', ...cmd,
      ...(mini && { mini: miniView(j, mini), sourceId: j.sourceId })
    }, { frameId: 0 }),
    1500,
    '网页监听超时'
  ).catch(() => {})
}
async function schedule(j?: Job) {
  clearTimeout(wakeTimer)
  wakeTimer = undefined
  if (j?.phase === 'VALIDATING' && j.mode === 'once') {
    // 先安排提交中断后的核对。允许派发的主机证据最多还剩 25 秒。
    // 必须在选机前成功，写锁和回读之间不再排入其他浏览器操作。
    await chrome.alarms.create(WAKE, { when: Date.now() + 30000 })
    return
  }
  if (!j || !busy(j)) {
    // 本扩展只有当前任务的到期和恢复闹钟。
    await chrome.alarms.clearAll().catch(() => {})
    return
  }
  const next = Math.min(j.until, j.next || Date.now() + 90000)
  // 页面信号可能因刷新丢失或略早抵达。短间隔在工作进程内补一次唤醒，
  // 与页面消息共用串行队列及持久化截止时间。进程被回收时仍由闹钟兜底。
  if (j.next && next - Date.now() < 30000) {
    const grace = listening(j) && next < j.until ? 250 : 0
    const timer = setTimeout(
      () => {
        void queue(async () => {
          if (wakeTimer === timer) await tick()
        })
      },
      Math.max(0, next + grace - Date.now())
    )
    wakeTimer = timer
  }
  const alarms = await chrome.alarms.getAll()
  const scheduled = alarms.find((a) => a.name === WAKE)
  const when = Math.max(next, Date.now() + 30000)
  if (!scheduled || scheduled.scheduledTime > when + 500) await chrome.alarms.create(WAKE, { when })
  if (!alarms.some((a) => a.name === WATCHDOG)) await chrome.alarms.create(WATCHDOG, { periodInMinutes: 2 })
}

async function store(s: State, change?: 'job' | 'settings' | 'forget') {
  const j = s.job
  if (j && !locked(j)) j.ended ??= Date.now()
  // 任务与设置的写入需要互斥。页面身份另外验证，日志和型号缓存不撤销操作。
  if (change) s.revision++
  savedState(s)
  try {
    // 多行绑定和监控诊断按批写入，订单锁保留具名字段。
    const state = {
      ...s,
      ...(j && { job: jobSnapshot(j) }),
      ...(s.bind?.page.kind === 'clone' && { bind: { ...s.bind, page: batch(s.bind.page) } })
    }
    if (change === 'forget') await chrome.storage.local.set({ state, lastDraft: null })
    else await chrome.storage.local.set({ state })
    lastRevision = s.revision
  } catch {
    // 暂停或停止落盘失败后，不允许下一次唤醒按旧时间表继续。
    if (change === 'job' && j && !busy(j) && !unresolved(j)) await suspendRecovery()
    throw new Fault('任务', '本地状态未保存，请检查扩展存储并核对官网订单')
  }
  // 锁的状态已由存储事件通知面板。交易仍在执行，直到回执或核对时再更新徽标。
  if (!change || change === 'settings' || j?.phase === 'CONFIRMING') return
  if (mini && (j?.id !== mini.job || j.tab !== mini.tab || s.pendingOrder || j.phase === 'STOPPED'))
    void hideMini().catch(() => {})
  const text = busy(j)
    ? 'ON'
    : locked(j) || s.pendingOrder
      ? '!'
      : j?.phase === 'READY' && j.picked
        ? '✓'
        : ''
  async function badge() {
    if (badgeText === text) return
    await chrome.action.setBadgeText({ text })
    if (text) await chrome.action.setBadgeBackgroundColor({ color: text === '!' ? '#bf5418' : '#5145ca' })
    badgeText = text
  }
  // 徽标与监听独立于落盘和到期调度，页面无响应时不延后短间隔兜底。
  await Promise.all([schedule(j), Promise.allSettled([badge(), j && observe(j)])])
}
function ports(s: State, token: number, previousDocument?: string, documentId?: string): Ports {
  working = s.job && !editable(s.job) ? s.job : undefined
  const cancelled = () => token !== epoch || (!!working && stopping.has(working.id))
  let unreadable = false
  async function replaceList(previous: chrome.tabs.Tab) {
    // Edge 卸载后原标签可能继续冻结，甚至在两次来源复核之间失去响应。
    // 用一次新的后台加载替代原地重载。先记录本任务已使用机会，避免中断后重复开页。
    const j = s.job!
    check(!cancelled(), '操作已取消', '任务')
    j.reopenedList = true
    await store(s)
    const { tab, path } = await tabInfo(j.listTab, true)
    check(
      path === LIST &&
        tab.url === previous.url &&
        tab.windowId === previous.windowId &&
        tab.discarded &&
        sleepingList(tab),
      '原实例列表状态已变化，请核对后继续'
    )
    const id = await openList(false, cancelled, tab.windowId)
    check(id !== j.tab && id !== j.listTab, '无法确认新实例列表', '身份')
    activeReads.add(id)
    j.listTab = id
    log(s, '原实例列表被浏览器卸载，已在同一窗口补开后台列表，正在核对来源', '网页')
    return id
  }
  return {
    now: Date.now,
    openList: (active) => openList(active, cancelled),
    waitTab: (tab, kind) => waitTab(tab, kind, cancelled),
    async reload(tab, list) {
      if (list) {
        await reload(tab, { cancelled, expected: LIST, refreshList: true })
        return
      }
      documentId = await reload(tab, { previousDocument, cancelled })
      previousDocument = undefined
    },
    cancelled,
    async listSleeping(id) {
      const { path, tab } = await tabInfo(id, true)
      return path === LIST && sleepingList(tab)
    },
    activeClone: async (id) => !!(await foreground(id)),
    async readJob(verify) {
      // 即使存档格式合法，只有与本次提交相符的盘上记录才能交还写入权。
      unreadable = true
      const saved = await load()
      try {
        check(
          saved.job && saved.revision <= s.revision && verify(saved.job),
          '提交记录已变化，请核对官网',
          '任务'
        )
      } catch (error) {
        // 网页唤醒的任务没有面板命令的异常收尾，也要立即处理可信的盘上锁。
        await recoverOrder(saved)
        throw error
      }
      unreadable = false
      return saved.job
    },
    async ask(tab, c, finalSource) {
      check(!cancelled(), '已取消', '任务')
      activeReads.add(tab)
      try {
        const doc = tab === s.job?.tab ? (documentId ?? previousDocument) : undefined
        // 选机后或本任务已补开过列表时，不再自动换页。
        const j = s.job
        const canRestore =
          j &&
          busy(j) &&
          j.baselineComplete &&
          !finalSource &&
          !j.picked &&
          !j.reopenedList &&
          tab === j.listTab &&
          c.op === 'scan'
        if (finalSource && j && activeReads.has(j.tab)) {
          // 两页操作重叠期间若原清单被卸载或跳转，不替换为另一张来源页。
          const source = await tabInfo(tab)
          check(source.path === LIST && !source.tab.pendingUrl && source.tab.status === 'complete',
            '实例列表正在加载或跳转，请核对页面后继续')
        }
        const page = await ask(tab, c, doc, cancelled, canRestore ? replaceList : undefined)
        // 图片等资源加载期间可恢复筛选，整页完成之前不允许下一次刷新或提交。
        if (c.op === 'configure' && page.kind === 'clone' && page.loading) {
          await waitTab(tab, 'clone', cancelled)
          check(!cancelled(), '已取消', '任务')
          return await ask(tab, { ...c, op: 'inspect' }, doc, cancelled)
        }
        return page
      } finally {
        activeReads.delete(tab)
      }
    },
    async save(job, level = '信息', kind = '任务') {
      check(!unreadable, '无法回读提交保护，请核对官网，勿重复下单', '任务')
      working = job
      // 启动后由任务持有库存。结束再读取当前活动页，避免每轮写两份主机表。
      if (job.id !== s.job?.id) {
        check(
          s.bind && (await activeTab())?.id === s.bind.tab,
          '启动期间切换了标签页，请核对来源后重新开始',
          '身份'
        )
        delete s.bind
      }
      s.job = job
      // 周期内的中间状态在面板显示。日志保留首次和结果变化，避免空轮挤掉异常。
      const checking =
        job.checks > 0 && (job.phase === 'PRECHECK' || (job.phase === 'MONITORING' && !job.next))
      if ((!checking || level !== '信息') && s.logs[0]?.message !== job.reason)
        log(s, job.reason, kind, level)
      await store(s, 'job')
    },
    async notify(title, message, event) {
      if (event && s.job) alertByEmail(s.job, event)
      try {
        await notify(title, message)
      } catch (error) {
        log(s, error instanceof Fault ? error.message : '提醒失败，请检查 Edge 和系统通知', '任务', '警告')
        // 通知的失败记录只是附属信息，不能改变已经持久化的任务结论。
        await store(s).catch(() => {})
      }
    }
  }
}

// 只在串行队列的操作之间恢复。正在写入和回读锁的调用不会进入这里。
async function recoverOrder(s: State) {
  const j = s.job
  if (!j || !unresolved(j) || j.phase === 'VERIFYING') return false
  j.phase = 'VERIFYING'
  j.next = 0
  j.reason = '创建期间连接或存储中断，请核对官网订单，禁止重复提交'
  log(s, j.reason, '任务', '警告')
  await store(s, 'job')
  alertByEmail(j, 'uncertain')
  return true
}
async function tick(state?: State) {
  const s = state ?? (await load()),
    j = s.job
  if (await recoverOrder(s)) return
  if (!j || !busy(j) || unresolved(j)) return schedule()
  if (!j.next) {
    j.phase = 'PAUSED'
    j.reason = j.tab < 0 ? '未完成导航，请停止后重新开始' : '上次网页操作中断，请核对页面后继续'
    log(s, j.reason, '任务', '警告')
    await store(s, 'job')
    alertByEmail(j, 'pause')
    return
  }
  if (j.next > Date.now() && j.until > Date.now() && Date.now() >= j.last && Date.now() >= j.started) {
    await schedule(j)
    return
  }
  await new Workflow(ports(s, epoch)).cycle(j, 'alarm')
}
const activeTab = async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]
const navigating = (tab: chrome.tabs.Tab) => tab.status === 'loading' || !!tab.pendingUrl
async function readActive(s: State, clicked?: Promise<chrome.tabs.Tab | undefined>, pending?: unknown) {
  const automatic = !clicked
  if (!editable(s.job)) {
    if (automatic) return
    throw new Fault('任务', '任务已绑定页面，请先停止或核对订单')
  }
  const order = reviewTarget(s)
  const tab = await activeTab()
  const path = pagePath(tab?.url) ?? pagePath(tab?.pendingUrl)
  async function unbind() {
    if (s.bind) {
      delete s.bind
      await store(s)
    }
  }
  if (tab?.id === undefined || !path || tab.frozen || tab.discarded) {
    if (!automatic) throw new Fault('网页', '请切换至实例列表或克隆选机页')
    await unbind()
    return !!tab && navigating(tab)
  }
  const id = tab.id
  const original = clicked && (await clicked)
  if (clicked)
    check(
      original?.id === id && original.url === tab.url && (tab.url || tab.pendingUrl),
      '点击后标签页已切换，未刷新其他页面',
      '网页'
    )

  // 只在打开的侧栏中传递等待条件。它只能拒绝旧文档，不能代替任何页面或订单证据。
  const sameTab = object(pending) && pending.tab === id ? pending : undefined
  const previous =
    typeof sameTab?.previous === 'string'
      ? sameTab.previous
      : s.bind?.tab === id
        ? s.bind.page.documentKey
        : undefined
  let started = typeof sameTab?.started === 'number' ? sameTab.started : undefined
  async function waitForPage(): Promise<PendingPage> {
    await unbind()
    return { tab: id, previous, started }
  }
  if (navigating(tab)) return waitForPage()

  let page
  try {
    // 现成导航已完成时直接读。只有空闲页面上的新点击才触发一次刷新。
    const refresh = original && !sameTab && !navigating(original)
    if (refresh) {
      started = Date.now()
      await reload(id, { expected: path, activeUrl: tab.url })
    }
    page = await ask(id, { op: refresh ? 'scan' : 'scanReady' })
    const latest = await activeTab()
    check(id === latest?.id && latest.url === tab.url, '页面发生切换，请等待读取新页面', '加载')
    if (navigating(latest)) return waitForPage()
    check(page.kind === (path === LIST ? 'list' : 'clone'), '页面类型已改变，请重新读取', '加载')
    if (started !== undefined || sameTab?.previous || original)
      check(
        page.documentKey !== previous &&
          page.documentAt &&
          (started === undefined || page.documentAt >= started - 1000) &&
          page.documentAt <= Date.now() + 1000,
        '网页没有完成刷新，请点「读取当前页」重试',
        '加载'
      )
    if (order?.phase === 'VERIFYING')
      check(page.account === order.account, '请打开待核对订单所属账号的页面', '身份')
  } catch (error) {
    if (error instanceof Fault && error.kind === '加载') {
      const current = await activeTab()
      if (current?.id === id && current.url === tab.url && navigating(current)) return waitForPage()
    }
    if (automatic) await unbind()
    throw error
  }
  const reviewFor = page.kind === 'list' && page.account === order?.account ? order.id : undefined
  const at = Date.now()
  if (page.kind === 'clone') s.catalogs = addCatalog(s.catalogs ?? [], page, at)
  // 官网可能先渲染表头和空表，再插入实际记录。只请求侧栏有限次补读 DOM。
  const retry = !(page.kind === 'clone' ? page.hosts.length : page.sources.length)
  if (
    automatic &&
    s.bind?.tab === tab.id &&
    s.bind.page.documentKey === page.documentKey &&
    s.bind.reviewFor === reviewFor
  ) {
    const old = s.bind.page
    if (
      page.kind === 'list' &&
      old.kind === 'list' &&
      old.account === page.account &&
      old.complete === page.complete &&
      old.sources.length === page.sources.length &&
      page.sources.every((x, i) => {
        const y = old.sources[i]
        return (
          x.id === y.id &&
          x.status === y.status &&
          x.name === y.name &&
          x.machine === y.machine &&
          x.gpu === y.gpu &&
          x.count === y.count &&
          x.region === y.region &&
          x.diskGB === y.diskGB
        )
      })
    )
      return retry
    if (
      page.kind === 'clone' &&
      old.kind === 'clone' &&
      page.loading === old.loading &&
      page.name === old.name &&
      at >= s.bind.at &&
      (retry || at - s.bind.at < 3000) &&
      page.sourceId === old.sourceId &&
      page.account === old.account &&
      page.copy === old.copy &&
      page.region === old.region &&
      page.count === old.count &&
      JSON.stringify(page.counts) === JSON.stringify(old.counts) &&
      page.billing === old.billing &&
      sameList(page.models, old.models) &&
      sameList(page.choices, old.choices) &&
      page.hosts.length === old.hosts.length &&
      page.hosts.every((row, i) => sameRow(row, old.hosts[i]))
    )
      return retry
  }
  s.bind = { tab: tab.id, page, at, reviewFor }
  if (!automatic || started !== undefined)
    log(
      s,
      page.kind === 'list'
        ? '已读取 ' + page.sources.length + ' 个实例'
        : page.loading
          ? '已读到型号，主机表尚未同步'
          : '已读取 ' + page.hosts.length + ' 行主机',
      '网页'
    )
  await store(s)
  return retry
}

async function review(s: State, j: Job, outcome: unknown) {
  check(editable(s.job) && j.picked, '请在任务结束后核对本单', '任务')
  // 只在核对成功持久化时结束防重，核对失败会重新读取原始状态。
  s.job = j
  delete s.pendingOrder
  if (outcome === '已核实抢到') {
    check(j.phase === 'VERIFYING' && j.mode === 'once' && j.attempted, '没有待确认的单次提交', '任务')
    j.phase = 'RECORDED'
    j.result = { status: '本人已确认创建成功，未关联新 ID' }
    j.reason = '已人工确认抢到，本次任务已结束'
    log(s, '本人已确认创建，未关联新 ID')
    await store(s, 'job')
    return
  }
  const b = s.bind
  check(
    b && b.page.kind === 'list' && b.page.account === j.account && b.reviewFor === j.id,
    '请先刷新并读取同账号的实例列表',
    '身份'
  )
  check((await activeTab())?.id === b.tab, '当前标签已切换，请回到已核对的实例列表再操作', '身份')
  const page = await ask(b.tab, { op: 'scan' })
  check(
    page.kind === 'list' && page.documentKey === b.page.documentKey && (await activeTab())?.id === b.tab,
    '实例列表已刷新或切换，请重新读取后核对',
    '身份'
  )
  if (outcome === '确认失败') {
    check(
      j.mode === 'once' &&
        reviewEvidence(j, b.page).canReject &&
        reviewEvidence(j, page).canReject &&
        sameList(
          b.page.sources.map((x) => x.id),
          page.sources.map((x) => x.id)
        ),
      '列表不完整、已变化或目标主机有新增，请重新读取后核对',
      '身份'
    )
    // 失败不能仅凭停留在提交之前的标签判断。重新导航，由官网加载独立的完整清单。
    const opened = Date.now()
    const fresh = await ask(await openList(true), { op: 'scan' })
    check(
      fresh.kind === 'list' &&
        fresh.documentKey !== page.documentKey &&
        fresh.documentAt &&
        fresh.documentAt >= opened - 1000 &&
        fresh.documentAt <= Date.now() + 1000 &&
        reviewEvidence(j, fresh).canReject &&
        sameList(
          b.page.sources.map((x) => x.id),
          fresh.sources.map((x) => x.id)
        ),
      '复查清单有变化或无法排除创建，请重新核对官网',
      '身份'
    )
    j.phase = 'REJECTED'
    j.reason = '本人已确认官网拒绝，已复查完整列表，目标主机无新增'
    log(s, j.reason, '任务', '警告')
  } else {
    check(
      typeof outcome === 'string' && reviewEvidence(j, b.page).target?.id === outcome,
      '请重新核对目标 ID',
      '身份'
    )
    const { target } = reviewEvidence(j, page)
    check(target && target.id === outcome, '新 ID 或主机规格发生变化，请核对官网', '身份')
    j.result = { id: target.id, status: target.status }
    j.phase = 'RECORDED'
    j.reason = '本人已核对新实例 ID，可用性和复制进度请在官网查看'
    log(s, '本人已核对新实例 ID')
  }
  await store(s, 'job')
  if (j.result) await ports(s, epoch).notify('新实例 ID 已记录', j.result.id + ' · ' + j.result.status)
}

type Message = Record<string, unknown>
async function run(msg: Message, token: number, clicked?: Promise<chrome.tabs.Tab | undefined>) {
  // 与清除命令按接收顺序执行。旧面板即使迟到，也不能把清除前的草稿写回。
  if (msg.op === 'draft') {
    const next = readDraft(msg.input)
    check(next && msg.revision === lastRevision, '草稿未保存，请核对当前来源后重新编辑', '配置')
    await chrome.storage.local.set({ lastDraft: next })
    return
  }
  const s = await load(),
    j = s.job,
    io = ports(s, token)
  await recoverOrder(s)
  const input = msg.input
  const currentJob = () => {
    check(j && j.id === msg.job, '任务已变化，请核对当前任务', '任务')
    return j
  }
  try {
    switch (msg.op) {
      case 'autoScan':
        return readActive(s, undefined, input)
      case 'scan':
        return await readActive(s, clicked, input)
      case 'start': {
        startRequest(input)
        check(editable(j), '请先结束当前任务', '任务')
        if (j?.phase === 'VERIFYING') s.pendingOrder = j
        check(!s.pendingOrder || input.mode !== 'once', '再次付费前请先确认上次抢卡结果', '任务')
        check(
          msg.revision === s.revision &&
            s.bind &&
            s.bind.tab === input.tab &&
            s.bind.page.documentKey === input.documentKey,
          '配置或页面已更新，请重新检查'
        )
        check(
          (await activeTab())?.id === s.bind.tab,
          '标签页已切换，本次未启动。请核对当前页后重新开始',
          '身份'
        )
        const tabs = s.bind.page.kind === 'clone' ? await chrome.tabs.query({ url: SITE + LIST + '*' }) : []
        const lists = tabs.flatMap((t) =>
          t.id !== undefined && !t.discarded && !t.frozen && pagePath(t.url) === LIST ? [t.id] : []
        )
        cancelUpdate()
        await new Workflow(io).start(input, s.bind, lists)
        return
      }
      case 'pause':
      case 'stop': {
        const job = currentJob()
        check(!unresolved(job), '已锁定，请先核对新实例', '任务')
        if (!locked(job) || (msg.op === 'pause' && !busy(job))) return
        job.phase = msg.op === 'pause' ? 'PAUSED' : 'STOPPED'
        if (msg.op === 'stop') job.next = 0
        job.reason = msg.op === 'pause' ? '手动暂停' : '已停止，官网实例及订单不受影响'
        return await io.save(job)
      }
      case 'resume': {
        const job = currentJob()
        check(msg.revision === s.revision && !unresolved(job), '状态已变化，请重新核对', '任务')
        if (job.errors >= job.plan.failures) job.errors = 0
        cancelUpdate()
        await new Workflow(io).cycle(job, 'resume')
        return
      }
      case 'presets':
        check(editable(j) && s.revision === msg.revision, '方案已变化或有活动任务，请重试', '配置')
        s.presets = presets(input)
        break
      case 'settings':
        check(editable(j) && s.revision === msg.revision, '请先核对当前设置', '配置')
        if (input === null) delete s.settings
        else s.settings = runSettings(input)
        break
      case 'test':
        await notify('AutoDL Watch', '这是本机提醒测试')
        return
      case 'float': {
        const job = currentJob()
        check(!s.pendingOrder && continuous(job) && job.tab >= 0 &&
          ['MONITORING', 'BACKOFF', 'PAUSED'].includes(job.phase), '请在持续等卡时打开悬浮窗', '任务')
        const { tab, path } = await tabInfo(job.tab)
        check(path === CLONE && tab.active && tab.windowId === input && !tab.pendingUrl &&
          tab.status === 'complete' && new URL(tab.url!).searchParams.get('id') === job.sourceId,
          '请先定位到本次选机页，等待加载完成后再切换', '网页')
        const next = mini ?? { job: job.id, tab: job.tab, x: 0.98, y: 0.18, folded: false }
        const mounted = await limit(showMini(job.tab, miniView(job, next), job.sourceId), 1800, '悬浮窗加载超时')
          .catch(() => false)
        check(mounted === true, '未能打开悬浮窗，已保留侧栏', '网页')
        try {
          await chrome.storage.session.set({ mini: next })
          mini = next
        } catch {
          void showMini(job.tab).catch(() => {})
          throw new Fault('任务', '未能保存悬浮位置，已保留侧栏')
        }
        return
      }
      case 'focus': {
        const list = input === 'list'
        const job = list ? reviewTarget(s) : currentJob()
        check(job && job.id === msg.job, '请核对当前任务后定位页面', '任务')
        if (list && pagePath((await activeTab())?.url) === LIST) return
        const id = list ? job.listTab : job.tab
        const info = list ? await tabInfo(id, true).catch(() => undefined) : await tabInfo(id, true)
        if (list && info?.path !== LIST) {
          await openList(true)
          return
        }
        check(info && (info.path === LIST || info.path === CLONE), '标签页已经切换，请核对官网')
        await chrome.tabs.update(id, { active: true })
        await chrome.windows.update(info.tab.windowId, { focused: true })
        return
      }
      case 'review': {
        const order = reviewTarget(s)
        check(order && order.id === msg.job && msg.revision === s.revision, '核对目标已变化，请确认当前订单')
        return await review(s, order, input)
      }
      case 'clear':
        s.logs = []
        break
      case 'forget':
        check(!s.pendingOrder && !locked(j) && msg.revision === s.revision, '请先核对并结束当前任务')
        delete s.bind
        delete s.job
        delete s.catalogs
        s.logs = []
        return await store(s, 'forget')
      default:
        throw new Fault('任务', '不支持的操作')
    }
    await store(s, msg.op === 'clear' ? undefined : 'settings')
  } catch (error) {
    if (token !== epoch) return
    const fault = error instanceof Fault ? error : new Fault('任务', '操作未完成，请检查扩展存储及官网状态')
    // 失败时重新读取已提交状态，禁止把半完成的内存副本写回。
    const saved = await load()
    if (msg.op === 'scan' && editable(saved.job)) delete saved.bind
    log(saved, fault.message, fault.kind, '错误')
    if (!(await recoverOrder(saved))) await store(saved)
    throw fault
  }
}

chrome.runtime.onMessage.addListener((m: unknown, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !object(m)) return
  // 悬浮窗仅能管理自身、打开侧栏或暂停当前任务，绝不接受通用面板命令。
  if (m.channel === 'watch-mini') {
    const tab = sender.tab
    if (sender.frameId !== 0 || !tab?.active || tab.id === undefined || pagePath(sender.url) !== CLONE ||
        (sender.documentLifecycle && sender.documentLifecycle !== 'active') ||
        typeof m.job !== 'string' || typeof m.op !== 'string' ||
        !['pause', 'open', 'hide', 'layout'].includes(m.op) ||
        !Object.keys(m).every((k) => ['channel', 'job', 'op', 'layout'].includes(k)) ||
        (m.op !== 'layout' && m.layout !== undefined) ||
        (initialized && (mini?.job !== m.job || mini.tab !== tab.id))) return
    // open 必须直接使用来自顶层内容脚本的这次点击，不能等异步队列耗尽用户激活。
    const ids = new URL(sender.url!).searchParams.getAll('id')
    if (ids.length !== 1 || (working?.id === m.job && working.sourceId !== ids[0])) return
    const opening = m.op === 'open' && chrome.sidePanel.open
      ? chrome.sidePanel.open({ windowId: tab.windowId }).then(() => true, () => false)
      : undefined
    const pauseId = m.op === 'pause' && mini?.job === m.job && tab.id === mini.tab ? m.job : ''
    if (pauseId) {
      stopping.add(pauseId)
      if (working?.id === pauseId && busy(working) && !unresolved(working)) {
        epoch++
        cancelReads()
      }
    }
    void queue(async () => {
      if (!mini || mini.job !== m.job || mini.tab !== tab.id) return false
      if (m.op === 'hide' || m.op === 'open') {
        if (m.op === 'open' && !(await opening)) return false
        await hideMini()
      } else if (m.op === 'layout') {
        const v = m.layout
        if (!validLayout(v)) return false
        const next = { ...mini, x: v.x, y: v.y, folded: v.folded }
        await chrome.storage.session.set({ mini: next })
        mini = next
      } else {
        const job = (await load()).job
        if (!job || job.id !== m.job || job.tab !== tab.id || !busy(job) || unresolved(job) ||
            ids[0] !== job.sourceId) return false
        await run({ op: 'pause', job: job.id }, epoch)
      }
      return true
    }).finally(() => {
      if (pauseId) stopping.delete(pauseId)
    }).then((ok) => reply({ ok }), () => reply({ ok: false }))
    return true
  }
  if (m.channel === 'watch-stock') {
    const tab = sender.tab?.id
    if (
      sender.frameId !== 0 ||
      tab === undefined ||
      pagePath(sender.url) !== CLONE ||
      (sender.documentLifecycle && sender.documentLifecycle !== 'active')
    )
      return
    if (m.op === 'orderNotice') {
      if (typeof m.job !== 'string' || (m.kind !== 'stock' && m.kind !== 'error') || !sender.url) return
      const ids = new URL(sender.url).searchParams.getAll('id')
      if (ids.length !== 1) return
      void queue(async () => {
        const s = await load()
        const j = s.job
        if (
          !j || j.id !== m.job || j.tab !== tab || j.sourceId !== ids[0] ||
          j.mode !== 'once' || j.phase !== 'VERIFYING' || j.attempted === undefined ||
          j.lastError || Date.now() < j.attempted || Date.now() - j.attempted > 20000
        ) return false
        j.lastError = m.kind === 'stock' ? '官网提示空闲 GPU 不足或已被占用' : '官网显示错误提示'
        j.reason = '点击「继续」后' + j.lastError + '。创建结果未确认，已锁定，请核对订单，勿重复下单'
        log(s, j.reason, m.kind === 'stock' ? '库存' : '网页', '警告')
        await store(s, 'job')
        return true
      }).then(reply, () => reply(false))
      return true
    }
    if (m.op === 'loaded' && acceptDocument(sender)) {
      reply(true)
      return
    }
    // 受控页的目录会在任务结束后同步，无需为这个提示重新取出整张监控表。
    if (m.op === 'catalog' && (listener?.tab === tab || (working?.tab === tab && busy(working)))) {
      reply(true)
      return
    }
    const signal = m.op === 'changed' || m.op === 'due'
    if (!signal && m.op !== 'loaded' && m.op !== 'catalog') return
    if (
      signal &&
      ((listener && (m.key !== listener.key || listener.tab !== tab)) ||
        !Number.isSafeInteger(m.turn) ||
        typeof m.job !== 'string' ||
        (m.op === 'due' && !Number.isSafeInteger(m.due)))
    )
      return
    const token = epoch,
      listenerAtLoad = listener
    void queue(async () => {
      if (
        token !== epoch ||
        (signal && m.key !== listener?.key) ||
        (m.op === 'loaded' && listenerAtLoad !== listener)
      )
        return
      const s = await load(),
        j = s.job
      if (m.op === 'catalog' && catalog(m.item)) {
        // 受控页的型号随任务结束后的读页保存，等卡期间不额外写整份状态。
        if (j?.tab === tab && !editable(j)) return
        const old = s.catalogs ?? []
        const next = addCatalog(old, m.item, Date.now())
        if (next !== old) {
          s.catalogs = next
          await store(s)
        }
        return
      }
      if (token !== epoch || !j || j.tab !== tab || !listening(j)) return
      if (m.op === 'loaded') {
        if (!sender.documentId) return observe(j)
        // 用户手动刷新后，站点会还原源型号。仅对刚加载的顶层文档重新配置。
        return new Workflow(ports(s, token, undefined, sender.documentId)).cycle(j, 'page')
      }
      if (!signal || !listener || m.key !== listener.key || m.job !== j.id || m.turn !== j.checks) return
      const due = Math.min(j.until, j.next)
      if (m.op === 'due' && (m.due !== due || Date.now() < due)) return
      // 两种信号都在网页自行断开后发出。消费本轮标识，无需再向网页发取消监听。
      listener = undefined
      return new Workflow(ports(s, token, sender.documentId)).cycle(j, m.op === 'due' ? 'alarm' : 'change')
    }).then(
      () => reply(true),
      () => reply(false)
    )
    return true
  }
  if (
    sender.url !== chrome.runtime.getURL('panel.html') ||
    (sender.frameId ?? 0) !== 0 ||
    (sender.documentLifecycle && sender.documentLifecycle !== 'active')
  )
    return
  if (m.channel === 'watch-update') {
    // 出网仅来自可信侧栏。错误由更新卡片处理，不写入任务状态或日志。
    void queue(async () => updateCommand(m, await load(), queue))
      .then((r) => ('done' in r ? r.done : r))
      .then(reply, () => reply({ ok: false, message: '更新操作未完成，请检查本机存储及扩展状态。' }))
    return true
  }
  if (m.channel === 'watch-email') {
    // 邮件设置与回执独立处理。网络等待及服务端错误都不能进入业务队列。
    void emailCommand(m).then(reply, () =>
      reply({ ok: false, dispatched: false, message: '邮箱操作未确认，请检查权限和本机存储' })
    )
    return true
  }
  if (m.channel !== 'watch-panel') return
  const stop = (m.op === 'pause' || m.op === 'stop') && typeof m.job === 'string' ? m.job : ''
  if (stop) {
    stopping.add(stop)
    if (working?.id === stop) {
      epoch++
      cancelReads()
    }
  }
  const token = epoch
  // 在排队前记住点击时的活动页，避免队列耗时期间误刷另一个标签。
  const clicked = m.op === 'scan' ? activeTab().catch(() => undefined) : undefined
  void queue(() => run(m, token, clicked))
    .finally(() => {
      if (stop) stopping.delete(stop)
    })
    .then(
      (result) =>
        reply(typeof result === 'object' ? { ok: true, waiting: result } : { ok: true, retry: result }),
      (err) => reply({ ok: false, message: err instanceof Fault ? err.message : '任务异常，请检查扩展存储' })
    )
  return true
})
function detached(id: number, replacement = -1) {
  if (
    working &&
    (working.tab === id || working.listTab === id) &&
    (working.phase === 'VALIDATING' || working.phase === 'CONFIRMING')
  ) {
    epoch++
    cancelReads()
  }
  void queue(async () => {
    const s = await load(),
      j = s.job
    if (id === s.bind?.tab) {
      delete s.bind
      await store(s)
    }
    if (!j || !locked(j) || unresolved(j) || (id !== j.tab && id !== j.listTab)) return
    const wasRunning = busy(j)
    const isList = id === j.listTab
    if (replacement >= 0) {
      const next = await chrome.tabs.get(replacement).catch(() => undefined)
      const valid =
        next?.url &&
        pagePath(next.url) === (isList ? LIST : CLONE) &&
        (isList || new URL(next.url).searchParams.get('id') === j.sourceId)
      if (!valid) replacement = -1
      else if (isList && next?.discarded && sleepingList(next) && j.baselineComplete && listening(j)) {
        // Edge 卸载后台列表会更换标签 ID。仅更新定位，不能把新文档当作已核对的来源。
        j.listTab = replacement
        await store(s, 'job')
        return
      }
    }
    if (isList) j.listTab = replacement
    else j.tab = replacement
    j.phase = 'PAUSED'
    j.reason =
      replacement < 0
        ? '任务依赖的标签页已关闭或已切换。请停止后重新打开实例列表或克隆页'
        : (isList ? '原实例列表' : '选机页') + '已被浏览器替换，请激活并等待加载后再继续'
    await ports(s, epoch).save(j, '警告', '网页')
    await ports(s, epoch).notify('选机任务暂停', j.reason, wasRunning ? 'pause' : undefined)
  })
}
chrome.permissions.onRemoved.addListener(permissionRemoved)
chrome.tabs.onRemoved.addListener((id) => detached(id))
chrome.tabs.onReplaced.addListener((added, removed) => detached(removed, added))
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === WAKE || a.name === WATCHDOG) void queue(tick)
})
async function initialize() {
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {})
  const s = await load(),
    j = s.job
  const { active, mini: saved } = await chrome.storage.session.get(['active', 'mini'])
  mini = active === true && j && !s.pendingOrder && object(saved) && saved.job === j.id &&
    saved.tab === j.tab && validLayout(saved)
      ? { job: j.id, tab: j.tab, x: saved.x, y: saved.y, folded: saved.folded }
      : undefined
  // 浏览器重启和扩展更新后，旧标签与当前页不再等价。订单证据始终由 job 自身保留。
  if (active !== true && s.bind) {
    delete s.bind
    if (!busy(j) && j?.phase !== 'CONFIRMING') await store(s)
  }
  if (!(await recoverOrder(s)) && j && busy(j)) {
    if (active !== true || pauseOnRecovery) {
      j.phase = 'PAUSED'
      j.reason = j.tab < 0 ? '未完成导航，请停止后重新开始' : '浏览器、扩展或存储操作中断，请核对原页面后继续'
      log(s, j.reason, '任务', '警告')
      await store(s, 'job')
      alertByEmail(j, 'pause')
    } else {
      if (listening(j) && j.next > Date.now()) await observe(j)
      await tick(s)
    }
  }
  if (active !== true) await chrome.storage.session.set({ active: true })
  pauseOnRecovery = false
}
chrome.runtime.onStartup.addListener(() => {
  void queue(tick)
})
chrome.runtime.onInstalled.addListener(() => {
  void queue(tick)
})
void queue(async () => {})

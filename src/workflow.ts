import {
  check,
  CREATE_PROMPT,
  Fault,
  ReaderDisconnected,
  StockLossBeforeClick,
  busy,
  resumable,
  sameList,
  continuous,
  listening,
  type Mode,
  type Phase,
  type Guard,
  type Page,
  type Plan,
  type Job,
  type Command,
  type InstancePage,
  type Source,
  type Issue,
  type Authorization
} from './domain'
import { hourly, matches, quotable, validate, sameMachine, sameOffer, FRESH } from './filters'
import { assertAuthorized, checkGrant, scope } from './authorization'

type Trigger = 'start' | 'alarm' | 'resume' | 'change' | 'page'

export type TaskNotice = 'stock' | 'submitted' | 'uncertain' | 'pause'
export interface Ports {
  now(): number
  save(job: Job, level?: '信息' | '警告' | '错误', kind?: Issue): Promise<void>
  ask(tab: number, c: Command): Promise<Page>
  openList(active?: boolean): Promise<number>
  reload(tab: number): Promise<void>
  waitTab(tab: number, kind: 'list' | 'clone'): Promise<void>
  notify(title: string, message: string, event?: TaskNotice): Promise<void>
  activeClone(tab: number): Promise<boolean>
  readJob(verify: (saved: Job) => boolean): Promise<Job | undefined>
  cancelled(): boolean
}
export interface Start {
  mode: Mode
  plan: Plan
  sourceId: string
  permission: boolean
  authorization?: Authorization
}
function getSource(page: InstancePage, id: string, p: Plan): Source {
  const items = page.sources.filter((x) => x.id === id)
  check(items.length === 1, '实例列表未唯一匹配源 ID，请清空搜索并核对分页', '身份')
  const s = items[0]
  check(s.status === '已关机', '源实例未关机，请在官网确认后自行关机', '身份')
  check(s.region === p.region, '仅支持源实例所在地区', '配置')
  return s
}
export function failure(job: Job, err: unknown, now: number) {
  const fault = err instanceof Fault ? err : new Fault('网页', '出现未识别异常，已暂停')
  delete job.ended
  delete job.picked
  job.lastError = fault.message
  const temporary = fault.kind === '网络' || fault.kind === '加载'
  job.errors = temporary ? job.errors + 1 : 0
  const retry = temporary && continuous(job) && job.attempted === undefined && job.errors < job.plan.failures
  job.next = retry
    ? now +
      Math.max(
        job.plan.interval,
        Math.min(2400, Math.max(1, job.plan.interval) * 2 ** Math.min(job.errors, 6))
      ) *
        1000
    : 0
  job.phase = fault.kind === '登录' ? 'LOGIN_REQUIRED' : retry ? 'BACKOFF' : 'PAUSED'
  job.reason =
    (job.mode === 'once' && job.attempted === undefined && ['网页', '加载'].includes(fault.kind)
      ? '本次尚未发起创建。'
      : '') +
    fault.message +
    (temporary && continuous(job) ? ' · 连续异常 ' + job.errors + '/' + job.plan.failures : '')
  if (retry) job.reason += '，将自动重试'
  else if (!/请|继续|重新|停止后/.test(fault.message))
    job.reason += fault.kind === '配置' ? '。请停止任务并调整条件' : '。请核对官网后继续或停止'
  return fault
}
// 只比较本次订单能归属的新增记录。来源消失或目标机有歧义时，不能依据清单确认失败。
export function reviewEvidence(job: Job, page?: InstancePage) {
  const { picked: h, source } = job
  if (!source || !h || !job.baselineComplete || !page?.complete || page.account !== job.account)
    return { target: undefined, canReject: false }
  const before = new Set(job.baseline)
  const added = page.sources.filter((s) => !before.has(s.id) && s.region === h.region && s.machine === h.id)
  const matches = added.filter((s) => s.gpu === h.gpu && s.count === job.plan.count)
  return {
    target: matches.length === 1 ? matches[0] : undefined,
    canReject:
      job.phase === 'VERIFYING' &&
      !added.length &&
      page.sources.some(
        (s) =>
          s.id === job.sourceId &&
          s.region === source.region &&
          s.machine === source.machine &&
          s.gpu === source.gpu &&
          s.count === source.count
      )
  }
}

function verifyPage(page: Page, j: Job) {
  check(
    page.kind === 'clone' &&
      !page.loading &&
      page.account === j.account &&
      page.sourceId === j.sourceId &&
      page.region === j.plan.region &&
      page.copy === j.plan.copy &&
      page.billing === j.plan.billing,
    '选机页账号、源实例、地区、磁盘或计费方式已变化',
    '身份'
  )
  return page
}
export class Workflow {
  constructor(private io: Ports) {}
  private alive(j?: Job) {
    check(!this.io.cancelled(), '操作已取消', '任务')
    if (j) {
      const now = this.io.now()
      check(now >= j.started && now >= j.last, '系统时间发生回拨，请校准后继续', '任务')
      check(now < j.until, '已达到监控时长', '任务')
    }
  }
  // 通知通道独立于业务回执。即使音频、通知或附属日志失败，任务也不应重新执行。
  private notify(event: TaskNotice, title: string, message: string) {
    return this.io.notify(title, message, event).catch(() => {})
  }
  private async phase(j: Job, p: Phase, s: string) {
    this.alive()
    if (p === 'STOPPED') {
      j.next = 0
      delete j.picked
    }
    j.phase = p
    j.reason = s
    await this.io.save(j)
    this.alive()
  }
  private async inventory(j: Job, cmd: Command) {
    const sent = this.io.now()
    const page = verifyPage(await this.io.ask(j.tab, cmd), j)
    const configured =
      page.count === j.plan.count &&
      sameList(page.models, j.plan.models) &&
      page.hosts.every((h) => j.plan.models.includes(h.gpu))
    check(cmd.op === 'reloadCheck' || configured, '选机页筛选条件变化', '配置')
    this.alive(j)
    const received = this.io.now()
    const { documentAt, documentKey } = page
    check(
      documentKey &&
        documentAt &&
        documentAt <= received + 1000 &&
        (!('documentKey' in cmd) || cmd.documentKey === documentKey),
      '选机文档已更换或时间异常，请重新读取',
      '身份'
    )
    const inventoryAt = page.inventoryAt ?? documentAt
    check(
      inventoryAt >= documentAt && inventoryAt <= received + 1000 &&
        (!page.refreshed || inventoryAt >= sent),
      '无法确认库存刷新时间，请检查当前页面',
      '加载'
    )
    const expired = received - inventoryAt >= FRESH
    check(received >= sent, '系统时间发生回拨，请校准后继续', '任务')
    check(received - sent <= FRESH, '读取主机耗时超过 25 秒，未使用本轮数据', '加载')
    check(
      Number.isSafeInteger(page.at) && page.at <= received + 1000,
      '网页与后台时间不一致，请刷新选机页后继续',
      '任务'
    )
    check(received - page.at <= FRESH, '主机快照已超过 25 秒，未使用本轮数据', '加载')
    // 页面和后台分属不同进程。只对轻微超前的时间取更早的请求起点，绝不延长报价期限。
    for (const h of page.hosts) {
      const age = received - h.at
      check(Number.isSafeInteger(h.at) && age >= -1000, '网页与后台时间不一致，请刷新选机页后继续', '任务')
      check(expired || age <= FRESH, '主机数据已超过 25 秒，未使用本轮数据', '加载')
      h.at = Math.min(inventoryAt, age < 0 ? sent : h.at)
    }
    check(
      !page.refreshed || (cmd.op === 'reloadCheck' && cmd.refresh && configured),
      '库存刷新回执与本轮操作不符',
      '配置'
    )
    return {
      hosts: page.hosts, scanned: page.scanned ?? page.hosts.length, preparedAt: page.preparedAt,
      received, configured, documentKey, expired, refreshed: page.refreshed
    }
  }
  private async submitOnce(j: Job, documentKey: string, now: number) {
    const io = this.io, { source, picked: h } = j
    check(source && j.mode === 'once' && j.phase === 'VALIDATING' && h?.selected && j.attempted === undefined,
      '没有可提交的单次任务', '任务')
    assertAuthorized(j, now)
    // 这一笔写入是唯一提交边界。回读不一致、发送中断及未知回执一律只核对。
    j.errors = 0
    j.attempted = now
    j.lastError = ''
    j.phase = 'CONFIRMING'
    j.reason = '已锁定本次提交，正在核对官网确认流程'
    try {
      await io.save(j)
    } catch (e) {
      // 仅在未发送指令且能读回原有未提交记录时，才允许回到暂停状态。
      const prior = await io
        .readJob(
          (saved) => saved.id === j.id && saved.phase === 'VALIDATING' && saved.attempted === undefined
        )
        .catch(() => undefined)
      if (prior) {
        delete j.attempted
        throw new Fault('任务', '未能保存提交保护，未发送创建。请检查本地存储后继续')
      }
      throw e
    }
    const verify = (saved: Job) => {
      // 按锁定时刻检查授权和存档，成功之后再按实际派发时刻检查时限。
      assertAuthorized(saved, now)
      return (
        saved.id === j.id &&
        saved.phase === 'CONFIRMING' &&
        saved.attempted === now &&
        saved.tab === j.tab &&
        saved.listTab === j.listTab &&
        !!saved.source &&
        saved.source.diskGB === source.diskGB &&
        saved.source.machine === source.machine &&
        saved.source.gpu === source.gpu &&
        saved.source.count === source.count &&
        saved.started === j.started &&
        saved.until === j.until &&
        saved.authorization?.scope === j.authorization?.scope &&
        sameList(saved.baseline, j.baseline) &&
        saved.picked?.selected === true &&
        saved.picked.at === h.at &&
        saved.picked.free === h.free &&
        sameOffer(saved.picked, h)
      )
    }
    const saved = await io.readJob(verify)
    check(saved, '无法核实本次提交记录', '任务')
    // 仅本次尚未调用 confirmOnce 的执行栈能证明未发送。重启后不得走此分支。
    const dispatch = io.now()
    if (io.cancelled() || dispatch < now || dispatch >= Math.min(j.until, h.at + FRESH)) {
      delete j.attempted
      delete j.picked
      j.phase = dispatch >= j.until ? 'STOPPED' : 'PAUSED'
      j.reason = io.cancelled() ? '已在发送创建前取消，未下单' : '时限或报价已失效，未发送创建，请重新核对'
      await io.save(j, '警告')
      if (j.phase === 'PAUSED' && !io.cancelled() && continuous(j))
        await this.notify('pause', '选机任务暂停', j.reason)
      return
    }
    this.alive(j)
    const submitted = verifyPage(
      await io.ask(j.tab, {
        op: 'confirmOnce',
        documentKey,
        prompt: CREATE_PROMPT,
        taskId: j.id,
        account: j.account,
        sourceId: j.sourceId,
        expected: h,
        plan: j.plan,
        until: j.until
      }).catch((error) => {
        if (error instanceof StockLossBeforeClick && !io.cancelled()) delete j.attempted
        throw error
      }),
      j
    )
    const receipt = submitted.hosts.find((x) => x.selected)
    check(
      submitted.documentKey === documentKey &&
        submitted.count === j.plan.count &&
        sameList(submitted.models, j.plan.models) &&
        receipt &&
        sameMachine(h, receipt) &&
        quotable(receipt, j.plan, receipt.at, source.diskGB),
      '创建回执不符，结果未确认',
      '任务'
    )
    j.phase = 'VERIFYING'
    j.hosts = [receipt]
    j.picked = { ...receipt, at: h.at }
    j.reason = '已点击创建和继续，尚未确认平台受理。请核对官网订单和新实例'
    if (submitted.preparedAt && submitted.preparedAt >= now && submitted.preparedAt <= io.now())
      j.reason += '。匹配至提交准备 ' + (submitted.preparedAt - j.last) + ' 毫秒（含提交锁）'
    await io.save(j)
    await this.notify(
      'submitted',
      '请核对新实例',
      h.id + ' · ' + h.gpu + ' × ' + j.plan.count + '，请查看官网受理结果和新 ID'
    )
  }
  async start(input: Start, bound: { tab: number; page: Page }, listTabs: number[] = []) {
    check(
      input.mode === 'simulate' || input.mode === 'watch' || input.mode === 'once',
      '运行模式无效',
      '权限'
    )
    check(input.mode !== 'watch' || input.permission === true, '请先确认平台允许持续监测及所选频率', '权限')
    const plan = structuredClone(validate(input.plan))
    const at = this.io.now()
    check(typeof input.permission === 'boolean', '请核对监控许可', '权限')
    const wait = input.permission
    if (input.mode === 'once')
      checkGrant(input.authorization, scope(bound.page.account, input.sourceId, plan, wait), at)
    this.alive()
    const watch = input.mode === 'watch'
    const scan: Command = { op: 'scan', diskFor: !watch && plan.copy ? input.sourceId : undefined }
    const live = await this.io.ask(
      bound.tab,
      bound.page.kind === 'list' ? scan : { op: 'scan', contextOnly: true }
    )
    check(live.documentKey === bound.page.documentKey, '网页已经刷新，请等待读取新页面后再开始', '身份')
    check(
      live.account === bound.page.account && live.kind === bound.page.kind,
      '页面已切换，请重新读取',
      '身份'
    )
    if (live.kind === 'clone') {
      check(
        bound.page.kind === 'clone' &&
          bound.page.sourceId === live.sourceId &&
          bound.page.copy === live.copy &&
          bound.page.region === live.region &&
          live.sourceId === input.sourceId &&
          live.copy === plan.copy &&
          live.region === plan.region &&
          live.billing === plan.billing,
        '克隆页源、地区、数据盘或计费与方案不符',
        '配置'
      )
    }
    this.alive()
    let srcTab = bound.tab,
      list = live
    if (!watch && live.kind === 'clone') {
      for (const id of listTabs) {
        this.alive()
        // 仅在初次绑定时跳过没有内容脚本的旧列表。身份、权限和来源证据冲突必须中止。
        try {
          list = await this.io.ask(id, scan)
        } catch (error) {
          if (error instanceof ReaderDisconnected) continue
          throw error
        }
        srcTab = id
        check(
          list.kind === 'list' && list.account === live.account,
          '请核对实例列表和选机页的登录账号',
          '身份'
        )
        if (list.complete || (input.mode === 'simulate' && list.sources.some((s) => s.id === input.sourceId))) break
      }
      if (list.kind === 'clone') {
        this.alive()
        srcTab = await this.io.openList()
        this.alive()
        list = await this.io.ask(srcTab, scan)
      }
    }
    // 提醒仅需进入选机页。直接在选机页启动时，不查找、打开或绑定实例列表。
    let source: Source | undefined
    if (list.kind === 'list') {
      check(list.account === live.account, '未找到同账号的实例列表', '身份')
      source = getSource(list, input.sourceId, plan)
      if (!watch && plan.copy)
        check(source.diskGB, '未取得源数据盘容量，请回到原实例列表查看详情后重试', '配置')
      if (!watch && bound.page.kind === 'list') {
        const prior = getSource(bound.page, input.sourceId, plan)
        check(
          prior.gpu === source.gpu && prior.count === source.count && prior.machine === source.machine,
          '来源规格与授权时不符，请重新读取',
          '身份'
        )
      }
    } else check(watch, '未找到同账号的实例列表', '身份')
    const origin = input.mode === 'once' && list.kind === 'list' ? list : undefined
    if (input.mode === 'once') check(origin?.complete, '请清空筛选并在一页显示全部实例后重读', '身份')
    this.alive()
    const job: Job = {
      id: crypto.randomUUID(),
      account: live.account,
      sourceId: input.sourceId,
      source: watch ? undefined : source,
      plan,
      mode: input.mode,
      phase: 'PRECHECK',
      listTab: watch ? -1 : srcTab,
      tab: live.kind === 'clone' ? bound.tab : -1,
      started: at,
      until: at + plan.minutes * 60000,
      next: 0,
      last: 0,
      checks: 0,
      waitForStock: !watch && wait,
      errors: 0,
      reason: '核对源实例',
      hosts: [],
      baseline: origin?.sources.map((s) => s.id) ?? [],
      baselineComplete: origin?.complete ?? false,
      lastError: ''
    }
    if (input.mode === 'once') {
      check(input.authorization, '缺少本次授权', '权限')
      const { scope, issued, acceptPlatformRate, platformAllowed } = input.authorization
      job.authorization = { scope, issued, acceptPlatformRate, platformAllowed, task: job.id }
      job.until = job.authorization.issued + plan.minutes * 60000
      assertAuthorized(job, this.io.now())
    }
    if (live.kind === 'clone') await this.phase(job, 'MONITORING', '正在同步网页筛选并读取主机')
    else await this.phase(job, 'PRECHECK', '准备进入克隆选机页')
    await this.cycle(job, 'start', live.kind === 'clone' ? live : undefined)
  }
  // 普通变更只读 DOM。到期先接住现有候选，再选用原地刷新或整页导航。
  private async readRound(j: Job, g: Guard, why: Trigger, refreshAt: number, initial?: Page) {
    const io = this.io
    const routine = why === 'alarm' && listening(j)
    const resumedWait = why === 'resume' && continuous(j) && j.checks > 0 && j.next > 0
    const probe = { ...g, diskGB: j.source?.diskGB, mode: j.mode }
    const checking = why === 'resume' || why === 'alarm'
    j.next = 0
    delete j.picked
    if (checking) check(j.tab >= 0, '导航未完成，请停止后重新开始')
    if (why === 'change') {
      const page = await this.inventory(j, { ...probe, op: 'inspect' })
      if (page.expired || (j.last > 0 && page.received - j.last >= FRESH)) return
      return page
    }
    let replaced: string | undefined
    if (j.tab < 0) {
      j.tab = await io.openList(true)
      this.alive(j)
      await this.phase(j, 'NAVIGATING', '进入克隆选机页')
      await io.ask(j.tab, { ...g, op: 'enter' })
      await io.waitTab(j.tab, 'clone')
    } else if (initial?.kind === 'clone' && initial.documentAt &&
      io.now() - (initial.inventoryAt ?? initial.documentAt) >= FRESH) {
      // 有官网控件就留在原文档，先同步指定条件再取新库存。
      const current = await this.inventory(j, {
        ...probe, op: 'reloadCheck', refresh: true, documentKey: initial.documentKey
      })
      if (current.refreshed) {
        check(!current.expired, '刷新库存期间页面已过期，本轮未采用原表', '加载')
        return current
      }
      replaced = initial.documentKey
    } else if (checking) {
      const live = await this.inventory(j, {
        ...probe,
        op: 'reloadCheck',
        refresh: (routine || resumedWait) && io.now() >= refreshAt ? true : undefined
      })
      check(!routine || live.configured, '网页筛选条件已变化，请恢复原条件后继续', '配置')
      const stale = live.expired || (j.last > 0 && live.received - j.last >= FRESH)
      if (live.refreshed) {
        check(!live.expired, '刷新库存期间页面已过期，本轮未采用原表', '加载')
        return live
      }
      if (live.configured && !stale && live.hosts.some((h) => matches(h, j.plan, live.received, probe.diskGB, j.mode)))
        return live
      // 单轮没有定时刷新，但用户明确继续时必须替换过期文档。持续任务遵守已有期限。
      if (continuous(j) ? io.now() >= refreshAt : live.expired) replaced = live.documentKey
      else if (continuous(j) && stale) return
    }
    this.alive(j)
    if (replaced) {
      await io.reload(j.tab)
      this.alive(j)
    }
    if (!initial && why !== 'page' && !routine)
      await this.phase(j, 'MONITORING', '同步网页型号和卡数，读取主机')
    const page = await this.inventory(j, { ...probe, op: 'configure' })
    check(page.documentKey !== replaced, '页面刷新尚未产生新文档，未采用原表', '加载')
    check(!page.expired, '选机文档已过期，请继续任务以重新读取', '加载')
    return page
  }
  async cycle(j: Job, why: Trigger, initial?: Page) {
    const io = this.io,
      now = io.now()
    if (j.attempted !== undefined || ((why === 'change' || why === 'page') && !listening(j))) return
    if (why === 'resume') check(resumable(j), '当前任务不能继续', '任务')
    else if (!busy(j)) return
    if (now >= j.until) return this.phase(j, 'STOPPED', '已达到最大监控时长')
    if (why === 'alarm' && j.next > now && now >= j.last && now >= j.started) return
    const refreshAt = j.next || (continuous(j) && j.last ? j.last + j.plan.interval * 1000 : 0)
    if (why === 'change' && now >= refreshAt) why = 'alarm'
    try {
      this.alive(j)
      if (j.mode === 'once') assertAuthorized(j, now)
      const g: Guard = { account: j.account, sourceId: j.sourceId, plan: j.plan, until: j.until }
      const page = await this.readRound(j, g, why, refreshAt, initial)
      this.alive(j)
      if (!page) {
        j.next = refreshAt
        return await this.phase(j, 'MONITORING', '库存已过期，等待原定时间刷新')
      }
      j.checks++
      j.last = page.received
      j.hosts = page.hosts
      const diskGB = j.source?.diskGB
      // 监控取首个库存匹配。试选和抢卡都优先可报价行，只剩待报价行时也能点选。
      let unpriced: (typeof page.hosts)[number] | undefined
      const first = page.hosts.find((h) => {
        if (!matches(h, j.plan, j.last, diskGB, j.mode)) return false
        if (j.mode === 'watch' || hourly(h, j.plan.count) !== null) return true
        unpriced ??= h
        return false
      }) ?? unpriced
      if (!first) {
        j.errors = 0
        const reason = !page.scanned
          ? '主机表为空'
          : j.hosts.some((h) => h.free >= j.plan.count)
            ? '有空闲卡，当前配置未匹配，可在「主机」查看原因'
            : '已读 ' + page.scanned + ' 台，暂无足够的空闲卡'
        if (!continuous(j)) return await this.phase(j, 'READY', reason + '，未提交。需要继续等待，请选「持续等卡」。')
        // 计时从读表完成算起，慢加载不会造成连续补刷。仅 DOM 变更沿用原截止时间。
        j.next =
          why === 'change' || (why === 'resume' && refreshAt > j.last)
            ? refreshAt
            : j.last + j.plan.interval * 1000
        return await this.phase(j, 'MONITORING', reason + '。继续等卡')
      }
      // 提醒直接使用本轮主机行。既不选机，也不等待来源、磁盘或报价。
      if (j.mode === 'watch') {
        j.hosts = [first]
        j.errors = 0
        await this.phase(j, 'READY', '库存匹配，扩展未点选、未核实迁移和费用。官网可能预选主机，请自行确认。')
        return this.notify('stock', '发现匹配库存', first.id + ' · ' + first.gpu + ' × ' + j.plan.count + '，扩展未点选或创建')
      }
      // 模拟和抢卡从当前选机页准备提交。来源与实例清单只在启动时读取。
      j.hosts = [first]
      // 先派发无付费副作用的点选。中断恢复记录与官网报价并行，二者均成功后才能写锁。
      const documentKey = page.documentKey
      const [read, checkpoint] = await Promise.allSettled([
        this.inventory(j, {
          ...g, op: 'select', documentKey, expected: first,
          taskId: j.mode === 'once' ? j.id : undefined
        }),
        this.phase(j, 'VALIDATING', '匹配到 ' + first.id + '，正在选机')
      ])
      this.alive(j)
      if (checkpoint.status === 'rejected') throw checkpoint.reason
      if (read.status === 'rejected') throw read.reason
      const selection = read.value
      const selected = selection.hosts.find((h) => h.selected)
      check(await io.activeClone(j.tab), '请先定位至当前选机页', '网页')
      this.alive(j)
      const ready = io.now()
      if (selected && (!selected.enabled || selected.free < j.plan.count)) throw new Fault('库存', '选机时空闲不足')
      check(selected && sameMachine(first, selected) && !selection.expired &&
        ready < first.at + FRESH && matches(selected, j.plan, ready, diskGB),
        '选机时规格、时间或配置已变化', '配置')
      check(hourly(selected, j.plan.count) !== null, '未核实单卡价及整机报价，请在官网核对', '费用')
      j.hosts = [selected]
      j.picked = { ...selected, at: first.at }
      if (j.mode === 'once')
        return await this.submitOnce(j, documentKey, ready)

      // 模拟只读同一行，代替付费命令中的点击前检查。始终没有授权、提交凭据或锁。
      const checked = await this.inventory(j, { ...g, op: 'recheck', documentKey, expected: j.picked })
      const current = checked.hosts.find((x) => x.selected)
      const at = io.now()
      if (current && (!current.enabled || current.free < j.plan.count)) throw new Fault('库存', '选机后空闲不足')
      check(at < first.at + FRESH && !checked.expired && current && sameMachine(selected, current) &&
        quotable(current, j.plan, at, diskGB), '选机后配置、时间或报价已变化', '配置')
      j.hosts = [current]
      j.picked = { ...current, at: first.at }
      j.errors = 0
      const end = checked.preparedAt && checked.preparedAt >= ready && checked.preparedAt <= at ? checked.preparedAt : at
      await this.phase(j, 'READY', '匹配至提交准备 ' + (end - j.last) + ' 毫秒 · 未提交')
    } catch (error) {
      if (j.attempted !== undefined) {
        j.phase = 'VERIFYING'
        j.next = 0
        j.lastError = error instanceof Fault ? error.message : '未取得明确回执'
        j.reason =
          (error instanceof Fault && error.kind === '库存'
            ? '创建阶段库存发生变化，可能已被占用。创建结果未确认'
            : j.lastError) + '。已锁定，请核对官网，勿重复下单'
        await io.save(j, '警告', error instanceof Fault ? error.kind : '任务')
        await this.notify('uncertain', '请核实创建结果', j.reason)
        return
      }
      if (io.cancelled()) return
      if (io.now() >= j.until) return this.phase(j, 'STOPPED', '已达到最大监控时长')
      // 只有创建前可证实的掉卡走普通空轮。无明确未点击证据的创建异常由上方锁处理。
      if (error instanceof Fault && error.kind === '库存' && j.tab >= 0) {
        j.errors = 0
        j.hosts = []
        delete j.picked
        j.lastError = ''
        j.next = !continuous(j) ? 0 : why === 'change' ? refreshAt : io.now() + j.plan.interval * 1000
        return this.phase(j, j.next ? 'MONITORING' : 'READY', j.next ? '库存已不可选，继续等卡' : '已无可选库存，未提交')
      }
      const e = failure(j, error, io.now())
      if (continuous(j) && refreshAt > io.now()) j.next = Math.max(j.next, refreshAt)
      if (j.tab < 0) {
        j.phase = 'PAUSED'
        j.next = 0
        j.reason = e.message + '。导航未完成，请停止后重新开始'
      } else if (!j.checks && j.phase !== 'LOGIN_REQUIRED' && e.message.includes('更多菜单')) {
        j.phase = 'PAUSED'
        j.next = 0
        j.reason = '更多菜单未打开。请在新标签页手动进入同一源实例的克隆选机页，再点继续任务'
      }
      await io.save(j, '错误', e.kind)
      if (j.phase !== 'BACKOFF') await this.notify('pause', '选机任务暂停', j.reason)
    }
  }
}

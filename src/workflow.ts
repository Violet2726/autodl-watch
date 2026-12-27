import {
  check,
  CREATE_PROMPT,
  Fault,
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
  type Issue
} from './domain'
import { validate, reasons, sameOffer, FRESH } from './filters'
import { assertAuthorized, checkGrant, scope } from './authorization'
import type { Authorization } from './domain'

export interface Ports {
  now(): number
  save(job: Job, level?: '信息' | '警告' | '错误', kind?: Issue): Promise<void>
  ask(tab: number, c: Command): Promise<Page>
  openList(active?: boolean): Promise<number>
  reload(tab: number): Promise<void>
  waitTab(tab: number, kind: 'list' | 'clone'): Promise<void>
  notify(title: string, message: string): Promise<void>
  activeClone(tab: number): Promise<boolean>
  readJob(): Promise<Job | undefined>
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
  check(s.status === '已关机', '源实例未关机，助手不会关机', '身份')
  check(s.region === p.region, '仅支持源实例所在地区', '配置')
  return s
}
export function failure(job: Job, err: unknown, now: number) {
  const fault = err instanceof Fault ? err : new Fault('网页', '出现未识别异常，已暂停')
  job.lastError = fault.message
  const temporary = ['网络', '加载', '库存'].includes(fault.kind)
  job.errors = temporary ? job.errors + 1 : 0
  const retry = temporary && continuous(job) && job.attempted === undefined && job.errors < job.plan.failures
  job.next = retry
    ? now +
      Math.max(job.plan.interval, Math.min(2400, Math.max(1, job.plan.interval) * 2 ** Math.min(job.errors, 6))) *
        1000
    : 0
  job.phase = fault.kind === '登录' ? 'LOGIN_REQUIRED' : retry ? 'BACKOFF' : 'PAUSED'
  job.reason =
    fault.message + (temporary && continuous(job) ? ' · 连续异常 ' + job.errors + '/' + job.plan.failures : '')
  if (retry) job.reason += '，将自动重试'
  else if (!/请|继续|重新|停止后/.test(fault.message))
    job.reason += fault.kind === '配置' ? '。请停止任务并调整条件' : '。请核对官网后继续或停止'
  return fault
}
export function matchNew(job: Job, page: InstancePage): Source[] {
  if (
    !job.baselineComplete ||
    !job.picked ||
    page.sources.length !== job.baseline.length + 1 ||
    page.account !== job.account ||
    !page.complete ||
    !job.baseline.every((id) => page.sources.some((s) => s.id === id))
  )
    return []
  const h = job.picked
  return page.sources.filter(
    (s) =>
      s.id !== job.sourceId &&
      !job.baseline.includes(s.id) &&
      s.region === h.region &&
      s.machine === h.id &&
      s.gpu === h.gpu &&
      s.count === job.plan.count
  )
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
  private async phase(j: Job, p: Phase, s: string) {
    this.alive()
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
    check(received >= sent, '系统时间发生回拨，请校准后继续', '任务')
    check(received - sent <= FRESH, '读取主机耗时超过 25 秒，未使用本轮数据', '加载')
    // 页面和后台分属不同进程。只对轻微超前的时间取更早的请求起点，绝不延长报价期限。
    for (const h of page.hosts) {
      const age = received - h.at
      check(Number.isSafeInteger(h.at) && age >= -1000, '网页与后台时间不一致，请刷新选机页后继续', '任务')
      check(age <= FRESH, '主机数据已超过 25 秒，未使用本轮数据', '加载')
      if (age < 0) h.at = sent
    }
    return { hosts: page.hosts, received, configured }
  }
  private async verifyList(j: Job) {
    const list = await this.io.ask(j.listTab, { op: 'scan' })
    this.alive(j)
    check(list.kind === 'list' && list.account === j.account, '请核对原列表及登录账号', '身份')
    const source = getSource(list, j.sourceId, j.plan)
    check(
      source.machine === j.source.machine && source.gpu === j.source.gpu && source.count === j.source.count,
      '源实例规格发生变化',
      '身份'
    )
    if (j.mode === 'once')
      check(
        list.complete &&
          sameList(
            j.baseline,
            list.sources.map((s) => s.id)
          ),
        '实例清单已变化，请人工核对',
        '身份'
      )
    j.sourceCheckedAt = this.io.now()
  }

  private async submitOnce(j: Job) {
    const io = this.io,
      h = j.picked
    check(j.phase === 'VALIDATING' && h?.selected && j.attempted === undefined, '没有可提交的单次任务', '任务')
    await this.verifyList(j)
    check(await io.activeClone(j.tab), '请先定位至当前选机页', '网页')
    this.alive(j)
    const now = io.now()
    assertAuthorized(j, now)
    check(!reasons(h, j.plan, now).length, '报价已过期或主机不符，请重查', '费用')
    // 这一笔写入是唯一提交边界。回读不一致、发送中断及未知回执一律只核对。
    j.attempted = now
    try {
      await this.phase(j, 'CONFIRMING', '已锁定本次提交，正在核对官网确认流程')
    } catch (e) {
      // 仅在未发送指令且能读回原有未提交记录时，才允许回到暂停状态。
      const prior = await io.readJob().catch(() => undefined)
      if (prior?.id === j.id && prior.phase === 'VALIDATING' && prior.attempted === undefined) {
        delete j.attempted
        throw new Fault('任务', '未能保存提交保护，未发送创建。请检查本地存储后继续')
      }
      throw e
    }
    const saved = await io.readJob()
    this.alive(j)
    check(
      saved?.id === j.id &&
        saved.phase === 'CONFIRMING' &&
        saved.attempted === now &&
        saved.tab === j.tab &&
        saved.listTab === j.listTab &&
        saved.authorization?.scope === j.authorization?.scope &&
        sameList(saved.baseline, j.baseline) &&
        saved.picked?.selected &&
        saved.picked.at === h.at &&
        sameOffer(saved.picked, h),
      '无法核实本次提交记录',
      '任务'
    )
    assertAuthorized(saved, io.now())
    check(!reasons(h, j.plan, io.now()).length, '报价已过期', '费用')
    const submitted = verifyPage(
      await io.ask(j.tab, {
        op: 'confirmOnce',
        prompt: CREATE_PROMPT,
        taskId: j.id,
        account: j.account,
        sourceId: j.sourceId,
        expected: h,
        plan: j.plan,
        until: j.until
      }),
      j
    )
    check(
      submitted.count === j.plan.count &&
        sameList(submitted.models, j.plan.models) &&
        submitted.hosts.some((x) => x.selected && sameOffer(h, x)),
      '创建回执不符，结果未确认',
      '任务'
    )
    j.phase = 'VERIFYING'
    j.reason = '已点击创建和继续，尚未确认平台受理。请核对官网订单和新实例'
    await io.save(j)
    await io.notify('请核对新实例', h.id + ' · ' + h.gpu + ' × ' + j.plan.count + '，请查看官网受理结果和新 ID')
  }
  async start(input: Start, bound: { tab: number; page: Page }, listTab?: number) {
    check(input.mode === 'simulate' || input.mode === 'watch' || input.mode === 'once', '运行模式无效', '权限')
    check(input.mode !== 'watch' || input.permission === true, '请先确认平台允许持续监测及所选频率', '权限')
    const plan = structuredClone(validate(input.plan))
    const at = this.io.now()
    check(typeof input.permission === 'boolean', '请核对监控许可', '权限')
    const wait = input.permission
    if (input.mode === 'once')
      checkGrant(input.authorization, scope(bound.page.account, input.sourceId, plan, wait), at)
    this.alive()
    const live = await this.io.ask(bound.tab, { op: 'scan' })
    check(live.documentKey === bound.page.documentKey, '网页已经刷新，请等待读取新页面后再开始', '身份')
    check(live.account === bound.page.account && live.kind === bound.page.kind, '页面已切换，请重新读取', '身份')
    if (live.kind === 'clone') {
      check(
        live.sourceId === input.sourceId &&
          live.copy === plan.copy &&
          live.region === plan.region &&
          live.billing === plan.billing,
        '克隆页源、地区、数据盘或计费与方案不符',
        '配置'
      )
    }
    this.alive()
    const srcTab = live.kind === 'list' ? bound.tab : (listTab ?? (await this.io.openList()))
    const list = live.kind === 'list' ? live : await this.io.ask(srcTab, { op: 'scan' })
    check(list.kind === 'list' && list.account === live.account, '未找到同账号的实例列表', '身份')
    const source = getSource(list, input.sourceId, plan)
    if (input.mode === 'once')
      check(list.complete, '单次抢卡要求无筛选且全部实例在同一页，请调整列表后重读', '身份')
    this.alive()
    const job: Job = {
      id: crypto.randomUUID(),
      account: live.account,
      sourceId: source.id,
      source,
      plan,
      mode: input.mode,
      phase: 'PRECHECK',
      listTab: srcTab,
      tab: live.kind === 'clone' ? bound.tab : -1,
      started: at,
      until: at + plan.minutes * 60000,
      next: 0,
      last: 0,
      sourceCheckedAt: this.io.now(),
      checks: 0,
      waitForStock: input.mode === 'once' && input.permission === true,
      errors: 0,
      reason: '核对源实例',
      hosts: [],
      baseline: list.sources.map((s) => s.id),
      baselineComplete: list.complete,
      lastError: ''
    }
    if (input.mode === 'once') {
      check(input.authorization, '缺少本次授权', '权限')
      job.authorization = { ...input.authorization, task: job.id }
      job.until = job.authorization.issued + plan.minutes * 60000
      assertAuthorized(job, this.io.now())
    }
    await this.phase(job, 'PRECHECK', '源实例已关机，已记录现有实例')
    await this.cycle(job, 'start')
  }
  async cycle(j: Job, why: 'start' | 'alarm' | 'resume' | 'change' | 'page') {
    const io = this.io
    const reloaded = why === 'page'
    if (j.attempted !== undefined || ((why === 'change' || reloaded) && !listening(j))) return
    if (why === 'resume') check(resumable(j), '当前任务不能继续', '任务')
    else if (!busy(j)) return
    if (io.now() >= j.until) return this.phase(j, 'STOPPED', '已达到最大监控时长')
    if (why === 'alarm' && j.next > io.now() && io.now() >= j.last && io.now() >= j.started) return
    const delayed = why === 'change' && io.now() - j.last > FRESH
    // 长时间没有新读数时，旧文档的变化不能直接作为付费依据，也不能提前刷新。
    if (delayed && io.now() < j.next) return
    const change = why === 'change' && !delayed
    const local = reloaded || change
    const routine = (why === 'alarm' || delayed) && listening(j)
    const refreshAt = j.nextRefresh ?? j.next
    try {
      this.alive(j)
      if (j.mode === 'once') assertAuthorized(j, io.now())
      j.next = 0
      j.picked = undefined
      if (why !== 'start' && !local) {
        check(j.tab >= 0 && j.tab !== j.listTab, '导航未完成，请停止后重新开始', '网页')
        // 常规空轮只在取得新结果时写一次。到期时间已持久化，重启可重新核对。
        if (!routine) await this.phase(j, 'PRECHECK', '重新核对账号与源实例')
      }
      const g: Guard = { account: j.account, sourceId: j.sourceId, plan: j.plan, until: j.until }
      // 等卡时只周期性重读原列表。恢复、选机和提交仍各自重新核对来源。
      const sourceAge = io.now() - (j.sourceCheckedAt ?? 0)
      if (
        why !== 'start' &&
        (reloaded || (!local && !routine) || !j.sourceCheckedAt || sourceAge < 0 || sourceAge >= 30000)
      )
        await this.verifyList(j)
      let ready: { hosts: Job['hosts']; received: number } | undefined
      if (j.tab < 0) {
        await this.phase(j, 'NAVIGATING', '在独立标签页进入克隆设置')
        j.tab = await io.openList(true)
        this.alive(j)
        await io.save(j)
        this.alive(j)
        await io.ask(j.tab, { ...g, op: 'enter' })
        await io.waitTab(j.tab, 'clone')
      } else if (why !== 'start' && !local) {
        const existing = await this.inventory(j, { ...g, op: 'reloadCheck' })
        // 到期信号和库存变化可能同时到达，不能把此时刚出现的候选刷掉。
        if (
          routine &&
          existing.configured &&
          existing.received >= j.last &&
          existing.received - j.last <= FRESH &&
          existing.hosts.some((h) => !reasons(h, j.plan, existing.received).length)
        ) {
          ready = existing
        } else if (continuous(j) && io.now() >= refreshAt) {
          this.alive(j)
          await io.reload(j.tab)
        }
      }
      this.alive(j)
      if (!local && !routine) await this.phase(j, 'MONITORING', '同步网页型号和卡数，读取主机')
      const page = ready ?? (await this.inventory(j, { ...g, op: change ? 'inspect' : 'configure' }))
      j.checks++
      j.last = page.received
      j.hosts = page.hosts
      const first = page.hosts.find((h) => !reasons(h, j.plan, j.last).length)
      if (!first) {
        j.errors = 0
        if (!continuous(j)) {
          const result = j.hosts.length ? '未找到匹配主机' : '主机表为空'
          const hint =
            j.mode === 'simulate'
              ? '模拟只查一轮。要持续等卡，请选「监控提醒」或「单次抢卡」。'
              : '本次只查一轮。需要继续等待，请选「持续等卡」。'
          return this.phase(j, 'READY', result + '，未提交。' + hint)
        }
        // 计时从读表完成算起，慢加载不会造成连续补刷。仅 DOM 变更沿用原截止时间。
        if (change || (why === 'resume' && refreshAt > j.last)) j.nextRefresh = refreshAt
        else j.nextRefresh = j.last + j.plan.interval * 1000
        j.next = j.nextRefresh
        const reason = !j.hosts.length
          ? '主机表为空'
          : j.hosts.some((h) => h.free >= j.plan.count)
            ? '有空闲卡，当前配置未匹配，可在「主机」查看原因'
            : '已读 ' + j.hosts.length + ' 台，暂无足够的空闲卡'
        return this.phase(j, 'MONITORING', reason + '。继续等卡')
      }
      await this.phase(j, 'VALIDATING', '匹配到 ' + first.id + '，正在核对来源、主机和费用')
      await this.verifyList(j)
      this.alive(j)
      const final = await this.inventory(j, {
        ...g,
        op: 'select',
        expected: first,
        taskId: j.mode === 'once' ? j.id : undefined
      })
      const h = final.hosts.find((h) => h.selected && sameOffer(first, h) && !reasons(h, j.plan, io.now()).length)
      check(h && !reasons(first, j.plan, io.now()).length, '复核时库存、报价或配置已变化', '库存')
      j.hosts = final.hosts
      j.picked = { ...h, at: first.at }
      j.errors = 0
      j.next = 0
      if (j.mode === 'once') {
        await this.submitOnce(j)
        return
      }
      await this.phase(
        j,
        'READY',
        j.mode === 'watch' ? '已备好表单并停止刷新，请人工核价' : '模拟通过，表单已核对，未提交'
      )
      if (continuous(j))
        await io.notify(
          '发现符合条件的主机',
          h.id +
            ' · ' +
            h.gpu +
            ' × ' +
            j.plan.count +
            ' · ¥' +
            ((h.cents! * j.plan.count) / 100).toFixed(2) +
            '/时，最终由你核价创建'
        )
    } catch (error) {
      if (j.attempted !== undefined) {
        j.phase = 'VERIFYING'
        j.next = 0
        j.lastError = error instanceof Fault ? error.message : '未取得明确回执'
        j.reason = j.lastError + '。已锁定，请核对官网，勿重复下单'
        await io.save(j, '警告', error instanceof Fault ? error.kind : '任务')
        await io.notify('请核实创建结果', j.reason)
        return
      }
      if (io.cancelled()) return
      if (io.now() >= j.until) return this.phase(j, 'STOPPED', '已达到最大监控时长')
      const e = failure(j, error, io.now())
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
      if (j.phase !== 'BACKOFF') await io.notify('选机任务暂停', j.reason)
    }
  }
}

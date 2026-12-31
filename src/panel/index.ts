import {
  SITE,
  LIST,
  busy,
  continuous,
  diagnostic,
  locked,
  editable as canEdit,
  resumable,
  reviewTarget,
  resultHost,
  unresolved,
  defaults,
  formatMoney,
  formatTime,
  type Host,
  type RunSettings,
  type State,
  type Mode,
  type Source,
  phases,
  type Plan,
  type Job
} from '../domain'
import {
  matches,
  sameRow,
  modelChanges,
  MAX_MODELS,
  reasons,
  presets,
  validate,
  FRESH,
  runSettings,
  hourly
} from '../filters'
import { scope } from '../authorization'
import { reviewEvidence } from '../workflow'
import { modelSuggestions } from '../catalog'
import {
  EMAIL_ORIGIN,
  emailId,
  emailResults,
  emailStatus,
  readDraft,
  type LastDraft,
  type PendingPage,
  publicKey,
  savedState,
  compareVersion,
  updateSettings,
  updateDue,
  updateErrors,
  type Updates,
  type UpdateReply,
  type EmailReply,
  type EmailStatus
} from '../protocol'
import { followActivePage } from './sync'

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const input = (id: string) => $<HTMLInputElement>(id)
const select = (id: string) => $<HTMLSelectElement>(id)
const val = (id: string) => input(id).value.trim()
const visible = (id: string, show: boolean) => {
  const e = $(id)
  if (e.hidden === show) e.hidden = !show
}
const write = (id: string, s: string | number) => {
  const e = $(id)
  if (e.textContent !== String(s)) e.textContent = String(s)
}
const disable = (id: string, b: boolean) => {
  const e = input(id)
  if (e.disabled !== b) e.disabled = b
}
const element = (type: string, text: string, cls = '') => {
  const node = document.createElement(type)
  node.textContent = text
  node.className = cls
  return node
}
const split = (v: string) =>
  v
    .split(/[,，、\n]+/)
    .map((x) => x.trim())
    .filter(Boolean)
const runKeys = ['interval', 'minutes', 'failures'] as const

let consentKey = ''
let closed = false
let pageSync: ReturnType<typeof followActivePage> | undefined
function fillSettings(settings: RunSettings) {
  for (const k of runKeys) input(k).value = String(settings[k])
}
const strings = ['cuda', 'driver'] as const
const nums = ['count', 'interval', 'failures', 'minutes', 'minExpand'] as const
let s: State = { presets: [], logs: [], revision: 0 }
let mode: Mode = 'simulate',
  pending = false,
  storageInvalid = false,
  scanning = false,
  lastBind: string | undefined,
  initialized = false
let modelEdits = false,
  countEdits = false,
  copyDraft = defaults.copy,
  chipKey = '',
  savedNames = '',
  editingName = '',
  lastAccount = '',
  lastSource = ''
let pageNotice = false
let waiting: PendingPage | undefined
function notice(message = '', fromScan = false) {
  if (storageInvalid)
    message = '本地记录无法核实，已禁止启动。请保留扩展数据，核对官网订单，检查存储后重开侧栏。'
  const id = $<HTMLDialogElement>('plans').open
    ? 'planError'
    : $<HTMLDialogElement>('about').open
      ? 'helpNote'
      : $<HTMLDialogElement>('runSettings').open
        ? 'savedRun'
        : 'notice'
  if (id === 'notice') pageNotice = fromScan && !storageInvalid
  write(id, message)
  visible(id, !!message)
}
async function send(op: string, data?: unknown, job = s.job?.id) {
  notice()
  try {
    const r = await chrome.runtime.sendMessage({
      channel: 'watch-panel',
      op,
      input: data,
      job,
      revision: s.revision
    })
    if (!r?.ok) throw new Error(r?.message || '后台未响应')
    return r as { retry?: boolean; waiting?: PendingPage }
  } catch (e) {
    notice(
      e instanceof Error && /[\u4e00-\u9fff]/.test(e.message)
        ? e.message
        : '后台连接中断，请重新打开侧栏并核对任务，勿重复下单',
      op === 'scan' || (op === 'start' && mode !== 'once')
    )
    return false
  }
}
function on(id: string, run: () => unknown) {
  $(id).onclick = () => {
    notice()
    void Promise.resolve()
      .then(run)
      .catch((e) => notice(e.message))
  }
}
function download(name: string, content: string) {
  const a = document.createElement('a')
  a.download = name
  a.href = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
function fromForm() {
  const p: Plan = {
    ...defaults,
    models: split(val('models')),
    copy: s.bind?.page.kind === 'clone' ? s.bind.page.copy : input('copy').checked,
    extraPage: input('extraPage').checked,
    region: val('region'),
    cuda: val('cuda'),
    driver: val('driver')
  }
  for (const key of nums) p[key] = val(key) === '' ? NaN : Number(val(key))
  return validate(p)
}
function fill(p: Plan) {
  for (const k of [...strings, ...nums]) input(k).value = String(p[k])
  input('models').value = p.models.join(', ')
  input('copy').checked = p.copy
  input('extraPage').checked = p.extraPage
}
// 一份有效草稿。表单归属与最近一次写入分开判断，切换来源不能携带上一份未完成的输入。
let remembered: LastDraft | undefined
let dirty = false,
  context = '',
  editNumber = 0
function resetForm() {
  editNumber++
  dirty = modelEdits = countEdits = false
  input('presets').value = editingName = ''
  copyDraft = defaults.copy
  fill(defaults)
  fillSettings(s.settings ?? defaults)
  write('draftNote', '')
  $('draftNote').classList.remove('bad')
  write('filterError', '')
  write('savedRun', '')
  $('savedRun').classList.remove('bad')
}
const sourceSpec = (item: Source) => JSON.stringify([item.machine, item.gpu, item.count])
function belongs(item: Source, saved: LastDraft) {
  return (
    item.status === '已关机' &&
    item.id === saved.sourceId &&
    item.region === saved.plan.region &&
    (!saved.spec || saved.spec === sourceSpec(item))
  )
}
function restoreDraft() {
  const page = s.bind?.page
  if (!page) return
  const id = val('source'),
    region = val('region')
  const current = id ? JSON.stringify([page.account, id, region]) : ''
  if (context && current && current !== context) {
    resetForm()
    updateSource(true)
    context = ''
  }
  if (!current || current === context) return
  context = current
  const item = remembered
  if (
    !item ||
    item.account !== page.account ||
    id !== item.sourceId ||
    region !== item.plan.region ||
    dirty ||
    modelEdits ||
    countEdits ||
    val('presets')
  )
    return
  if (page.kind === 'list' && !page.sources.some((x) => belongs(x, item))) return
  fill(item.plan)
  copyDraft = item.plan.copy
  if (page.kind === 'clone') input('copy').checked = page.copy
  modelEdits = countEdits = true
}
function rememberDraft() {
  const page = s.bind?.page,
    sourceId = val('source')
  if (!dirty || !initialized || !page || !sourceId || !canEdit(s.job) || storageInvalid) return
  const item = page.kind === 'list' ? page.sources.find((x) => x.id === sourceId) : undefined
  if (page.kind === 'list' && item?.status !== '已关机') return
  const plan = draft()
  if (typeof plan === 'string') return
  plan.copy = copyDraft
  const spec = item
    ? sourceSpec(item)
    : remembered?.account === page.account && remembered.sourceId === sourceId
      ? remembered.spec
      : undefined
  const next: LastDraft = { account: page.account, sourceId, plan, ...(spec && { spec }) }
  dirty = false
  if (JSON.stringify(remembered) === JSON.stringify(next)) return
  remembered = next
  void saveDraft(next, ++editNumber)
}
async function saveDraft(next: LastDraft, edit: number) {
  try {
    const reply = await chrome.runtime.sendMessage({
      channel: 'watch-panel',
      op: 'draft',
      revision: s.revision,
      input: next
    })
    if (!reply?.ok) throw Error()
    if (!closed && edit === editNumber && !dirty) write('draftNote', '已自动保存')
  } catch {
    if (edit === editNumber && !closed) {
      if (remembered === next) remembered = undefined
      dirty = true
      $('draftNote').classList.add('bad')
      write('draftNote', '草稿未保存')
      write('savedRun', '草稿未保存')
    }
  }
}
function discardDraft() {
  remembered = undefined
  context = lastAccount = lastSource = ''
  resetForm()
  consentKey = ''
  input('permission').checked = input('payConsent').checked = false
  mode = 'simulate'
  $('entries').replaceChildren()
  $('rows').replaceChildren()
  rendered.clear()
  displayedRows = displayedLog = ''
}

function updateSource(reset = false) {
  const page = s.bind?.page
  const pick = page?.kind === 'list' ? page.sources.find((x) => x.id === val('source')) : undefined
  const clone = page?.kind === 'clone' ? page : undefined
  // 展开列表时其他候选保留完整 ID。当前行的完整 ID 已在下方单独展示。
  const picker = select('source')
  picker.querySelector('option[label]')?.removeAttribute('label')
  if (pick) picker.selectedOptions[0].label = (pick.name || pick.gpu) + ' · ' + pick.machine
  const off = pick?.status === '已关机'
  const hasSources = page?.kind === 'list' && page.sources.length > 0
  const region = pick?.region || clone?.region
  write('region', region || '')
  $('region').title = '跟随源实例，仅支持同地区克隆'
  write(
    'sourceState',
    pick?.status || (clone ? '克隆页' : !page ? '未连接' : hasSources ? '待选择' : '列表为空')
  )
  $('sourceState').classList.toggle('ok', off || !!clone)
  write(
    'identity',
    pick
      ? pick.id + ' · ' + pick.gpu + ' × ' + pick.count
      : clone
        ? (clone.name ? clone.name + ' · ' : '') + clone.sourceId
        : page
          ? hasSources
            ? '请选择一台已关机的来源。'
            : ''
          : ''
  )
  visible('openList', !page && !reviewTarget(s))
  visible('targetCard', !!page && (hasSources || !!clone))
  input('copy').checked = clone?.copy ?? copyDraft
  visible('copySwitch', hasSources)
  visible('diskHint', !!clone)
  write('diskHint', clone ? (clone.copy ? '含数据盘' : '仅系统盘') + ' · 从实例列表重新进入可更改' : '')
  if (reset && !val('presets') && (pick || clone)) {
    if (!modelEdits) input('models').value = clone ? clone.models.join(', ') : (pick?.gpu ?? '')
    if (!countEdits) input('count').value = String(clone?.count ?? pick?.count ?? 1)
  }
  disable('copy', !!clone)
  visible('sourcePicker', hasSources)
}
function drawModels() {
  const page = s.bind?.page,
    region = val('region')
  const picked = split(val('models'))
  const suggestion = page
    ? modelSuggestions(page, region, s.catalogs ?? [], Date.now())
    : { choices: [], caption: '' }
  const box = $('available')
  const key = JSON.stringify(suggestion)
  if (key !== chipKey) {
    chipKey = key
    write('modelOrigin', suggestion.caption)
    visible('modelOrigin', !!suggestion.caption)
    const top = box.scrollTop
    box.replaceChildren(
      ...suggestion.choices.map((name) => {
        const b = element('button', name)
        b.onclick = () => {
          const values = split(val('models'))
          const selected = values.includes(name)
          if (!selected && values.length >= MAX_MODELS) return notice('最多选择 8 种型号，请先取消一个')
          input('models').value = (selected ? values.filter((x) => x !== name) : [...values, name]).join(', ')
          input('models').dispatchEvent(new Event('input', { bubbles: true }))
          rememberDraft()
        }
        return b
      })
    )
    box.scrollTop = top
  }
  for (const b of box.children) {
    const selected = String(picked.includes(b.textContent!))
    if (b.getAttribute('aria-pressed') !== selected) b.setAttribute('aria-pressed', selected)
  }
}
function binding() {
  const page = s.bind?.page,
    box = select('source'),
    before = page?.account === lastAccount ? lastSource : ''
  if (page && lastAccount && page.account !== lastAccount) {
    resetForm()
    context = ''
  }
  box.replaceChildren()
  if (page?.kind === 'list') {
    box.add(new Option('请选择源实例（' + page.sources.length + '）', ''))
    for (const item of page.sources)
      box.add(
        new Option(
          (item.name || item.gpu) +
            ' · ' +
            item.machine +
            (item.status === '已关机' ? '' : ' · ' + item.status) +
            ' · ' +
            item.id,
          item.id
        )
      )
    const saved = remembered?.account === page.account ? remembered : undefined
    const previous = before || saved?.sourceId
    if (previous) {
      const found = page.sources.find((x) => x.id === previous)
      if (found && (!saved || saved.sourceId !== previous || belongs(found, saved))) box.value = previous
      else if (found && context) {
        resetForm()
        context = ''
      }
    } else if (!lastAccount || page.account === lastAccount) {
      const off = page.sources.filter((item) => item.status === '已关机')
      if (off.length === 1) box.value = off[0].id
      else if (page.sources.length === 1) box.value = page.sources[0].id
    }
  } else if (page?.kind === 'clone') {
    box.add(new Option(page.name || page.sourceId, page.sourceId))
  } else box.add(new Option('请打开 AutoDL 实例列表或克隆页', ''))
  if (page) {
    lastAccount = page.account
    lastSource =
      page.kind === 'list'
        ? box.value || before || (remembered?.account === page.account ? remembered.sourceId : '')
        : before || box.value
  }
  disable('source', !page || page.kind === 'clone' || !page.sources.length)
  updateSource(true)
  restoreDraft()
  const saved = s.presets.find((p) => p.name === val('presets'))
  if (
    saved &&
    page &&
    ((val('region') && saved.plan.region !== val('region')) || saved.plan.copy !== input('copy').checked)
  ) {
    input('presets').value = ''
    editingName = ''
    notice('来源地区或磁盘选项已改变，请核对当前草稿')
  }
}
function presetEdited() {
  if (!val('presets')) return
  editingName = val('presets')
  input('presets').value = ''
  modelEdits = countEdits = true
}
function waitForStock() {
  return mode === 'watch' || input('untilStock').checked
}
function grantScope(plan: Plan) {
  if (!s.bind || mode !== 'once') return ''
  return scope(s.bind.page.account, val('source'), plan, waitForStock())
}
function draft(): Plan | string {
  const p = s.bind?.page
  if (!p) return '请先打开已登录的实例列表或克隆页'
  if (p.kind === 'clone' && p.loading) return '型号已识别，正在等待主机表。若未更新，请点读取当前页'
  if (p.kind === 'clone' && p.billing !== '按量计费') return '仅支持按量计费，请先在官网调整并重新读取'
  if (p.kind === 'list') {
    if (!p.sources.length) return '当前列表没有实例，请核对账号和筛选后重新读取'
    const item = p.sources.find((x) => x.id === val('source'))
    if (!item)
      return lastSource ? '上次来源不可用或规格已变化，请核对列表后重新选择' : '请选择一个已关机的源实例'
    if (item.status !== '已关机') return '该来源未关机，请切换到已关机的实例'
    if (mode === 'once' && !p.complete) return '请清空列表筛选并在同一页显示全部实例'
  }
  try {
    const plan = fromForm()
    if (p.kind === 'clone') {
      modelChanges(p.models, plan.models)
      const missing = plan.models.filter((x) => !p.choices.includes(x))
      if (missing.length) return '本页未提供 ' + missing.join('、') + '，请使用页面型号'
      if (p.counts && !p.counts.length) return '官网暂无可选卡数，请检查网页并重新读取'
      if (p.counts && !p.counts.includes(plan.count))
        return '单机可选卡数为 ' + p.counts.join('、') + '，请调整'
    }
    return plan
  } catch (error) {
    return error instanceof Error ? error.message : '请核对任务设置'
  }
}
const reviewing = () => mode === 'once' && canEdit(s.job) && !!(s.pendingOrder || unresolved(s.job))
function drawAuthorization() {
  if (storageInvalid) {
    disable('start', true)
    return
  }
  const j = s.job
  const review = reviewing()
  const active = mode === 'once' && !locked(j) && !review
  const value = canEdit(j) && !review ? draft() : ''
  const problem = typeof value === 'string' ? value : ''
  visible('authorization', active && !problem)
  visible('waitChoice', mode !== 'watch' && canEdit(j) && !review && !problem)
  $('start').title =
    pending || scanning
      ? '正在读取页面，请稍候'
      : problem || (active && !input('payConsent').checked ? '请核对并勾选本次授权' : '')
  visible('blocked', !!problem && !!s.bind)
  write('blocked', problem)
  if (active) {
    write(
      'grantText',
      waitForStock()
        ? '已确认平台允许每 ' + val('interval') + ' 秒监测及自动下单。'
        : '已确认平台允许本轮自动下单。'
    )
    if (typeof value === 'string') write('scope', problem)
    else {
      const p = value
      write(
        'scope',
        val('source') +
          ' · ' +
          p.region +
          ' · ' +
          p.models.join(' / ') +
          ' × ' +
          p.count +
          ' · ' +
          (p.copy ? '含数据盘' : '仅系统盘') +
          '。' +
          (waitForStock() ? '持续等卡，最长 ' + p.minutes + ' 分钟' : '只检查一轮，无卡即结束') +
          '。开机 1 台，按量计费，不扩容。仅启动时查来源，期间请勿开机、改盘或另行下单。'
      )
    }
    if (typeof value === 'string' || (input('payConsent').checked && grantScope(value) !== consentKey)) {
      consentKey = ''
      input('payConsent').checked = false
    }
    visible('authLink', !problem && !input('payConsent').checked)
    disable('payConsent', !!problem || pending || scanning)
    disable('start', pending || scanning || !!problem || !input('payConsent').checked)
    return
  }
  visible('authLink', false)
  consentKey = ''
  input('payConsent').checked = false
  disable(
    'start',
    pending ||
      scanning ||
      (resumable(j) && Date.now() >= j!.until) ||
      (!review &&
        !resumable(j) &&
        (!canEdit(j) || !!problem || (waitForStock() && !input('permission').checked)))
  )
}
function startLabel() {
  if (pending && canEdit(s.job)) return '正在核对页面…'
  if (reviewing()) return '核对上次抢卡结果'
  if (resumable(s.job)) return mode === 'once' ? '继续付费抢卡' : '继续任务'
  if (mode === 'once') return waitForStock() ? '授权持续等卡并开机 1 台' : '授权只查一轮，匹配即开机'
  return mode === 'watch' ? '开始监控' : waitForStock() ? '开始模拟（持续等卡）' : '开始模拟（仅一轮）'
}
function preferences(p: Pick<Plan, 'cuda' | 'driver' | 'minExpand' | 'extraPage'>) {
  return [
    p.cuda ? 'CUDA ≥ ' + p.cuda : '',
    p.driver ? '驱动 ≥ ' + p.driver : '',
    p.minExpand > 0 ? '可扩容 ≥ ' + p.minExpand + ' GB' : '',
    p.extraPage ? '多读一批' : ''
  ]
    .filter(Boolean)
    .join(' · ')
}
function drawControls() {
  write(
    'runSummary',
    (val('interval') || '—') +
      ' 秒 · ' +
      (val('minutes') || '—') +
      ' 分钟' +
      (val('failures') !== String(defaults.failures) ? ' · ' + (val('failures') || '—') + ' 次暂停' : '')
  )
  write(
    'filterSummary',
    preferences({
      cuda: val('cuda'),
      driver: val('driver'),
      minExpand: Number(val('minExpand')),
      extraPage: input('extraPage').checked
    }) || '不限'
  )
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
    b.classList.toggle('active', b.dataset.mode === mode)
    const pressed = String(b.dataset.mode === mode)
    if (b.getAttribute('aria-pressed') !== pressed) b.setAttribute('aria-pressed', pressed)
  }
  const job = s.job
  const shown = job?.mode ?? mode
  const badge = shown === 'watch' ? '监控提醒' :
    (shown === 'once' ? '抢卡' : '模拟检查') +
    ((job?.waitForStock ?? waitForStock()) ? ' · 持续等卡' : ' · 只查一轮')
  write('modeBadge', (job && !locked(job) ? '上次 · ' : '') + badge)
  visible('consent', mode !== 'once' && waitForStock() && canEdit(job))
  write('permissionText', '已确认平台允许每 ' + val('interval') + ' 秒刷新。' +
    (mode === 'watch' ? '匹配即提醒，不下单。' : '模拟不下单，期间保持来源不变。'))
  write('start', startLabel())
  drawAuthorization()
}
function elapsed(ms: number) {
  const n = Math.max(0, Math.floor(ms / 1000))
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60]
    .map((x) => String(x).padStart(2, '0'))
    .join(':')
}
let clock: ReturnType<typeof setTimeout> | undefined
function timing() {
  clearTimeout(clock)
  const j = s.job,
    now = Date.now()
  if (j) {
    const running = busy(j) || resumable(j)
    const end = running ? Math.min(now, j.until) : j.attempted || j.ended || j.last || j.started
    if (running && now < j.until && !document.hidden && !$('task').hidden)
      clock = setTimeout(timing, busy(j) && j.next && j.plan.interval < 1 ? 100 : 1000)
    if (resumable(j) && now >= j.until) {
      disable('start', true)
      write('reason', '任务已到期，请停止后重新开始')
    }
    write('duration', elapsed(end - j.started))
    const unit = j.plan.interval < 1 ? 100 : 1000
    const due = Math.max(0, (Math.ceil((Math.min(j.next, j.until) - now) / unit) * unit) / 1000)
    const next = j.next >= j.until ? '结束' : j.phase === 'BACKOFF' ? '重试' : '刷新'
    write(
      'timing',
      '最近读取 ' +
        formatTime(j.last) +
        (busy(j) && j.next ? (due ? ' · ' + due + ' 秒后' + next : ' · 正在' + next) : '') +
        (j.last &&
        (!busy(j) || j.phase === 'BACKOFF' || now < j.last || now - (j.hosts[0]?.at ?? j.last) >= FRESH)
          ? ' · 历史快照'
          : '')
    )
  }
}
let displayedRows = ''
let rendered = new Map<string, { host: Host; card: HTMLElement }>()
let snapshotExpiry: ReturnType<typeof setTimeout> | undefined
function renderRows() {
  clearTimeout(snapshotExpiry)
  const p = s.bind?.page,
    j = s.job
  const current = !canEdit(j)
  // 新的克隆页即使没有行，也绝不回退到另一个来源的任务库存。
  const useJob =
    j &&
    (current ||
      !p ||
      (p.kind === 'list' &&
        p.account === j.account &&
        (!val('source') || val('source') === j.sourceId) &&
        p.sources.some((x) => x.id === j.sourceId)))
  const rows = useJob ? j.hosts : p?.kind === 'clone' ? p.hosts : []
  const count = !useJob && p?.kind === 'clone' ? (p.scanned ?? rows.length) : rows.length
  write('total', useJob && count && (!busy(j) || j.phase === 'BACKOFF') ? '历史 ' + count : count)
  if ($('hosts').hidden || document.visibilityState === 'hidden') return
  let plan: Plan | undefined
  try {
    plan = useJob ? j.plan : fromForm()
  } catch {}
  const box = $('rows')
  const at = rows[0]?.at ?? 0,
    age = Date.now() - at
  const historical = (!!useJob && (!busy(j) || j.phase === 'BACKOFF')) || age < 0 || age >= FRESH
  if (rows.length && !historical) snapshotExpiry = setTimeout(renderRows, FRESH - age)
  const source = useJob ? j.sourceId : p?.kind === 'clone' ? p.sourceId : ''
  const description = useJob ? (current ? '当前任务' : '上次任务') : '当前页'
  write(
    'snapshot',
    rows.length
      ? description +
          ' · ' +
          source +
          '\n' +
          '页面加载 ' +
          formatTime(at) +
          ' · 读取 ' +
          formatTime(useJob ? j.last : (s.bind?.at ?? 0)) +
          (historical ? ' 历史快照' : '') +
          ' · ' +
          rows.length +
          ' 行 · ' +
          (useJob ? '按任务条件' : plan ? '按当前草稿' : '请补全条件')
      : ''
  )
  const empty = rows.length
    ? '本次没有候选主机'
    : !useJob && p?.kind === 'clone'
      ? p.loading
        ? '正在等待主机表与网页筛选同步。'
        : p.scanned ? '正在读取主机详情…' : '当前网页暂未显示主机行，请在加载完成后重读。'
      : useJob && j.last
        ? '本轮没有足量候选。等卡时仅展示空闲卡数足够的主机。'
        : '读取克隆选机页后，这里会显示已加载的主机。'
  const rule = useJob ? j.mode : mode
  const stockOnly = rule === 'watch'
  const diskGB = useJob ? j.source?.diskGB : undefined
  const only = input('only').checked
  const key = JSON.stringify([plan, diskGB, stockOnly, historical, only, empty])
  const next: typeof rendered = new Map()
  for (const h of rows) {
    const previous = displayedRows === key && rendered.get(h.id)
    if (previous && sameRow(previous.host, h)) {
      next.set(h.id, previous)
      continue
    }
    if (only && (!plan || !matches(h, plan, h.at, diskGB, rule))) continue
    const r = only ? [] : plan ? reasons(h, plan, h.at, diskGB, rule) : ['未设置条件']
    const diskUnknown = !stockOnly && plan?.copy && diskGB === undefined
    const unpriced = !stockOnly && hourly(h, plan?.count ?? 1) === null
    const div = element('div', '', 'card'),
      head = element('div', '', 'row')
    head.append(
      element('b', h.id + ' · ' + h.gpu),
      element(
        'span',
        r.length
          ? '未匹配'
          : historical
            ? '当时匹配'
            : diskUnknown
              ? '待核源盘'
              : unpriced
                ? '待核价'
                : '库存匹配',
        'tag ' + (r.length || historical || unpriced || diskUnknown ? '' : 'ok')
      )
    )
    div.append(
      head,
      element(
        'p',
        h.region +
          '　空闲 ' +
          h.free +
          ' / ' +
          h.total +
          (stockOnly ? '' : '　' + formatMoney(h.cents) + '/卡/时' +
            (plan && plan.count > 1 ? ' · 整机 ' + formatMoney(hourly(h, plan.count)) + '/时' : ''))
      )
    )
    if (stockOnly && useJob) {
      const limits = [
        plan?.minExpand && '可扩容 ' + (h.expand ?? '—') + ' GB',
        plan?.driver && '驱动 ' + (h.driver || '—'),
        plan?.cuda && 'CUDA ' + (h.cuda || '—')
      ].filter(Boolean)
      if (limits.length) div.append(element('div', limits.join(' · ')))
    } else div.append(
      element('div', '每卡 ' + (h.cpu ?? '—') + ' 核 · ' + (h.memory ?? '—') + ' GB　显存 ' + (h.vram ?? '—') + ' GB'),
      element('div', '数据盘 ' + (h.disk ?? '—') + ' GB · 可扩容 ' + (h.expand ?? '—') + ' GB'),
      element('p', h.cpuModel + ' · 驱动 ' + (h.driver || '—') + ' · CUDA ' + (h.cuda || '—'))
    )
    if (r.length) div.append(element('div', r.join(' · '), 'bad'))
    if (!r.length && (diskUnknown || unpriced))
      div.append(
        element(
          'div',
          [diskUnknown ? '尚未核实源盘容量' : '', unpriced ? '单卡报价待核实' : '']
            .filter(Boolean)
            .join(' · '),
          'bad'
        )
      )
    next.set(h.id, { host: h, card: div })
  }
  // 仅主机顺序或显示条件变化时整批挂载；原位置只替换有变化的卡片。
  if (
    displayedRows !== key ||
    rendered.size !== next.size ||
    !Array.from(next.keys()).every((id, i) => rendered.get(id)?.card === box.children[i])
  ) {
    box.replaceChildren(
      ...(next.size ? Array.from(next.values(), (x) => x.card) : [element('div', empty, 'empty')])
    )
  } else {
    for (const [id, { card }] of next) {
      const old = rendered.get(id)!.card
      if (old !== card) old.replaceWith(card)
    }
  }
  displayedRows = key
  rendered = next
}
function logEntries() {
  const level = val('level')
  return s.logs.filter((e) => !level || e.level === level)
}
let displayedLog = ''
function renderLogs() {
  const box = $('entries')
  const key = JSON.stringify([s.logs.length, s.logs[0], val('level')])
  if (displayedLog === key) return
  displayedLog = key
  box.replaceChildren()
  const list = logEntries()
  for (const e of list) {
    const row = element('div', '', e.level === '错误' ? 'error' : '')
    row.append(
      element('b', new Date(e.time).toLocaleString('zh-CN') + ' · ' + e.level + ' / ' + e.kind),
      document.createTextNode(diagnostic(e.message))
    )
    box.append(row)
  }
  if (!list.length) box.append(element('div', '暂无相关日志', 'empty'))
}
function logText() {
  return logEntries()
    .map(
      (e) =>
        new Date(e.time).toLocaleString('zh-CN') +
        ' [' +
        e.level +
        '/' +
        e.kind +
        '] ' +
        diagnostic(e.message)
    )
    .join('\n')
}
function picked(j?: Job) {
  const h = j?.picked
  visible(
    'chosen',
    !!h && (j?.phase === 'READY' || j?.phase === 'CONFIRMING' || j?.phase === 'VERIFYING' || !!j?.result)
  )
  visible('confirmedFailure', false)
  visible('acknowledge', false)
  if (!j || !h) {
    $('record').onclick = null
    visible('tracking', false)
    return
  }
  const order = j.phase === 'VERIFYING'
  const parent = j === s.pendingOrder ? $('task') : $('reportBody')
  if ($('chosen').parentElement !== parent) {
    if (j === s.pendingOrder) $('report').after($('chosen'))
    else parent.append($('chosen'))
  }
  const total = hourly(h, j.plan.count)
  write(
    'pick',
    (order ? j.sourceId + ' · ' + (j.plan.copy ? '含数据盘' : '仅系统盘') + '\n' : '') +
      h.id +
      ' · ' +
      h.gpu +
      ' × ' +
      j.plan.count +
      ' · ' +
      j.plan.region +
      (order ? '\n上次核实的整机报价 ' : '\n网页整机报价 ') +
      formatMoney(total) +
      '/时 · 无额外日费'
  )
  if (j.result) write('outcome', j.result.id ? j.result.id + ' · ' + j.result.status : j.result.status)
  visible('outcome', !!j.result)
  write(
    'pickHeading',
    j.phase === 'RECORDED' ? '已记录的抢卡结果' : j.phase === 'VERIFYING' ? '待核对订单' : '已核对的主机'
  )
  visible('tracking', reviewTarget(s)?.id === j.id && canEdit(s.job))
  const b = s.bind
  const page =
    b && b.reviewFor === j.id && b.page.account === j.account && b.page.kind === 'list' ? b.page : undefined
  const { target, canReject } = reviewEvidence(j, page)
  visible('record', !!target)
  visible('acknowledge', order && !target)
  visible('confirmedFailure', canReject)
  write(
    'reviewHint',
    target
      ? '有一个新增 ID 与主机和规格一致，请先在官网确认归属。'
      : !j.baselineComplete
        ? '启动时列表不完整，请在官网自行核对结果。'
        : !page
          ? '请刷新同账号实例列表，核对官网订单和新 ID。'
          : !page.complete
            ? '清空搜索和筛选，在同一页显示全部实例后重读。'
            : canReject
              ? '目标主机暂未发现新实例。只有官网明确拒绝且无待处理订单时才可确认失败。'
              : order
                ? '无法唯一核实订单，请查看官网。已核实成功时可只记录结果。'
                : '未找到唯一匹配的新 ID。手动创建后请刷新列表再核对。'
  )
  if (target) write('record', '确认抢到 · ' + target.id)
  $('record').onclick = (event) => {
    if (event.isTrusted && target) void send('review', target.id, j.id)
  }
}
function drawConnection() {
  const j = s.job,
    editable = canEdit(j),
    page = s.bind?.page
  const tab = !editable && j ? j.tab : s.bind?.tab
  const connected = editable ? !!page : j?.phase !== 'LOGIN_REQUIRED' && j!.tab >= 0
  const label = editable
    ? page?.kind === 'list'
      ? '实例列表'
      : '克隆选机'
    : j?.checks
      ? '受控选机页'
      : '任务页'
  write(
    'connected',
    waiting && editable
      ? '等待网页加载…'
      : connected
        ? (editable ? '当前页 #' + tab + ' · ' + label : label + ' · #' + tab)
        : j?.phase === 'LOGIN_REQUIRED'
          ? '需重新登录'
          : editable
            ? '等待连接 AutoDL'
            : busy(j)
              ? '准备连接选机页'
              : '任务标签已关闭'
  )
  const connection = $('connected')
  if (connection.title !== connection.textContent) connection.title = connection.textContent ?? ''
  $('connection').classList.toggle('good', connected && !waiting)
  if (!s.bind && editable) {
    write('sourceState', waiting ? '加载中' : '未连接')
    write('openList', waiting ? '在新标签页打开实例列表 ↗' : '打开实例列表 ↗')
    write(
      'identity',
      waiting
        ? '正在等待浏览器完成加载，之后会自动读取，无需重复刷新。'
        : '登录 AutoDL 后，打开容器实例列表或克隆选机页。侧栏会自动读取当前页面。'
    )
  }
}
function render(state: State) {
  if (closed || storageInvalid || state.revision < s.revision) return
  const previous = s.job
  const prev = val('presets')
  const previousPreset = prev && s.presets.find((x) => x.name === prev)
  s = state
  const j = s.job,
    lock = locked(j),
    page = s.bind?.page,
    key = page
      ? JSON.stringify([
          s.bind?.tab,
          page.documentKey,
          page.account,
          page.kind,
          page.kind === 'list'
            ? page.sources
            : [page.sourceId, page.name, page.copy, page.region, page.billing, page.count, page.models]
        ])
      : ''
  const samePreset =
    previousPreset &&
    JSON.stringify(previousPreset.plan) === JSON.stringify(s.presets.find((x) => x.name === prev)?.plan)
  if (previousPreset && !samePreset) {
    input('presets').value = ''
    editingName = ''
    modelEdits = countEdits = true
  }
  const names = JSON.stringify(s.presets.map((x) => x.name))
  if (savedNames !== names) {
    savedNames = names
    select('presets').replaceChildren(
      new Option('自定义方案', ''),
      ...s.presets.map((x) => new Option(x.name, x.name))
    )
    if (samePreset) select('presets').value = prev
  }
  if (!initialized) {
    initialized = true
    if (j && !canEdit(j)) {
      fill(j.plan)
      copyDraft = j.plan.copy
      modelEdits = countEdits = true
      lastAccount = j.account
      lastSource = j.sourceId
    } else if (s.settings) fillSettings(s.settings)
  }
  const editable = canEdit(j)
  const phaseChanged = j && (previous?.id !== j.id || previous.phase !== j.phase)
  if (phaseChanged && (locked(j) || (!locked(j) && locked(previous)))) {
    openCard()?.close()
    if (unresolved(j) || resumable(j) || j.phase === 'PAUSED' || j.phase === 'LOGIN_REQUIRED') view('task')
  }
  if (j && !editable) {
    mode = j.mode
    if (phaseChanged) input(j.waitForStock ? 'untilStock' : 'oneRound').checked = true
  }
  const finished = (!canEdit(previous) && editable) || (locked(previous) && !lock)
  if (finished) {
    if (j?.phase === 'RECORDED' || j?.phase === 'REJECTED') {
      mode = 'simulate'
      input('oneRound').checked = true
    }
    input('permission').checked = false
    consentKey = ''
    if (!pending) pageSync?.schedule()
  }
  if (editable && (key !== lastBind || finished)) {
    // 新文档读取成功后只撤下旧的读页错误，保留其他操作提示和订单状态。
    if (page && pageNotice) {
      pageNotice = false
      write('notice', '')
      visible('notice', false)
    }
    binding()
    lastBind = key
    consentKey = ''
    input('permission').checked = false
  }
  const history = !!j && !lock
  const report = $<HTMLDetailsElement>('report')
  visible('report', !!j)
  if (phaseChanged) {
    report.querySelector('summary')!.setAttribute('aria-disabled', String(lock))
    report.open = !history
    if (!$('task').hidden && (finished || !editable)) document.querySelector('main')!.scrollTop = 0
  }
  taskLink()
  visible('pendingOrder', !!s.pendingOrder && !editable)
  if (s.pendingOrder)
    write(
      'pendingOrder',
      '另有待核对订单 · ' + s.pendingOrder.sourceId + '。当前任务结束后可核对，暂不能再次付费。'
    )
  visible('draft', editable && !!(unresolved(j) || s.pendingOrder))
  visible('settings', editable)
  visible('modes', editable)
  visible('stats', !!j && !unresolved(j))
  visible('start', editable || resumable(j))
  visible('pause', busy(j))
  visible('stop', lock && !unresolved(j))
  visible('controls', j?.phase !== 'CONFIRMING' && (!editable || !$('task').hidden))
  disable('forget', lock || !!s.pendingOrder)
  $('forget').title = lock || s.pendingOrder ? '请先结束当前任务并核对所有订单' : '保留方案和运行设置'
  const status = history
    ? 'history'
    : unresolved(j) || j?.phase === 'PAUSED' || j?.phase === 'BACKOFF' || j?.phase === 'LOGIN_REQUIRED'
      ? 'warning'
      : 'live'
  if ($('task').dataset.status !== status) $('task').dataset.status = status
  if (page || !editable) waiting = undefined
  drawConnection()
  visible('focus', !editable && !!j && j.tab >= 0)
  visible('float', !!j && j.tab >= 0 && !s.pendingOrder && continuous(j) &&
    ['MONITORING', 'BACKOFF', 'PAUSED'].includes(j.phase))
  disable('float', pending)
  const refreshing =
    j && continuous(j) && j.checks && j.phase === 'MONITORING' && !j.next
  let hits = 0
  if (j && !unresolved(j)) for (const h of j.hosts) if (matches(h, j.plan, h.at, j.source?.diskGB, j.mode)) hits++
  const h = resultHost(j)
  const title =
    j?.phase === 'READY'
      ? !h
        ? hits
          ? '有库存，待核价'
          : '本轮未匹配'
        : j.mode === 'watch'
          ? '发现匹配库存'
          : '模拟命中'
      : j
        ? phases[j.phase]
        : ''
  write('phase', refreshing ? '刷新库存中' : title)
  visible('pastSource', history)
  if (history) write('pastSource', '来源 ' + j.sourceId + ' · ' + (j.plan.copy ? '含数据盘' : '仅系统盘'))
  write('reason', j?.reason ?? '')
  const result =
    j?.result?.id ??
    (h && j?.phase === 'READY'
      ? h.id + ' · ' + h.gpu + ' × ' + j.plan.count +
        (j.picked ? ' · ' + formatMoney(hourly(h, j.plan.count)) + '/时' : ' · 扩展未点选')
      : j?.phase === 'READY'
        ? '仅查一轮，未提交'
        : '')
  const summary = history ? [result, formatTime(j.ended || j.last)].filter(Boolean).join(' · ') : ''
  write('brief', summary + (j?.mode === 'simulate' && j.phase === 'READY' && h ? '\n' + j.reason : ''))
  write('checks', j?.checks ?? 0)
  write('hits', hits)
  disable('settings', !editable || pending)
  disable('pause', !busy(j))
  disable('stop', !lock || unresolved(j))
  visible('scan', editable)
  disable('scan', scanning || !editable || pending)
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]'))
    b.disabled = !editable || pending
  drawControls()
  visible('diagnosis', !editable && !unresolved(j))
  write('jobHeading', '当前任务')
  if (j && !$('diagnosis').hidden) {
    const p = j.plan
    const disk = j.mode === 'watch' ? '仅看库存' : p.copy ? '含数据盘' + (j.source?.diskGB ? ' ' + j.source.diskGB + ' GB' : '') : '仅系统盘'
    write(
      'jobInfo',
      [
        [
          j.sourceId,
          p.region,
          j.mode === 'once' ? '授权 1 台，按开机时平台价计费至关机。请勿改动来源或另行下单' : '不会自动付费'
        ].join(' · '),
        p.models.join('、') + ' × ' + p.count + ' · ' + disk,
        preferences(p),
        continuous(j)
          ? '持续等卡 · 每轮读完等 ' + p.interval + ' 秒 · 最长 ' + p.minutes + ' 分钟'
          : '只检查一轮，无卡即结束',
        continuous(j) && j.errors ? '连续异常 ' + j.errors + '/' + p.failures : '',
        j.lastError && !j.reason.includes(j.lastError) ? '最近异常 · ' + j.lastError : ''
      ]
        .filter(Boolean)
        .join('\n')
    )
  }
  if (updateDialog.open) drawUpdate()
  if (editable) drawModels()
  picked(editable && s.pendingOrder ? s.pendingOrder : j)
  timing()
  renderRows()
  if (!$('logs').hidden && document.visibilityState !== 'hidden') renderLogs()
}
function taskLink() {
  const j = s.job,
    order = s.pendingOrder || unresolved(j)
  const show = !$('task').hidden ? false : !!(order || locked(j))
  visible('jumpTask', show)
  if (show) write('jumpTask', (order ? '订单待核对' : phases[j!.phase]) + ' · 查看任务 →')
}
function view(name: string) {
  for (const peer of document.querySelectorAll<HTMLButtonElement>('[data-view]')) {
    const current = peer.dataset.view === name
    peer.classList.toggle('active', current)
    if (current) peer.setAttribute('aria-current', 'page')
    else peer.removeAttribute('aria-current')
  }
  for (const id of ['task', 'hosts', 'logs']) visible(id, id === name)
  visible('controls', s.job?.phase !== 'CONFIRMING' && (!canEdit(s.job) || name === 'task'))
  taskLink()
  timing()
  renderRows()
  if (name === 'logs') renderLogs()
  if (name === 'hosts' && s.bind?.page.kind === 'clone' && s.bind.page.scanned) pageSync?.schedule()
  document.querySelector('main')!.scrollTop = 0
}
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-view]'))
  b.onclick = () => view(b.dataset.view!)
$('jumpTask').onclick = () => view('task')
$('report').querySelector('summary')!.onclick = (event) => {
  if (locked(s.job)) event.preventDefault()
}

function resetConsent() {
  consentKey = ''
  input('payConsent').checked = false
  input('permission').checked = false
  drawControls()
}
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]'))
  b.onclick = () => {
    if (mode === b.dataset.mode) return
    mode = b.dataset.mode as Mode
    input(mode === 'once' ? 'untilStock' : 'oneRound').checked = true
    resetConsent()
    if (!$('authorization').hidden) $('authorization').scrollIntoView?.({ block: 'center' })
  }
$('settings').addEventListener('change', rememberDraft)
$('settings').addEventListener('input', (event) => {
  if (event.target !== input('source')) dirty = true
  if (event.target !== input('presets') && event.target !== input('source')) presetEdited()
  write('savedRun', '')
  write('draftNote', '')
  $('draftNote').classList.remove('bad')
  const target = event.target as HTMLElement
  if (target.closest('#filters'))
    write('filterError', $('filters').querySelector('input:invalid') ? '请核对版本格式和可扩容空间。' : '')
  if (target.closest('#runSettings')) {
    const invalid = !!$('runSettings').querySelector('input:invalid')
    $('savedRun').classList.toggle('bad', invalid)
    if (invalid) write('savedRun', '请核对间隔、时长和异常次数。')
  }
  if (!scanning && !openCard()) notice()
  resetConsent()
})
input('source').onchange = () => {
  const page = s.bind?.page
  lastSource = val('source')
  if (
    page?.kind === 'list' &&
    val('presets') &&
    s.presets.find((p) => p.name === val('presets'))?.plan.region !==
      page.sources.find((x) => x.id === val('source'))?.region
  )
    input('presets').value = ''
  updateSource(true)
  restoreDraft()
  if (
    page?.kind === 'list' &&
    page.sources.some((item) => item.id === lastSource && item.status === '已关机')
  ) {
    dirty = true
    rememberDraft()
  }
  drawModels()
  renderRows()
  resetConsent()
}
input('models').oninput = () => {
  modelEdits = true
  drawModels()
}
input('count').oninput = () => {
  countEdits = true
}
input('copy').onchange = () => {
  copyDraft = input('copy').checked
}
input('permission').onchange = () => {
  consentKey = ''
  input('payConsent').checked = false
  drawAuthorization()
}
$('waitChoice').onchange = resetConsent
input('payConsent').onchange = (event) => {
  consentKey = ''
  if (event.isTrusted && input('payConsent').checked) {
    try {
      consentKey = grantScope(fromForm())
    } catch {
      input('payConsent').checked = false
    }
  }
  drawAuthorization()
}
on('resetRun', async () => {
  const before = runKeys.map(val).join('/')
  if (!(await send('settings', null))) return
  if (runKeys.map(val).join('/') !== before) {
    notice('已恢复本机默认值，保留刚编辑的草稿')
    return
  }
  fillSettings(defaults)
  $('savedRun').classList.remove('bad')
  dirty = true
  rememberDraft()
  presetEdited()
  resetConsent()
  write('savedRun', '已恢复默认')
})
on('saveRun', async () => {
  const next = runSettings({
    interval: Number(val('interval')),
    minutes: Number(val('minutes')),
    failures: Number(val('failures'))
  })
  if ((await send('settings', next)) && runKeys.every((k) => Number(val(k)) === next[k])) {
    dirty = true
    rememberDraft()
    write('savedRun', '已保存到本机')
  }
})
input('level').onchange = renderLogs
input('only').onchange = renderRows
input('presets').onchange = () => {
  const preset = s.presets.find((x) => x.name === val('presets'))
  editingName = ''
  if (preset) {
    if (val('region') && preset.plan.region !== val('region')) {
      notice('方案与源实例地区不同，未切换')
      input('presets').value = ''
      return
    }
    if (s.bind?.page.kind === 'clone' && preset.plan.copy !== s.bind.page.copy) {
      notice('数据盘选项不同，未切换')
      input('presets').value = ''
      return
    }
    fill(preset.plan)
    copyDraft = preset.plan.copy
    modelEdits = countEdits = true
  } else {
    modelEdits = countEdits = false
    copyDraft = defaults.copy
    fill(defaults)
    fillSettings(s.settings ?? defaults)
    updateSource(true)
  }
  dirty = true
  rememberDraft()
  drawModels()
  resetConsent()
}
// 普通卡片直接编辑原控件，只有发信、删除和创建需要独立操作。
let scanAfterDialog = false
const openCard = () => document.querySelector<HTMLDialogElement>('dialog[open]')
function openDialog(card: HTMLDialogElement) {
  if (openCard() || card.open) return
  card.showModal()
  card.scrollTop = 0
}
for (const id of ['filters', 'runSettings', 'about', 'plans', 'emailDialog', 'updates']) {
  const card = $<HTMLDialogElement>(id)
  for (const b of card.querySelectorAll<HTMLButtonElement>('.close,.done'))
    b.onclick = () => {
      if (b.classList.contains('done')) {
        const invalid = card.querySelector<HTMLInputElement>('input:invalid')
        if (invalid) {
          invalid.reportValidity()
          return
        }
        if (id === 'filters' && $('filterError').textContent) {
          input('cuda').focus()
          return
        }
        if (id === 'runSettings' && $('savedRun').classList.contains('bad')) return
      }
      card.close()
    }
  card.addEventListener('close', () => {
    if (id === 'filters' || id === 'runSettings') rememberDraft()
    if (scanAfterDialog && !openCard()) {
      scanAfterDialog = false
      pageSync?.schedule()
    }
  })
}
for (const [trigger, id] of [
  ['filterEntry', 'filters'],
  ['runEntry', 'runSettings'],
  ['help', 'about']
]) {
  $(trigger).onclick = () => {
    if (id === 'about') write('helpNote', '')
    openDialog($<HTMLDialogElement>(id))
  }
}
$('resetFilters').onclick = () => {
  input('cuda').value = input('driver').value = ''
  input('minExpand').value = '0'
  input('extraPage').checked = false
  input('cuda').dispatchEvent(new Event('input', { bubbles: true }))
  rememberDraft()
}

const dialog = $<HTMLDialogElement>('plans')
on('manage', () => {
  input('name').value = val('presets') || editingName
  disable('delete', !val('presets'))
  openDialog(dialog)
  input('name').select()
  notice()
})
on('commit', async () => {
  const name = val('name')
  const next = presets([...s.presets.filter((p) => p.name !== name), { name, plan: fromForm() }])
  if (s.presets.some((p) => p.name === name) && !confirm('更新同名方案？')) return
  if (await send('presets', next)) {
    acceptState((await chrome.storage.local.get('state')).state)
    dialog.close()
    if (s.presets.some((x) => x.name === name)) input('presets').value = name
    editingName = name
    modelEdits = countEdits = true
    notice('方案已保存 · ' + name)
  }
})
on('delete', async () => {
  dialog.close()
  if (val('presets') && confirm('删除当前选中方案？')) {
    editingName = ''
    await send(
      'presets',
      s.presets.filter((x) => x.name !== val('presets'))
    )
  }
})
on('exportPlan', () => download('AutoDL-Watch-plans.json', JSON.stringify(presets(s.presets), null, 2)))
on('importPlan', () => input('file').click())
input('file').onchange = async () => {
  dialog.close()
  const file = input('file').files?.[0]
  input('file').value = ''
  if (!file) return
  try {
    if (file.size > 200000) throw new Error('文件过大')
    const incoming = presets(JSON.parse(await file.text()))
    await send('presets', presets([...s.presets, ...incoming]))
  } catch {
    notice('导入失败，请检查格式、大小或重名。原方案已保留。')
  }
}
$('start').onclick = async (event) => {
  if (storageInvalid || pending || scanning || (!event.isTrusted && mode === 'once')) return
  if (reviewing()) {
    $<HTMLDetailsElement>('report').open = true
    document.querySelector<HTMLButtonElement>('[data-view="task"]')?.click()
    $('tracking').scrollIntoView({ block: 'center' })
    return
  }
  rememberDraft()
  pending = true
  disable('start', true)
  disable('settings', true)
  write('start', '正在核对页面…')
  notice()
  try {
    if (resumable(s.job)) return void (await send('resume'))
    if (!val('source')) throw new Error('请先选择已关机的源实例')
    const b = s.bind!,
      plan = fromForm(),
      permission = waitForStock()
    if (permission && mode !== 'once' && !input('permission').checked) throw new Error('请先确认持续监测许可')
    let authorization
    if (mode === 'once') {
      if (!input('payConsent').checked || !consentKey || grantScope(plan) !== consentKey)
        throw new Error('请先核对本次授权范围')
      authorization = {
        scope: consentKey,
        platformAllowed: true,
        acceptPlatformRate: true,
        issued: Date.now()
      }
    }
    resetConsent()
    await send('start', {
      tab: b.tab,
      documentKey: b.page.documentKey,
      plan,
      mode,
      sourceId: val('source'),
      permission,
      authorization
    })
  } catch (e) {
    notice(e instanceof Error ? e.message : '请检查任务设置')
  } finally {
    pending = false
    render(s)
    // 列表入口会在启动期间切到选机页，此时标签事件因任务占用而被跳过。
    if (canEdit(s.job)) pageSync?.schedule()
  }
}
for (const op of ['pause', 'stop', 'focus']) on(op, () => send(op))
$('float').onclick = async (event) => {
  if (!event.isTrusted || $('float').hidden || input('float').disabled || !s.job) return
  disable('float', true)
  const id = s.job.id
  try {
    const win = await chrome.windows.getCurrent()
    if (win.id === undefined || !(await send('float', win.id, id))) return
    if (closed || s.job?.id !== id || unresolved(s.job) || s.pendingOrder) return
    // Edge 版本可能只支持打开。确认浮窗已挂载后才收起当前浏览器的侧栏。
    if (!chrome.sidePanel?.close) throw Error()
    await chrome.sidePanel.close({ windowId: win.id })
  } catch {
    notice('无法自动收起侧栏。若已看到悬浮窗，可点侧栏右上角 ×。')
  } finally {
    disable('float', pending)
  }
}
$('openList').onclick = async (event) => {
  if (!event.isTrusted || s.bind || !canEdit(s.job) || reviewTarget(s)) return
  try {
    await chrome.tabs.create({ url: SITE + LIST, active: true })
  } catch {
    notice('请在官网打开容器实例列表')
  }
}
$('repo').onclick = async () => {
  try {
    await chrome.tabs.create({ url: 'https://github.com/Violet2726/autodl-watch', active: false })
  } catch {
    notice('仓库未打开，请在浏览器访问 github.com/Violet2726/autodl-watch')
  }
}
// 侧栏打开时只使用已读的本机摘要。自动检查不参与读表和任务调度。
const updateDialog = $<HTMLDialogElement>('updates')
const localVersion = chrome.runtime.getManifest().version
type VersionOp = 'check' | 'automatic' | 'enable' | 'disable' | 'download' | 'reload'
let releases: Updates | undefined, versionOp: VersionOp | undefined
function updateBlocked() {
  return !initialized || storageInvalid || pending || locked(s.job) || !!s.pendingOrder
}
function showUpdate(value: unknown) {
  releases = updateSettings(value)
  const newer = !!releases?.version && compareVersion(releases.version, localVersion) > 0
  const button = $('version')
  if (newer) button.dataset.new = ''
  else delete button.dataset.new
  button.title = newer ? '有新版 v' + releases?.version + ' 可用' : '版本更新'
  button.setAttribute('aria-label', '当前版本 v' + localVersion + '，' + button.title)
  if (updateDialog.open) drawUpdate()
}
function drawUpdate() {
  const checkingVersion = versionOp === 'enable' || versionOp === 'check' || versionOp === 'automatic'
  const latest = releases?.version
  const newer = !!latest && compareVersion(latest, localVersion) > 0
  const blocked = updateBlocked()
  const now = Date.now()
  const stale = !!releases && (updateDue(releases, now) || (releases.at ?? 0) > now)
  write(
    'updateState',
    checkingVersion
      ? '正在检查 GitHub 正式版…'
      : !releases
        ? '无法识别上次记录，请重新检查。'
        : releases.error
          ? updateErrors[releases.error]
          : !latest
            ? '尚未检查正式版'
            : stale
              ? '上次查到 v' + latest + '，请重新检查'
              : newer
                ? '发现新版本 v' + latest
                : compareVersion(latest, localVersion) < 0
                  ? '本机版本较新，正式版为 v' + latest
                  : '已是最新正式版'
  )
  if ($('updateFeedback').textContent === $('updateState').textContent) versionNote()
  $('updateState').classList.toggle('ok', newer && !stale && !checkingVersion)
  write(
    'lastCheck',
    releases?.at
      ? '上次检查 ' +
          new Date(releases.at).toLocaleString('zh-CN', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
          })
      : '尚无检查记录'
  )
  const notes = newer ? releases?.notes : ''
  visible('releaseNotes', !!notes)
  $('releaseNotes').replaceChildren(...(notes ? notes.split('\n').map((line) => element('li', line)) : []))
  input('autoUpdate').checked = versionOp === 'enable' || (versionOp !== 'disable' && !!releases?.auto)
  disable('autoUpdate', versionOp === 'disable' || (!releases?.auto && (blocked || !!versionOp)))
  visible('updateGuard', blocked)
  write(
    'updateGuard',
    s.pendingOrder || unresolved(s.job)
      ? '先核对待处理订单，期间暂停更新。'
      : '请先结束任务并核对本机状态，再操作更新。'
  )
  const canInstall = newer && !stale
  visible('downloadUpdate', canInstall)
  visible('reloadUpdate', canInstall)
  $('checkUpdate').classList.toggle('primary', !canInstall)
  for (const id of ['checkUpdate', 'downloadUpdate', 'reloadUpdate']) disable(id, blocked || !!versionOp)
  disable('releasePage', blocked)
}
function versionNote(message = '', error = false) {
  write('updateFeedback', message)
  visible('updateFeedback', !!message)
  $('updateFeedback').classList.toggle('bad', error)
}
let versionAction = 0
async function versionCommand(op: VersionOp) {
  if (op !== 'disable' && (versionOp || updateBlocked())) return
  const current = ++versionAction
  const install = op === 'download' || op === 'reload'
  versionOp = op
  if (updateDialog.open) {
    versionNote()
    drawUpdate()
  }
  try {
    const reply: UpdateReply = await chrome.runtime.sendMessage({
      channel: 'watch-update',
      op,
      revision: s.revision,
      ...(install && { version: releases?.version })
    })
    if (current !== versionAction || closed || !updateDialog.open) return
    if (!reply?.ok) {
      if (op !== 'automatic' && reply?.message !== $('updateState').textContent)
        versionNote(reply?.message || '检查未完成，请稍后重试。', true)
    } else if (op === 'download') {
      $<HTMLDetailsElement>('updateHow').open = true
      versionNote('已发起下载。请在 Edge 下载记录中确认完成，再解压覆盖原目录。')
    }
  } catch {
    if (current === versionAction && op !== 'automatic' && updateDialog.open)
      versionNote(op === 'reload' ? '请重开侧栏核对版本。' : '操作未完成，请重新打开侧栏检查。', true)
  } finally {
    if (current === versionAction) {
      versionOp = undefined
      if (updateDialog.open) drawUpdate()
    }
  }
}
function checkOnOpen() {
  if (
    releases?.auto &&
    updateDue(releases, Date.now()) &&
    !updateBlocked() &&
    document.visibilityState === 'visible'
  )
    void versionCommand('automatic')
}
$('version').onclick = () => {
  versionNote()
  write('currentVersion', 'v' + localVersion)
  $<HTMLDetailsElement>('updateHow').open = false
  drawUpdate()
  openDialog(updateDialog)
}
$('checkUpdate').onclick = () => void versionCommand('check')
input('autoUpdate').onchange = () => void versionCommand(input('autoUpdate').checked ? 'enable' : 'disable')
$('downloadUpdate').onclick = (event) => {
  if (event.isTrusted) void versionCommand('download')
}
$('reloadUpdate').onclick = (event) => {
  if (
    event.isTrusted &&
    !updateBlocked() &&
    confirm('确认已将新版文件完整覆盖到原扩展目录？重新加载会关闭侧栏，未保存的输入可能丢失。')
  )
    void versionCommand('reload')
}
$('releasePage').onclick = () => {
  if (!updateBlocked())
    void chrome.tabs
      .create({ url: 'https://github.com/Violet2726/autodl-watch/releases/latest', active: true })
      .catch(() => versionNote('发布页未能打开。', true))
}

// 邮箱为扩展级设置，不读写方案、任务或授权。
const emailDialog = $<HTMLDialogElement>('emailDialog')
let mail: EmailStatus | undefined
let malformed = false,
  saving = false,
  testing = false,
  action = 0
const secret = input('emailKey')
let formStamp: string | undefined
const mailChanged = () =>
  !!val('emailKey') ||
  val('emailService') !== (mail?.service ?? '') ||
  val('emailTemplate') !== (mail?.template ?? '')

function emailGuide(show: boolean) {
  $('mailSteps').classList.toggle('compact', !show)
  $('emailHelp').setAttribute('aria-expanded', String(show))
  write('emailHelp', show ? '收起步骤' : '查看步骤')
}
$('emailHelp').onclick = () => emailGuide($('mailSteps').classList.contains('compact'))
for (const [button, id] of [
  ['copySubject', 'mailSubject'],
  ['copyBody', 'mailBody']
]) {
  $(button).onclick = async () => {
    const field = $(id)
    write('copySubject', '复制')
    write('copyBody', '复制')
    try {
      await navigator.clipboard.writeText(field.textContent!)
      write(button, '已复制')
    } catch {
      window.getSelection()?.selectAllChildren(field)
      write(button, '按 Ctrl+C')
    }
  }
}
function emailButtons() {
  const service = val('emailService'),
    template = val('emailTemplate'),
    key = val('emailKey')
  const changed = mailChanged(),
    stale = formStamp !== mail?.stamp
  const enabled = mail?.enabled === true
  const missing = !service ? 'Service ID' : !template ? 'Template ID' : !key && !mail ? 'Public Key' : ''
  let invalid = ''
  for (const [id, value, name] of [
    ['emailService', service, 'Service ID'],
    ['emailTemplate', template, 'Template ID'],
    ['emailKey', key, 'Public Key']
  ]) {
    disable(id, saving)
    const bad = !!value && !(id === 'emailKey' ? publicKey(value) : emailId(value))
    if (bad && !invalid) invalid = name
    $(id).setAttribute('aria-invalid', String(bad))
  }
  secret.placeholder = mail ? '已保存，留空沿用原公钥' : '粘贴 Public Key'
  write(
    'emailFieldsHint',
    stale || malformed || saving
      ? ''
      : invalid
        ? invalid + ' 格式不正确。只粘贴该项的值，不要填写网址或密码。'
        : missing && changed
          ? '还需填写 ' + missing
          : changed && mail
            ? '请先保存更改，再测试。'
            : ''
  )
  $('emailFieldsHint').classList.toggle('bad', !!invalid)
  write('emailSave', !mail ? '保存并启用' : !enabled ? '重新启用' : '保存更改')
  visible('emailSave', !enabled || changed)
  disable('emailSave', saving || stale || malformed || (!changed && enabled) || !!missing || !!invalid)
  write('emailTest', testing ? '发送中…' : '发送测试邮件')
  visible('emailTest', enabled && !changed)
  $('emailTest').classList.toggle('primary', enabled && !changed)
  disable('emailTest', saving || stale || testing || changed || !enabled)
  visible('emailDisable', enabled)
  disable('emailDisable', saving || stale)
  visible('emailClear', !!mail || malformed)
  disable('emailClear', saving || stale)
}
function emailNote(text: string, error = false) {
  write('emailResult', text)
  $('emailResult').classList.toggle('bad', error)
}
function emailView() {
  emailGuide(!mail)
  write('copySubject', '复制')
  write('copyBody', '复制')
  formStamp = mail?.stamp
  input('emailService').value = mail?.service ?? ''
  input('emailTemplate').value = mail?.template ?? ''
  secret.value = ''
  emailButtons()
}
function showEmail(value: unknown) {
  const previous = mail
  const editing = emailDialog.open && !saving && mailChanged()
  mail = emailStatus(value) ? value : undefined
  malformed = value !== undefined && !mail
  const enabled = !!mail?.enabled
  const problem = malformed || !!(mail && !['off', 'ready', 'accepted', 'unknown'].includes(mail.result))
  const label = malformed ? '请检查' : enabled ? '已启用' : mail ? '已关闭' : '未启用'
  const button = $('emailButton')
  button.title = '邮箱提醒 · ' + (problem ? '请检查设置' : label)
  button.setAttribute('aria-label', button.title)
  if (problem || enabled) button.dataset.mark = problem ? 'warning' : 'on'
  else delete button.dataset.mark
  if (!emailDialog.open) return
  if (
    !editing &&
    (previous?.stamp !== mail?.stamp ||
      previous?.service !== mail?.service ||
      previous?.template !== mail?.template)
  )
    emailView()
  write('emailBadge', label)
  $('emailBadge').classList.toggle('ok', enabled && !problem)
  if (formStamp !== mail?.stamp) {
    emailNote('其他侧栏已更改设置。请关闭并重新打开后核对。', true)
    emailButtons()
    return
  }
  emailNote(
    malformed
      ? '邮箱设置异常，请清除后重新配置。'
      : mail
        ? (mail.at ? formatTime(mail.at) + ' · ' : '') + emailResults[mail.result]
        : '',
    problem
  )
  emailButtons()
}
$('emailButton').onclick = () => {
  openDialog(emailDialog)
  emailView()
  showEmail(malformed ? null : mail)
}
emailDialog.onclose = () => {
  secret.value = ''
}
for (const id of ['emailService', 'emailTemplate', 'emailKey']) input(id).oninput = emailButtons
for (const [id, url] of [
  ['emailServices', 'https://dashboard.emailjs.com/admin'],
  ['emailTemplates', 'https://dashboard.emailjs.com/admin/templates'],
  ['emailAccount', 'https://dashboard.emailjs.com/admin/account']
]) {
  $(id).onclick = async () => {
    try {
      // 在当前页旁边打开控制台，关闭后便于回到原来的任务。
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
      await chrome.tabs.create({
        url,
        active: true,
        windowId: tab?.windowId,
        openerTabId: tab?.id,
        index: tab ? tab.index + 1 : undefined
      })
    } catch {
      emailNote('请在浏览器打开 EmailJS 控制台。', true)
    }
  }
}
async function emailAction(op: 'enable' | 'disable' | 'clear' | 'test') {
  const test = op === 'test'
  if (saving || (test && testing)) return
  const key = op === 'enable' ? val('emailKey') : ''
  const service = val('emailService'),
    template = val('emailTemplate')
  if (op === 'enable' && (!emailId(service) || !emailId(template) || ((key || !mail) && !publicKey(key))))
    return emailNote('请填写有效的 ID 和 Public Key，不要填写网址、授权码或密码。', true)
  if (op === 'clear' && !confirm('关闭邮箱提醒并清除本机邮箱配置？不会删除 EmailJS 服务和模板。')) return
  const stamp = formStamp
  const current = ++action
  if (test) testing = true
  else saving = true
  emailButtons()
  try {
    // 权限申请必须直接来自用户手势。
    if ((op === 'enable' || test) && !(await chrome.permissions.request({ origins: [EMAIL_ORIGIN] }))) {
      if (current === action) emailNote('未获得 EmailJS 权限，未保存或发送。', true)
      return
    }
    if (closed || current !== action) return
    if (!emailDialog.open || stamp !== mail?.stamp) return emailNote('邮箱设置已改变，未执行。', true)
    const reply: EmailReply = await chrome.runtime.sendMessage({
      channel: 'watch-email',
      stamp,
      op,
      ...(op === 'enable' && { service, template, ...(key && { key }) })
    })
    if (closed || current !== action) return
    if (test && stamp !== mail?.stamp) return
    if (!reply?.ok) return emailNote(reply?.message || '邮箱操作未完成。', true)
    if (test) {
      emailNote(reply.message || emailResults.accepted)
    } else {
      if (stamp === mail?.stamp) {
        if (op === 'clear') showEmail(undefined)
        else if (reply.email) showEmail(reply.email)
      }
      emailView()
      if (op === 'clear' && !mail) emailNote('已清除本机邮箱配置。')
    }
  } catch {
    if (current === action) emailNote('邮箱操作未确认，请检查网站权限或重新打开侧栏。', true)
  } finally {
    if (test) testing = false
    else saving = false
    emailButtons()
  }
}
$('emailSave').onclick = () => emailAction('enable')
$('emailTest').onclick = () => emailAction('test')
$('emailDisable').onclick = () => emailAction('disable')
$('emailClear').onclick = () => emailAction('clear')

on('test', async () => {
  if (await send('test')) notice('已发送测试提醒。若未收到，请查看日志和系统通知设置。')
})
on('scan', async () => {
  if (scanning || pending || !canEdit(s.job)) return
  scanning = true
  resetConsent()
  disable('scan', true)
  write('scanLabel', waiting ? '读取中…' : '刷新中…')
  if (!s.bind && !waiting) write('identity', '正在刷新网页，加载完成后会自动读取。')
  try {
    const result = await send('scan', waiting)
    if (result) {
      waiting = result.waiting
      // 完成事件可能先于本次回信。交接时补看一次，之后只跟随标签，不再次刷新。
      pageSync?.cancel()
      if (waiting || result.retry) pageSync?.schedule()
      notice()
    } else {
      waiting = undefined
    }
  } finally {
    scanning = false
    write('scanLabel', '读取当前页')
    render(s)
  }
})
on('authLink', () => {
  const field = input('payConsent')
  field.scrollIntoView?.({ block: 'center' })
  field.focus()
})
on('listFocus', async () => {
  if (await send('focus', 'list', reviewTarget(s)?.id)) pageSync?.schedule()
})
$('acknowledge').onclick = (event) => {
  const order = reviewTarget(s)
  if (
    event.isTrusted &&
    order?.phase === 'VERIFYING' &&
    confirm('你已在官网核实本单创建成功？将记录本人确认的结果，不关联新 ID。结果不明请取消。')
  )
    void send('review', '已核实抢到', order.id)
}
on(
  'confirmedFailure',
  () =>
    reviewTarget(s)?.phase === 'VERIFYING' &&
    prompt(
      '仅当官网明确拒绝、无待处理弹窗且确认无新订单时，输入“确认失败”。扩展将新开列表复查。结果不明请勿解锁。'
    ) === '确认失败' &&
    send('review', '确认失败', reviewTarget(s)?.id)
)
on('clear', () => confirm('清空本地日志？') && send('clear'))
on('forget', async () => {
  if (
    !confirm('清除本地页面、任务、草稿、结果与日志？预设、默认运行设置与邮箱配置将保留。') ||
    !(await send('forget'))
  )
    return
  discardDraft()
})
on('clipboard', async () => {
  try {
    await navigator.clipboard.writeText(logText())
    notice('已复制当前筛选日志')
  } catch {
    notice('无法写入剪贴板，请改用导出日志')
  }
})
on('exportLog', () => download('AutoDL-Watch-log.txt', logText()))
fill(defaults)
write('version', 'v' + localVersion)
let deferred: unknown
function acceptState(value: unknown) {
  if (closed) return
  // 只暂存尚未展示的同任务监控快照，绝不将未校验的数据用于界面或操作。
  // 暂停、订单、异常及任务切换仍即时校验。后台始终独立验证完整记录。
  const next = value as State | undefined
  if (next && Number.isSafeInteger(next.revision)) {
    if (next.revision < ((deferred as State | undefined)?.revision ?? s.revision)) return
    if (
      document.visibilityState === 'hidden' &&
      !pending &&
      !storageInvalid &&
      s.job?.phase === 'MONITORING' &&
      next.job?.phase === 'MONITORING' &&
      next.job.id === s.job.id
    ) {
      deferred = value
      return
    }
  }
  deferred = undefined
  try {
    savedState(value)
    if (storageInvalid && value.revision >= s.revision) {
      storageInvalid = false
      notice()
    }
    render(value)
  } catch {
    openCard()?.close()
    storageInvalid = true
    consentKey = ''
    input('payConsent').checked = false
    input('permission').checked = false
    disable('start', true)
    disable('forget', true)
    disable('settings', true)
    visible('tracking', false)
    visible('authorization', false)
    notice()
  }
}
// 首读与存储事件竞争时逐键合并。先确定草稿和邮箱，再渲染最新的业务记录。
let initial: Record<string, chrome.storage.StorageChange> | undefined = {}
function stateChanged(changes: Record<string, chrome.storage.StorageChange>, area: string) {
  if (area !== 'local' || closed) return
  if (initial) {
    for (const k of ['lastDraft', 'email', 'updates', 'state'])
      if (changes[k]) {
        if (k === 'state') {
          const prev = initial.state?.newValue as State | undefined,
            curr = changes.state.newValue as State | undefined
          if (prev && curr && prev.revision > curr.revision) continue
        }
        initial[k] = changes[k]
      }
    return
  }
  if (changes.lastDraft) {
    if (changes.lastDraft.newValue == null) discardDraft()
    else remembered = readDraft(changes.lastDraft.newValue)
  }
  if (changes.state) acceptState(changes.state.newValue)
  if (changes.email) showEmail(changes.email.newValue)
  if (changes.updates) showUpdate(changes.updates.newValue)
}
chrome.storage.onChanged.addListener(stateChanged)
void chrome.storage.local
  .get(['state', 'email', 'lastDraft', 'updates'])
  .then((data) => {
    if (closed) return
    const updates = initial!
    initial = undefined
    remembered = readDraft(updates.lastDraft ? updates.lastDraft.newValue : data.lastDraft)
    showEmail(updates.email ? updates.email.newValue : data.email)
    showUpdate(updates.updates ? updates.updates.newValue : data.updates)
    const change = updates.state
    const fresh = change?.newValue as State | undefined
    const stored = data.state as State | undefined
    acceptState(
      change && !(stored && fresh && stored.revision > fresh.revision)
        ? fresh
        : stored === undefined
          ? s
          : stored
    )
    checkOnOpen()
    if (chrome.tabs?.onActivated) {
      pageSync = followActivePage(
        () => {
          if (storageInvalid || pending || !canEdit(s.job)) return false
          if (!openCard()) return true
          scanAfterDialog = true
          return false
        },
        async (last) => {
          if (scanning) return false
          scanning = true
          disable('scan', true)
          drawAuthorization()
          try {
            const r = await chrome.runtime.sendMessage({
              channel: 'watch-panel',
              op: 'autoScan',
              summary: $('hosts').hidden,
              input: waiting
            })
            if (closed || !canEdit(s.job)) return true
            if (r?.ok) {
              if (waiting || r.waiting) {
                waiting = r.waiting
                drawConnection()
              }
              return !r.retry && ($('hosts').hidden || s.bind?.page.kind !== 'clone' || !s.bind.page.scanned)
            }
            if (!s.bind && (last || r?.message?.includes('读取当前页'))) {
              if (last) waiting = undefined
              drawConnection()
              write(
                'identity',
                r?.message?.includes('读取当前页')
                  ? r.message
                  : (r?.message || '自动读取未完成') + '。处理后点「读取当前页」。'
              )
            }
            return false
          } catch {
            if (last && !s.bind) write('identity', '后台暂未响应，请重新打开侧栏。')
            return false
          } finally {
            scanning = false
            disable('scan', !canEdit(s.job) || pending)
            drawAuthorization()
          }
        }
      )
    }
  })
  .catch(() => {
    initial = undefined
    acceptState(undefined)
  })
function refreshVisible() {
  if (document.visibilityState === 'visible') {
    if (deferred) acceptState(deferred)
    else render(s)
    if (!scanning) pageSync?.schedule()
    checkOnOpen()
  } else {
    rememberDraft()
    clearTimeout(clock)
    clearTimeout(snapshotExpiry)
  }
}
document.addEventListener('visibilitychange', refreshVisible)
window.addEventListener(
  'pagehide',
  () => {
    rememberDraft()
    secret.value = ''
    closed = true
    deferred = undefined
    pageSync?.stop()
    clearTimeout(clock)
    chrome.storage.onChanged.removeListener(stateChanged)
    clearTimeout(snapshotExpiry)
    document.removeEventListener('visibilitychange', refreshVisible)
  },
  { once: true }
)

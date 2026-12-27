import {
  busy,
  continuous,
  locked,
  editable as canEdit,
  resumable,
  pendingReview,
  unresolved,
  sameList,
  defaults,
  formatMoney,
  formatTime,
  inventoryKey,
  type RunSettings,
  type State,
  type Mode,
  phases,
  type Plan,
  type Job
} from '../domain'
import { reasons, presets, validate, FRESH, runSettings } from '../filters'
import { scope } from '../authorization'
import { matchNew } from '../workflow'
import { modelSuggestions } from '../catalog'
import { savedState } from '../protocol'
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
let pageSync: ReturnType<typeof followActivePage> | undefined
function fillSettings(settings: RunSettings) {
  for (const k of runKeys) input(k).value = String(settings[k])
}
const strings = ['region', 'cuda', 'driver'] as const
const nums = ['count', 'interval', 'failures', 'minutes', 'minExpand'] as const
let s: State = { presets: [], logs: [], revision: 0 }
let mode: Mode = 'simulate',
  pending = false,
  scanning = false,
  lastBind = '',
  initialized = false
let modelEdits = false,
  countEdits = false,
  copyDraft = false,
  chipKey = '',
  savedNames = '',
  editingName = '',
  lastAccount = '',
  lastSource = ''
function notice(message = '') {
  const id = $<HTMLDialogElement>('plans').open ? 'planError' : 'notice'
  write(id, message)
  visible(id, !!message)
}
async function send(op: string, data?: unknown) {
  notice()
  try {
    const r = await chrome.runtime.sendMessage({
      channel: 'watch-panel',
      op,
      input: data,
      job: s.job?.id,
      revision: s.revision
    })
    if (!r?.ok) throw new Error(r?.message || '后台未响应')
    return true
  } catch (e) {
    notice(
      e instanceof Error && /[\u4e00-\u9fff]/.test(e.message)
        ? e.message
        : '后台连接中断，请重新打开侧栏并核对任务，勿重复下单'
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
    copy: input('copy').checked,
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
function updateSource(reset = false) {
  const page = s.bind?.page
  const pick = page?.kind === 'list' ? page.sources.find((x) => x.id === val('source')) : undefined
  const clone = page?.kind === 'clone' ? page : undefined
  const off = pick?.status === '已关机'
  input('region').value = pick?.region || clone?.region || ''
  write('sourceState', pick?.status || (clone ? '克隆页' : page ? '待选择' : '未连接'))
  $('sourceState').classList.toggle('ok', off || !!clone)
  write(
    'identity',
    pick
      ? [
          pick.id,
          pick.region + ' · ' + pick.machine + ' · ' + pick.gpu + ' × ' + pick.count,
          off ? '' : '请先手动关机，助手不会关机'
        ]
          .filter(Boolean)
          .join('\n')
      : clone
        ? [
            (clone.name ? clone.name + ' · ' : '') + clone.sourceId,
            clone.region + ' · ' + clone.billing + ' · ' + (clone.copy ? '复制数据盘' : '仅系统盘'),
            '开始时将再次核对实例列表'
          ].join('\n')
        : '只接受已关机的源实例，不会自动关机。'
  )
  input('copy').checked = clone?.copy ?? copyDraft
  if (reset && !val('presets') && (pick || clone)) {
    if (!modelEdits) input('models').value = clone ? clone.models.join(', ') : (pick?.gpu ?? '')
    if (!countEdits) input('count').value = String(clone?.count ?? pick?.count ?? 1)
  }
  disable('copy', !!clone)
  visible('sourcePicker', !clone)
}
function drawModels() {
  const page = s.bind?.page,
    region = val('region')
  const picked = split(val('models'))
  const suggestion = page
    ? modelSuggestions(page, region, s.catalogs ?? [], Date.now())
    : { choices: [], caption: '' }
  const key = JSON.stringify([suggestion, picked])
  if (key === chipKey) return
  chipKey = key
  write('modelOrigin', suggestion.caption)
  visible('modelOrigin', !!suggestion.caption)
  const box = $('available'),
    top = box.scrollTop
  box.replaceChildren()
  for (const name of suggestion.choices) {
    const selected = picked.includes(name)
    const b = element('button', (selected ? '✓ ' : '+ ') + name)
    b.setAttribute('aria-pressed', String(selected))
    b.onclick = () => {
      input('models').value = (selected ? picked.filter((x) => x !== name) : [...picked, name]).join(', ')
      modelEdits = true
      presetEdited()
      drawModels()
      resetConsent()
    }
    box.append(b)
  }
  box.scrollTop = top
}
function binding() {
  const page = s.bind?.page,
    box = select('source'),
    before = page?.account === lastAccount ? lastSource : ''
  box.replaceChildren()
  if (page?.kind === 'list') {
    box.add(new Option('请选择源实例（' + page.sources.length + '）', ''))
    for (const item of page.sources)
      box.add(
        new Option((item.name || item.gpu) + ' · ' + item.machine + ' · ' + item.id + ' · ' + item.status, item.id)
      )
    if (page.sources.some((x) => x.id === before)) box.value = before
    else if (page.sources.length === 1) box.value = page.sources[0].id
  } else if (page?.kind === 'clone') {
    box.add(new Option(page.name || page.sourceId, page.sourceId))
  } else box.add(new Option('请打开 AutoDL 实例列表或克隆页', ''))
  if (page) {
    lastAccount = page.account
    lastSource = box.value
  }
  disable('source', !page || page.kind === 'clone' || !page.sources.length)
  updateSource(true)
  const saved = s.presets.find((p) => p.name === val('presets'))
  if (
    saved &&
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
  return mode === 'once' ? input('untilStock').checked : mode === 'watch' && input('permission').checked
}
function grantScope() {
  if (!s.bind || mode !== 'once') return ''
  const plan = fromForm()
  return scope(s.bind.page.account, val('source'), plan, waitForStock())
}
function draftProblem() {
  const p = s.bind?.page
  if (!p) return '请先打开已登录的实例列表或克隆页'
  if (p.kind === 'clone' && p.loading) return '型号已识别，正在等待主机表。若未更新，请点读取当前页'
  if (p.kind === 'list') {
    const item = p.sources.find((x) => x.id === val('source'))
    if (!item) return '请选择一个已关机的源实例'
    if (item.status !== '已关机') return '该来源未关机，请切换到已关机的实例'
    if (mode === 'once' && !p.complete) return '请清空列表筛选并在同一页显示全部实例'
  }
  try {
    fromForm()
  } catch (error) {
    return error instanceof Error ? error.message : '请核对任务设置'
  }
  return ''
}
function drawAuthorization() {
  const j = s.job
  const review = mode === 'once' && j?.phase === 'VERIFYING'
  const active = mode === 'once' && !locked(j)
  const problem = canEdit(j) && !review ? draftProblem() : ''
  visible('authorization', active)
  visible('waitChoice', active)
  visible('blocked', !!problem && !active && !!s.bind)
  write('blocked', problem)
  if (active) {
    write(
      'grantText',
      waitForStock()
        ? '已确认平台允许每 ' + val('interval') + ' 秒监测及自动下单。'
        : '已确认平台允许本轮自动下单。'
    )
    if (problem) write('scope', problem)
    else {
      const p = fromForm()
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
          '。开机 1 台，按量计费，不扩容。'
      )
    }
    if (problem || grantScope() !== consentKey) input('payConsent').checked = false
    disable('payConsent', !!problem || pending || scanning)
    disable('start', pending || scanning || !!problem || !input('payConsent').checked)
    return
  }
  consentKey = ''
  input('payConsent').checked = false
  disable(
    'start',
    pending ||
      scanning ||
      (!review &&
        !resumable(j) &&
        (!canEdit(j) || !!problem || (mode === 'watch' && !input('permission').checked)))
  )
}
function setMode(m: Mode) {
  mode = m
  write('runSummary', val('interval') + ' 秒 · ' + val('minutes') + ' 分钟')
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
    b.classList.toggle('active', b.dataset.mode === m)
    b.setAttribute('aria-pressed', String(b.dataset.mode === m))
  }
  const job = s.job
  const shown = job?.mode ?? m
  const badge =
    shown === 'once'
      ? (job?.waitForStock ?? waitForStock())
        ? '抢卡 · 持续等卡'
        : '抢卡 · 只查一轮'
      : shown === 'watch'
        ? '监控提醒'
        : '模拟检查'
  write('modeBadge', (job && !locked(job) ? '上次 · ' : '') + badge)
  visible('consent', mode === 'watch' && canEdit(job))
  write('permissionText', '已确认平台允许每 ' + val('interval') + ' 秒刷新')
  write(
    'start',
    pending && canEdit(s.job)
      ? '正在核对页面…'
      : m === 'once' && s.job?.phase === 'VERIFYING'
        ? '核对上次抢卡结果'
        : resumable(s.job)
          ? m === 'once'
            ? '继续付费抢卡'
            : '继续任务'
          : m === 'once'
            ? waitForStock()
              ? '授权持续等卡并开机 1 台'
              : '授权只查一轮，匹配即开机'
            : m === 'watch'
              ? '开始监控'
              : '开始模拟（仅一轮）'
  )
  drawAuthorization()
}
function elapsed(ms: number) {
  const n = Math.max(0, Math.floor(ms / 1000))
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60].map((x) => String(x).padStart(2, '0')).join(':')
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
      clock = setTimeout(timing, j.next && j.plan.interval < 1 ? 100 : 1000)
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
        (j.last && (!busy(j) || now < j.last || now - j.last > FRESH) ? ' · 历史快照' : '')
    )
  } else {
    write('duration', '00:00:00')
    write('timing', s.bind?.page.kind === 'clone' ? '最近读取 ' + formatTime(s.bind.at) : '尚未读取库存')
  }
}
let displayedRows = ''
function renderRows() {
  const p = s.bind?.page,
    j = s.job
  const use =
    !!j &&
    (!canEdit(j) || ((!p || p.account === j.account) && (p?.kind !== 'clone' || j.last >= (s.bind?.at ?? 0))))
  const rows = use ? j.hosts : p?.kind === 'clone' ? p.hosts : []
  write('total', rows.length)
  if ($('hosts').hidden) return
  let plan: Plan | undefined
  try {
    plan = use ? j.plan : fromForm()
  } catch {}
  const box = $('rows')
  const description = use
    ? busy(j)
      ? '当前任务'
      : '任务历史'
    : s.bind && Date.now() - s.bind.at > FRESH
      ? '历史库存'
      : '当前页'
  write(
    'snapshot',
    rows.length
      ? description +
          ' · 已加载 ' +
          rows.length +
          ' 行 · ' +
          formatTime(rows[0].at) +
          ' 快照。' +
          (plan ? '按读取时的库存和条件判断，提交前请重查。' : '请核对型号和卡数。')
      : ''
  )
  const key = JSON.stringify([inventoryKey(rows), plan, input('only').checked])
  if (displayedRows === key) return
  displayedRows = key
  box.replaceChildren()
  const list = rows.map((h) => ({ h, r: plan ? reasons(h, plan, h.at) : ['未设置条件'] }))
  for (const { h, r } of list) {
    if (r.length && input('only').checked) continue
    const div = element('div', '', 'card'),
      head = element('div', '', 'row')
    head.append(
      element('b', h.id + ' · ' + h.gpu),
      element('span', r.length ? '未匹配' : '候选', 'tag ' + (r.length ? '' : 'ok'))
    )
    div.append(
      head,
      element('p', h.region + '　空闲 ' + h.free + ' / ' + h.total + '　' + formatMoney(h.cents) + '/卡/时'),
      element(
        'div',
        '每卡 ' + (h.cpu ?? '—') + ' 核 · ' + (h.memory ?? '—') + ' GB　显存 ' + (h.vram ?? '—') + ' GB'
      ),
      element('div', '数据盘 ' + (h.disk ?? '—') + ' GB · 可扩容 ' + (h.expand ?? '—') + ' GB'),
      element('p', h.cpuModel + ' · 驱动 ' + (h.driver || '—') + ' · CUDA ' + (h.cuda || '—'))
    )
    if (r.length) div.append(element('div', r.join(' · '), 'bad'))
    box.append(div)
  }
  if (!box.children.length)
    box.append(
      element('div', rows.length ? '本次没有候选主机' : '读取克隆选机页后，这里会显示已加载的主机。', 'empty')
    )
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
      document.createTextNode(e.message)
    )
    box.append(row)
  }
  if (!list.length) box.append(element('div', '暂无相关日志', 'empty'))
}
function logText() {
  return logEntries()
    .map((e) => new Date(e.time).toLocaleString('zh-CN') + ' [' + e.level + '/' + e.kind + '] ' + e.message)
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
  if (!j || !h) return
  const total = h.cents === null ? null : h.cents * j.plan.count
  write(
    'pick',
    h.id +
      ' · ' +
      h.gpu +
      ' × ' +
      j.plan.count +
      ' · ' +
      j.plan.region +
      '\n网页报价 ' +
      formatMoney(total) +
      '/时 · 无额外日费'
  )
  if (j.result) write('outcome', j.result.id ? j.result.id + ' · ' + j.result.status : j.result.status)
  visible('outcome', !!j.result)
  write(
    'pickHeading',
    j.phase === 'RECORDED' ? '已记录的抢卡结果' : j.phase === 'VERIFYING' ? '待核对订单' : '已核对的主机'
  )
  visible('tracking', pendingReview(j) && !s.pendingOrder)
  const b = s.bind
  const page =
    b && b.reviewFor === j.id && b.page.account === j.account && b.page.kind === 'list' ? b.page : undefined
  const list = page ? matchNew(j, page) : []
  visible('record', list.length === 1)
  visible('acknowledge', j.phase === 'VERIFYING' && !list.length)
  const unchanged =
    page?.complete &&
    sameList(
      j.baseline,
      page.sources.map((x) => x.id)
    )
  visible('confirmedFailure', j.phase === 'VERIFYING' && !!unchanged && j.baselineComplete)
  write(
    'reviewHint',
    list.length
      ? '找到匹配的实例，请确认归属。'
      : j.phase === 'VERIFYING'
        ? '已在官网确认抢到？即使实例已释放也可结束。结果不明请先核实，不要重复下单。'
        : '手动创建后刷新实例列表，可记录新 ID。'
  )
  if (list.length === 1) write('record', '确认抢到 · ' + list[0].id)
  $('record').onclick = (event) => {
    if (event.isTrusted && list.length === 1) void send('review', list[0].id)
  }
}
function render(state: State) {
  if (state.revision < s.revision) return
  const wasLocked = locked(s.job)
  const prev = val('presets')
  const previousPreset = prev && s.presets.find((x) => x.name === prev)
  s = state
  const j = s.job,
    lock = locked(j),
    page = s.bind?.page,
    key = page
      ? JSON.stringify([
          s.bind?.tab,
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
    if (s.settings)
      try {
        fillSettings(runSettings(s.settings))
      } catch {
        notice('保存的运行设置无效，已使用默认值')
      }
  }
  if (j && !canEdit(j)) mode = j.mode
  if (wasLocked && !lock) {
    if (j?.phase !== 'STOPPED') mode = 'simulate'
    input('permission').checked = false
    consentKey = ''
    if (!pending) pageSync?.schedule()
  }
  const editable = canEdit(j)
  if (editable && (key !== lastBind || (wasLocked && !lock))) {
    binding()
    lastBind = key
    consentKey = ''
    input('permission').checked = false
  }
  visible('pendingOrder', !!s.pendingOrder)
  if (s.pendingOrder)
    write(
      'pendingOrder',
      '另有待核对订单 · ' + s.pendingOrder.sourceId + '。停止当前任务后可核对，暂不能再次付费。'
    )
  visible('draft', editable && !!j)
  visible('settings', editable)
  visible('modes', editable)
  visible('stats', !!j)
  visible('start', editable || resumable(j))
  visible('pause', busy(j))
  visible('stop', lock && !unresolved(j))
  visible('controls', j?.phase !== 'CONFIRMING')
  disable('forget', lock)
  $('task').dataset.status =
    unresolved(j) || resumable(j) ? 'warning' : j?.phase === 'RECORDED' || j?.phase === 'READY' ? 'ok' : ''
  const tab = !editable && j ? j.tab : s.bind?.tab,
    connected = !!s.bind && j?.phase !== 'LOGIN_REQUIRED' && !(j?.phase === 'PAUSED' && !resumable(j))
  const label =
    !editable && j && j.tab !== j.listTab
      ? j.checks
        ? '克隆选机'
        : '任务页'
      : s.bind?.page.kind === 'list'
        ? '实例列表'
        : '克隆选机'
  write(
    'connected',
    connected
      ? '上次已登录 · ' + (tab && tab > 0 ? '#' + tab : '准备连接') + ' · ' + label
      : j?.phase === 'LOGIN_REQUIRED'
        ? '需重新登录'
        : '等待连接 AutoDL'
  )
  $('connection').classList.toggle('good', connected)
  visible('focus', !editable && !!j && j.tab >= 0)
  const refreshing =
    j && continuous(j) && j.checks && (j.phase === 'PRECHECK' || (j.phase === 'MONITORING' && !j.next))
  write('phase', refreshing ? '刷新库存中' : j ? phases[j.phase] : s.bind ? '配置任务' : '等待开始')
  write(
    'reason',
    j?.reason ||
      (s.bind ? '核对源实例、GPU 型号和卡数' : '登录 AutoDL，打开容器实例列表或克隆页。首次建议先模拟检查。')
  )
  write('checks', j?.checks ?? 0)
  write('hits', j?.hosts.filter((h) => !reasons(h, j.plan, h.at).length).length ?? 0)
  disable('settings', !editable || pending)
  disable('pause', !busy(j))
  disable('stop', !lock || unresolved(j))
  disable('scan', scanning || (lock && !pendingReview(j)) || (pending && !pendingReview(j)))
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) b.disabled = !editable || pending
  setMode(mode)
  visible('diagnosis', lock)
  write('jobHeading', j?.phase === 'VERIFYING' ? '本次授权' : '当前任务')
  if (j)
    write(
      'jobInfo',
      j.source.id +
        ' · ' +
        j.plan.region +
        ' · ' +
        (j.mode === 'once' ? '授权 1 台，按开机价付费至关机' : '不会自动付费') +
        '\n' +
        j.plan.models.join('、') +
        ' × ' +
        j.plan.count +
        ' · ' +
        (j.plan.copy ? '含数据盘' : '仅系统盘') +
        '\nCUDA ' +
        (j.plan.cuda ? '≥ ' + j.plan.cuda : '不限') +
        ' · 驱动 ' +
        (j.plan.driver ? '≥ ' + j.plan.driver : '不限') +
        ' · 可扩容 ≥ ' +
        j.plan.minExpand +
        ' GB\n' +
        (continuous(j)
          ? '持续等卡 · 每轮读完等 ' +
            j.plan.interval +
            ' 秒 · 最长 ' +
            j.plan.minutes +
            ' 分钟\n连续异常 ' +
            j.errors +
            '/' +
            j.plan.failures
          : '只检查一轮，无卡即结束') +
        (j.lastError && !j.reason.includes(j.lastError) ? '\n最近异常 · ' + j.lastError : '')
    )
  if (editable) drawModels()
  picked(j)
  timing()
  renderRows()
  if (!$('logs').hidden) renderLogs()
}
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-view]'))
  b.onclick = () => {
    for (const peer of document.querySelectorAll('[data-view]')) peer.classList.toggle('active', b === peer)
    for (const v of ['task', 'hosts', 'logs']) visible(v, v === b.dataset.view)
    timing()
    if (b.dataset.view === 'hosts') renderRows()
    if (b.dataset.view === 'logs') renderLogs()
    document.querySelector('main')!.scrollTop = 0
  }
function resetConsent() {
  consentKey = ''
  input('payConsent').checked = false
  input('permission').checked = false
  setMode(mode)
}
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]'))
  b.onclick = () => {
    mode = b.dataset.mode as Mode
    resetConsent()
  }
$('settings').addEventListener('input', (event) => {
  if (event.target !== input('presets') && event.target !== input('source')) presetEdited()
  write('savedRun', '')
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
  drawModels()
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
      consentKey = grantScope()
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
  if ((await send('settings', next)) && runKeys.every((k) => Number(val(k)) === next[k]))
    write('savedRun', '已保存到本机')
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
    modelEdits = countEdits = copyDraft = false
    fill(defaults)
    fillSettings(s.settings ?? defaults)
    updateSource(true)
  }
  drawModels()
  resetConsent()
}
const dialog = $<HTMLDialogElement>('plans')
on('manage', () => {
  input('name').value = val('presets') || editingName
  disable('delete', !val('presets'))
  dialog.showModal()
  input('name').select()
  notice()
})
dialog.onclose = () => pageSync?.schedule()
on('close', () => dialog.close())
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
on('exportPlan', () => download('autodl-plans.json', JSON.stringify(presets(s.presets), null, 2)))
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
  if (pending || scanning || (!event.isTrusted && mode === 'once')) return
  if (mode === 'once' && s.job?.phase === 'VERIFYING') {
    document.querySelector<HTMLButtonElement>('[data-view="task"]')?.click()
    $('tracking').scrollIntoView({ block: 'center' })
    return
  }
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
    let authorization
    if (mode === 'once') {
      if (!input('payConsent').checked || !consentKey || grantScope() !== consentKey)
        throw new Error('请先核对本次授权范围')
      authorization = { scope: consentKey, platformAllowed: true, acceptPlatformRate: true, issued: Date.now() }
    }
    resetConsent()
    await send('start', { tab: b.tab, at: b.at, plan, mode, sourceId: val('source'), permission, authorization })
  } catch (e) {
    notice(e instanceof Error ? e.message : '请检查任务设置')
  } finally {
    pending = false
    render(s)
    // 列表入口会在启动期间切到选机页，此时标签事件因任务占用而被跳过。
    if (canEdit(s.job)) pageSync?.schedule()
  }
}
for (const op of ['pause', 'stop', 'test', 'focus']) on(op, () => send(op))
on('scan', async () => {
  if (scanning) return
  scanning = true
  drawAuthorization()
  disable('scan', true)
  write('scanLabel', '读取中…')
  try {
    if (await send('scan')) notice()
  } finally {
    scanning = false
    write('scanLabel', '读取当前页')
    render(s)
  }
})
on('listFocus', () => send('focus', 'list'))
$('acknowledge').onclick = (event) => {
  if (event.isTrusted && s.job?.phase === 'VERIFYING') void send('review', '已核实抢到')
}
on(
  'confirmedFailure',
  () =>
    s.job?.phase === 'VERIFYING' &&
    prompt(
      '仅当官网明确拒绝、无待处理弹窗且确认无新订单时，输入“确认失败”。助手将新开列表复查。结果不明请勿解锁。'
    ) === '确认失败' &&
    send('review', '确认失败')
)
on('clear', () => confirm('清空本地日志？') && send('clear'))
on('forget', () => confirm('清除本地页面、任务、结果与日志？预设将保留。') && send('forget'))
on('clipboard', async () => {
  try {
    await navigator.clipboard.writeText(logText())
    notice('已复制当前筛选日志')
  } catch {
    notice('无法写入剪贴板，请改用导出日志')
  }
})
on('exportLog', () => download('autodl-log.txt', logText()))
fill(defaults)
write('version', 'v' + chrome.runtime.getManifest().version)
function acceptState(value: unknown) {
  try {
    savedState(value)
    render(value)
  } catch {
    disable('start', true)
    disable('forget', true)
    notice('本地任务记录异常，请先核对官网订单。请勿清除扩展数据。')
  }
}
function stateChanged(changes: Record<string, chrome.storage.StorageChange>, area: string) {
  if (area === 'local' && changes.state) acceptState(changes.state.newValue)
}
chrome.storage.onChanged.addListener(stateChanged)
void chrome.storage.local
  .get('state')
  .then((data) => {
    acceptState(data.state ?? s)
    if (chrome.tabs?.onActivated) {
      pageSync = followActivePage(
        () => !dialog.open && ((!pending && !locked(s.job)) || pendingReview(s.job)),
        async () => {
          if (scanning) return false
          scanning = true
          disable('scan', true)
          drawAuthorization()
          try {
            const r = await chrome.runtime.sendMessage({ channel: 'watch-panel', op: 'autoScan' })
            return !!r?.ok && !r.retry
          } finally {
            scanning = false
            disable('scan', (locked(s.job) || pending) && !pendingReview(s.job))
            drawAuthorization()
          }
        }
      )
      window.addEventListener('pagehide', pageSync.stop, { once: true })
    }
  })
  .catch(() => notice('无法读取本地记录，请检查扩展后再操作'))
document.addEventListener('visibilitychange', timing)
window.addEventListener(
  'pagehide',
  () => {
    clearTimeout(clock)
    chrome.storage.onChanged.removeListener(stateChanged)
    document.removeEventListener('visibilitychange', timing)
  },
  { once: true }
)

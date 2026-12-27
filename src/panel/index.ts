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
  type RunSettings,
  type State,
  type Mode,
  type Phase,
  type Plan,
  type Job
} from '../domain'
import { reasons, presets, validate, FRESH, runSettings } from '../filters'
import { scope } from '../authorization'
import { matchNew } from '../workflow'
import { modelSuggestions } from '../catalog'
import { followActivePage } from './sync'

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const input = (id: string) => $<HTMLInputElement>(id)
const select = (id: string) => $<HTMLSelectElement>(id)
const val = (id: string) => input(id).value.trim()
const visible = (id: string, show: boolean) => ($(id).hidden = !show)
const write = (id: string, s: string | number) => ($(id).textContent = String(s))
const disable = (id: string, b: boolean) => (input(id).disabled = b)
const element = (type: string, text: string, cls = '') => {
  const node = document.createElement(type)
  node.textContent = text
  node.className = cls
  return node
}
const phases: Record<Phase, string> = {
  PRECHECK: '检查源实例',
  NAVIGATING: '进入克隆页',
  MONITORING: '监控中',
  MATCH_FOUND: '发现候选',
  VALIDATING: '复核配置',
  READY: '表单已准备',
  PAUSED: '已暂停',
  STOPPED: '已停止',
  BACKOFF: '等待重试',
  LOGIN_REQUIRED: '请重新登录',
  CONFIRMING: '等待官网二次确认',
  VERIFYING: '待人工核对',
  RECORDED: '已确认抢到',
  REJECTED: '已确认创建失败'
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
  lastBind = '',
  initialized = false
let modelEdits = false,
  countEdits = false,
  copyDraft = false,
  chipKey = ''
function notice(message = '') {
  write('notice', message)
  visible('notice', !!message)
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
    notice(e instanceof Error ? e.message : '请重新打开侧边栏')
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
  for (const key of nums) p[key] = Number(val(key))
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
            clone.sourceId,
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
    before = box.value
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
  updateSource(true)
  const saved = s.presets.find((p) => p.name === val('presets'))
  if (
    saved &&
    ((val('region') && saved.plan.region !== val('region')) || saved.plan.copy !== input('copy').checked)
  ) {
    input('presets').value = ''
    notice('来源地区或磁盘选项已改变，请核对当前草稿')
  }
}
function presetEdited() {
  if (!val('presets')) return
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
function drawAuthorization() {
  const active = mode === 'once' && !locked(s.job)
  visible('authorization', active)
  visible('waitChoice', active)
  if (active) {
    let valid = false
    write(
      'grantText',
      waitForStock()
        ? '已确认平台允许每 ' + val('interval') + ' 秒监测及自动下单。'
        : '已确认平台允许本轮自动下单。'
    )
    try {
      const key = grantScope()
      const p = fromForm()
      if (!key) throw new Error('请先读取网页')
      valid = true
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
          '。匹配即创建并开机 1 台，按量计费，不扩容。'
      )
      if (key !== consentKey) input('payConsent').checked = false
    } catch (error) {
      write('scope', error instanceof Error ? error.message : '请先核对源实例、GPU 和运行设置')
      input('payConsent').checked = false
    }
    disable('payConsent', !valid)
    disable('start', pending || !valid || !input('payConsent').checked)
  } else {
    consentKey = ''
    input('payConsent').checked = false
    disable(
      'start',
      pending ||
        (!resumable(s.job) &&
          (!canEdit(s.job) || !s.bind || !val('source') || (mode === 'watch' && !input('permission').checked)))
    )
    if (mode === 'once' && s.job?.phase === 'VERIFYING') disable('start', pending)
  }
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
    m === 'once' && s.job?.phase === 'VERIFYING'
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
function timing() {
  const j = s.job,
    now = Date.now()
  if (j) {
    const end = busy(j) || resumable(j) ? Math.min(now, j.until) : j.attempted || j.ended || j.last || j.started
    write('duration', elapsed(end - j.started))
    const unit = j.plan.interval < 1 ? 100 : 1000
    const due = Math.max(0, (Math.ceil((Math.min(j.next, j.until) - now) / unit) * unit) / 1000)
    const next = j.next >= j.until ? '结束' : j.phase === 'BACKOFF' ? '重试' : '刷新'
    write(
      'timing',
      '最近读取 ' +
        formatTime(j.last) +
        (busy(j) && j.next ? (due ? ' · ' + due + ' 秒后' + next : ' · 等待' + next) : '') +
        (j.last && now - j.last > FRESH ? ' · 历史快照' : '')
    )
  } else {
    write('duration', '00:00:00')
    write('timing', s.bind?.page.kind === 'clone' ? '最近读取 ' + formatTime(s.bind.at) : '尚未读取库存')
  }
}
function renderRows() {
  const p = s.bind?.page
  const j = s.job
  const use = !!j && (!canEdit(j) || j.started >= (s.bind?.at ?? 0))
  const rows = use ? j.hosts : p?.kind === 'clone' ? p.hosts : []
  let plan: Plan | undefined
  try {
    plan = use ? j.plan : fromForm()
  } catch {}
  const box = $('rows')
  box.replaceChildren()
  write('total', rows.length)
  write(
    'snapshot',
    rows.length
      ? '已加载 ' +
          rows.length +
          ' 行 · ' +
          formatTime(rows[0].at) +
          ' 快照。' +
          (plan ? '按读取时的库存和条件判断，提交前请重查。' : '请核对型号和卡数。')
      : ''
  )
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
function renderLogs() {
  const box = $('entries')
  box.replaceChildren()
  const list = s.logs.filter((e) => !val('level') || e.level === val('level'))
  for (const e of list) {
    const row = element('div', '', e.level === '错误' ? 'error' : '')
    row.append(
      element('b', new Date(e.time).toLocaleString('zh-CN') + ' · ' + e.level + ' / ' + e.kind),
      document.createTextNode(e.message)
    )
    box.append(row)
  }
  if (!list.length) box.append(element('div', '暂无相关日志', 'empty'))
  return list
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
  visible('tracking', pendingReview(j))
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
  s = state
  const j = s.job,
    lock = locked(j),
    key = s.bind ? [s.bind.tab, s.bind.at, s.bind.page.kind].join('/') : ''
  const prev = val('presets')
  select('presets').replaceChildren(
    new Option('自定义方案', ''),
    ...s.presets.map((x) => new Option(x.name, x.name))
  )
  if (s.presets.some((p) => p.name === prev)) select('presets').value = prev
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
    connected = !!s.bind && j?.phase !== 'LOGIN_REQUIRED'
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
  disable('scan', (lock && !pendingReview(j)) || (pending && !pendingReview(j)))
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) b.disabled = !editable || pending
  setMode(mode)
  visible('diagnosis', lock)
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
        '\n' +
        (j.lastError ? '最近异常 · ' + j.lastError : '无已记录异常')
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
on('fast', async () => {
  if (!(await send('settings', null))) return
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
  if (await send('settings', next)) write('savedRun', '已保存到本机')
})
input('level').onchange = renderLogs
input('only').onchange = renderRows
input('presets').onchange = () => {
  const preset = s.presets.find((x) => x.name === val('presets'))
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
for (const k of ['manage', 'savePlan'])
  on(k, () => {
    input('name').value = val('presets')
    dialog.showModal()
  })
on('close', () => dialog.close())
on('commit', async () => {
  const name = val('name')
  if (s.presets.some((p) => p.name === name) && !confirm('更新同名方案？')) return
  dialog.close()
  if (await send('presets', presets([...s.presets.filter((p) => p.name !== name), { name, plan: fromForm() }])))
    input('presets').value = name
})
on('delete', async () => {
  dialog.close()
  if (val('presets') && confirm('删除当前选中方案？'))
    await send(
      'presets',
      s.presets.filter((x) => x.name !== val('presets'))
    )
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
  if (pending || (!event.isTrusted && mode === 'once')) return
  if (mode === 'once' && s.job?.phase === 'VERIFYING') {
    document.querySelector<HTMLButtonElement>('[data-view="task"]')?.click()
    $('tracking').scrollIntoView({ block: 'center' })
    return
  }
  pending = true
  disable('start', true)
  disable('settings', true)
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
for (const op of ['pause', 'stop', 'test', 'focus', 'scan']) on(op, () => send(op))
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
  await navigator.clipboard.writeText(renderLogs())
  notice('已复制当前筛选日志')
})
on('exportLog', () => download('autodl-log.txt', renderLogs()))
fill(defaults)
write('version', 'v' + chrome.runtime.getManifest().version)
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.state?.newValue) render(changes.state.newValue as State)
})
void chrome.storage.local
  .get('state')
  .then((data) => {
    render((data.state as State) ?? s)
    if (chrome.tabs?.onActivated) {
      pageSync = followActivePage(
        () => !input('payConsent').checked && ((!pending && !locked(s.job)) || pendingReview(s.job)),
        async () => {
          const r = await chrome.runtime.sendMessage({ channel: 'watch-panel', op: 'autoScan' })
          return !!r?.ok && !r.retry
        }
      )
      window.addEventListener('pagehide', pageSync.stop, { once: true })
    }
  })
  .catch(() => notice('无法读取本地记录，请检查扩展后再操作'))
const clock = setInterval(timing, 250)
window.addEventListener('pagehide', () => clearInterval(clock), { once: true })

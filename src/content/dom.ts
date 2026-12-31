import {
  check,
  Fault,
  LIST,
  CLONE,
  SITE,
  instancePattern,
  type ClonePage,
  type Plan,
  type Probe,
  type Host,
  type InstancePage,
  type Source
} from '../domain'
import { matches, validModel } from '../filters'

// 文档导航起点是保守的本地时限，重复读取、选中或重绘都不能延长它。
export const documentAt = () => Math.floor(window.performance.timeOrigin)

// 只记录本选机表最近一次已完成的原地刷新起点。换表、换地址或新文档不继承。
const refreshTimes = new WeakMap<Element, { url: string; at: number }>()
export function inventoryAt(table = document.querySelector('.create-wrap .select-server .machine-table')) {
  const latest = table && refreshTimes.get(table)
  return latest && latest.url === location.href ? latest.at : documentAt()
}
export function markInventory(table: HTMLElement, at: number) {
  refreshTimes.set(table, { url: location.href, at })
}

export const txt = (e: Element) => (e as HTMLElement).innerText.trim()
export const compact = (e: Element) => txt(e).replace(/\s/g, '')
const visibility = { checkVisibilityCSS: true }
const hidden = '[hidden],[inert],[aria-hidden="true"]'
export function visible(e: Element) {
  return e.checkVisibility(visibility) && !e.closest(hidden)
}
// 仅用于已验证可见的 tr 的直接子元素。无需对每一列重复回溯父级。
function visibleCell(e: Element) {
  return e.checkVisibility(visibility) && !e.matches(hidden)
}
export const all = (root: ParentNode, selector: string) =>
  Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(visible)
export function unique<T>(items: T[], what: string) {
  if (items.length !== 1) throw new Fault('网页', what + '匹配到 ' + items.length + ' 项，已停止')
  return items[0]
}
export function one(root: ParentNode, selector: string, what: string) {
  const nodes = root.querySelectorAll<HTMLElement>(selector)
  if (nodes.length === 1 && visible(nodes[0])) return nodes[0]
  return unique(Array.from(nodes).filter(visible), what)
}
export function exact(root: ParentNode, selector: string, name: string) {
  return unique(
    all(root, selector).filter((e) => txt(e) === name),
    name
  )
}
export const enabled = (e: Element) =>
  !e.matches(':disabled,[disabled],.is-disabled,[aria-disabled="true"]') &&
  !e.closest('.is-disabled,[aria-disabled="true"]')
// 刷新控件在表格完成后仍可能保持忙碌。它限制下一次刷新，不阻塞当前行的读取和选中。
export const loadingSelector =
  '.el-loading-mask,[aria-busy=true]:not(.create-wrap .select-server .filter-item > button.refresh-inventory[type=button])'
// Chromium 在大表上可以直接走单一类名或属性选择器。一个弹窗可能同时具备多个标识。
const visibleAny = (...selectors: string[]) => [...new Set(selectors.flatMap((s) => all(document, s)))]
export const loading = (scope?: '.machine-table') =>
  visibleAny('.el-loading-mask', '[aria-busy=true]').some((e) => {
    if (scope && !e.closest(scope)) return false
    if (!e.matches('.el-loading-mask') &&
        e.matches('.create-wrap .select-server .filter-item > button.refresh-inventory[type=button]')) return false
    const rect = e.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  })
export const visibleDialogs = () =>
  visibleAny('[role=dialog]', '[role=alertdialog]', 'dialog', '.el-message-box', '[aria-modal=true]')
// 只识别完整的缺货短句。其他错误和混合消息不能被当作可以自动重试的空轮。
export function stockNotice(e: HTMLElement) {
  return (
    location.pathname === CLONE &&
    e.matches('.el-message,.el-notification,[role=alert]') &&
    /^(?:(?:当前|所选|该)?主机)?(?:空闲GPU(?:数量|卡数)?不足|(?:GPU|显卡)?库存不足|(?:GPU|显卡)已被(?:占用|抢占)|没有足够的空闲GPU)(?:[，,]请重新选择(?:主机)?)?[！!。]?$/i.test(compact(e))
  )
}
export function inspectSafety(dialogAllowed: boolean | HTMLElement = false, allowLoading = false) {
  check(location.origin === SITE, '仅支持 AutoDL 官网', '权限')
  if (!navigator.onLine) throw new Fault('网络', '网络已断开，请检查网络连接')
  if (location.pathname === '/login' || all(document, 'input[type=password]').length)
    throw new Fault('登录', '请在官网手动登录')
  check(location.pathname === LIST || location.pathname === CLONE, '请打开容器实例列表或克隆选机页')
  if (
    all(document, 'iframe').some((x) =>
      /captcha|验证/i.test([x.title, x.id, x.getAttribute('src')].join(' '))
    ) ||
    all(document, '[id*=captcha i],[class*=captcha i]').length
  )
    throw new Fault('权限', '网页要求验证，请在官网手动完成后继续')
  const dialog = visibleDialogs()
  const overlays = all(document, '.el-overlay')
  if (overlays.length && (overlays.length !== 1 || !dialog.length || !overlays[0].contains(dialog[0])))
    throw new Fault('权限', '页面存在未识别遮罩，请先核对')
  if (dialog.length || typeof dialogAllowed !== 'boolean') {
    const allowed =
      dialog.length === 1 &&
      (dialogAllowed === true ? dialog[0].matches('.copy-dialog') : dialog[0] === dialogAllowed)
    check(allowed, '存在未处理弹窗，请先在网页核对', '权限')
  }
  // 这些是保守拦截关键词，非对平台报错原文的断言。
  let lost = false
  for (const e of visibleAny('[role=alert]', '.el-message', '.el-notification', '[aria-live=assertive]')) {
    const s = txt(e)
    if (/余额不足|欠费/.test(s)) throw new Fault('费用', '网页提示余额或欠费问题，请人工核查')
    if (/登录|登陆/.test(s)) throw new Fault('登录', '请检查登录状态')
    if (/频繁|限流|验证|限制|稍后|权限/.test(s)) throw new Fault('权限', '网页出现限制或验证提示，请人工处理')
    if (stockNotice(e)) {
      lost = true
      continue
    }
    if (
      e.matches('.el-message,.el-notification') ||
      (!s.includes('克隆实例仅能在同一地区内进行') &&
        !s.includes('克隆后源实例不受影响') &&
        !s.includes('安全提醒'))
    )
      throw new Fault('网页', '网页出现未知消息，请在官网核实后继续')
  }
  if (lost) throw new Fault('库存', '官网提示空闲 GPU 不足或已被占用')
  if (!allowLoading && loading()) throw new Fault('加载', '页面仍在加载')
}
export function accountLabel() {
  const node = one(document, '.navigator .user-info > div > span', '账号显示区')
  const s = txt(node)
  check(s.length > 0 && !/登录|注册/.test(s), '登录状态待确认', '登录')
  return s
}
let lastLabel = '',
  lastKey = ''
export async function account() {
  const s = accountLabel()
  if (s !== lastLabel) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
    check(accountLabel() === s, '账号显示已切换，请重新读取', '身份')
    lastLabel = s
    lastKey = Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('')
  }
  return lastKey
}
function table(root: Element, names: string[], target?: string) {
  // 隐藏的展示列仍占用实际列号，不能把右边的单元格错当作库存。
  const header = one(root, 'table.el-table__header', '表头')
  const heads = Array.from(header.querySelectorAll('th'), (cell) => visible(cell) ? compact(cell) : '')
  const positions = names.map((n) =>
    unique(
      heads.flatMap((x, i) => (x === n ? [i] : [])),
      '列「' + n + '」'
    )
  )
  const body = one(root, 'table.el-table__body', '数据表')
  check(body.querySelectorAll('tbody').length === 1, '数据表尚未就绪', '加载')
  const rows = body.querySelectorAll<HTMLTableRowElement>('tbody > tr')
  check(rows.length <= 2000, '表格行数超过可核实范围')
  const checked: HTMLTableRowElement[] = []
  if (target) {
    // 已有目标后只查整表编号是否唯一。不能跨异步操作保留旧行或索引。
    const ids = body.querySelectorAll('.machineId')
    check(ids.length === rows.length, '主机编号列结构变化')
    const seen = new Set<string>()
    for (let i = 0; i < ids.length; i++) {
      const node = ids[i]
      const id = node.childElementCount ? txt(node) : node.textContent!.trim()
      check(/^[A-Za-z0-9-]+机$/.test(id) && !seen.has(id) && rows[i].children[positions[0]]?.contains(node),
        '主机编号异常或同一主机编号出现多次')
      seen.add(id)
      if (id === target) checked.push(rows[i])
    }
  } else checked.push(...rows)
  for (const row of checked) {
    check(visible(row), '表格含未显示行，请等待页面稳定', '加载')
    check(row.children.length === heads.length, '表格列数发生变化，请核对官网')
  }
  function cells(row: HTMLTableRowElement, start = 0) {
    const children = row.children,
      values: HTMLElement[] = []
    for (let i = start; i < positions.length; i++) {
      const cell = children[positions[i]] as HTMLElement
      check(visibleCell(cell), '表格可见列发生变化，请核对官网')
      values.push(cell)
    }
    return values
  }
  return { rows: checked, heads, positions, cells }
}
function sourceStatus(state: HTMLElement, actions: HTMLElement) {
  const text = txt(state).replace(/\s+/g, ' ')
  if (!/^已关机 ?GPU充足$/.test(text)) return text
  // 官网把余量提示放在状态旁。只读关机行的开机按钮作为旁证，不点击它。
  const [label, tip, extra] = state.querySelectorAll<HTMLElement>('.status, .gpuTips')
  if (
    extra || !label?.matches('.cell > div > div.status') || !tip?.matches('div.gpuTips') ||
    label.nextElementSibling !== tip || !visible(label) || !visible(tip) ||
    txt(label) !== '已关机' || txt(tip) !== 'GPU充足'
  ) return text
  const power = all(actions, 'button').filter((b) => /^(开机|关机)$/.test(txt(b)))
  return power.length === 1 && power[0].matches('[type=button]') && txt(power[0]) === '开机' ? '已关机' : text
}
export function sourceRows() {
  const { rows, cells } = table(one(document, '.el-table.instance-table', '实例列表'), [
    '实例ID/名称',
    '状态',
    '规格详情',
    '操作'
  ])
  const result = rows.map((row) => {
    const [info, state, spec, actions] = cells(row)
    const region = txt(one(info, '.region', '来源地区')).match(/^(.+?)\s*\/\s*([A-Za-z0-9-]+机)$/)
    const lines = txt(info)
      .split(/\n+/)
      .map((x) => x.trim())
      .filter(Boolean)
    const id = lines[1],
      gpu = txt(spec)
        .split('\n')[0]
        .match(/^(.+?)\s*\*\s*(\d+)卡$/)
    check(
      region &&
        lines[0] === region[0] &&
        id &&
        instancePattern.test(id) &&
        lines.length <= 3 &&
        gpu &&
        validModel(gpu[1]) &&
        Number(gpu[2]) > 0 &&
        Number(gpu[2]) <= 64,
      '无法核实实例 ID、地区或规格'
    )
    const source: Source = {
      id,
      name: lines[2] === '设置名称' ? '' : lines[2] || '',
      region: region[1],
      machine: region[2],
      status: sourceStatus(state, actions),
      gpu: gpu[1],
      count: Number(gpu[2])
    }
    return { source, actions }
  })
  check(new Set(result.map((x) => x.source.id)).size === rows.length, '实例 ID 重复')
  return result
}
function instanceTotal() {
  const total = all(document, '.el-pagination__total')
  const match = total.length === 1 && /^共\s*(0|[1-9]\d*)\s*条$/.exec(txt(total[0]))
  return match ? Number(match[1]) : undefined
}
// 可以只展示一页，但空表需要总数为零的证据，不能继续使用与总数矛盾的旧行。
function rowsConsistent(rows: number, total: number | undefined) {
  return rows ? total === undefined || rows <= total : total === 0
}
export function listReady() {
  const body = all(document, '.el-table.instance-table table.el-table__body')
  return body.some(
    (t) =>
      t.querySelector('tbody') && rowsConsistent(t.querySelectorAll('tbody > tr').length, instanceTotal())
  )
}
export function readList(account: string, rows = sourceRows()): InstancePage {
  const sources = rows.map((x) => x.source)
  const count = instanceTotal()
  check(rowsConsistent(sources.length, count), '实例列表行和总数尚未同步，请等待加载完成', '加载')
  const unfiltered = ['搜索实例名称/ID', '筛选标签/子账号'].every((name) => {
    const fields = all(document, 'input[placeholder="' + name + '"]')
    if (fields.length !== 1 || (fields[0] as HTMLInputElement).value || !enabled(fields[0])) return false
    const select = fields[0].closest('.el-select,[role=combobox]')
    return !select || !all(select, '.el-tag,[aria-selected=true],[aria-checked=true]').length
  })
  const filtered = all(
    document,
    '.instance-table th [aria-pressed=true],.instance-table th [aria-checked=true],.instance-table th .highlight'
  )
  const complete = count === sources.length && unfiltered && !filtered.length
  return { kind: 'list', account, sources, complete }
}
function filterGroups() {
  const wrap = one(document, '.create-wrap .select-server', '选机区')
  return all(wrap, '.filter-item').map((group) => ({ group, labels: all(group, '.filter-label').map(txt) }))
}
export function options(name: string, allowMissing = false, filters = filterGroups()) {
  const groups = filters.filter((x) => x.labels.includes(name)).map((x) => x.group)
  if (allowMissing && !groups.length) return []
  const group = unique(groups, name)
  return all(group, 'label').map((label) => {
    const input = unique([...label.querySelectorAll<HTMLInputElement>('input')], name + '输入框')
    const checked = label.getAttribute('aria-checked')
    check(checked === null || checked === String(input.checked), name + '选中状态尚未同步', '加载')
    return { label, input }
  })
}
const selected = (name: string, items: ReturnType<typeof options>) =>
  txt(
    unique(
      items.filter((x) => x.input.checked),
      name + '选中项'
    ).label
  )
// 克隆页的表格、全部选项、各型号分批渲染。空白不等同于型号不匹配。
const modelInputs = (filters = filterGroups()) =>
  options('GPU型号:', true, filters).filter((x) => txt(x.label) !== '全部')
export function gpuLabelsReady() {
  const items = modelInputs()
  return items.length > 0 && items.every(({ input, label }) => !!input.value && !!txt(label))
}
export function gpuOptions(filters = filterGroups()) {
  const items = modelInputs(filters)
  check(items.length, 'GPU 型号尚未加载', '加载')
  check(
    items.every(
      ({ input, label }) =>
        input.type === 'checkbox' &&
        validModel(input.value) &&
        txt(label).replace(/\s*\(\s*\d+\s*\/\s*\d+\s*\)$/, '') === input.value
    ),
    '型号与网页选项不符'
  )
  check(new Set(items.map((x) => x.input.value)).size === items.length, '型号重复')
  return items
}
export function context(account: string, g?: Probe): Omit<ClonePage, 'hosts' | 'at'> {
  check(location.pathname === CLONE, '需要进入克隆选机页面')
  const params = new URL(location.href).searchParams
  const labels = all(document, '.create-wrap .card > .label')
  const labeledCard = (name: string) =>
    unique(
      labels.filter((l) => txt(l) === name && visible(l.parentElement!)),
      name
    ).parentElement!
  const source = txt(one(labeledCard('源实例:'), ':scope > .value', '源实例'))
  const [sourceId, ...names] = source.split(' / ')
  check(
    instancePattern.test(sourceId) && params.getAll('id').length === 1 && params.get('id') === sourceId,
    '页面源实例身份不一致',
    '身份'
  )
  // 预览和库存提醒不操作克隆配置。只有选机和提交要求完整的克隆参数。
  const disk = params.getAll('copy_data_disk')
  const copy = disk.length === 1 && (disk[0] === '1' || disk[0] === '') ? disk[0] === '1' : null
  const purchase = g && g.mode !== 'watch'
  if (purchase) {
    const image = txt(labeledCard('镜像:'))
    check(
      image.includes('以实例：' + sourceId + '的系统创建新实例') &&
        image.match(/[a-z0-9]{10}-[a-z0-9]{8}/g)?.length === 1,
      '未核实唯一的系统盘模板',
      '身份'
    )
    check(copy !== null, '无法核实复制数据盘选项', '配置')
    check(params.getAll('ft_sparse').length === 1 && params.get('ft_sparse') === '',
      '请从实例列表重新进入，保持稀疏文件拷贝优化关闭', '配置')
    check(params.getAll('expand_size').length === 1 && params.get('expand_size') === '0',
      '当前克隆页含扩容或参数不明，请从实例列表按零扩容重新进入', '配置')
  }
  const cards = labels.filter(l => txt(l) === '计费方式:')
  const billingCard = cards.length === 1 && cards[0].parentElement
  const optionsOn = billingCard ? all(billingCard, 'label[role=radio][aria-checked=true]') : []
  const checked = billingCard && billingCard.querySelectorAll('input[type=radio]:checked')
  const billing = checked && checked.length === 1 && optionsOn.length === 1 && optionsOn[0].contains(checked[0])
    ? txt(optionsOn[0]) : '未核实'
  const filters = filterGroups()
  const region = selected('选择地区', options('选择地区:', false, filters))
  const amounts = options('GPU数量:', false, filters)
  const quantities = amounts.map(({ label, input }) => {
    const n = txt(label)
    check(input.type === 'radio' && /^[1-9]\d?$/.test(n) && Number(n) <= 64 &&
      (!/^\d+$/.test(input.value) || input.value === n), 'GPU 卡数无法识别，请核对官网')
    return Number(n)
  })
  check(new Set(quantities).size === amounts.length, 'GPU 卡数重复，请核对官网')
  const count = Number(selected('GPU 数量', amounts))
  const counts = quantities.filter((_, i) => enabled(amounts[i].input) && enabled(amounts[i].label))
  const opts = gpuOptions(filters),
    models = opts.filter((x) => x.input.checked).map((x) => x.input.value)
  if (g) {
    check(
      g.account === account && sourceId === g.sourceId && region === g.plan.region,
      '账号、源实例或地区变化',
      '身份'
    )
    if (purchase) check(copy === g.plan.copy && billing === g.plan.billing, '磁盘或计费选项与方案不同', '配置')
    check(Date.now() < g.until, '已超过操作时限', '任务')
  }
  return {
    kind: 'clone',
    sourceId,
    name: names.join(' / '),
    copy,
    billing,
    region,
    count,
    counts,
    account,
    models,
    choices: opts.map((x) => x.input.value)
  }
}
export function tableMatches(models: string[]) {
  const { rows, cells } = table(one(document, '.machine-table', '主机表'), ['算力型号/显存'])
  return rows.length > 0 && rows.every((row) => models.includes(txt(cells(row)[0]).split('\n')[0].trim()))
}
function stockOf(cell: HTMLElement) {
  const qty = /^(\d+)\s*\/\s*(\d+)$/.exec(txt(cell))
  check(
    qty && Number(qty[2]) > 0 && Number(qty[2]) <= 64 && Number(qty[1]) <= Number(qty[2]),
    '主机库存结构变化'
  )
  return { free: Number(qty[1]), total: Number(qty[2]) }
}
type HostRead = {
  target?: string
  plan?: Plan
  probe?: Pick<Probe, 'plan' | 'mode'>
  diagnostics?: boolean
}
export function hostRows(
  c: Pick<ClonePage, 'region' | 'models'>,
  { probe, target, diagnostics, plan }: HostRead = {}
) {
  const p = probe?.plan ?? plan
  const root = one(document, '.machine-table', '主机表')
  const { rows, positions, heads } = table(root, ['主机ID', '算力型号/显存', '空闲GPU'], target)
  const optional = (name: string, needed: boolean) => {
    if (!needed) return -1
    const index = heads.indexOf(name)
    return index === heads.lastIndexOf(name) ? index : -1
  }
  const diskColumn = optional('硬盘', !p || !!p.minExpand)
  const versionColumn = optional('驱动/CUDA', !p || !!(p.driver || p.cuda))
  const [idColumn, gpuColumn, stockColumn] = positions
  const minFree = probe?.plan.count ?? 0
  const result: { host: Host; label: HTMLElement }[] = []
  const scanned = rows.length
  const stock = (row: HTMLTableRowElement) => {
    const cell = row.children[stockColumn] as HTMLElement
    check(visibleCell(cell), '库存列不可见', '加载')
    return stockOf(cell)
  }
  // 监听交接和刷新前探测先看余量，缺货不取规格。正式读表验证整表结构和身份。
  const start = minFree && !diagnostics ? rows.findIndex((row) => stock(row).free >= minFree) : 0
  if (start === -1) return { rows: result, scanned }
  const inputs = root.querySelectorAll('tbody input[type=radio]:checked')
  const labels = root.querySelectorAll('tbody label[role=radio][aria-checked=true]')
  check(
    inputs.length <= 1 && inputs.length === labels.length && (!inputs.length || labels[0].contains(inputs[0])),
    '主机选中状态不唯一或尚未同步', '加载'
  )
  const at = inventoryAt(root), now = Date.now()
  const ids = new Set<string>()
  const numbers = target ? undefined : root.querySelectorAll('tbody .machineId')
  check(!numbers || numbers.length === scanned, '主机编号列结构变化')
  let winner: (typeof result)[number] | undefined
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const identity = row.children[idColumn], gpu = row.children[gpuColumn]
    check(visibleCell(identity) && visibleCell(gpu), '主机编号或型号列不可见', '加载')
    const number = numbers?.[i] ?? one(identity, '.machineId', '主机编号')
    check(identity.contains(number) && visible(number), '主机编号不可见或列错位')
    const id = txt(number)
    check(/^[A-Za-z0-9-]+机$/.test(id) && !ids.has(id) && (!target || id === target),
      '主机编号异常或同一主机编号出现多次')
    ids.add(id)
    const spec = txt(gpu)
    const newline = spec.indexOf('\n')
    const model = newline < 0 ? spec : spec.slice(0, newline).trim()
    if ((probe || target) && !c.models.includes(model)) {
      if (diagnostics) return { rows: [], scanned: 0 }
      throw new Fault('加载', '主机表与当前型号不符')
    }
    if (i < start) continue
    const quantity = stock(row)
    if (winner || quantity.free < minFree) continue
    const label = unique([...row.querySelectorAll<HTMLElement>('label[role=radio]')], '主机单选框')
    const radio = unique([...label.querySelectorAll<HTMLInputElement>('input[type=radio]')], '主机控件')
    check(radio.checked === (label.getAttribute('aria-checked') === 'true'), '主机选中状态尚未同步', '加载')
    check(validModel(model), '主机型号结构变化')
    const disk = row.children[diskColumn], versions = row.children[versionColumn]
    const capacity = diskColumn >= 0 && visibleCell(disk) &&
      /^(?:数据盘：\s*\d+\s*GB(?:\s*SSD)?\s*)?可扩容：\s*(\d+)\s*GB$/.exec(txt(disk))
    const versionsText = versionColumn >= 0 && visibleCell(versions) ? txt(versions) : ''
    const capabilities = versionsText ? /^(?:驱动：\s*(\S*?)\s*)?(?:CUDA：\s*(\S*))?$/.exec(versionsText) : null
    const host: Host = {
      id, gpu: model, ...quantity, region: c.region,
      enabled: visible(label) && enabled(label) && enabled(radio) && getComputedStyle(label).pointerEvents !== 'none',
      selected: radio.checked,
      expand: capacity ? Number(capacity[1]) : null,
      driver: !p || p.driver ? capabilities?.[1] ?? '' : '',
      cuda: !p || p.cuda ? capabilities?.[2] ?? '' : '',
      at
    }
    const entry = { host, label }
    if (!probe) result.push(entry)
    else if (matches(host, probe.plan, now)) winner = entry
    else if (diagnostics) result.push(entry)
  }
  return { rows: winner ? [winner] : result, scanned }
}
export function readClone(account: string, g?: Probe, options: HostRead = {}): ClonePage {
  const c = context(account, g)
  const { rows, scanned } = hostRows(c, { plan: g?.plan, ...options })
  return { ...c, hosts: rows.map((x) => x.host), ...(options.probe && { scanned }), at: Date.now() }
}
// 数量必须由官网最终规格直接给出。旧摘要、占位和按钮禁用都不代表已就绪。
export function configurationReady(gpu: string, count: number) {
  const details = all(document, '.desc-right')
  if (!details.length) return false
  const labels = all(unique(details, '实例规格'), '.item .ins-label')
  const get = (key: string) => {
    const matches = labels.filter(l => txt(l) === key)
    if (!matches.length) return
    const item = unique(matches, key).closest('.item')!
    const values = all(item, '.ins-value')
    return values.length ? txt(unique(values, key + '字段')) : undefined
  }
  const target = get('GPU型号')
  if (target !== gpu + ' * ' + count + '卡') return false
  const disk = get('数据盘')
  if (!disk) return false
  const section = one(document, '.data-disk', '数据盘设置')
  const inputs = [...section.querySelectorAll('input')]
  const toggle = unique(inputs.filter(e => e.type === 'checkbox' && e.closest('label.needExpand')), '扩容开关')
  const sizes = inputs.filter(e => e.matches('input[role=spinbutton]') && e.closest('.disk-size'))
  const field = sizes[0]
  const amount = field?.getAttribute('aria-valuenow')
  // 官网可能默认勾选并留下空框。只接受关闭或确切的零值及纯免费盘摘要。
  check(
    inputs.length === 1 + sizes.length &&
      ((!toggle.checked && !sizes.length) ||
        (sizes.length === 1 && field.getAttribute('aria-valuemin') === '0' &&
          (amount === 'undefined' || amount === '0') && (field.value === '' || field.value === '0'))),
    '无法确认零扩容，请核对数据盘设置', '配置'
  )
  const free = txt(section).match(/免费\s*\d+\s*GB/g)
  check(free?.length === 1 && /^免费[1-9]\d*GB(?: SSD)?$/.test(disk) &&
    free[0].replace(/\s/g, '') === disk.replace(/ SSD$/, ''),
    '数据盘配置不明确，请确认未扩容', '配置')
  const selected = document.querySelectorAll(
    '.create-wrap input:checked,.create-wrap [role=switch][aria-checked=true],.create-wrap [role=checkbox][aria-checked=true]'
  )
  for (const item of selected) {
    if (item === toggle || (item.matches('label.needExpand') && item.contains(toggle))) continue
    if (item.matches('input[type=radio]') && (item.closest('.machine-table tbody') ||
        item.closest('.card')?.querySelector(':scope > .label')?.textContent?.trim() === '计费方式:')) continue
    const label = item.closest('.select-server .filter-item')?.querySelector('.filter-label')?.textContent?.trim()
    check(label === 'GPU型号:' || label === 'GPU数量:' || label === '选择地区:',
      '发现未授权的附加选项，请在官网核对', '配置')
  }
  return true
}

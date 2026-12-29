import {
  check,
  Fault,
  LIST,
  CLONE,
  SITE,
  instancePattern,
  type ClonePage,
  type Guard,
  type Host,
  type InstancePage,
  type Source
} from '../domain'
import { money, validModel } from '../filters'

// 文档导航起点是保守的本地时限，重复读取、选中或重绘都不能延长它。
export const documentAt = () => Math.floor(window.performance.timeOrigin)

export const txt = (e: Element) => (e as HTMLElement).innerText.trim()
export const compact = (e: Element) => txt(e).replace(/\s/g, '')
export function visible(e: Element) {
  return (
    e.getClientRects().length > 0 &&
    getComputedStyle(e).visibility === 'visible' &&
    !e.closest('[hidden],[inert],[aria-hidden="true"]')
  )
}
export const all = (root: ParentNode, selector: string) =>
  Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(visible)
export function unique<T>(items: T[], what: string) {
  check(items.length === 1, what + '匹配到 ' + items.length + ' 项，已停止')
  return items[0]
}
export const one = (root: ParentNode, selector: string, what: string) => unique(all(root, selector), what)
export function exact(root: ParentNode, selector: string, name: string) {
  return unique(
    all(root, selector).filter((e) => txt(e) === name),
    name
  )
}
export const enabled = (e: Element) =>
  !e.matches(':disabled,.is-disabled,[aria-disabled="true"]') && !e.closest('.is-disabled,[aria-disabled="true"]')
export const loading = (scope?: '.machine-table') =>
  all(document, '.el-loading-mask,[aria-busy=true]').some(
    (e) =>
      (!scope || e.closest(scope)) && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0
  )
export const visibleDialogs = () =>
  all(document, '[role="dialog"],[role="alertdialog"],dialog,.el-message-box,[aria-modal=true]')
export function inspectSafety(dialogAllowed: boolean | HTMLElement = false, allowLoading = false) {
  check(location.origin === SITE, '仅支持 AutoDL 官网', '权限')
  if (!navigator.onLine) throw new Fault('网络', '网络已断开，请检查网络连接')
  if (location.pathname === '/login' || all(document, 'input[type=password]').length)
    throw new Fault('登录', '请在官网手动登录')
  check(location.pathname === LIST || location.pathname === CLONE, '请打开容器实例列表或克隆选机页')
  if (
    all(document, 'iframe').some((x) => /captcha|验证/i.test([x.title, x.id, x.getAttribute('src')].join(' '))) ||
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
  for (const e of all(document, '[role=alert],.el-message,.el-notification,[aria-live=assertive]')) {
    const s = txt(e)
    if (/余额不足|欠费/.test(s)) throw new Fault('费用', '网页提示余额或欠费问题，请人工核查')
    if (/登录|登陆/.test(s)) throw new Fault('登录', '请检查登录状态')
    if (/频繁|限流|验证|限制|稍后|权限/.test(s)) throw new Fault('权限', '网页出现限制或验证提示，请人工处理')
    if (
      e.matches('.el-message,.el-notification') ||
      (!s.includes('克隆实例仅能在同一地区内进行') &&
        !s.includes('克隆后源实例不受影响') &&
        !s.includes('安全提醒'))
    )
      throw new Fault('网页', '网页出现未知消息，请在官网核实后继续')
  }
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
function table(root: Element, names: string[]) {
  const heads = all(one(root, 'table.el-table__header', '表头'), 'th').map(compact)
  const positions = names.map((n) =>
    unique(
      heads.flatMap((x, i) => (x === n ? [i] : [])),
      '列「' + n + '」'
    )
  )
  const body = one(root, 'table.el-table__body', '数据表')
  check(body.querySelectorAll('tbody').length === 1, '数据表尚未就绪', '加载')
  const rows = Array.from(body.querySelectorAll<HTMLElement>('tbody > tr'))
  check(rows.every(visible), '表格含未显示行，请等待页面稳定', '加载')
  return rows.map((row) => {
    const cells = Array.from(row.children) as HTMLElement[]
    check(
      cells.length === heads.length && positions.every((i) => visible(cells[i])),
      '表格列数或可见列发生变化，请核对官网'
    )
    return { row, cells: positions.map((i) => cells[i]) }
  })
}
export function sourceRows() {
  const rows = table(one(document, '.el-table.instance-table', '实例列表'), [
    '实例ID/名称',
    '状态',
    '规格详情',
    '操作'
  ])
  const result = rows.map(({ cells: [info, state, spec, actions] }) => {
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
      status: txt(state).replace(/\s+/g, ' '),
      gpu: gpu[1],
      count: Number(gpu[2])
    }
    return { source, actions, spec }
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
    (t) => t.querySelector('tbody') && rowsConsistent(t.querySelectorAll('tbody > tr').length, instanceTotal())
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
// 官网的详情按钮关联自己的浮层。百分比、列表顺序和其他实例的详情都不能证明来源容量。
export function sourceDisk(button: HTMLElement) {
  const id = button.getAttribute('ariadescribedby')
  if (!id || !/^el-popper-[\w-]+$/.test(id)) return
  const matches = document.querySelectorAll('#' + id)
  check(matches.length <= 1, '源实例详情标识重复，请重新读取', '身份')
  const popover = matches[0]
  if (!popover?.matches('.el-popover[role=tooltip]') || !visible(popover)) return
  const label = exact(popover, '.config .harDisk > div > span.label', '数据盘:')
  const value = one(label.parentElement!, ':scope > span:not(.label)', '源数据盘容量')
  const sizes = /^免费:(\d+)GB付费:(\d+)GB$/.exec(compact(value))
  check(sizes, '无法核实源数据盘容量，请在官网查看详情', '配置')
  const diskGB = Number(sizes[1]) + Number(sizes[2])
  check(Number.isSafeInteger(diskGB) && diskGB > 0, '源数据盘容量无效', '配置')
  return diskGB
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
export function context(account: string, g?: Guard): Omit<ClonePage, 'hosts' | 'at'> {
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
  const image = txt(labeledCard('镜像:'))
  check(
    image.includes('以实例：' + sourceId + '的系统创建新实例') &&
      image.match(/[a-z0-9]{10}-[a-z0-9]{8}/g)?.length === 1,
    '未核实唯一的系统盘模板',
    '身份'
  )
  const disk = params.getAll('copy_data_disk')
  check(disk.length === 1 && ['1', ''].includes(disk[0]), '无法核实复制数据盘选项', '配置')
  const copy = disk[0] === '1'
  check(
    params.getAll('ft_sparse').length === 1 && params.get('ft_sparse') === '',
    '稀疏文件拷贝选项未核实。请从实例列表重新进入，保持优化开关关闭',
    '配置'
  )
  check(
    params.getAll('expand_size').length === 1 && params.get('expand_size') === '0',
    '当前克隆页含扩容或参数不明，请从实例列表按零扩容重新进入',
    '费用'
  )
  const billing = txt(one(labeledCard('计费方式:'), 'label[role=radio][aria-checked=true]', '计费方式'))
  const filters = filterGroups()
  const region = selected('选择地区', options('选择地区:', false, filters))
  const amounts = options('GPU数量:', false, filters)
  const quantities = amounts.map(({ label, input }) => {
    const n = txt(label)
    check(input.type === 'radio' && /^[1-9]\d?$/.test(n) && Number(n) <= 64, 'GPU 卡数无法识别，请核对官网')
    return Number(n)
  })
  check(new Set(quantities).size === amounts.length, 'GPU 卡数重复，请核对官网')
  const count = Number(selected('GPU 数量', amounts))
  const counts = quantities.filter((_, i) => !amounts[i].input.disabled && enabled(amounts[i].label))
  const opts = gpuOptions(filters),
    models = opts.filter((x) => x.input.checked).map((x) => x.input.value)
  if (g) {
    check(
      g.account === account && sourceId === g.sourceId && region === g.plan.region,
      '账号、源实例或地区变化',
      '身份'
    )
    check(copy === g.plan.copy && billing === g.plan.billing, '磁盘或计费选项与方案不同', '配置')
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
export function price(cell: HTMLElement) {
  const prices = all(cell, '.price-slot .price')
  if (prices.length !== 1 || getComputedStyle(prices[0]).textDecorationLine.includes('line-through')) return null
  const lines = txt(prices[0])
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  const struck = all(prices[0], 'span').filter((e) =>
    getComputedStyle(e).textDecorationLine.includes('line-through')
  )
  if (lines.length !== 1 + struck.length || struck.some((s, i) => txt(s) !== lines[i + 1])) return null
  const match = /^[￥¥](\d+(?:\.\d{1,2})?)\/时$/.exec(lines[0])
  return match ? money(match[1]) : null
}
export function tableMatches(models: string[]) {
  const rows = table(one(document, '.machine-table', '主机表'), ['算力型号/显存'])
  return rows.length > 0 && rows.every(({ cells }) => models.includes(txt(cells[0]).split('\n')[0].trim()))
}
function stockOf(cell: HTMLElement) {
  const qty = /^(\d+)\s*\/\s*(\d+)$/.exec(txt(cell))
  check(qty && Number(qty[2]) > 0 && Number(qty[2]) <= 64 && Number(qty[1]) <= Number(qty[2]), '主机库存结构变化')
  return { free: Number(qty[1]), total: Number(qty[2]) }
}
export function hostRows(c: Pick<ClonePage, 'billing' | 'region'>, { minFree = 0, target = '' } = {}) {
  const root = one(document, '.machine-table', '主机表')
  const columns = ['主机ID', '算力型号/显存', '空闲GPU', '每GPU分配', 'CPU型号', '硬盘', '驱动/CUDA', '价格(单卡)']
  const rows = table(root, columns)
  // 刷新边界只需确认是否值得保留这一页。发现任何可能的候选时仍要完整解析全表。
  if (minFree && rows.every(({ cells }) => stockOf(cells[2]).free < minFree)) return []
  const at = documentAt()
  const ids = rows.map(({ cells }) => txt(one(cells[0], '.machineId', '主机编号')))
  check(new Set(ids).size === ids.length, '同一主机编号出现多次')
  // 点选前只复核唯一的目标行，点选后和两次可能付费的点击前均核对完整页面。
  return rows.flatMap(({ row, cells: [, gpu, stock, alloc, cpuModel, disk, versions, cost] }, index) => {
    const id = ids[index]
    if (target && target !== id) return []
    const label = one(row, 'label[role=radio]', '主机单选框')
    const radio = unique([...label.querySelectorAll<HTMLInputElement>('input[type=radio]')], '主机控件')
    const [model, ram, ...rest] = txt(gpu)
      .split(/\n+/)
      .map((x) => x.trim())
    check(/^[A-Za-z0-9-]+机$/.test(id) && validModel(model) && ram && rest.length === 0, '主机编号或型号结构变化')
    const value = (s: string, re: RegExp) => {
      const m = re.exec(s)
      return m ? Number(m[1]) : null
    }
    const hardware = /^CPU：\s*(\d+)\s*核\s*内存：\s*(\d+)\s*GB$/.exec(txt(alloc))
    const capacity = /^数据盘：\s*(\d+)\s*GB\s*可扩容：\s*(\d+)\s*GB$/.exec(txt(disk))
    const capabilities = /^驱动：\s*(\d{1,4}(?:\.\d{1,4}){0,3})\s*CUDA：\s*(\d{1,4}(?:\.\d{1,4}){0,3})$/.exec(
      txt(versions)
    )
    check(radio.checked === (label.getAttribute('aria-checked') === 'true'), '主机选中状态尚未同步', '加载')
    const host: Host = {
      id,
      gpu: model,
      vram: value(ram, /^(\d+(?:\.\d+)?)GB$/),
      ...stockOf(stock),
      enabled: enabled(label) && !radio.disabled,
      selected: radio.checked && label.getAttribute('aria-checked') === 'true',
      region: c.region,
      billing: c.billing,
      cpu: hardware ? Number(hardware[1]) : null,
      memory: hardware ? Number(hardware[2]) : null,
      cpuModel: txt(cpuModel).replace(/\s+/g, ' '),
      disk: capacity ? Number(capacity[1]) : null,
      expand: capacity ? Number(capacity[2]) : null,
      driver: capabilities?.[1] ?? '',
      cuda: capabilities?.[2] ?? '',
      cents: price(cost),
      at
    }
    return { host, label }
  })
}
export function readClone(account: string, g?: Guard, minFree = 0): ClonePage {
  const c = context(account, g)
  check(c.billing === '按量计费', '当前仅支持按量计费，不会自动切换', '费用')
  const hosts = hostRows(c, { minFree }).map((x) => x.host)
  const picked = hosts.filter((x) => x.selected)
  check(picked.length <= 1, '出现多个已选主机')
  return { ...c, hosts, at: Date.now() }
}
export function summary() {
  const details = one(document, '.desc-right', '实例规格')
  const get = (s: string) =>
    txt(
      one(
        unique(
          all(details, '.item').filter((e) => all(e, '.ins-label').some((l) => txt(l) === s)),
          s
        ),
        '.ins-value',
        s + '字段'
      )
    )
  const sum = one(document, '.pay-wrap .sum', '费用摘要')
  check(
    ['.pay-mode', '.num', '.rmb', '.unit'].every((selector) => all(sum, selector).length === 2) &&
      txt(sum).match(/[￥¥元]/g)?.length === 2,
    '费用项目数量变化，请在官网核对',
    '费用'
  )
  const fee = (name: string, unit: string) => {
    const box = exact(sum, '.pay-mode', name).parentElement!
    if (txt(one(box, '.unit', '价格单位')) !== unit || !/^元$|^[￥¥]$/.test(txt(one(box, '.rmb', '币种'))))
      return null
    const number = one(box, '.num', '价格')
    if (getComputedStyle(number).textDecorationLine.includes('line-through')) return null
    return money(txt(number))
  }
  const section = one(document, '.data-disk', '数据盘设置')
  const inputs = all(section, 'input:not([type=hidden])') as HTMLInputElement[]
  const toggle = unique(
    inputs.filter((e) => e.type === 'checkbox' && e.closest('label.needExpand')),
    '扩容开关'
  )
  const sizes = inputs.filter((e) => e.matches('input[role=spinbutton]') && e.closest('.disk-size'))
  const field = sizes[0]
  const amount = field?.getAttribute('aria-valuenow')
  // 官网页面即使没有扩容也可能默认勾选并留下空输入框，必须结合免费盘摘要、零日费与地址核实。
  check(
    inputs.length === 1 + sizes.length &&
      ((!toggle.checked && !sizes.length) ||
        (sizes.length === 1 &&
          field.getAttribute('aria-valuemin') === '0' &&
          (amount === 'undefined' || amount === '0') &&
          (field.value === '' || field.value === '0'))),
    '无法确认零扩容，请核对数据盘设置',
    '费用'
  )
  const free = txt(section).match(/免费\s*(\d+)\s*GB/g)
  const disk = get('数据盘')
  check(
    free?.length === 1 && free[0].replace(/\s/g, '') === disk.replace(/ SSD$/, ''),
    '免费盘容量与配置摘要不符，请核对官网',
    '费用'
  )
  return {
    hour: fee('配置费用：', '/时'),
    day: fee('日常费用：', '/日'),
    gpu: get('GPU型号'),
    cpu: get('CPU'),
    memory: get('内存'),
    disk
  }
}

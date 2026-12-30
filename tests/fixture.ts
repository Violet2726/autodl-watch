import { JSDOM } from 'jsdom'
import { defaults, type Host, type Plan, type Source, type InstancePage, type ClonePage } from '../src/domain'
export const plan: Plan = { ...defaults, region: '测试区', models: ['TEST GPU', 'TEST Plus'], count: 2 }
export const source: Source = {
  id: 'aaaaaaaaaa-12345678',
  name: '测试来源',
  region: plan.region,
  machine: 'T0机',
  status: '已关机',
  gpu: 'TEST GPU',
  diskGB: 20,
  count: 2
}
export const list: InstancePage = { kind: 'list', account: 'f'.repeat(64), complete: true, sources: [source] }
export const host: Host = {
  id: 'T1机',
  gpu: 'TEST GPU',
  vram: 16,
  free: 2,
  total: 4,
  enabled: true,
  selected: true,
  region: plan.region,
  billing: '按量计费',
  cpu: 8,
  memory: 32,
  cpuModel: 'X',
  disk: 20,
  expand: 80,
  driver: '600.23.1',
  cuda: '13.2',
  cents: 320,
  at: 10000
}
export const clone: ClonePage = {
  kind: 'clone',
  account: list.account,
  sourceId: source.id,
  name: source.name,
  region: plan.region,
  copy: plan.copy,
  billing: plan.billing,
  count: 2,
  models: plan.models,
  choices: plan.models,
  hosts: [host],
  at: 10000
}
function tables(heads: string[], cells: string[]) {
  return (
    '<table class="el-table__header"><thead><tr>' +
    heads.map((x) => '<th>' + x + '</th>').join('') +
    '</tr></thead></table><table class="el-table__body"><tbody><tr>' +
    cells.map((x) => '<td>' + x + '</td>').join('') +
    '</tr></tbody></table>'
  )
}
const nav = '<div class="navigator"><div class="user-info"><div><span>fixture</span></div></div></div>'
// 官网 Ada 兼容提示的脱敏结构。
export const adaText =
  '您当前选择的为Ada架构的GPU（40系列、H800等）, 该架构的GPU需使用CUDA11.3及以上版本的CUDA'
export const adaMarkup =
  '<div class="el-overlay is-message-box"><div class="el-message-box" aria-label="dialog" aria-modal="true">' +
  '<div class="el-message-box__header"><button class="el-message-box__headerbtn" aria-label="Close" type="button"></button></div>' +
  '<div class="el-message-box__content"><div class="el-message-box__container"><div class="el-message-box__status el-icon-warning"></div>' +
  '<div class="el-message-box__message"><span>' +
  adaText +
  '</span></div></div><div class="el-message-box__input" hidden><input></div></div>' +
  '<div class="el-message-box__btns"><button type="button">重新选择</button><button class="el-button--primary" type="button">继续</button></div></div></div>'
export const listMarkup =
  nav +
  '<div class="instance-table"><div class="el-table instance-table">' +
  tables(
    ['实例ID /名称', '状态', '规格详情', '操作'],
    [
      '<div class="region">测试区 / T0机</div>\n' + source.id + '\n测试来源',
      '已关机',
      'TEST GPU * 2卡\n<button type="button" ariadescribedby="el-popper-17">查看详情</button>',
      '<button type="button" aria-controls="dropdown-menu-1">更多</button>'
    ]
  ) +
  '</div></div><div hidden role="tooltip" class="el-popover" id="el-popper-17"><div class="config"><div class="item"><div class="value harDisk"><div>系统盘:30 GB</div><div><span class="label">数据盘:</span><span>免费:20GB &nbsp; 付费:0GB</span><button type="button">扩容</button><button type="button">缩容</button></div></div></div></div></div><div class="el-pagination__total">共 1 条</div><input placeholder="筛选标签/子账号"><input placeholder="搜索实例名称/ID">'
const card = (name: string, value: string) =>
  '<div class="card"><div class="label">' + name + ':</div><div class="value">' + value + '</div></div>'
const filter = (name: string, value: string) =>
  '<div class="filter-item"><span class="filter-label">' + name + ':</span>' + value + '</div>'
const selected = '<label role="radio" aria-checked="true"><input type="radio" checked>'
const fee = (k: string, n: string, u: string) =>
  '<div><span class="pay-mode">' +
  k +
  '：</span><span class="rmb">￥</span><span class="num">' +
  n +
  '</span><span class="unit">/' +
  u +
  '</span></div>'
export const markup =
  nav +
  '<div class="create-wrap">' +
  card('源实例', source.id + ' / 测试来源') +
  card('计费方式', selected + '按量计费</label>') +
  card('镜像', '以实例：' + source.id + '的系统创建新实例') +
  '<div class="card select-server">' +
  filter('选择地区', selected + '测试区</label>') +
  filter('GPU数量', selected + '2</label>') +
  filter(
    'GPU型号',
    plan.models
      .map((x) => '<label><input type="checkbox" value="' + x + '" checked>' + x + ' (2/4)</label>')
      .join('')
  ) +
  '<div class="machine-table">' +
  tables(
    ['', '主机ID', '算力型号/显存', '空闲GPU', '每GPU分配', 'CPU型号', '硬盘', '驱动/CUDA', '价格(单卡)'],
    [
      selected + '</label>',
      '<span class="machineId">T1机</span>',
      'TEST GPU\n16GB',
      '2 / 4',
      'CPU：8核\n内存：32GB',
      'X',
      '数据盘：20GB\n可扩容：80GB',
      '驱动：600.23.1\nCUDA：13.2',
      '<div class="price-slot"><div class="price"><span>￥3.20</span>/时\n<span style="text-decoration-line:line-through">￥3.50/时</span></div></div>'
    ]
  ) +
  '</div></div>' +
  '<div class="data-disk">数据盘: 免费20GB<label class="needExpand"><input type="checkbox" checked value="需要扩容">需要扩容</label><div class="disk-size"><input type="text" role="spinbutton" aria-valuemin="0" aria-valuenow="undefined" placeholder="容量范围:0~80" value=""></div></div>' +
  '<div class="desc-right">' +
  [
    ['GPU型号', 'TEST GPU * 2卡'],
    ['CPU', '16核心'],
    ['内存', '64GB'],
    ['数据盘', '免费20GB SSD']
  ]
    .map(
      ([k, v]) =>
        '<div class="item"><span class="ins-label">' +
        k +
        '</span><span class="ins-value">' +
        v +
        '</span></div>'
    )
    .join('') +
  '</div>' +
  '<div class="pay-wrap"><div class="sum">' +
  fee('配置费用', '6.40', '时') +
  fee('日常费用', '0.00', '日') +
  '</div><div class="operation"><button type="button">创建并开机</button></div></div></div>'
export function paidCard(gpu = 'RTX 4090', vram = 24) {
  return {
    html: markup.replaceAll(host.gpu, gpu).replace('16GB', vram + 'GB'),
    expected: { ...host, gpu, vram, at: Date.now() },
    plan: { ...plan, models: [gpu, plan.models[1]] },
    documentKey: 'fixture'
  }
}
export function install(
  html = markup,
  path = '/cloneInstance?id=' + source.id + '&copy_data_disk=1&expand_size=0&ft_sparse='
) {
  // jsdom 的 timeOrigin 来自进程单调时钟，和测试用的 Date 可独立偏移。
  const navigationAt = Date.now()
  const { window: w } = new JSDOM(html, {
    url: 'https://www.autodl.com' + path,
    pretendToBeVisual: true,
    runScripts: 'outside-only'
  })
  Object.defineProperty(w.performance, 'timeOrigin', { value: navigationAt, configurable: true })
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', {
    configurable: true,
    get() {
      return this.textContent
    }
  })
  // jsdom 没有布局树。真实盒子和可见性另由隔离 Edge 测试。
  w.Element.prototype.checkVisibility = function () {
    return w.getComputedStyle(this).visibility === 'visible' && w.getComputedStyle(this).display !== 'none'
  }
  for (const key of [
    'window',
    'document',
    'location',
    'navigator',
    'MutationObserver',
    'MouseEvent',
    'CSS'
  ] as const)
    Object.defineProperty(globalThis, key, { value: w[key], configurable: true })
  Object.defineProperty(globalThis, 'getComputedStyle', {
    value: w.getComputedStyle.bind(w),
    configurable: true
  })
  return w
}

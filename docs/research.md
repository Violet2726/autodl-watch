# AutoDL Watch 1.3.2 网页适配

扩展仅操作 `https://www.autodl.com` 上的可见网页。定位依据是页面路径、控件关系、列名、选中状态和可见文本。表头、身份或费用无法唯一核实时，停止相关操作。

## 适用范围

- **同地区克隆**。根据[同地区迁移说明](https://www.autodl.com/docs/migrate_instance_2/)，来源须先关机。系统盘作为新实例模板。若勾选数据盘，平台在系统盘克隆完成后开始复制数据盘。
- **普通容器，按量计费**。扩展不转换计费方式、不转移包时订单、不扩容。实例运行费和付费磁盘的计费规则见[平台计费说明](https://www.autodl.com/docs/price/)。
- **监测许可**。[服务协议第 4.3.3、4.3.5 条](https://www.autodl.com/docs/agreements/)涉及未授权监测、干扰正常运行及相关工具的制发。使用持续监控或自动下单前，请向平台确认操作权限及频率。扩展可设置的间隔不代表平台许可。

## 证据来源与限制

2026 年 12 月 29 日，本轮在浏览器中阅读了 AutoDL 的[同地区迁移](https://www.autodl.com/docs/migrate_instance_2/)和[充值与计费](https://www.autodl.com/docs/price/)说明，另查阅了[常见问题](https://www.autodl.com/docs/qa/)及[服务协议](https://www.autodl.com/docs/agreements/)。公开说明确认先关闭源实例、用系统盘作为模板、可选复制数据盘，数据盘复制在系统盘克隆后开始。按量实例按开机时的价格计费，直到关机。关机后不预留 GPU。没有找到统一适用的自动监测频率或扩展自动下单许可。

1.3.1 在已登录的 Edge 实例列表只读抽查了两台已关机来源的「查看详情」。同一位置可见 `免费:50GB SSD  付费:0GB` 和 `免费:50GB   付费:0GB`。首次悬停还观察到 `免费:0GB  付费:0GB` 随后才更新。按唯一关联浮层的两项整数 GB 求和，允许 SSD 标记。双零仅作为加载占位，超过等待上限仍拒绝复制。其他选择器与交易流程依据脱敏样本和适配记录在本机重放。它们是网页适配的前提，不能当作官网对 DOM、接口、刷新频率或兼容弹窗的承诺。扩展没有读取私有接口、拦截流量或读取登录凭据。没有向真实订单流程发送创建、确认或源实例修改操作。

## 实例列表

路径为 `/console/instance/list`。以完整实例 ID 定位，名称和主机编号仅用于展示和复核。

| 目标 | 网页依据 | 判断规则 |
| --- | --- | --- |
| 账号 | `.navigator .user-info > div > span` | 对可见昵称取摘要，检测账号显示变化。昵称不能独立证明账号身份 |
| 实例表 | `.el-table.instance-table` 内的 `table.el-table__header` 和 `table.el-table__body` | 按「实例ID /名称」「状态」「规格详情」「操作」映射列，忽略 SSH 登录列 |
| 来源 | 首列的 `.region` 和下一条非空文本 | 地区与主机号分开读取。ID 为 10 位小写字母或数字、短横线、8 位小写字母或数字，必须唯一 |
| 完整性 | `.el-pagination__total` 及搜索、筛选输入框 | 总数与行数一致，搜索及筛选框可用且为空，没有可见的已选标签或激活筛选标记，才作为完整清单。零行需要网页明确显示总数为零 |
| 源数据盘容量 | 来源行「规格详情」中「查看详情」的 `ariadescribedby` 关联 `.el-popover[role=tooltip]` | 仅解析对应浮层 `.config .harDisk` 的数据盘免费容量与付费容量。官网此处属性名实际不含连字符。列表百分比不能用来推算容量 |
| 克隆入口 | 目标行「更多」的 `aria-controls` 指向 `ul.el-dropdown-menu` | 只在目标行状态为「已关机」时展开对应菜单，核对「克隆实例」及其可用状态 |
| 磁盘 | `[role=dialog].copy-dialog` | 核对标题、系统盘勾选且锁定、数据盘选项与剩余次数。「优化稀疏文件拷贝」为独立的 `.el-switch[role=switch]`，要求 `aria-checked=false` 且原生复选框未选中，不操作此开关 |

## 克隆选机页

路径为 `/cloneInstance`。由官网导航进入，扩展不拼接克隆地址。页面源 ID、地址中的 `id` 和「镜像」卡片里的系统盘来源必须一致。`copy_data_disk` 为 `1` 表示复制数据盘，空值表示仅复制系统盘。两种路径中 `expand_size` 均为 `0`，`ft_sparse` 均为空。各字段必须唯一，不接受缺失、重复或未验证的值。样本中没有独立的复制状态文字。接管时必须重新读取网页地址、可见源 ID、系统盘模板和表单，与任务逐项核对。

| 目标 | 网页依据 | 判断规则 |
| --- | --- | --- |
| 地区、卡数、型号 | `.create-wrap .select-server` 中的 `.filter-item` 与 `.filter-label` | 读取选中的地区与卡数。去除型号后的库存数字后，标签文本须与复选框值一致，排除「全部」 |
| 主机 | `.machine-table` 中的 `.machineId`、单选框和「空闲GPU」列 | 仅检查当前已加载的行。按网页顺序选第一台同机空闲卡数足够、控件可用、符合方案且单价可核实的主机 |
| 配置 | 算力型号、显存、每 GPU 分配、CPU 型号、硬盘、驱动与 CUDA 列 | 核对完整字段、单位、正数和版本格式，扩容余量可为 0。缺少显存或驱动、CUDA 显示为 `99` 等异常行不参与选机 |
| 价格 | `.price-slot .price`、`.desc-right .item`、`.pay-wrap .sum` | 排除划线价。按分核对单卡现价乘卡数、整机小时费、零日费和免费盘。只在首次点击前允许正常变价后重新核实 |

仓库的历史页面记录显示，一台 96 GB 主机的空闲数从 1/9 变为 0/9。网页仍保留选中状态、整机报价和可用的创建按钮，但对应单选框已禁用。按行检查可用性和剩余卡数必须同时通过，不能依赖地区汇总、历史选择或创建按钮。优惠单价与划线原价分开显示。实际费率与库存每次以官网为准。

零扩容的样本组合为 `.data-disk` 中「需要扩容」已选、`.disk-size input[role=spinbutton]` 为空，最小值 0，`aria-valuenow` 显示 `undefined`。此时免费容量、规格摘要、地址及日费还要一致。扩容输入非零、额外收费或容量不符均停止操作。未实测付费扩容。

复制时要求目标免费盘至少与源盘已配置容量一样大。页面样本中配置为免费 50 GB、付费 0 GB，主机可扩容余量不计入免费容量。这是扩展的保守选择，无法由已有样本推断平台精确的容量准入算法、稀疏文件占用量或复制成功率。

按样本，表格可滚动加载。切换型号时先勾选目标，再取消多余选项。表头、型号和数据行可以分批出现。页面刷新后重新读取实际选项，不能沿用上次选中项或用地区汇总推算主机库存。

读取时间表示扩展实际读表的时刻。文档时间采用页面导航起点，表示本地可核实的保守时限。网页没有向扩展证明平台库存的采集时刻。刷新后的新文档也可能展示缓存内容，不能据此承诺有卡。

## 创建确认与结果

「创建并开机」属于可能计费的操作。扩展要求原按钮处于加载和禁用状态，确认框为本次点击后新出现的首个 `.el-overlay.is-message-box > .el-message-box`。分别核对 `.el-message-box__message` 正文和 `.el-message-box__btns` 操作区，最多自动点击一次「继续」。

自动继续的范围仅限下表。型号按网页原文精确匹配，显存、驱动、CUDA、完整文案、按钮和创建上下文均须相符。镜像自身的兼容性由使用者确认。

| 页面型号 | 显存 | 提示内容 | 网页最低 CUDA |
| --- | --- | --- | --- |
| RTX 4090 | 24 GB | Ada 兼容说明 | 11.3 |
| vGPU-32GB | 32 GB | Ada 兼容说明 | 11.3 |
| RTX 5090 | 32 GB | Blackwell 兼容说明 | 12.8 |

- **费用提示**和表外型号的提示一律人工核对。仅凭「继续」按钮、相似的正文或报价数字不能授权第二次点击。
- **结果核对**依据同账号完整清单、提交前的 ID 集合和目标规格。仅凭点击、出现新 ID 或显示运行中，不能确认订单归属或磁盘复制完成。详见[核对结果](user-guide.md#核对结果)。

## 浏览器机制与取舍

| 可查事实 | 对本项目的影响 |
| --- | --- |
| [Chromium 的多进程架构](https://www.chromium.org/developers/design-documents/multi-process-architecture/)通过浏览器与渲染进程通信。扩展[一次性消息](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)默认用 JSON。Chrome 148 起可[显式选择结构化克隆](https://developer.chrome.com/blog/structured-clone-messaging) | 任务只需基本类型。批量传输改用定序数组，保留每行时间，原样验证。没有为复杂类型提高版本门槛。报告中的字节是 UTF-8 JSON 大小，不含浏览器内部封装 |
| [DOM 标准](https://dom.spec.whatwg.org/#mutation-observers)使用微任务投递变更记录。[事件循环](https://html.spec.whatwg.org/multipage/webappapis.html#event-loops)会在任务和渲染之间执行微任务检查点 | 不能从看到单选框勾选推出费用已更新。直接余量变动先做数字判断，相关结构变化再查候选。监听安装时重新检查，以弥合存储和回信期间的空隙 |
| [innerText 与 textContent](https://developer.mozilla.org/en-US/docs/Web/API/Node/textContent#differences_from_innertext)对隐藏文字、样式和换行的处理不同。[布局与重排](https://web.dev/articles/avoid-large-complex-layouts-and-layout-thrashing)受 DOM 规模及读写顺序影响 | 保留可见文字和单位。用 [checkVisibility](https://developer.mozilla.org/en-US/docs/Web/API/Element/checkVisibility) 核实布局盒与 CSS 可见性，另查 hidden、inert、aria-hidden。避免只为判断可见性创建矩形集合。它无法证明元素未被任意其他图层遮挡 |
| [扩展工作进程生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)允许约 30 秒空闲后回收。自 Chrome 120，周期闹钟的最短间隔为 30 秒。[闹钟](https://developer.chrome.com/docs/extensions/reference/api/alarms)可能延迟。[本地存储与会话存储](https://developer.chrome.com/docs/extensions/reference/api/storage)寿命不同 | 页面单次计时与后台短计时按同一截止时间工作，闹钟只兜底。恢复用持久任务和会话标记判断。提交前必须写入并读回，不能从内存恢复执行权 |
| [链式计时器节流](https://developer.chrome.com/blog/timer-throttling-in-chrome-88)会影响隐藏页。[冻结](https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab)会暂停可冻结任务，[卸载](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)会回收页面。[Edge 休眠策略](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/sleepingtabsenabled)还受内存压力影响 | 不承诺后台准点到达。完整后台列表缺货时允许休眠，命中时唤醒并复核。受控选机标签被替换则暂停。没有常驻音频保活、后台轮询接口或反节流设置 |
| [Playwright 的可操作性检查](https://playwright.dev/docs/actionability)以目标状态决定等待结束。[React 的稳定列表键](https://react.dev/learn/rendering-lists#keeping-list-items-in-order-with-key)区分项目身份。[Chrome 的渲染建议](https://developer.chrome.com/docs/modern-web-guidance/guides/performance/defer-rendering-heavy-content)讨论了跳过屏幕外内容的布局 | 借用判断方法，不引入框架。新报价到达时立即核实，未证明报价更新时保留稳定期。主机编号对应卡片，内容未变时保留节点，屏幕外卡片由浏览器自行选择何时布局 |

## 验证边界

- 本地夹具能验证控制顺序、DOM 识别和防重复逻辑。页面结构已改变、未登录、触发验证或出现未知费用时，需要本人介入。报价区域只接受当前已知两项的可见内容，新增说明也可能使任务安全暂停。
- 未实测账号身份的全局唯一性、真实收费弹窗、付费源盘、平台受理时间、迁移成功率、库存服务端推送机制及授权限频。扩展只知道浏览器何时观测到了网页变化。
- 浏览器版本、站点样式和系统负载均会影响结果。[测量方法与原始数据](test-report.md)列出范围。

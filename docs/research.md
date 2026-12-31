# AutoDL Watch 1.9.1 网页适配

扩展仅操作 `https://www.autodl.com` 上的可见网页。定位依据是页面路径、控件关系、列名、选中状态和可见文本。表头、身份或费用无法唯一核实时，停止相关操作。

## 适用范围

- **同地区克隆**。根据[同地区迁移说明](https://autodl.com/docs/migrate_instance_2/)，来源须先关机。系统盘作为新实例模板。若勾选数据盘，平台在系统盘克隆完成后开始复制数据盘。
- **普通容器，按量计费**。扩展不转换计费方式、不转移包时订单、不扩容。实例运行费和付费磁盘的计费规则见[平台计费说明](https://autodl.com/docs/price/)。
- **监测许可**。[服务协议第 4.3.3、4.3.5 条](https://www.autodl.com/docs/agreements/)涉及未授权监测、干扰正常运行及相关工具的制发。使用持续监控或自动下单前，请向平台确认操作权限及频率。扩展可设置的间隔不代表平台许可。

## 证据来源与限制

2026 年 12 月 31 日复核了平台的[同地区迁移说明](https://autodl.com/docs/migrate_instance_2/)、[充值与计费说明](https://autodl.com/docs/price/)与[服务协议](https://www.autodl.com/docs/agreements/)。公开说明支持先关闭来源、以系统盘为模板、可选复制数据盘的流程。未找到统一适用于所有用户的自动刷新频率或自动下单许可。

在已登录的 Edge 中验证了实例列表和临时克隆表单。本人确认许可后，以每轮读完等待 1 秒的设置做短时监控。只操作网页可见控件，未点击创建，未修改源实例。本轮不单独测试邮箱投递，监控以短时缺货场景为主。没有将账号、页面原文、访问参数或邮件配置收录到测试样本。

- 「查看详情」通过 `ariadescribedby` 指向详情浮层。实机中，同一编号还出现在普通提示上。仅在 `.el-popover[role=tooltip]` 中要求唯一，保留同类隐藏副本与多个按钮引用的冲突检查。悬停已关机实例后可见免费、付费容量以及 SSD 标记。若多个按钮共用同一标识无法归属，停止读取。双零仅视为可能的加载占位。
- 表单初次显示时系统盘选中且不可取消，数据盘未勾选，稀疏优化关闭。扩展默认双盘是产品选择，进入已有克隆页时以官网选项为准。
- 实测计费方式有原生单选框，选中状态与标签 ARIA 一致。地区和卡数同样提供状态，型号通过复选框显示。按量报价仍以开机时为准。
- 主机表先出现表头并异步加载。在独立标签页增加一种型号再切为单型号后，型号汇总提示有卡，当前加载的 10 行均不可选，创建按钮禁用。这只能说明型号汇总不能当作具体主机证据。没有在真实页面制造库存、测试扣费或触发确认。
- 此前官网可选行实测优惠单价 9.88 元/时、划线价 10.40 元/时，选择两卡时配置费为 19.76 元/时，日费为零。小时费单位后可出现纯文本「费用明细」入口。延迟日费、点击后的报错、确认和订单结果只在隔离环境验证。页面样本不代表平台对结构或时延的承诺。

## 实例列表

路径为 `/console/instance/list`。以完整实例 ID 定位，名称和主机编号仅用于展示和复核。

| 目标 | 网页依据 | 判断规则 |
| --- | --- | --- |
| 账号 | `.navigator .user-info > div > span` | 对可见昵称取摘要，检测账号显示变化。昵称不能独立证明账号身份 |
| 实例表 | `.el-table.instance-table` 内的 `table.el-table__header` 和 `table.el-table__body` | 按「实例ID /名称」「状态」「规格详情」「操作」映射列，忽略 SSH 登录列 |
| 来源 | 首列的 `.region` 和下一条非空文本 | 地区与主机号分开读取。ID 为 10 位小写字母或数字、短横线、8 位小写字母或数字，必须唯一 |
| 完整性 | `.el-pagination__total` 及搜索、筛选输入框 | 总数与行数一致，搜索及筛选框可用且为空，没有可见的已选标签或激活筛选标记，才作为完整清单。零行需要网页明确显示总数为零 |
| 关机状态 | 状态单元格与同一行操作列 | 普通「已关机」可直接识别。含「GPU充足」时，要求唯一可见的 `.cell > div > div.status` 内容为「已关机」，紧跟独立可见 `div.gpuTips`，只有「开机」电源按钮且类型为 button。混入其他状态、重复或关系不符均不作为关机证据 |
| 源数据盘容量 | 来源行「规格详情」中「查看详情」的 `ariadescribedby` 关联 `.el-popover[role=tooltip]` | 仅解析对应浮层 `.config .harDisk` 的数据盘免费容量与付费容量。官网此处属性名实际不含连字符。列表百分比不能用来推算容量 |
| 克隆入口 | 目标行「更多」的 `aria-controls` 指向 `ul.el-dropdown-menu` | 只在目标行状态为「已关机」时展开对应菜单，核对「克隆实例」及其可用状态 |
| 磁盘 | `[role=dialog].copy-dialog` | 核对标题、系统盘勾选且锁定、数据盘选项与剩余次数。「优化稀疏文件拷贝」为独立的 `.el-switch[role=switch]`，要求 `aria-checked=false` 且原生复选框未选中，不操作此开关 |

## 克隆选机页

路径为 `/cloneInstance`。由官网导航进入，扩展不拼接克隆地址。页面源 ID、地址中的 `id` 和「镜像」卡片里的系统盘来源必须一致。`copy_data_disk` 为 `1` 表示复制数据盘，空值表示仅复制系统盘。两种路径中 `expand_size` 均为 `0`，`ft_sparse` 均为空。各字段必须唯一，不接受缺失、重复或未验证的值。样本中没有独立的复制状态文字。接管时必须重新读取网页地址、可见源 ID、系统盘模板和表单，与任务逐项核对。

| 目标 | 网页依据 | 判断规则 |
| --- | --- | --- |
| 地区、卡数、型号 | `.create-wrap .select-server` 中的 `.filter-item` 与 `.filter-label` | 读取选中的地区与卡数。去除型号后的库存数字后，标签文本须与复选框值一致，排除「全部」 |
| 主机 | `.machine-table` 中的 `.machineId`、单选框和「空闲GPU」列 | 仅检查当前已加载的行。同机空闲卡数、控件和方案满足时，监控直接提醒。模拟与抢卡按网页顺序优先首台已报价候选，没有时试选首台待报价候选 |
| 配置 | 算力型号、显存、每 GPU 分配、CPU 型号、硬盘、驱动与 CUDA 列 | 核实整机账单需要的每卡 CPU、内存与免费容量。可扩容余量、驱动和 CUDA 下限只按填写内容判断，CUDA 99 不能证明达到指定门槛。显存与版本仍用于核实已知的兼容提示 |
| 价格 | `.price-slot .price`、`.desc-right .item`、`.pay-wrap .sum` | 划线价不能用作成交单价。按分核对单卡报价、整机小时费、零日费和免费盘。仅在核实多卡会员折扣时读取划线原价。只在首次点击前允许正常变价后重新核实 |

小时费单位之后，只接受相邻的末尾 `span.price-tooltip`，可见纯文本须恰为「费用明细」，无子元素。货币、单价、数量、时间单位、日费和计费摘要照常逐项核对。其他费用文字、错位入口、复合链接或附加金额不通过。

仓库的历史页面记录显示，一台 96 GB 主机的空闲数从 1/9 变为 0/9。网页仍保留选中状态、整机报价和可用的创建按钮，但对应单选框已禁用。按行检查可用性和剩余卡数必须同时通过，不能依赖地区汇总、历史选择或创建按钮。优惠单价与划线原价分开显示。实际费率与库存每次以官网为准。

零扩容的样本组合为 `.data-disk` 中「需要扩容」已选、`.disk-size input[role=spinbutton]` 为空，最小值 0，`aria-valuenow` 显示 `undefined`。此时免费容量、规格摘要、地址及日费还要一致。扩容输入非零、额外收费或容量不符均停止操作。未实测付费扩容。

复制时要求目标免费盘至少与源盘已配置容量一样大。页面样本中配置为免费 50 GB、付费 0 GB，主机可扩容余量不计入免费容量。这是扩展的保守选择，无法由已有样本推断平台精确的容量准入算法、稀疏文件占用量或复制成功率。

按样本，表格可滚动加载。切换型号时先勾选目标，再取消多余选项。表头、型号和数据行可以分批出现。页面刷新后重新读取实际选项，不能沿用上次选中项或用地区汇总推算主机库存。

读取时间表示扩展实际读表的时刻。文档时间采用页面导航起点或已核实的原地刷新发起时刻，表示本地可核实的保守时限。网页没有向扩展证明平台库存的采集时刻。刷新后的新文档也可能展示缓存内容，不能据此承诺有卡。

### 官网预选与扩展点选

在登录后的个人 Edge 中，当前表仅含无货型号时，官网没有显示整机报价。此前开启只报库存的提醒并加入有货型号后，第一行出现选中标记及报价。结束任务，在同一张临时克隆页只取消再恢复该型号，不触碰主机单选框，官网同样从无配置费变为 19.76 元/时、零日费。官网自行预选能解释这个现象。扩展只报告自己没有点选，不推断网页未选中。隔离测试另用 DOM 点击事件、命令类型和金额读取次数区分两者。

实机表格中出现过驱动显示短横线的行。未填写驱动下限时不用这个占位阻止点选。指定下限或需要自动处理 GPU 兼容提示时，仍要求能核实相应版本。

### 哪些等待可以结束

| 情况 | 当前做法 | 原因 |
| --- | --- | --- |
| 已经符合型号和卡数 | 直接读表 | 没有发起新的筛选，跳过切换等待 |
| 切换后本表加载开始、结束，表格就绪 | 收到完成变化后继续 | 回环测试覆盖新旧表编号相同，换批不用再额外等静默窗口 |
| 未观察到完整加载 | 卡数切换按 650 毫秒静默，切型号按 950 毫秒。原表非空、新编号有效且行数恢复并出现新编号时，型号切换缩至 100 毫秒。用户开启的额外一批滚动使用 1100 毫秒兜底 | 只看到选项勾选并不能证明表格已切换。平台还可能追加行。数值是本地等待策略，没有证据表明这些数值是全局最优 |
| 官网按钮冷却 | 优先处理当前表的控件和库存变化，没有新候选时才等按钮恢复。9 秒仍不可用则按加载异常处理 | 按钮仍禁用时不能再次刷新。已完成的表可能在按钮之前就绪 |
| 点选后费用异步变化 | 只关注当前行、账单和表结构，稳定 120 毫秒后核对 | 日费与小时费可能分批渲染，网页没有提供报价完成的可验证标识 |

这些条件属于不同步骤，不会在每次命中时依次执行。浏览器调度可以使实际等待更长。

### 刷新库存

在此前独立克隆表单的三次手动采样中，只点击「刷新库存」，没有选机或创建。按钮位于 GPU 数量所在的 `.filter-item` 下，是 `button.refresh-inventory[type=button]`。表格加载遮罩在 `.machine-table .loading-box` 内。按钮可能在表格已完成后继续显示忙碌，不能用它决定何时允许点选。

| 观察 | 表格遮罩消失 | 按钮恢复 |
| --- | ---: | ---: |
| 第一次，短观察 | 至 409 ms 仍有遮罩 | 观察结束时仍禁用 |
| 第二次 | 579–593 ms | 941–955 ms |
| 第三次 | 377–396 ms | 745–766 ms |

时间从浏览器点击调用返回后起算，区间为相邻两次界面采样。三次点击调用本身分别用时 266、1,083、274 ms，包含工具调度。只支持比较同次操作内的先后顺序，没有测服务端采集周期、请求数或缓存时间。后两次按钮分别晚约 0.36 秒恢复，不能据此推断固定冷却时间或建议统一刷新频率。

观察器通过 [attributeFilter](https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver/observe) 覆盖 class、style、disabled、aria-disabled 等属性。按钮仍忙时表内控件解禁即可重新匹配。用户手动继续已经到期的持续等待时，优先刷新本页库存。持续任务遵循用户许可和配置的间隔。到期已有候选时不覆盖它。原地刷新只点一次，未见完整加载过程时不提高旧库存的时效。收到新表后立即匹配，下一轮仍须等按钮恢复。整页缺少该控件时使用正常导航，不能用重载规避禁用或限流。

## 创建确认与结果

抢卡会优先点选已显示有效单价的合规候选。若表中仅有待报价的候选，可以先点选。是否有卡与是否允许支付分开判断。创建前仍须能核对实际费用和零扩容。

「创建并开机」属于可能计费的操作。扩展要求原按钮处于加载和禁用状态，确认框为本次点击后新出现的首个 `.el-overlay.is-message-box > .el-message-box`。分别核对 `.el-message-box__message` 正文和 `.el-message-box__btns` 操作区，最多自动点击一次「继续」。

自动继续的范围仅限下表。型号按网页原文精确匹配，显存、驱动、CUDA、完整文案、按钮和创建上下文均须相符。镜像自身的兼容性由使用者确认。

| 页面型号 | 显存 | 提示内容 | 网页最低 CUDA |
| --- | --- | --- | --- |
| RTX 4090 | 24 GB | Ada 兼容说明 | 11.3 |
| vGPU-32GB | 32 GB | Ada 兼容说明 | 11.3 |
| RTX 5090 | 32 GB | Blackwell 兼容说明 | 12.8 |

- **费用提示**和表外型号的提示一律人工核对。仅凭「继续」按钮、相似的正文或报价数字不能授权第二次点击。
- **竞争失败**。官网可能在用户操作期间失去空闲 GPU。扩展识别限定的完整库存短句。没有此次真实错误原文，无法将泛化提示断定为抢占。确定没点创建且已经缺货，按原间隔继续等卡。可能点过创建时任何报错都只能辅助人工核对。
- **结果核对**依据同账号完整清单、启动时的 ID 集合和目标规格。仅凭点击、出现新 ID 或显示运行中，不能确认订单归属或磁盘复制完成。详见[核对结果](user-guide.md#核对结果)。

## 浏览器机制与取舍

| 可查事实 | 对本项目的影响 |
| --- | --- |
| [Chromium 的多进程架构](https://www.chromium.org/developers/design-documents/multi-process-architecture/)通过浏览器与渲染进程通信。扩展[一次性消息](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)默认用 JSON。Chrome 148 起可[显式选择结构化克隆](https://developer.chrome.com/blog/structured-clone-messaging) | 任务只需基本类型。批量传输改用定序数组，保留每行时间，原样验证。没有为复杂类型提高版本门槛。报告中的字节是 UTF-8 JSON 大小，不含浏览器内部封装 |
| [DOM 标准](https://dom.spec.whatwg.org/#mutation-observers)使用微任务投递变更记录。[事件循环](https://html.spec.whatwg.org/multipage/webappapis.html#event-loops)会在任务和渲染之间执行微任务检查点 | 不能从看到单选框勾选推出费用已更新。直接余量变动先做数字判断，相关结构变化再查候选。监听安装时重新检查，以弥合存储和回信期间的空隙 |
| [innerText 与 textContent](https://developer.mozilla.org/en-US/docs/Web/API/Node/textContent#differences_from_innertext)对隐藏文字、样式和换行的处理不同。[布局与重排](https://web.dev/articles/avoid-large-complex-layouts-and-layout-thrashing)受 DOM 规模及读写顺序影响 | 保留可见文字和单位。用 [checkVisibility](https://developer.mozilla.org/en-US/docs/Web/API/Element/checkVisibility) 核实布局盒与 CSS 可见性，另查 hidden、inert、aria-hidden。避免只为判断可见性创建矩形集合。它无法证明元素未被任意其他图层遮挡 |
| [扩展工作进程生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)允许约 30 秒空闲后回收。生命周期文档记录了 Chrome 120 的 30 秒最小周期，当前[闹钟文档](https://developer.chrome.com/docs/extensions/reference/api/alarms#method-create)对调用频率的说明已变化，仍允许任意延迟。这里自己给兜底闹钟留出至少 30 秒，不把某个版本的最短周期当成准点保证。[本地存储与会话存储](https://developer.chrome.com/docs/extensions/reference/api/storage)寿命不同 | 页面单次计时与后台短计时按同一截止时间工作，闹钟只兜底。恢复用持久任务和会话标记判断。提交前必须写入并读回，不能从内存恢复执行权 |
| [链式计时器节流](https://developer.chrome.com/blog/timer-throttling-in-chrome-88)会影响隐藏页。[冻结](https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab)会暂停可冻结任务，[卸载](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)会回收页面。[Edge 休眠策略](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/sleepingtabsenabled)还受内存压力影响 | 不承诺后台准点到达。任务启动后原实例列表可以休眠。库存命中不唤醒或重读它。受控选机标签被替换则暂停。没有常驻音频保活、后台轮询接口或反节流设置 |
| [Playwright 的可操作性检查](https://playwright.dev/docs/actionability)以目标状态决定等待结束。[React 的稳定列表键](https://react.dev/learn/rendering-lists#keeping-list-items-in-order-with-key)区分项目身份。[Chrome 的渲染建议](https://developer.chrome.com/docs/modern-web-guidance/guides/performance/defer-rendering-heavy-content)讨论了跳过屏幕外内容的布局 | 借用判断方法，不引入框架。新报价到达时立即核实，未证明报价更新时保留稳定期。主机编号对应卡片，内容未变时保留节点，屏幕外卡片由浏览器自行选择何时布局 |

### 悬浮方式

[Edge 侧栏](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/sidebar)可容纳整份配置，但会压缩官网可用宽度。[工具栏弹窗](https://developer.chrome.com/docs/extensions/develop/ui/add-popup)在点击其他区域后关闭，不能持续显示进度。[独立浏览器窗口](https://developer.chrome.com/docs/extensions/reference/api/windows)可能切换焦点。[文档画中画](https://developer.chrome.com/docs/web-platform/document-picture-in-picture)依赖打开它的页面，不能保证关闭侧栏后仍存在。

因此只将等卡进度放在任务所属网页。关闭侧栏后，原指针位置可能触发官网账号菜单。实机确认小窗默认靠右偏下可让暂停按钮避开这块区域。使用 [currententrychange](https://developer.mozilla.org/en-US/docs/Web/API/Navigation/currententrychange_event) 监听单页应用在同一文档内改变地址，只在小窗存在时监听。离开原地址撤下视图。使用[隔离内容脚本](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts#work_in_isolated_worlds)创建轻量控件，不暴露可供网页加载的扩展资源。浏览器支持时通过 [sidePanel.close](https://developer.chrome.com/docs/extensions/reference/api/sidePanel#method-close) 按窗口收起全局侧栏，返回入口由用户点击触发。

### 同文档切页后的消息

在隔离 Edge 复现列表进入克隆页的单页导航。内容脚本发出真实的小窗按钮消息时，浏览器同时报告了初始列表地址和当前克隆地址。[消息来源字段](https://developer.chrome.com/docs/extensions/reference/api/runtime#type-MessageSender)用来核实扩展及官网来源。当前路径以浏览器提供的顶层标签地址为准，结合 [tabs.Tab](https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab) 的待导航状态核实。不能采信消息正文传入的网址。未接受其他扩展、子框架、失效页面或无关任务的控制命令。原地切页和换文档两套操作均在浏览器中复核。

### 活动标签与导航

[Chromium 标签 API](https://developer.chrome.com/docs/extensions/reference/api/tabs)中的 `url` 表示最后提交的顶层地址。导航尚未提交时，在拥有相应站点权限的范围内可以同时得到 `pendingUrl`。两者可能相同。不能用地址相同或旧表仍可见来证明刷新已经完成。通过 [onUpdated](https://developer.chrome.com/docs/extensions/reference/api/tabs#event-onUpdated) 接续，并在读页前后核实实际状态。[PerformanceNavigationTiming](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceNavigationTiming) 可区分响应结束、旧文档卸载、文档可交互和加载结束。

本机在一个附有浏览器调试连接的标签上观察到两次长导航。主文档响应均在 100 毫秒内结束，旧文档卸载分别约在 246 秒和 88 秒后才开始。另一次普通刷新在约 1.5 秒内完成。没有证据把长等待全部归于网络、站点或某个扩展。新开的普通标签能自动读取，单次刷新后也可正常使用。原标签恢复与重新连接调试工具的时间接近，这是一条待核实的线索。此处是实机历史观察。本版的慢导航回环验收见[回归与故障注入](test-report.md#回归与故障注入)。

内容脚本在 [document_end](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts#run_time) 注入。安装更新不会补发已经完成的加载事件。更新前打开且没有新内容脚本的页面需要刷新一次。使用现有站点权限和侧栏按钮完成，不向任意页面动态注入脚本。

### 冻结与卸载

[Microsoft 的性能说明](https://support.microsoft.com/en-us/edge/learn-about-performance-features-in-microsoft-edge?form=MO12J9)指出，内存压力会促使 Edge 让后台页休眠，重新选择该标签可恢复。[标签 API](https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab)将仍在内存但无法执行任务的冻结页，与已卸载内容的标签区分开。标签号替换、文档加载完成和脚本可以运行也要分别判断。参照 Chromium 主干的[标签状态导出](https://github.com/chromium/chromium/blob/main/chrome/browser/extensions/extension_tab_util.cc)和[重载时的状态重算](https://github.com/chromium/chromium/blob/main/chrome/browser/resource_coordinator/tab_lifecycle_unit.cc)，开始后台重载可以清除卸载标记，冻结另行判断。上游代码可解释这些状态的区别，无法证明某版 Edge 的实际调度过程。

[标签状态](https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab)只说明浏览器目前是否保有文档，不能证明下一条脚本消息能立即得到回应。选机页被替换时暂停。启动完成后，原实例列表的冻结、关闭、重新加载及换号不再引发任务操作。

### 来源与选机的时间边界

模拟和抢卡在启动时核对来源及复制容量。只有付费授权另需完整清单。命中后只操作当前选机页。额外读取后台列表会把导航、页面异步加载和详情浮层渲染时间都带进抢卡过程。回环实验使原列表的文档年龄多出 30 秒，并分别记录加载次数和点选到结果的时间，详见[隔离对照](test-report.md#隔离验证)。

用户负责在任务期间保持来源关机、磁盘不变，不在别处重复购买。模拟或抢卡期间的账户切换、目标页源 ID 变化、无效库存及费用变化仍按当前页面证据核对。实例列表中发生而未显示在选机页的变化无法被发现。

### 会员折扣与整机取整

本次个人 Edge 复核发现，官网单卡现价 2.98 元/时，原价 3.14 元/时。同页展示的两卡配置费用为 5.97 元/时，日费为 0。悬停「费用明细」能看到整机原价 6.28 元、9.5 折、优惠券抵扣 0 元和最终价 5.97 元。四卡页面也观察到 11.93 元/时。这说明逐卡先舍入再相乘会误判。此结论只适用于已看到且能核实的表单。

- 单卡或单价乘卡数已等于账单时，直接使用整机实价，不触发额外悬停。
- 差异可能来自取整时，先查本行唯一划线原价，再读取当前 `span.price-tooltip` 经 `aria-describedby` 指向的唯一可见明细。逐项核对计费公式、原价合计、优惠额、最终价和磁盘费用。没有证据时即使只差一分也不放行。不能识别的优惠券、额外明细和缺失单位均不采用。
- 用整数分乘折扣百分比，分别计算单卡和整机四舍五入后的分值，要求两个显示金额都恰好相等。3.14 × 2 × 95% 得到 5.966，显示为 5.97。3.14 × 4 × 95% 得到 11.932，显示为 11.93。只给这次已选行附带原价和百分比，不保存折扣档案，不将其作为后续任务的输入。
- 点击前同一份选机凭据要重新核对主机、划线原价、现价、整机实价和日费。创建后如报价或其他凭据变动，不再自动确认。网页变价能力和平台实际扣费仍由平台决定。[AutoDL 计费说明](https://www.autodl.com/docs/price/)

### 如何判断报价更新

页面没有向扩展提供可验证的报价版本。原生单选框和 ARIA 一致只能证明网页选中了谁。金额相同、改写格式、重排标签，甚至小时费数值发生变化，都不能单独证明日费已同步。隔离 Edge 重放了三种分批渲染。网页预先勾选目标、点选时只改小时费、点选时同步替换整份账单。这三种情况下都可以先显示正确小时费和零日费，稍后才将日费改为非零。

即使在点击返回前同时换掉小时费和日费节点，新节点也可能复制旧日费。隔离测试在 80 毫秒后才写入日费，因此不把整份账单重绘当作同步完成。点击和创建前仍需核对目标的原生勾选和 ARIA、加载状态、完整型号与规格、免费盘、货币单位、单卡与整机对应关系、日费、零扩容、按钮状态和其他可见收费说明。

选机后，报价相关区域必须连续 **120 毫秒**没有观察到相关变动。网页预先选中时不重复点击。只有其他主机行在变化时不重新计时，换表、当前行或费用区变化则重新评估。点选后单价、账单或日费尚未就绪，或提交前发生变价时，在额外 1.6 秒上限内等待相关 DOM 变化并复读同一主机。若整份账单还没挂载就等挂载。检测到非零日费时立即中止。已完成稳定核对且仅有选机区域外的费用浮层出现时，可立即读取明细。区域内发生变化要重计稳定时间。这个时长是保守的本地防护，未查到平台承诺的最迟渲染时间。整份账单重绘也不能排除其后另一次更新，任何客户端都不能由这些信息推导服务端已锁价。

### 数据盘何时可以读取

悬停时详情可能先出现双零，再出现一个完整的正数。回环反例中，网页接着又补上了付费容量。仅在观察器回调中取第一个正数会错误通过。保留变更后复读、重新确认按钮归属和容量一致性的步骤。浏览器对后台页的[计时器节流](https://developer.chrome.com/blog/timer-throttling-in-chrome-88)可能延迟回调，[`scheduler.postTask`](https://developer.mozilla.org/en-US/docs/Web/API/Scheduler/postTask) 的 delay 也是最短等待值。在这组 Edge 试验中，两种安排均出现约一秒的延后。没有通过关闭节流、常驻保活或更高频请求来缩短等待。也不能由这组样本推断网站实际的数据更新时限。

### 跟踪如何解释

对照 [DevTools 性能面板](https://developer.chrome.com/docs/devtools/performance/reference)、[Edge 调试协议](https://learn.microsoft.com/en-us/microsoft-edge/devtools/protocol/)和 [Chromium 多进程模型](https://www.chromium.org/developers/design-documents/multi-process-architecture/)，可以另开一次跟踪，定位页面布局、绘制、V8 调用与 GC。正式对照只使用分段埋点和进程组采样，不混入开着 DevTools 的计时。时间轴包含嵌套事件，不能把 JavaScript、布局、计时器与进程 CPU 直接相加。进程 CPU 计入浏览器、网页和驱动测试的开销，GPU 进程 CPU 也不能解释为显卡利用率。

连续运行按浏览器、渲染、GPU 和其他进程统计。历史诊断中观察到的 `on_device_model.mojom.OnDeviceModelService` 名称对应 [Chromium 本机模型服务接口](https://github.com/chromium/chromium/blob/main/services/on_device_model/public/mojom/on_device_model_service.mojom)。此处只确认进程种类与资源数值，无法由此得知 Edge 具体使用的模型、启动原因或某次历史峰值的归属。正式扩展没有进程采样能力，也不启动模型服务。

## 验证边界

- 本地夹具能验证控制顺序、DOM 识别和防重复逻辑。页面结构已改变、未登录、触发验证或出现未知费用时，需要本人介入。报价区域只接受当前已知两项的可见内容，新增说明也可能使任务安全暂停。
- 未实测账号身份的全局唯一性、真实收费弹窗、付费源盘、平台受理时间、迁移成功率、库存服务端推送机制及授权限频。扩展只知道浏览器何时观测到了网页变化。
- 浏览器版本、站点样式和系统负载均会影响结果。[测量方法与原始数据](test-report.md)列出范围。

## EmailJS 依据与边界

2026 年 12 月 31 日核对官方说明。扩展链接到服务、模板和 Account → General 的 Public Key。自动化测试只向本机回环服务发信。此前已在个人安装中对照两次库存命中的事件时间和收件箱摘要。本轮只查启用状态，投递测试走回环。接口受理和真实到达分别核实，不能保证将来送达。

- [免费计划](https://www.emailjs.com/pricing/)当前包含每月 200 次请求和 2 个模板，注册无需信用卡，用完不自动收取超额费用。用户使用自己的账号和额度。发件邮箱有独立限制，选用收费服务时需自行核对成本。没有承诺第三方的价格永不改变。
- [发件服务](https://www.emailjs.com/docs/user-guide/connecting-email-services/)由用户自行连接，低频个人提醒可以使用已有邮箱。扩展不部署后端、SMTP 或中转。官方控制台可以设置通用 SMTP，也可以选择支持的个人邮箱服务。
- [模板字段](https://www.emailjs.com/docs/tutorial/creating-email-template/)控制收件人。使用固定 To Email，并在正文里使用默认转义的[双花括号变量](https://www.emailjs.com/docs/user-guide/dynamic-variables-templates/)。扩展只提供文本值，最终排版由用户模板决定。
- [发送接口](https://www.emailjs.com/docs/rest-api/send/)使用 HTTPS POST 和 JSON，文档标示每秒 1 次请求，成功示例为 200 和 OK。显式指定服务和模板可以避免用户切换默认发件服务后影响本配置。扩展不使用私钥，不查询云端历史。收到其他结果时采取保守处理，不能从单个 HTTP 码准确判断每一种账号问题。
- [公开标识的用途](https://www.emailjs.com/docs/faq/is-it-okay-to-expose-my-public-key/)是触发预定义模板。知道调用参数的人可能借用该模板，应固定收件人、避免开放动态抄送与自动回复。按[隐私说明](https://www.emailjs.com/legal/privacy-policy/)可能保存请求及元数据，免费计划价格表列出的邮件历史为 7 天。可在模板设置中检查历史记录策略。
- [可选权限](https://developer.chrome.com/docs/extensions/reference/api/permissions)在用户手势中申请，支持撤销事件。[本地存储](https://developer.chrome.com/docs/extensions/reference/api/storage)限制为受信任环境。[扩展网络请求](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests)由后台发出，[内容安全策略](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy)进一步限制[匹配路径](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy)。依据[后台生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)，不能依赖内存常驻，也不对送达作保证。

### 计时与回执

[单调时间](https://developer.mozilla.org/en-US/docs/Web/API/Performance/now)用于当前进程的派发间隔。用 [timeOrigin](https://developer.mozilla.org/en-US/docs/Web/API/Performance/timeOrigin) 加上相对时间可以跨工作进程表达截止时间。不同系统睡眠计时和进程更换可能产生偏差。占位记录只说明发起过尝试，不证明请求离开浏览器。HTTP [Retry-After](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Retry-After) 可用相对秒或 HTTP 日期。日期解析用本机挂钟换算一次，再按单调时间等待。服务接收时刻仍可能因网络传输不同而变化。

官方示例仅说明部分结果。错误信息是本地归类。400、404、422 提示核查配置或收件设置，401、403、412 检查权限及发件服务，402 核查套餐，429 按限流处理。均不推断某一项凭据一定出错。第三方错误正文不写入日志或 UI。

### 首次设置

[添加发件服务](https://www.emailjs.com/docs/tutorial/adding-email-service/)、[设置模板](https://www.emailjs.com/docs/tutorial/creating-email-template/)与[账户公钥](https://www.emailjs.com/docs/sdk/options/)分别对应卡片里的三步。每个入口使用固定地址。配置卡片不读取控制台内容。「复制」按钮只调用 [writeText](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard/writeText) 写入可见的模板示例。权限受限时选中文案，便于手动复制。

### 侧栏交互

参考 [WAI-ARIA 模态对话框模式](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) 和 [原生 dialog](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog)。设置卡片使用同一个顶层原生模态机制。打开时焦点进入弹窗，Tab 留在弹窗内，Esc 关闭。设置入口按钮和标题提供可访问名称。付费授权在任务视图显式勾选，关闭配置卡片、点击遮罩或界面切换均不会代替授权。

### 字体与页面缩放

在本机的隔离 Edge 中，用 [DevTools 字体与样式信息](https://chromedevtools.github.io/devtools-protocol/tot/CSS/) 检查真实扩展页面。收到字体不清晰的反馈后，在相同浏览器、同一合成清单、372 × 765 视口和 1.25 设备比例下对比了字体设置。匹配规则显示浏览器向 body 注入 `font-size:75%` 及独立字体栈。单独调整根字号并不能消除额外的 0.75 倍缩小。

正文显式继承后，导航和开关按 14 CSS 像素绘制，英文与中文分别使用本地字体。字体系列和[字重匹配](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/font-weight)取决于系统可用字体。[微软雅黑系列](https://learn.microsoft.com/en-us/typography/font-list/microsoft-yahei)可用于没有 Noto Sans SC 的 Windows 设备。没有联网字体请求，也无需用户调整系统字体渲染。缩放、屏幕像素密度和截图二次缩放仍会影响观感。

### 更新解压版

[Edge 本地安装和重载](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading#locally-updating-an-extension-reload)要求先更新本地目录，再重新加载。[Edge 自动更新机制](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/auto-update)针对商店或受支持的已打包分发。本项目提供普通解压版 ZIP，浏览器不会将 GitHub 附件当作已签名的自动更新包。侧栏调用 [runtime.reload](https://developer.chrome.com/docs/extensions/reference/api/runtime#method-reload) 只重载扩展，不能写入用户的安装目录。内容脚本需要在新网页文档中载入，参见[扩展重载说明](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#reload)。

[GitHub 最新正式版接口](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)读取公开仓库不需要令牌。它与主分支文件和最近一次代码提交没有必然对应关系。只看本项目 Latest，不遍历历史版本。发布者应把新版本设为正式版并附上名称正确的安装包。按 [Chromium 版本规则](https://developer.chrome.com/docs/extensions/reference/manifest/version)逐段比较，不按字符串比较。项目仅处理三或四段数字标签，例如 `v1.9.1`。预发布、草稿和不合规则的标签不会提供下载。

GitHub REST API 的 [CORS 策略](https://docs.github.com/en/rest/using-the-rest-api/using-cors-and-jsonp-to-make-cross-origin-requests)允许普通跨源读取。实测无 GitHub 主机权限时，原连接策略阻止访问，精确允许版本路径后请求成功。查询只使用固定的 HTTPS 地址，省略凭据和引荐信息，不跟随重定向。CORS 或站点策略发生变化时，检查可能失败，不会退回抓取其他网页。[匿名请求有共享额度](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)，自动检查取本机时钟，每 24 小时至多一次。网络或限流异常不重试，接口拒绝或限流时至少等待一分钟，并参考服务端可读取的限流时间。

打开发布页和下载是显式的浏览器导航。GitHub 可将附件请求重定向到其文件服务。运行时核对发布元数据与标准安装包地址，无法替用户验证磁盘上的 ZIP。隔离测试另行核对文件摘要，过程见[版本更新验收](test-report.md#版本更新验收)。

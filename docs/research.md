# AutoDL Watch 1.10.0 β2 网页适配

扩展只操作本人已登录的 AutoDL 顶层网页。表头、按钮、文字和 URL 来自可见界面。页面可以变化，接口契约不能从单次观察推导。

## 适用范围

- **同地区克隆**。根据[同地区迁移说明](https://autodl.com/docs/migrate_instance_2/)，来源须先关机。系统盘作为新实例模板。若勾选数据盘，平台在系统盘克隆完成后开始复制数据盘。
- **普通容器，按量计费**。扩展不转换计费方式、不转移包时订单、不扩容。实例运行费和付费磁盘的计费规则见[平台计费说明](https://autodl.com/docs/price/)。
- **监测许可**。[服务协议第 4.3.3、4.3.5 条](https://www.autodl.com/docs/agreements/)涉及未授权监测、干扰正常运行及相关工具的制发。使用持续监控或自动下单前，请向平台确认操作权限及频率。扩展可设置的间隔不代表平台许可。

## 证据来源与限制

2026 年 12 月 31 日用同一台电脑、同一解压目录的实际扩展检查实例列表和克隆页。记录仅保留可公开的结构与非付费结果，未点击创建、确认或扩容，未修改官网数据。详见[测试报告](test-report.md)。已登录网页提供的信号用于验证当前选择，无法据此保证服务器库存、最终收费或镜像可用性。没有得到覆盖全部用户和账号的自动操作许可。

## 实例列表

路径为 `/console/instance/list`。以完整实例 ID 定位，名称和主机编号仅用于展示和复核。

| 目标 | 网页依据 | 判断规则 |
| --- | --- | --- |
| 账号 | `.navigator .user-info > div > span` | 对可见昵称取摘要，检测账号显示变化。昵称不能独立证明账号身份 |
| 实例表 | `.el-table.instance-table` 内的 `table.el-table__header` 和 `table.el-table__body` | 按「实例ID /名称」「状态」「规格详情」「操作」映射列，忽略 SSH 登录列 |
| 来源 | 首列的 `.region` 和下一条非空文本 | 地区与主机号分开读取。ID 为 10 位小写字母或数字、短横线、8 位小写字母或数字，必须唯一 |
| 完整性 | `.el-pagination__total` 及搜索、筛选输入框 | 总数与行数一致，搜索及筛选框可用且为空，没有可见的已选标签或激活筛选标记，才作为完整清单。零行需要网页明确显示总数为零 |
| 关机状态 | 状态单元格与同一行操作列 | 普通「已关机」可直接识别。含「GPU充足」时，要求唯一可见的 `.cell > div > div.status` 内容为「已关机」，紧跟独立可见 `div.gpuTips`，只有「开机」电源按钮且类型为 button。混入其他状态、重复或关系不符均不作为关机证据 |
| 克隆入口 | 目标行「更多」的 `aria-controls` 指向 `ul.el-dropdown-menu` | 只在目标行状态为「已关机」时展开对应菜单，核对「克隆实例」及其可用状态 |

模拟和抢卡在启动时读取来源。仅抢卡要求完整实例清单，用来核对新增目标。等待中由用户保持来源关机、磁盘和账号不变，不做交叉购买。请先按[本地磁盘说明](https://www.autodl.com/docs/local_disk/)自行确认数据能迁移。扩展不打开容量详情，不靠主机的「可扩容」数值推算免费额度。

## 克隆选机页

使用官网导航进入 `/cloneInstance`。核对网页显示与地址中的唯一源 ID、账号摘要和当前地区。监控从本页启动时只读取库存、筛选和身份。模拟与抢卡还检查「镜像」中的系统盘来源、原计费方式及复制选项。地址中的 `copy_data_disk` 为 1 表示复制，空值表示仅复制系统盘。要求唯一的 `ft_sparse` 为空、`expand_size` 为 0。

| 目标 | 网页依据 | 判断规则 |
| --- | --- | --- |
| 地区、卡数、型号 | `.create-wrap .select-server` 中的 `.filter-item` 与 `.filter-label` | 读取选中的地区与卡数。去除型号后的库存数字后，标签文本须与复选框值一致，排除「全部」 |
| 主机 | `.machine-table` 中的主机号、型号、空闲卡和单选框 | 表格结构和身份须一致、编号唯一。只要求一台主机满足全部条件，不合并同型号余量。选第一台可选的匹配行，实际单价、原价、折扣、整机金额均不参与 |
| 可选条件 | 驱动、CUDA、可扩容余量 | 仅在用户设置门槛时需要相应证据。CPU 型号、核数、内存、显存不参与。可扩容仅筛选主机，绝不自动购买 |
| 最终规格 | 目标单选框、数量筛选以及 `.desc-right` 的「GPU型号」 | 必须唯一选中目标，型号完全一致，两个位置的卡数均等于要求。不能用价格换算数量，不能只看筛选器 |
| 操作范围 | 数据盘开关、容量输入框、实际摘要和其他已启用选项 | 仅接受关闭扩容，或官网空框、明确零值且无障碍数值一致。免费盘摘要和磁盘区须一致。不更改控件来规避附加项，未识别的已选附加开关阻止提交 |

### 官网预选与扩展点选

网页可能自行预选。提醒仅报告可匹配库存。模拟和授权抢卡需要目标已选，未选才点击。单卡与双卡的实际操作中，官网在规格区给出「型号 * 数量卡」。单选框、筛选、同机余量和规格摘要相互独立，任一个都不足以证明本次配置正确。

### 哪些等待可以结束

- 命中时目标已选、摘要与按钮均就绪即可继续。只在 DOM 尚未同步时观察变更，最多等 2.5 秒。即使金额显示变化也不影响该判断。创建前再次从本页读取。确认窗口打开后再核对同一配置和原按钮。
- 型号筛选和原地刷新会重绘列表。只有匹配当前筛选、加载完毕的表格可用。25 秒约束证据年龄，避免已过期的表继续进入提交。计时起点、有限的筛选等待和恢复规则见[架构说明](architecture.md)。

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

仅处理本次创建之后出现的首个可见兼容提示。正文和按钮组合必须匹配已验证的普通 Ada 或 Blackwell 说明。按全文识别，不以「继续」、某个型号或 CUDA 版本号单独作决定。要求同一原按钮进入加载禁用状态、同一文档与目标仍成立、用户没有接管。镜像是否兼容由本人决定，本次未在真实账号触发任何付费提示。

- **新条款或未知提示**一律交给用户。可能产生副作用后先核对订单，不根据缺货、失败提示或库存变化重发创建。只有确定未派发，或同一命令得到符合要求的未点击证明时，才可按对应分支撤回本次尝试。
- **结果核对**依据同账号完整清单、启动时的 ID 集合和目标规格。仅凭点击、出现新 ID 或显示运行中，不能确认订单归属或磁盘复制完成。详见[核对结果](user-guide.md#核对结果)。

## 浏览器机制与取舍

| 可查事实 | 对本项目的影响 |
| --- | --- |
| [Chromium 的多进程架构](https://www.chromium.org/developers/design-documents/multi-process-architecture/)通过浏览器与渲染进程通信。扩展[一次性消息](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)默认用 JSON。Chrome 148 起可[显式选择结构化克隆](https://developer.chrome.com/blog/structured-clone-messaging) | 任务只需基本类型。批量传输改用定序数组，保留每行时间，原样验证。没有为复杂类型提高版本门槛。报告中的字节是 UTF-8 JSON 大小，不含浏览器内部封装 |
| [DOM 标准](https://dom.spec.whatwg.org/#mutation-observers)使用微任务投递变更记录。[事件循环](https://html.spec.whatwg.org/multipage/webappapis.html#event-loops)会在任务和渲染之间执行微任务检查点 | 单选框勾选不能证明卡数摘要已同步。直接余量变动先做数字判断，相关结构变化再查候选。监听安装时重新检查，以弥合存储和回信期间的空隙 |
| [innerText 与 textContent](https://developer.mozilla.org/en-US/docs/Web/API/Node/textContent#differences_from_innertext)对隐藏文字、样式和换行的处理不同。[布局与重排](https://web.dev/articles/avoid-large-complex-layouts-and-layout-thrashing)受 DOM 规模及读写顺序影响 | 保留可见文字和单位。用 [checkVisibility](https://developer.mozilla.org/en-US/docs/Web/API/Element/checkVisibility) 核实布局盒与 CSS 可见性，另查 hidden、inert、aria-hidden。避免只为判断可见性创建矩形集合。它无法证明元素未被任意其他图层遮挡 |
| [扩展工作进程生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)允许约 30 秒空闲后回收。生命周期文档记录了 Chrome 120 的 30 秒最小周期，当前[闹钟文档](https://developer.chrome.com/docs/extensions/reference/api/alarms#method-create)对调用频率的说明已变化，仍允许任意延迟。这里自己给兜底闹钟留出至少 30 秒，不把某个版本的最短周期当成准点保证。[本地存储与会话存储](https://developer.chrome.com/docs/extensions/reference/api/storage)寿命不同 | 页面单次计时与后台短计时按同一截止时间工作，闹钟只兜底。恢复用持久任务和会话标记判断。提交前必须写入并读回，不能从内存恢复执行权 |
| [链式计时器节流](https://developer.chrome.com/blog/timer-throttling-in-chrome-88)会影响隐藏页。[冻结](https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab)会暂停可冻结任务，[卸载](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)会回收页面。[Edge 休眠策略](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-browser-policies/sleepingtabsenabled)还受内存压力影响 | 不承诺后台准点到达。任务启动后原实例列表可以休眠。库存命中不唤醒或重读它。受控选机标签被替换则暂停。没有常驻音频保活、后台轮询接口或反节流设置 |
| [Playwright 的可操作性检查](https://playwright.dev/docs/actionability)以目标状态决定等待结束。[React 的稳定列表键](https://react.dev/learn/rendering-lists#keeping-list-items-in-order-with-key)区分项目身份。[Chrome 的渲染建议](https://developer.chrome.com/docs/modern-web-guidance/guides/performance/defer-rendering-heavy-content)讨论了跳过屏幕外内容的布局 | 借用判断方法，不引入框架。型号和数量同步、控件就绪时直接继续。主机编号对应卡片，内容未变时保留节点，屏幕外卡片由浏览器自行选择何时布局 |

### 悬浮方式

[Edge 侧栏](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/sidebar)可容纳整份配置，但会压缩官网可用宽度。[工具栏弹窗](https://developer.chrome.com/docs/extensions/develop/ui/add-popup)在点击其他区域后关闭，不能持续显示进度。[独立浏览器窗口](https://developer.chrome.com/docs/extensions/reference/api/windows)可能切换焦点。[文档画中画](https://developer.chrome.com/docs/web-platform/document-picture-in-picture)依赖打开它的页面，不能保证关闭侧栏后仍存在。

因此只将等卡进度放在任务所属网页。关闭侧栏后，原指针位置可能触发官网账号菜单。实机确认小窗默认靠右偏下可让暂停按钮避开这块区域。使用 [currententrychange](https://developer.mozilla.org/en-US/docs/Web/API/Navigation/currententrychange_event) 监听单页应用在同一文档内改变地址，只在小窗存在时监听。离开原地址撤下视图。使用[隔离内容脚本](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts#work_in_isolated_worlds)创建轻量控件，不暴露可供网页加载的扩展资源。浏览器支持时通过 [sidePanel.close](https://developer.chrome.com/docs/extensions/reference/api/sidePanel#method-close) 按窗口收起全局侧栏，返回入口由用户点击触发。

### 同文档切页后的消息

在隔离 Edge 复现列表进入克隆页的单页导航。内容脚本发出真实的小窗按钮消息时，浏览器同时报告了初始列表地址和当前克隆地址。[消息来源字段](https://developer.chrome.com/docs/extensions/reference/api/runtime#type-MessageSender)用来核实扩展及官网来源。当前路径以浏览器提供的顶层标签地址为准，结合 [tabs.Tab](https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab) 的待导航状态核实。不能采信消息正文传入的网址。未接受其他扩展、子框架、失效页面或无关任务的控制命令。原地切页和换文档两套操作均在浏览器中复核。

### 后台运行

[标签 API](https://developer.chrome.com/docs/extensions/reference/api/tabs)可在指定窗口用 `active: false` 打开网页，随后按标签编号发送命令。任务发起时核实用户指向的页面，发起后核实同一任务下的目标页面。焦点不能证明当前实际选中的是哪台机器。[网页可见性](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API)与元素是否在页面中正常显示也要分开。后台允许操作可用控件，隐藏的行、禁用的按钮和错误的弹窗仍须拒绝。

[Chromium 后台计时器](https://developer.chrome.com/blog/timer-throttling-in-chrome-88/)可能合批。等待可识别的 DOM 条件时，在变化回调里检查，避免再等一轮计时。切换型号只有勾选状态、没有新主机表证据时，仍需等表格同步。后台不抢焦点，也不承诺准点执行。Edge 可能[休眠或冻结标签](https://support.microsoft.com/en-us/edge/learn-about-performance-features-in-microsoft-edge)。在场景测试中分别观察标签、软件切换和最小化，结论与限制见[实机记录](test-report.md#真实-edge-与-autodl)。

### 活动标签与导航

[Chromium 标签 API](https://developer.chrome.com/docs/extensions/reference/api/tabs)中的 `url` 表示最后提交的顶层地址。导航尚未提交时，在拥有相应站点权限的范围内可以同时得到 `pendingUrl`。两者可能相同。不能用地址相同或旧表仍可见来证明刷新已经完成。通过 [onUpdated](https://developer.chrome.com/docs/extensions/reference/api/tabs#event-onUpdated) 接续，并在读页前后核实实际状态。[PerformanceNavigationTiming](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceNavigationTiming) 可区分响应结束、旧文档卸载、文档可交互和加载结束。

本机在一个附有浏览器调试连接的标签上观察到两次长导航。主文档响应均在 100 毫秒内结束，旧文档卸载分别约在 246 秒和 88 秒后才开始。另一次普通刷新在约 1.5 秒内完成。没有证据把长等待全部归于网络、站点或某个扩展。新开的普通标签能自动读取，单次刷新后也可正常使用。原标签恢复与重新连接调试工具的时间接近，这是一条待核实的线索。此处是实机历史观察。本版的慢导航回环验收见[回归与故障注入](test-report.md#回归与故障注入)。

内容脚本在 [document_end](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts#run_time) 注入。安装更新不会补发已经完成的加载事件。更新前打开且没有新内容脚本的页面需要刷新一次。使用现有站点权限和侧栏按钮完成，不向任意页面动态注入脚本。

### 冻结与卸载

[Microsoft 的性能说明](https://support.microsoft.com/en-us/edge/learn-about-performance-features-in-microsoft-edge?form=MO12J9)指出，内存压力会促使 Edge 让后台页休眠，重新选择该标签可恢复。[标签 API](https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab)将仍在内存但无法执行任务的冻结页，与已卸载内容的标签区分开。标签号替换、文档加载完成和脚本可以运行也要分别判断。参照 Chromium 主干的[标签状态导出](https://github.com/chromium/chromium/blob/main/chrome/browser/extensions/extension_tab_util.cc)和[重载时的状态重算](https://github.com/chromium/chromium/blob/main/chrome/browser/resource_coordinator/tab_lifecycle_unit.cc)，开始后台重载可以清除卸载标记，冻结另行判断。上游代码可解释这些状态的区别，无法证明某版 Edge 的实际调度过程。

[标签状态](https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab)只说明浏览器目前是否保有文档，不能证明下一条脚本消息能立即得到回应。选机页被替换时暂停。启动完成后，原实例列表的冻结、关闭、重新加载及换号不再引发任务操作。

### 跟踪如何解释

对照 [DevTools 性能面板](https://developer.chrome.com/docs/devtools/performance/reference)、[Edge 调试协议](https://learn.microsoft.com/en-us/microsoft-edge/devtools/protocol/)和 [Chromium 多进程模型](https://www.chromium.org/developers/design-documents/multi-process-architecture/)，可以另开一次跟踪，定位页面布局、绘制、V8 调用与 GC。正式对照只使用分段埋点和进程组采样，不混入开着 DevTools 的计时。时间轴包含嵌套事件，不能把 JavaScript、布局、计时器与进程 CPU 直接相加。进程 CPU 计入浏览器、网页和驱动测试的开销，GPU 进程 CPU 也不能解释为显卡利用率。

## 验证边界

单次测试只证明该次可见配置和终检时间。命中后浏览器消息、存储、平台异步加载和用户操作均可带来额外延迟。真实账号不用于付费演练。锁、缺货、弹窗和回执异常在回环网页注入。跨会话、手工点击和服务端最终状态不受扩展控制。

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

[GitHub 最新正式版接口](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)读取公开仓库不需要令牌。它与主分支文件和最近一次代码提交没有必然对应关系。只看本项目 Latest，不遍历历史版本。发布者应把新版本设为正式版并附上名称正确的安装包。按 [Chromium 版本规则](https://developer.chrome.com/docs/extensions/reference/manifest/version)逐段比较，不按字符串比较。项目仅处理三或四段数字标签，例如 `v1.10.0`。预发布、草稿和不合规则的标签不会提供下载。扩展清单用数字 `version` 和展示用 `version_name` 区分 Beta 标签。同号正式版发布后，本机 Beta 会提示手动升级。

GitHub REST API 的 [CORS 策略](https://docs.github.com/en/rest/using-the-rest-api/using-cors-and-jsonp-to-make-cross-origin-requests)允许普通跨源读取。实测无 GitHub 主机权限时，原连接策略阻止访问，精确允许版本路径后请求成功。查询只使用固定的 HTTPS 地址，省略凭据和引荐信息，不跟随重定向。CORS 或站点策略发生变化时，检查可能失败，不会退回抓取其他网页。[匿名请求有共享额度](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)，自动检查取本机时钟，每 24 小时至多一次。网络或限流异常不重试，接口拒绝或限流时至少等待一分钟，并参考服务端可读取的限流时间。

打开发布页和下载是显式的浏览器导航。GitHub 可将附件请求重定向到其文件服务。运行时核对发布元数据与标准安装包地址，无法替用户验证磁盘上的 ZIP。隔离测试另行核对文件摘要，过程见[版本更新验收](test-report.md#版本更新验收)。

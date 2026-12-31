# AutoDL Watch 1.10.0 β2 测试报告

2026 年 12 月 31 日，Windows 与 Microsoft Edge。基线为 [Beta 1 的实际提交](https://github.com/Violet2726/autodl-watch/commit/20f2a07a1314c7e2bb47714646fc1a8d9856f734)。安装包从这个提交独立取出，不依赖旧预发布标签。对照口径、样本和尾部见[性能分布](metrics.md)，判断见[质量审计](audit.md)。

## 真实 Edge 与 AutoDL

先检查实际侧栏。上次模拟已停止，无运行中抢卡或待核对入口。在同一安装目录覆盖文件，重载扩展，在原容器实例列表点一次「读取当前页」。使用个人已登录 Edge 的真实界面和网页，不修改库存，未勾选抢卡授权，未点击创建、付费继续、开机或扩容。持续模拟仅按已明确许可的 1 秒间隔短测。未使用真实邮箱测试。

表内时间为当地时间。命中耗时从后台匹配成功算到网页完成最后的只读配置检查。它不包括打开克隆页、筛选多型号、等库存或平台受理时间。观察任务进度时，未主动激活受控标签。结果显示后才手动定位并核对官网摘要。

| 构建和入口 | 实际操作 | 观察结果 |
| --- | --- | --- |
| 首轮后台实现，实例列表 | 单次模拟，三种常用型号临时加 RTX PRO 6000 | 12:08:36 开始，12:08:41 进入同步阶段，12:08:51 在未激活标签命中 RTX PRO 6000 × 1。18 ms，未提交。原实例列表仍在前台 |
| 首轮后台实现，克隆页 | 双卡单轮模拟 | 官网规格与侧栏均为 RTX PRO 6000 × 2。28 ms，未提交。这轮在切窗前已结束，只计入口和卡数验证 |
| 首轮后台实现，克隆页 | 三型号四卡持续模拟，切换标签、切换软件和最小化 | 原标签切到列表后继续检查。其他软件在前台期间从 5 次到 9 次。12:10:24 最小化，12:10:33 手动还原时已有 15 次，最近读取 12:10:31。在列表上暂停于 17 次，继续后达到 18 次，再停止 |
| 首轮后台实现，实例列表 | 双卡单轮，在匹配前最小化 | 12:11:14 启动，12:11:18 已最小化，12:11:31 模拟命中 RTX PRO 6000 × 2，47 ms，未提交。12:11:39 仍是最小化状态，手动还原后官网显示双卡、复制数据盘及零扩容 |
| 交付构建，实例列表 | 再次重载后在匹配前最小化 | 12:17:51 启动，12:17:54 已最小化，12:18:05 模拟命中 RTX PRO 6000 × 1，36 ms，未提交。12:18:11 手动还原前仍最小化。网页摘要与型号、数量、复制和零扩容条件一致 |
| 交付构建，实例列表 | 切至其他软件，保持选机页在后台 | 12:18:47 启动，12:18:50 切走，12:19:01 命中 RTX PRO 6000 × 1，22 ms，未提交。命中前后窗口次序未变，12:19:06 手动回到 Edge，原实例列表仍为活动标签。官网配置与侧栏一致 |
| 交付构建，克隆页 | 恢复原三型号单卡，持续模拟 | 12:19:28 首轮，切回实例列表后从 3 次到 5 次。在列表侧栏暂停、继续、观察到 7 次后停止，未命中且未创建 |

四型号从实例列表冷启动的几次观测约 14–17 秒。最小化时无法直接读取窗口内容，依据最小化前后的窗口状态与侧栏记录的完成时间核对。切到另一应用时可用可访问性界面只读观察 Edge。以上是抽样观察，无法排除两次观察之间极短的激活。隔离环境另监听标签激活事件，并检查点击所在文档是否隐藏。

关闭本轮新增的临时选机页。原 10 个工作标签的顺序、标题与活动实例列表一致。源实例、复制偏好、三种型号、单卡、筛选、运行设置、只查一轮、模拟入口和邮箱启用状态与开始前一致。侧栏恢复关闭。最后一次模拟已停止，既有历史与正常新增的测试记录保留。

## 回归与故障注入

- **标签与文档。** 点击时已换页不启动。开始后切走不改目标。选机页跳转、文档替换、冻结、关闭、错账号、错来源、过期、撤销及错任务消息均不能成为有效提交依据。
- **选机。** 精确型号、同机足量、编号唯一、实际选中行和 GPU 数量摘要一致。覆盖旧摘要、同机掉卡、筛选未同步、隐藏行、额外选项、原地刷新、控件冷却和真实网页可能出现的加载次序。更换型号时，勾选框变化本身不足以证明新表可用。
- **授权和订单。** 未授权或旧授权不能开启后台付费。写锁和回读必须一致。派发前明确未发送、同任务同文档明确未点击、点击后缺货、未知弹窗、迟到回信和重启恢复分别验证。已经可能付费的任务只允许核对，禁止重试。
- **人工接管。** 失焦、隐藏、切换快捷键不取消本次确认。页面内的指针操作、普通按键、离开原文档、未知弹窗或已换目标仍阻止自动确认。

## 隔离验证

隔离浏览器使用新配置目录。本机回环页只复制所需 DOM 和状态变化。付费和通知用例在临时副本重定向站点或隔离外发。真实发布包另做原样解压加载。所有金额、账号和按钮动作均为夹具，不能推算真实成交率。

| 验收项 | 范围 |
| --- | --- |
| 类型、构建和静态约束 | 常规 324 项。另启用跨版本存档与虚拟时钟后共 326 项。npm 依赖审计报告 0 个已知漏洞。权限与外连地址保持限定，发行目录 14 个文件 |
| 五个后台提交用例 | 从列表开后台页、从原克隆页启动后切走、模拟创建后切走再出现兼容确认、窗口失焦、窗口最小化。核对所在文档的可见性或窗口状态。每例创建及继续各 1 次，收到缺货后进入核对，重复启动、继续、清理均不能二次提交 |
| 五个保护分支 | 数量错误及附加项均零创建。未知提示只创建一次，零继续。回执丢失保留保护。无授权不启动 |
| 模拟与提醒 | 两个入口，双卡和四卡。模拟只点选不创建。提醒只读库存，命中一次，未选机、未创建。正式包还检查提交前掉卡、创建后缺货、继续后缺货及官方控件冷却 |
| 生命周期和界面 | 虚拟 24 小时仅测截止和不补刷。隔离 Edge 检查异常恢复、原位更新、存储保护、悬浮窗、侧栏 200 个场景（含 60 个弹窗场景）和 125% / 150% 缩放。邮件只用本地服务 |
| 真实性边界 | 未测试真实付费、真实付费确认、真实回执丢失、自然掉卡后再次到货、四卡实机命中、长时间后台节流或系统休眠后的真实命中。短时进程组采样与虚拟时钟均不能证明全天 CPU 或内存表现 |

**真实计时下的回收与恢复。** 隔离 Edge 的 `--recovery` 观察到 Service Worker 空闲退出及新执行环境中的唤醒，设定 47 秒间隔，两次读表相距 48,963 ms。主动卸载原清单后继续监控没有重开它。本地夹具断网进入 BACKOFF，恢复后错误计数归零。选机标签被回收、更换编号时暂停，手动定位并继续后在原任务完成第 2 轮。单轮模拟加载超时后由 PAUSED 恢复到 READY，仅完成 1 次有效检查。清理后无任务闹钟、无离屏音频文档，回环服务没有收到创建或继续点击。

### 复现前台误拦截

补充实验沿用 `edge-order.mjs` 的 `switch` 回环网页、授权与缺货场景。两版使用各自的授权范围。初始状态为活动标签、普通窗口、有焦点。在首次空轮后、夹具补入库存前改变窗口或标签。分别在改变后和结果出现后读取 `tabs.get` 和 `windows.get`。每格每版一次，验证功能，不计入性能分布。

| 受控页在两次观察间保持的状态 | Beta 1 | Beta 2 |
| --- | --- | --- |
| 非活动标签，窗口仍在前台 | 选中后因前台条件暂停 | 保持非活动，创建 1 次，继续 1 次 |
| 活动标签，普通窗口失焦 | 选中后因前台条件暂停 | 窗口仍失焦，创建 1 次，继续 1 次 |
| 活动标签，窗口最小化 | 选中后因前台条件暂停 | 仍最小化，创建 1 次，继续 1 次 |

旧版三次均未发出创建，未留锁。新版三次均在模拟提交后收到缺货提示，进入 VERIFYING，保留锁且未安排重试。每次均有 1 次库存刷新和 1 次选机。前两组尝试仅新开窗口或显式聚焦第二个窗口时，隔离 Edge 回报原窗口仍有焦点，两版均按前台流程执行，这两组不作为失焦成功证据。

复核方法为在本机临时副本中仅运行 `switch`，观察 PAUSED 或 VERIFYING。切换标签使用原测试。最小化改用 `chrome.windows.update(tab.windowId, { state: 'minimized' })`。单测失焦则先在隔离环境新建回环窗口，再对原窗口调用 `chrome.windows.update(tab.windowId, { focused: false })`。此时文档仍可能可见，按实际窗口焦点验收。三种变体均读取任务状态、锁和回环页面按钮计数。发行脚本的 `--guards` 已直接覆盖这五个后台分支。

### 首次打包发现的测试问题

首轮隔离验收中，列表入口做完缺货模拟后，应用保留原活动列表。旧验收脚本仍等待自动进入选机页，因此超时。修正后的检查先断言原列表仍活动、任务页在后台，再由测试显式切到该页面，确认侧栏绑定和复制选项。随后从该页启动监控，再暂停、继续及停止。该回归已通过。同步增加了失焦、最小化用例，按旧包后台脚本摘要识别基线。两轮测量之间没有更改扩展运行代码。

## 版本更新验收

旧 Beta 与本版的清单数字均为 1.10.0。扩展管理页与侧栏显示 `1.10.0 β2`。用同号正式版本作为测试输入，确认本机 Beta 可收到升级提示。旧正式版、同号正式版、无效或预发布的响应分别验证。自动检测只使用最新正式版接口。

回环升级验收首次在加载 β2 后仍要求版本角标消失。由于夹具返回的是同号正式版，该断言不再适用。验收现在先核对缓存中的正式版号和开关，再检查 Beta 应继续提示同号正式版，改用较旧的正式版记录时角标消失。模拟下载只取本次已验证的安装包，未对实际用户配置注入数据。整套复跑时发现一次重开后过早点击检查按钮的问题。静态的无障碍标签在页面脚本初始化之前就已经存在，不能证明设置已恢复。测试现在等待面板写入当前版本、打开弹窗并启用检查按钮。该检查独立于性能测量。

独立升级用例以 Beta 1 后台文件摘要校准输入。旧目录先写入待核对订单和合成配置，覆盖后显式重载，再重启浏览器。核对夹具中的旧授权记录、提交时间、预设、默认值、草稿和合成邮件设置，测试未决订单不能被清理或误用。旧版含金额的存档另用 v1.9.1 后台脚本产生，单独验证。个人资料不进入源码或测试夹具。

## 复跑

Windows 原生 PowerShell、Microsoft Edge、Node.js 24.15.0、npm 11.12.1。安装依赖用 `install.cmd`。在包含历史提交的仓库内用新的空目录执行，避免覆盖既有文件。仅有源码 ZIP 时，可从 [Beta 1 提交](https://github.com/Violet2726/autodl-watch/raw/20f2a07a1314c7e2bb47714646fc1a8d9856f734/release/AutoDL-Watch-edge.zip)和 [v1.9.1 提交](https://github.com/Violet2726/autodl-watch/raw/bb76f5a30444e1a376a7160c75171fb4b9f9051a/release/AutoDL-Watch-edge.zip)下载对应包，解压前核实同一摘要。

```powershell
New-Item -ItemType Directory -Path .tmp/recheck
git archive --format=zip --output=.tmp/recheck/beta1.zip 20f2a07a1314c7e2bb47714646fc1a8d9856f734 release/AutoDL-Watch-edge.zip
git archive --format=zip --output=.tmp/recheck/v191.zip bb76f5a30444e1a376a7160c75171fb4b9f9051a release/AutoDL-Watch-edge.zip
Expand-Archive .tmp/recheck/beta1.zip .tmp/recheck/old
Expand-Archive .tmp/recheck/v191.zip .tmp/recheck/legacy
$beta = '.tmp/recheck/old/release/AutoDL-Watch-edge.zip'
$legacy = '.tmp/recheck/legacy/release/AutoDL-Watch-edge.zip'
if ((Get-FileHash $beta).Hash -ne '17cf913bd702da8214186dcb7b606e85310da3e21f4838c9afe2396e8d47aba2') { throw 'Beta 1 mismatch' }
if ((Get-FileHash $legacy).Hash -ne 'c61dddfe1cf14635dc92b9fa078d4c0069ea67cd25efc0fcf16a5b9716e946ec') { throw 'Legacy mismatch' }
Expand-Archive $beta .tmp/recheck/reference
Expand-Archive $legacy .tmp/recheck/v191
npm.cmd run verify
node --import tsx scripts/edge-upgrade.mjs .tmp/recheck/reference dist
$env:AUTODL_WATCH_PREVIOUS = (Resolve-Path .tmp/recheck/v191).Path
$env:AUTODL_WATCH_DAY = '1'
node --import tsx --test tests/*.test.ts
Remove-Item Env:AUTODL_WATCH_PREVIOUS, Env:AUTODL_WATCH_DAY
node --import tsx scripts/edge-check.mjs dist --recovery
node --import tsx scripts/edge-order.mjs dist --source
node --import tsx scripts/edge-order.mjs dist --guards
node --import tsx scripts/edge-order.mjs dist --alerts
node --import tsx scripts/edge-order.mjs dist --restore
```

完整性能重测用 Python 3.12 和 psutil 7.2.1。先结束其他测试，再用相同 Edge 串行运行。只复算归档数据不需要 Python。[首轮数据](samples-initial.json.gz)保留验收脚本调整前的 41 批实测。扩展源码与两版构建相同，工具指纹不同。最终[指标表](metrics.md)只用最终脚本的 [复测数据](samples.json.gz)。两个批次分开报告。

```powershell
node scripts/report.mjs --plan
python scripts/sample.py compare .tmp/recheck/results .tmp/recheck/reference dist all
node scripts/report.mjs --directory .tmp/recheck/results
```

若中断，将这一对的已有 `.info`、`.jsonl`、`.memory` 一并移入该结果目录内新的 `failed-1`、`failed-2` 等子目录，保留未配对样本后复跑同一命令。`--directory` 仅预览。更新数据时用 `node scripts/report.mjs --collect .tmp/recheck/results`，再运行 `node scripts/report.mjs --check`。打包与独立重建见[发行复核](maintenance.md#发行复核)。测试用的 `--github` 和 `--github-download` 会访问真实 GitHub，本机发行验收只用回环服务。

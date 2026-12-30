# AutoDL Watch 1.8.0 测试报告

2026 年 12 月 30 日，Windows 11 10.0.26300，Intel Core i5-12500H，Microsoft Edge 159.0.4402.78，Node.js 24.15.0，Python 3.12.3 和 psutil 7.2.1。[原始数据](samples.json.gz)支持[分布和逐批结果](metrics.md)复算。设计取舍见[质量审计](audit.md)。

## 测试对象

| 对象 | 标识 |
| --- | --- |
| 正式版基线 | [v1.7.0](https://github.com/Violet2726/autodl-watch/releases/tag/v1.7.0)，提交 `b51c790decd1c1f1ced5c5caa492328cc3d081d9` |
| 基线安装包 SHA-256 | `a14b9888b4e4cb50c25a95450acab9983c548f95b2da8310d5ffb91f82cb917f` |
| 本版 src/ 的 Git 树 | `3302faaf3fa98b5ed1ef44c35a43bf3b4b52696f` |
| 本版后台脚本 SHA-256 | `9b07ccd78a41056fc70f0a2b406e14f4ab415eb8ce64b572e4bc7b75fc64a7b6` |
| 本版安装包 SHA-256 | `1468fa52c11018f47b832367e208f6b6143f1865ce1a6028518431b0161df9da` |

两版均为 14 个安装文件。对照目录与对应安装包逐个文件核实。隔离 Edge 在临时扩展副本与合成账号上运行，测试标记不进入安装包。源码包摘要单独写入本地提交说明，避免把其自身摘要写入归档。

## 库存刷新和频率

官网只测试了正常选机页面上的三次「刷新库存」。没有选择真实主机或点击创建。两次完整观察都看到主机表已结束加载，刷新按钮仍忙约 0.36 秒。[页面观察记录](research.md#刷新库存)列出具体时序。没有抓取登录信息、调用业务接口或测量服务器内部采集时间。

在隔离 Edge 中让表格在约 400 毫秒结束加载、按钮在约 1 秒恢复。加载途中先给旧行显示假库存，最后一轮才出现有效库存。表格只有 10 行，每组只加载一个选机文档。每组的最后一列只有一次命中。

| 读完后等待 | 点击 / 完成 | 实际刷新间隔中位数 | 最小–最大 | 末轮有卡至点选 |
| --- | --- | --- | --- | --- |
| 0.1 秒 | 31 / 31 | 1,055 ms | 1,046–1,068 ms | 13 ms |
| 0.5 秒 | 11 / 11 | 1,055.5 ms | 1,048–1,062 ms | 30 ms |
| 1 秒 | 11 / 11 | 1,426 ms | 1,418–1,431 ms | 12 ms |

在此条件下，把间隔从 1 秒减到 0.5 秒能更早发起下一轮，再降到 0.1 秒几乎无收益。第一次点击至末轮读表约 32 秒，跨过首次导航时限后仍能采用已核实的新库存。刷新未完成、控件错位、筛选变化、账号变化、网页限制或操作取消均不会在同轮追加刷新。

这些数据不能确定 AutoDL 的缓存时长、许可频率或最快有效间隔。调试阶段有一次与其他测试抢占资源的 1 秒设置回放，出现了 4.214 和 4.635 秒的长间隔。该次用的是侧栏布局调整前的测试构建，未混入上表。浏览器调度不提供硬实时保证。

## 创建阶段的库存竞争

模拟目标初始无卡，点击刷新完成后有卡但尚未显示价格，点选后才出现有效单价。下表从同一回环网页的事件处理器记录时间，均为功能验证。

| 模拟报错 | 有卡至点选 | 有卡至模拟创建 | 创建 / 继续 | 结果 |
| --- | --- | --- | --- | --- |
| 创建后同步缺货 | 31 ms | 172 ms | 1 / 0 | VERIFYING，原锁保留 |
| 点继续后异步缺货 | 20 ms | 166 ms | 1 / 1 | VERIFYING，原锁保留 |

两次均拒绝再次开始、继续付费及清除。第一种情况不再点击「继续」。第二种情况只允许在同一任务中补充错误分类。创建前明确库存不足可以在持续模式退避。订单结果不明确时只允许核对。没有保留实际故障时的官网提示原文，因此不能把此前的未知消息确认成库存竞争。

选中后保留 120 毫秒账单稳定保护，可与来源最终核实重叠。相同金额、选中标志及替换完整账单都不足以排除迟到的日费。单价、整机价和额外费用无法核实时不会创建。这里没有实际扣费实验。

## 悬浮窗与界面验收

[展开预览](preview-mini.png)和[收起预览](preview-folded.png)来自加载本版 ZIP 解压副本的隔离 Edge，使用虚构的网页数据。

- 初始无悬浮元素。点入口后展开为 252 × 120 CSS 像素，视口宽度保持 980。将标题向左拖动 180 像素、向下拖动 138 像素，随后收起到 196 × 42。重新加载选机页后仍为收起状态。
- 调整到 260 × 425 后展开宽度为 229 像素，留出滚动条及两侧边距。点击暂停后实际任务进入 PAUSED。隐藏、打开侧栏和再次收起均未恢复任务，未出现付费尝试。实际侧栏由浏览器上下文和开合事件交叉检查。
- 测试时发现临时面板的初始化脚本曾在真实侧栏中重复打开第二套夹具页面，造成切换时身份不符。限制首个测试面板才创建夹具后完整复验。没有放宽产品对活动标签的要求。
- 侧栏的浅色与深色覆盖 260、320、370、400、520 像素五种宽度。200 个画面、60 次弹窗检查未报告溢出或越界，另查 100%、125%、150% 缩放。未实测所有操作系统的显示缩放、辅助技术和多显示器布局。

## 版本更新验收

在模拟发布站点，首次打开自动查询一次。关闭后使记录过期并重新打开，保持静默。手动查一次仍为关闭。重新启用后，同日不重复请求，模拟超过 24 小时才再次查询。合计三次有效查询、一次下载。

安装包摘要与上表相符。先取消重载并确认原工作进程仍可用，再覆盖临时扩展目录并确认重载。新进程显示 v1.8.0，运行时长偏好和更新开关保留，没有恢复付费勾选。另用真实 v1.7.0 构建写入待核对订单，更新并再次冷启动，核对了原订单、草稿、预设、邮箱及默认值。待核对期间拒绝检查、下载、重载和清除。

实际 GitHub 查询中，当前构建 v1.8.0 看到正式版 v1.7.0 时没有提供降级。将另一份隔离客户端的版本号设为 0.0.1 后，页面自动发现该正式版，点击后下载到真实附件。安装包 SHA-256 与基线相同。未执行网络下载物，未修改个人浏览器配置。

## 回归与故障注入

常规自动化覆盖 326 项。升级存档、虚拟时钟和真实 Edge 操作单独验收。

- 慢导航实验中，测试端在 4,001 毫秒时观察到等待提示，放行后在 7,998 毫秒时观察到新文档。实例列表与选机页各加载两次，含初次打开。重复点击没有触发额外刷新。计时包含工具和后台调度。
- 覆盖未授权、权限拒绝、身份冲突、源盘变化、重复主机、只有未报价行、创建前掉卡、迟到收费、回读锁失败、网页接管和服务工作进程恢复。
- 悬浮位置只写会话存储，不改变授权。普通等卡轮次复用监听消息。错误来源、旧任务或错误标签不能暂停。悬浮窗不能发送付费命令。暂停可中断同时进行的选机与来源复核。
- 从 v1.7.0 后台生成等待、暂停、提交锁、结果不明、待核对订单与新任务并存等 9 类存档，再切换到本版后台。已尝试订单没有发出第二条创建命令。24 小时虚拟时钟执行 86,400 次检查，实耗约 26.3 秒，到期不补刷。另做连续真实浏览器实验，两者衡量不同问题。
- 隔离 Edge 观察到工作进程空闲回收和恢复，两次唤醒相隔 48.97 秒。卸载原后台清单后只补开一次。断网转到 BACKOFF，选机页替换后暂停。单轮恢复仅查一轮，最后没有残留任务闹钟或离屏音频文档。
- 邮件生命周期实验在回环站点延迟权限检查 1,200 毫秒。模拟服务观察到 4 次派发、1 次取消，最小派发间隔为 1,124.21 毫秒。没有向真实邮箱发信。
- npm 审计没有报告已知问题，40 项注册表签名及 19 项来源证明通过。邮箱实验只有回环模拟服务，不使用个人配置。

## 性能对照

模拟付费计时的起点是合成库存写入，终点是模拟页面收到创建动作。计时不包括抢卡开始前的网页载入或服务器受理。样本来自单台正在使用的电脑，系统负载、浏览器回收、后台节流及测量本身都可能造成波动。

### 慢样本与归因

- 关闭邮件时，模拟创建 P95 从 204.1 ms 升至 242.4 ms。新版第 3 组第 4 个样本中，内容脚本在库存出现 0.4 ms 时发出消息，后台在约 56 ms 记录到该事件。第 4 组第 3 个样本中，后台在 5.1 ms 记录事件，来源请求用了 18 ms，实际点选在 76.4 ms。两次点选到费用复核回信分别为 139.6 和 141.9 ms。主要差异出现在点选前，现有插桩不能把它完全拆成操作系统、浏览器进程通信和扩展执行时间。
- 邮箱超时主实验中位数从 189.75 降至 181.95 ms，反向追加组则从 169.2 增至 178.8 ms。追加组每版 20 个样本，单独呈现。结果不支持所有场景稳定加速的结论。订单保护、真实费用的最终复核和额外日费拦截优先于中位数。
- 连续 160 轮的两版场景均走整页导航，以验证没有新按钮时的恢复能力。两次运行时系统负载不同，基线有部分常规回归重叠，新版有独立的虚拟时钟和浏览器恢复验证重叠。采集只统计被测 Edge 进程组，其他进程仍会影响调度和内存压力。原地库存刷新数据、面板功能与长测分开列出。

单位为毫秒，每格依次为 P50 / P95 / P99 / 最大值。每版 80 个主实验创建动作来自四种邮件条件，每种 20 个。追加超时组单列。小样本的 P99 等于最大值。各次实际创建都是本地模拟。

| 250 行，阶段 / 邮件条件 | 每版 n | v1.7.0 | v1.8.0 | 中位数变化 |
|---|---:|---|---|---:|
| 库存至点选 | 80 | 30.85 / 50.7 / 86.1 / 86.1 | 30.45 / 51.3 / 88.8 / 88.8 | -0.4 |
| 点选至费用复核回信 | 80 | 137.6 / 148.9 / 171.7 / 171.7 | 136.55 / 148.6 / 162.1 / 162.1 | -1.05 |
| 点选指令至最终来源请求发起 | 80 | 148.15 / 160.3 / 181.6 / 181.6 | 1.4 / 5.4 / 9.6 / 9.6 | -146.75 |
| 两边请求实际重叠 | 80 | 0 / 0 / 0 / 0 | 3.4 / 7.6 / 12.9 / 12.9 | +3.4 |
| 库存至保护锁回读 | 80 | 179.75 / 214.6 / 257.2 / 257.2 | 175.1 / 201.6 / 232.3 / 232.3 | -4.65 |
| 库存至模拟创建 | 80 | 189.05 / 223.9 / 265.9 / 265.9 | 184.1 / 211.7 / 244.7 / 244.7 | -4.95 |
| 模拟创建，邮件关闭 | 20 | 186.35 / 204.1 / 223.6 / 223.6 | 185.25 / 242.4 / 244.7 / 244.7 | -1.1 |
| 模拟创建，正常受理 | 20 | 196.2 / 223.9 / 256.3 / 256.3 | 184.1 / 217.3 / 223.3 / 223.3 | -12.1 |
| 模拟创建，服务超时 | 20 | 189.75 / 208.2 / 225.2 / 225.2 | 181.95 / 198.1 / 211.7 / 211.7 | -7.8 |
| 模拟创建，HTTP 503 | 20 | 189.35 / 226.9 / 265.9 / 265.9 | 183.15 / 196.3 / 211.3 / 211.3 | -6.2 |
| 模拟创建，反向追加超时组 | 20 | 169.2 / 207.7 / 219.3 / 219.3 | 178.8 / 221.1 / 233.2 / 233.2 | +9.6 |

两边请求有实际时间重叠的样本数为 v1.7.0 的 0/80 与 v1.8.0 的 80/80。重叠量包含浏览器调度。来源请求提前发出不等于整个创建过程能节省同样的时间。库存至模拟创建中位数变化 -4.95 ms，最慢样本从 265.9 ms 变为 244.7 ms。

本批无卡场景使用不含刷新按钮的模拟页，便于与旧版采用相同的加载方式。原地刷新和悬浮窗的实测单列，不能将不同工作量的 CPU 数值互换。更新功能在这些隔离负载下显式关闭，自动检查另做功能验证。

| 连续 160 轮，每轮 250 行 | v1.7.0 | v1.8.0 |
|---|---:|---:|
| 墙钟秒 | 372.69 | 378.83 |
| 进程组累计 CPU 秒 | 80.95 | 101 |
| 每轮 CPU 毫秒 | 505.96 | 631.25 |
| CPU 时间 / 墙钟时间（% 单核） | 21.72 | 26.66 |
| 进程组私有内存峰值 MiB | 602.6 | 619.32 |
| 系统 CPU 中位数 % | 16 | 11.8 |
| 检查次数（含末轮变化） | 161 | 161 |
| 监控写入次数 | 160 | 160 |
| 监控写入字节 | 4325281 | 4325601 |

进程组包含浏览器、渲染器、GPU、其他子进程和页面。两次长测不是同时运行，基线期间存在短暂的本机回归测试负载。主实验短会话按版本交叉，环境仍有其他进程及终端操作，不能把差值全部归因于扩展。未测真实订单成功率、连续数天运行或服务器库存周期。

侧栏开关、首次渲染、隐藏页、不同负载下的 CPU、内存、任务消息、序列化、写入及每批次运行次序列在[完整分布](metrics.md)。

### 整页重载资源复核

160 轮整页组累计 CPU 增加约 24.8%，峰值私有内存增加 16.72 MiB。按进程角色拆分，浏览器约增加 5.73 CPU 秒，渲染器增加 7.45 秒，GPU 进程增加 6.73 秒。成本分散在多个进程，无法仅凭本次实验归因于某一个扩展函数。

另按正反顺序串行运行[六组短场景](metrics.md#重载与原地刷新短组复核)。相同整页场景中，v1.7.0 两次累计 CPU 为 15.70 和 14.64 秒，v1.8.0 为 15.13 和 15.38 秒。前后次序交换后方向不一致，不能确认或排除长测退步。新版原地刷新两组约为 8.36 和 8.31 秒。原地组只载入一个文档，整页组载入 12 个，加载资源与等待方式都不同，因此不将两组差值直接宣传为节省比例。

## 复跑与原始数据

准备 Windows、PowerShell 7、Microsoft Edge、Node.js 和 npm。命令在项目根目录运行。单项验证可只执行对应命令。日常构建不会自动启动连续资源测量。

在含正式版提交 `b51c790` 的 Git 仓库中，可按以下方式准备基线。仅有源码包时，将另存的 v1.7.0 安装包解压至 `.tmp/reference`，直接包含 `manifest.json`，并核对上表的安装包摘要。也可从 [v1.7.0 发布页](https://github.com/Violet2726/autodl-watch/releases/tag/v1.7.0) 下载基线安装包。无基线文件仍可完成构建、常规测试和归档复算。

```powershell
New-Item -ItemType Directory -Path .tmp/ref-zip
git archive --format=zip --output=.tmp/ref-zip/base.zip b51c790 release/AutoDL-Watch-edge.zip
Expand-Archive .tmp/ref-zip/base.zip .tmp/ref-zip/package
Get-FileHash .tmp/ref-zip/package/release/AutoDL-Watch-edge.zip
Expand-Archive .tmp/ref-zip/package/release/AutoDL-Watch-edge.zip .tmp/reference
```

```powershell
npm.cmd ci --ignore-scripts --engine-strict
npm.cmd run verify
node scripts/report.mjs --check
node --import tsx scripts/edge-check.mjs dist --refresh
node scripts/edge-email.mjs dist --lifecycle
node --import tsx scripts/edge-upgrade.mjs .tmp/reference dist
node --import tsx scripts/edge-check.mjs dist --recovery
$env:AUTODL_WATCH_PREVIOUS = (Resolve-Path .tmp/reference).Path
$env:AUTODL_WATCH_DAY = '1'
node --import tsx --test --test-name-pattern '升级存档|虚拟时钟' tests/worker.test.ts
Remove-Item Env:AUTODL_WATCH_PREVIOUS, Env:AUTODL_WATCH_DAY
```

用 `node scripts/report.mjs --raw` 查看 [samples.json.gz](samples.json.gz) 中的 JSON。独立采集资源另需 Python 和 psutil。请选新的输出目录，保持版本、电源计划和浏览器策略一致。一次只运行一份计时会话。不要把自己的浏览器配置交给测试脚本。

```powershell
New-Item -ItemType Directory -Path .tmp/results,.tmp/mini
node --import tsx scripts/edge-mini.mjs dist .tmp/mini | Set-Content .tmp/results/mini.json -Encoding utf8NoBOM
node --import tsx scripts/edge-order.mjs dist | Set-Content .tmp/results/order.jsonl -Encoding utf8NoBOM
foreach ($interval in '0.1','0.5','1') {
  $n = if ($interval -eq '0.1') { 32 } else { 12 }
  node --import tsx scripts/edge-check.mjs dist $n --inventory 10 $interval |
    Set-Content ".tmp/results/inventory-$interval.json" -Encoding utf8NoBOM
}
Remove-Item Env:WATCH_MAIL -ErrorAction SilentlyContinue
node --import tsx scripts/edge-check.mjs dist --refresh | Set-Content .tmp/results/refresh.json -Encoding utf8NoBOM
python scripts/sample.py .tmp/results/initial-soak edge-check .tmp/reference 160 --lifecycle 250
python scripts/sample.py .tmp/results/final-soak edge-check dist 160 --lifecycle 250
node --import tsx scripts/edge-ui.mjs dist .tmp/screens
Copy-Item -LiteralPath .tmp/screens/ui.json -Destination .tmp/results/ui.json
python scripts/sample.py compare .tmp/results .tmp/reference dist mail
python scripts/sample.py compare .tmp/results .tmp/reference dist ui
New-Item -ItemType Directory -Path .tmp/results/control
$i = 0
foreach ($mode in 'before','after','button','button','after','before') {
  $i++
  $out = ".tmp/results/control/$i-$mode"
  $dir = if ($mode -eq 'before') { '.tmp/reference' } else { 'dist' }
  if ($mode -eq 'button') {
    python scripts/sample.py $out edge-check $dir 12 --inventory 250 1
  } else {
    python scripts/sample.py $out edge-check $dir 12 --lifecycle 250
  }
  $code = $LASTEXITCODE
  Set-Content -LiteralPath "$out.exit" -Value $code -Encoding ascii
  if ($code -ne 0) { throw "短组失败 $out" }
}
```

发行脚本会对当前 ZIP 运行本机完整升级验收。需要单独核对更新功能时使用以下命令。后两条会访问 GitHub，第三条会下载公开安装包并检查摘要，不会安装网络下载物。仅运行第一条即可离线验证本次 ZIP 的升级流程。

```powershell
node scripts/edge-updates.mjs dist release/AutoDL-Watch-edge.zip
node scripts/edge-updates.mjs dist --github
node scripts/edge-updates.mjs dist --github-download
```

`inventory` 记录模拟刷新的点击时间、表内加载结束、按钮再次可用和最终点选时间。`orders` 只记录合成页动作、阶段与保护状态。`mini` 为实际悬浮窗尺寸及操作结果。原始记录的 `refresh.json` 需使用无 BOM 的 UTF-8 写入，保留中文测试文字。悬浮窗预览使用 `mini-detail.png` 与 `folded-detail.png` 两张浏览器截图。侧栏预览使用 `400-light-task`、`400-dark-email`、`370-light-order`、`320-dark-filters`、`370-light-updates` 五张截图。本版 160 轮对照的基线取自同日该正式安装包的连续样本，新版另外采集。两版均未开启邮件探针。两版短会话在同一轮重新交叉采集。

追加的四对超时验证交换主实验中的版本先后。每对同一工作量，单独保留每个进程的退出码。

```powershell
$env:WATCH_MAIL = 'timeout'
try {
  foreach ($i in 1..4) {
    $order = if ($i % 2) { 'after','before' } else { 'before','after' }
    foreach ($side in $order) {
      $folder = if ($side -eq 'before') { '.tmp/reference' } else { 'dist' }
      $prefix = ".tmp/results/repeat-$i-$side"
      python scripts/sample.py $prefix measure $folder 250 5 normal
      $code = $LASTEXITCODE
      Set-Content -LiteralPath "$prefix.exit" -Value $code -Encoding ascii
      if ($code -ne 0) { throw "本次实验失败 $prefix" }
    }
  }
} finally {
  Remove-Item Env:WATCH_MAIL
}
node scripts/report.mjs --directory .tmp/results
```

`--directory` 只查看新数据。确认所有批次、版本和口径后，`node scripts/report.mjs --collect .tmp/results` 会替换本机样本和性能分布。修改过代码、截图、测试入口或构建脚本后，应更新对应证据。发行验证运行 `npm.cmd run release`，包括重新构建和解压包复核。测试副本只使用本机模拟站点，不读取用户邮箱配置。

- `runs` 是按实际时间排序的主实验，`repeat` 为独立补充，`steady` 为连续监控，`control` 是独立短组资源复核，`ui` 为界面记录。`navigation` 为慢导航与重复点击记录，`interrupted` 为退出异常的原始观测。仅本轮出现相应失败才需把 `.info`、`.log`、`.memory` 和 `.jsonl` 原样放在 `interrupted/` 中，并用相同参数重新完成该批。测量目录里的 `.info` 包含当次输入及文件摘要，`.jsonl` 保存计时与计数。校验会检查批次顺序、重叠、锁写入、指令次数和网络时序。
- `memory` 各列为相对秒、累计 CPU 秒、私有内存 MiB、浏览器/渲染/GPU/其他进程的 CPU 和内存、系统 CPU 百分比、可用内存 MiB、进程数、挂钟毫秒、采样器 CPU 及浏览器设备模型服务统计。最后一项已计入其他进程，不重复相加。
- `stats.results` 表示终态存储调用完成。实际请求在 `stats.requests` 内按序号和单调时间记载。回环接收与关闭为 `receipts`、`cancelled`。不收集邮件参数和真实网页内容。

# AutoDL Watch 1.8.4 测试报告

2026 年 12 月 30 日，Windows 11 10.0.26300，Intel Core i5-12500H，Microsoft Edge 159.0.4402.78，Node.js 24.15.0，Python 3.12.3 与 psutil。见[原始观测](samples.json.gz)、[全部分位数](metrics.md)、[质量审计](audit.md)与[平台依据](research.md)。

## 测试对象

| 对象 | 标识 |
| --- | --- |
| 本地基线 | v1.8.0，提交 `394583b7ff0101241ddb620bee6e463672d0f485` |
| 基线安装包 SHA-256 | `1468fa52c11018f47b832367e208f6b6143f1865ce1a6028518431b0161df9da` |
| 新版 | v1.8.4，`src/` Git 树 `89d03088d4ef47d81e692da5b0b0550018a34804` |
| 后台脚本 SHA-256 | `50093ef8f758083e19d9b1830bc835aa8af41178412c945ae6cbdaa8da45abe6` |
| 安装包 SHA-256 | `39cbeb77a19305f930590e7404cee0cc16b360a4aacb139000ddea1d51826ae1` |

比较使用本地上次提交附带的安装包及本版安装包解压目录。采样器在临时副本上把站点替换为本机回环页，加入阶段计时。正式文件不带插桩。存档逐文件校验源码、构建、测量脚本和预览图。源码包摘要记录在本地提交信息中，避免在包内自引用。两次个人浏览器调试之间用过的 v1.8.3 仅作为实机慢路径样本和升级来源，不混入主实验。

## 个人 Edge 实机验收

只使用真实账号的非付费界面，未点击官网创建、开关机、扩容或修改源实例。以下为人工观察，未将个人截图、网页、订单、邮箱、凭据或访问参数写入样本包。

| 本机实测 | 观察 |
| --- | --- |
| 列表进入克隆页，单轮模拟 | 匹配至提交准备 145 毫秒，未提交 |
| 直接从克隆页模拟 | 181 毫秒，未提交 |
| 旧选机页持续模拟 | 179 毫秒，命中后结束，未提交 |
| 监控提醒 | 发现匹配库存，未执行点选和创建。侧栏显示已受理，本人收件箱出现对应时间和事件的新提醒 |
| 页面切换与恢复 | 升级后重新连接两张已打开的实例列表。测试结束后恢复原型号、卡数、间隔与时长，侧栏显示已自动保存。只关闭测试创建的选机页 |

三次均为 RTX PRO 6000 × 1、复制数据盘、同地区、网页每小时报价 9.88 元。v1.8.3 的一次同型号同卡数模拟为 5,527 毫秒，当时同时观察到新开的临时清单页。主机编号、入口、时间与系统负载可能不同。样本只能说明该次等待消失，不能推断真实订单受理速度或抢卡成功率。

本轮还在开发阶段验证过运行中来源禁用、文件存储页不刷新、切回列表自动绑定、两种复制方式、同机双卡、额外加载和可扩容下限。官网型号汇总有余量时，实际载入的 10 行也可能全部不可选。实机持续模拟缺货时从小窗暂停，检查次数停在 11。点「打开侧栏」看到同一读表时间与手动暂停。最终包对这两处控制做了隔离回放。

## 计时口径

- **匹配至提交准备**从后台收到包含可用行的本轮读表回信开始，包含候选判断、选机、官网账单稳定、费用及前台检查，截止于付费锁写入前。模拟无付费授权和提交凭据，计时后使用共用的只读检查确认同页结果，不点击创建。抢卡还需要核实授权、持久化并回读提交锁、再检查选中行和费用，才可能点击。
- **库存出现至创建**从回环网页修改库存开始，到该页测试按钮处理器被调用为止。含观察器、浏览器调度、进程通信、网页渲染、锁和检查。点击后的确认及网络受理分开记录。该指标只在隔离环境存在。
- **库存提醒**从回环网页修改数量至面板观察到已保存的结果，不含桌面、声音和邮件投递。监控只看可选库存与用户筛选，未核实迁移和报价。
- 25 秒只约束目标库存和报价。120 毫秒是点选后的账单稳定期，页面继续改写相关内容会延后读取。现有证据不足以安全删除该保护。来源只在启动时查一次。等卡期间本人需保持来源和磁盘不变、不从其他窗口或设备创建同类实例。未覆盖多设备竞争。

## 过期来源的隔离对照

同机交叉运行两对。将首份合成清单的导航起点提前 30 秒，若再次打开清单，页面会延迟填表和补齐配置容量。基线两次点选至模拟结果的中位数为 3,845 毫秒。新版两次为 152 和 160 毫秒，中位数 156 毫秒。新版仅在启动时读取原列表，没有命中后读盘、开表或关表操作。这里只证明删除跨页依赖的效果，不证明源实例在等待期间没有变化。

## 主要结果

主实验使用 47 个独立浏览器会话，按任务交叉交换运行顺序。每版每个表规模只有 8 个常规隔离创建样本。另有同一版本两种模式的专项对比，每种 16 次。下表按毫秒列出中位数，括号内为最大值。小样本的 P95、P99 很容易等于最大值。[完整分布](metrics.md)保留不利样本。

| 观测 | v1.8.0 | v1.8.4 |
| --- | ---: | ---: |
| 10 行到货至隔离创建 | 162.1（183） | 157.25（168.5） |
| 250 行到货至隔离创建 | 181.9（208） | 184.5（300.4） |
| 1,000 行到货至隔离创建 | 254.25（327.7） | 273.8（415.6） |
| 250 行到货至库存提醒状态 | 211.5（303.4） | 27.15（152.3） |
| 250 行已有库存，启动至单轮模拟结果 | 218.05（360） | 197.2（321.8） |
| 重开侧栏文档 | 25.6（54.1） | 22.3（29） |

**模拟与抢卡的可比性**　同一版、同一张 250 行合成表，首轮缺货，第二轮命中。持续模拟与隔离抢卡的提交准备中位数均为 150 毫秒，最大值分别为 177 和 256 毫秒。网页试选指令一致，最终只读检查与写锁并提交是不同操作。模拟不包括锁写入、最终派发和官网受理。

250 行监控任务的消息中位数从 10.5 条降至 6 条，消息字节从 66,202.5 降至 33,126，任务写入从 4 次降至 3 次。提醒语义已改变，不能把这段提速用于推断付费下单。常规 250 行及 1,000 行隔离创建主样本变慢，未获得所有场景都更快的证据。

## 资源与可重复性

160 轮每版各一次，250 行，实际加载 160 份选机文档。末轮额外读到一次库存变化。两次都是 161 次检查、160 次监控写入、零异常、零真实创建。基线使用会选机的提醒，新版用持续模拟。到货至点选从 34 毫秒变为 86 毫秒，到结果从 2,271 降至 317 毫秒，命中后源盘悬停由一次变为零。

| 全进程组 | v1.8.0 | v1.8.4 |
| --- | ---: | ---: |
| 墙钟秒 | 378.828 | 392.594 |
| 累计 CPU 秒 | 101 | 117.2969 |
| CPU 毫秒 / 轮，含冷启动 | 631.25 | 733.11 |
| 私有内存采样峰值 MiB | 619.32 | 594.01 |
| 系统 CPU 中位数 | 11.8% | 46.8% |
| 监控写入字节 | 4,325,601 | 4,317,601 |

进程组计算包括浏览器、GPU、渲染器、其他子进程和测试网页。内存每 0.5 秒采样，退出进程保留最后一次 CPU 观测。主实验按顺序运行，但与长测及部分功能验收共享系统。长测累计 CPU 增加约 16.1%，无法排除系统负载影响，也无法据此断言扩展没有退步。

[无并行验收的串行复核](metrics.md#串行交叉复核)按基线、新版、新版、基线运行，每批 8 个 250 行文档及另一个 8 单会话。读表进程组的累计 CPU 依次为 10.84、10.31、9.33、8.19 秒。两版各 16 单，匹配至提交准备中位数均为 140.5 毫秒，到货至模拟创建中位数 159.45 → 161.9 毫秒，最大值 190.1 → 231.9 毫秒。短批没有重现长测的增幅，仍不能排除长期退步。

## 回归与故障注入

- 325 项常规测试。包含时钟回拨、配置损坏、草稿乱序、权限变化、来源页面断连、目标库存或费用变化、锁读写失败、创建后断线和重启防重。另用虚拟时钟推进 24 小时，每秒一轮，截止后未补刷。虚拟时间不代表真实浏览器资源测试。
- 隔离 Edge 观察到后台实际回收并在约 50.3 秒后被重新唤醒。原列表卸载后监控仍能暂停和继续，没有重开清单。模拟断网进入退避，恢复后继续。目标页被卸载时暂停，重新激活后可继续。同一单轮模拟的加载超时与后续恢复依次为 PAUSED、READY。停止后闹钟与离屏文档均清理。
- 「读取当前页」在原标签内刷新。慢导航回环测试先看到等待提示，随后放行新文档，实例列表和选机页各加载两次，均含首次打开。重复点击无额外重载。切到不支持的页面未刷新，返回列表后旧提示消失。
- 两入口分别测试模拟与提醒。监控先缺货，再只给库存，不给报价，均只通知一次并建立音频文档。两次到货至状态写入可见均为 20 毫秒。模拟不发命中通知。两种测试均没有点击电源或创建。
- 按钮禁用期间不叠加刷新，加载遮罩中的临时库存无效。点选后掉卡进入退避。网页预选、晚到日费及整份账单替换后新增收费均在模拟创建前拦截。点击创建后或点击继续后报缺货的两组，测试页各点击创建一次，继续分别为零次、一次。结果保留为 VERIFYING，不重复下单。
- 邮件测试使用独立浏览器、回环地址和临时值。权限、CSP、配置隔离、慢权限检查、账号额度相关拒绝、429、超时和迟到响应均有检查。延迟权限检查 1,200 毫秒时测试服务观察到 4 个请求，最小间隔约 1,162 毫秒，取消 1 次。接口受理不等于送达。

## 悬浮窗与界面验收

共 200 个浅色与深色场景，含 60 个对话框场景。检查 260、320、370、400、520 像素宽度和不同高度、焦点、键盘、超长内容及横向溢出。额外验证 125%、150% 与还原缩放。脚本未报布局错误。人工检查了主界面、模拟结果、订单核对、邮件、筛选、更新和悬浮窗截图。未覆盖所有系统字体、辅助技术和硬件配置。

悬浮窗使用实际 Edge 输入验证展开、移动、折叠、恢复、暂停、隐藏和打开侧栏。验证了从列表原地切换到选机页后点击暂停与打开侧栏。退出原地址会移除浮窗。示例为[主界面](preview.png)、[订单](preview-order.png)、[窄栏](preview-narrow.png)、[邮箱](preview-dark.png)、[小窗](preview-mini.png)和[折叠条](preview-folded.png)，均使用测试数据。

窄屏验收中，Edge 在视口已经从 980 像素缩为 260 像素时仍可能短暂返回旧按钮位置。30 次切换中复现 1 次，横坐标从 724 更新到 205。测试会等到按钮中心落在新视口的小窗内再单击一次。调整后连续 30 次切换和 3 轮完整小窗测试均通过。扩展安装文件未变，性能样本保持原值。

## 版本更新验收

从 v1.7.0 正式版、v1.8.0 和 v1.8.3 的隔离副本分别升级到 v1.8.4。重载前可观察到旧后台，主动重载和下次冷启动后均是新后台，保留模拟待核对订单、身份信息、预设和用户设置。升级不重放创建。正式版查询使用固定 GitHub 地址，自动检查默认开启，用户已有关闭选择保持不变。仅发布最新正式版并附带正确安装文件后才会提示升级。

## 复跑与原始数据

Windows PowerShell 7、Node.js 和 Edge 即可构建及检查归档。重新采集 CPU 与内存另需 Python 与 psutil。命令在仓库根目录运行。只需要日常回归时运行 `npm.cmd run verify`，不会实际等 24 小时或重新采集浏览器长测。

```powershell
npm.cmd ci --ignore-scripts --engine-strict
npm.cmd run verify
node scripts/report.mjs --raw
node --import tsx scripts/measure.mjs dist 250 8 simulateWait
node --import tsx scripts/measure.mjs dist 250 8 normal
node --import tsx scripts/edge-check.mjs dist --recovery
node scripts/edge-email.mjs dist --lifecycle
```

在有基线提交的仓库里取回旧安装包。单独使用源码 ZIP 时请自行保留同摘要的基线，或只复算已有报告。不要传入个人浏览器目录。

```powershell
New-Item -ItemType Directory -Path .tmp/ref-zip, .tmp/results, .tmp/results/control, .tmp/mini
git archive --format=zip --output=.tmp/ref-zip/base.zip 394583b release/AutoDL-Watch-edge.zip
Expand-Archive .tmp/ref-zip/base.zip .tmp/ref-zip/package
Get-FileHash .tmp/ref-zip/package/release/AutoDL-Watch-edge.zip
Expand-Archive .tmp/ref-zip/package/release/AutoDL-Watch-edge.zip .tmp/reference
node --import tsx scripts/edge-upgrade.mjs .tmp/reference dist
$env:AUTODL_WATCH_PREVIOUS = (Resolve-Path .tmp/reference).Path
$env:AUTODL_WATCH_DAY = '1'
node --import tsx --test --test-name-pattern '升级存档|虚拟时钟' tests/worker.test.ts
Remove-Item Env:AUTODL_WATCH_PREVIOUS, Env:AUTODL_WATCH_DAY
```

**重采样。** 用空目录，保持电源、浏览器和机器负载尽量一致。归档含两版各一次 160 轮、47 组主实验与 8 组独立串行复核。便于复核，以下命令建议串行运行。本文基线长测取自本轮同机已解压的 v1.8.0，原始时间线保留该次格式。采样组内不得替换受测文件。若出现异常退出，保留失败原件，另用新目录重跑。

```powershell
python scripts/sample.py .tmp/results/initial-soak edge-check .tmp/reference 160 --lifecycle 250
python scripts/sample.py .tmp/results/final-soak edge-check dist 160 --lifecycle 250
python scripts/sample.py compare .tmp/results .tmp/reference dist review
node --import tsx scripts/edge-order.mjs dist --alerts > .tmp/results/alerts.jsonl
node --import tsx scripts/edge-order.mjs dist > .tmp/results/order.jsonl
node --import tsx scripts/edge-mini.mjs dist .tmp/mini > .tmp/results/mini.json
node --import tsx scripts/edge-check.mjs dist --refresh > .tmp/results/refresh.json
node --import tsx scripts/edge-ui.mjs dist .tmp/screens
Copy-Item -LiteralPath .tmp/screens/ui.json -Destination .tmp/results/ui.json
$d='.tmp/results/control'
$i=0
foreach ($side in 'before','after','after','before') {
  $i++
  $folder=if($side -eq 'before'){'.tmp/reference'} else {'dist'}
  foreach ($task in 'cycles','paid') {
    $prefix="$d/$i-$side-$task"
    if ($task -eq "cycles") {
      python scripts/sample.py $prefix edge-check $folder 8 --lifecycle 250 >"$prefix.log" 2>&1
    } else {
      python scripts/sample.py $prefix measure $folder 250 8 normal >"$prefix.log" 2>&1
    }
    $rc=$LASTEXITCODE
    Set-Content -LiteralPath "$prefix.exit" -Value $rc -Encoding ascii
    if ($rc){Get-Content -Encoding utf8 "$prefix.log" -Tail 9;throw 'isolated comparison failed'}
    $mem=Get-Content "$prefix.memory" -Tail 1|ConvertFrom-Json
    "$i $task $side CPU $($mem[1]) wall $($mem[0])"
  }
}
node scripts/report.mjs --directory .tmp/results
```

仅当需要替换归档且已检查完当前预览图时运行 `node scripts/report.mjs --collect .tmp/results`。随后执行 `node scripts/report.mjs --check` 与 `npm.cmd run release`。发行脚本校验文件列表、解压内容和实际运行。复算只检查已有样本，无法替代官网实测。

所有付费按钮测试均限定在回环夹具。`node scripts/edge-updates.mjs dist --github` 是独立的公开版本查询，`--github-download` 另下载公开安装包比对，不安装、不发布。没有实测真钱创建、扣费、服务端延迟、数据复制结果或多日连续运行。

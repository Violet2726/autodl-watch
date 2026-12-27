# AutoDL Watch · AutoDL 选机助手

**1.0.10** ｜ Windows 10 / 11 · Microsoft Edge · Manifest V3

在已登录的 AutoDL 网页中为已关机的普通容器寻找同地区主机。按网页顺序选择第一台符合条件的主机，核对源 ID、GPU、空闲卡数、数据盘和报价。

## 安装和第一次运行

1. 解压 [Edge 扩展 ZIP](release/AutoDL-Watch-edge.zip)，保留解压目录。已有项目也可直接使用 [dist](dist)。
2. 打开 `edge://extensions`，开启开发人员模式，点「加载解压缩的扩展」，选择直接包含 `manifest.json` 和 `worker.js` 的目录。
3. 刷新已打开的 AutoDL 页面。登录后保留「容器实例」列表，点工具栏中的助手图标，选择来源和 GPU，先点「开始模拟（仅一轮）」。已在克隆页时可直接接管该页。

| 模式 | 无匹配 | 匹配并通过核对 |
| --- | --- | --- |
| 模拟检查（默认） | 一轮结束 | 准备表单，不创建 |
| 监控提醒 | 持续等卡 | 停止刷新并提醒，由用户决定是否创建 |
| 单次抢卡（付费） | 默认持续等待，也可只查一轮 | 仅在本次明确授权后尝试创建并开机 1 台 |

模拟完成或提醒命中后可直接开始下一轮。主机表没有返回行时会单独提示，避免把加载中的空表当成缺货。展开上次结果查看核价详情。遇到待核对订单时仍可配置、模拟和提醒，进一步付费需先核实原订单。

**单次抢卡按开机时平台价扣费至关机，没有价格上限。** 等卡时长不控制关机。授权包括自动通过已识别的兼容性提示或与本单完全一致的费用明细，最多点击一次「继续」。未识别的内容需本人处理。请先确认平台允许监测频率和自动下单，并确认镜像兼容。

**更新前先核实订单并停止监控。** 在原安装路径覆盖文件，重新加载扩展，再刷新 AutoDL 标签页。结果未知时不要卸载、清空数据、换目录重装或重新下单。只有官网能证明订单受理、实例可用及磁盘复制完成。

[使用说明](docs/user-guide.md) · [故障排查与维护](docs/maintenance.md) · [网页依据](docs/research.md) · [架构](docs/architecture.md) · [测试报告](docs/test-report.md)

## 开发与发行

[源码 ZIP](release/AutoDL-Watch-source.zip) 含源码、文档、测试、依赖锁和脚本。解压后先运行 install.cmd，再运行 build.cmd 或 release.cmd。使用 Node.js 24、npm、Windows PowerShell 和 Microsoft Edge。源码根目录不能直接加载。

| 双击执行 | 对应命令 | 用途 |
| --- | --- | --- |
| install.cmd | `npm.cmd ci --no-fund --no-audit` | 安装锁定的开发依赖 |
| build.cmd | `npm.cmd run build` | 类型检查，生成 dist |
| test.cmd | `npm.cmd run verify` | 构建、自动化测试与静态检查 |
| release.cmd | `npm.cmd run release` | 完整验证、生成和解压比对两份 ZIP，在隔离 Edge 中验证加载和模拟流程 |

构建后可运行 `npm.cmd run benchmark` 测量本机模拟网页，或运行 `node --import tsx scripts/edge-check.mjs dist --recovery` 验证浏览器后台、断线、休眠标签和提醒。测试服务器只在测试期间监听本机回环地址。正式扩展不需要 Node.js、Python 或后台服务，仅操作官网可见 DOM，不调用 AutoDL 业务 API，不读取 Cookie、密码，不上传配置和日志。

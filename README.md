# <img src="src/icon.svg" width="38" height="38" alt=""> AutoDL Watch

**在 Edge 侧栏给已关机的 AutoDL 实例找同区空闲 GPU。** 可以先模拟核价，也可以等到有卡时再提醒。仅在本人授权后，才会尝试付费克隆。

**[下载正式版扩展](https://github.com/Violet2726/autodl-watch/releases/latest/download/AutoDL-Watch-edge.zip)**　[正式版源码](https://github.com/Violet2726/autodl-watch/releases/latest/download/AutoDL-Watch-source.zip)　[发布说明](https://github.com/Violet2726/autodl-watch/releases/latest)　[使用指南](docs/user-guide.md)　[测试报告](docs/test-report.md)

v1.7.0 · Windows 10 / 11 · Microsoft Edge · [MIT](LICENSE) · 非官方项目

**打开侧栏就会自动读取。** 需要更新官网数据时，点一次「读取当前页」。若网页正在加载，扩展会等待新页面并接着读取，无需重复刷新。安装或更新前已经打开的旧网页可能需要点一次该按钮。

**模拟和提醒会在来源核实后再确认目标仍可选。** 期间掉卡、已经改选或出现额外费用时不会报告命中。订单结果不明时，只能核对，禁止自动重提。

上方链接指向 GitHub 最新正式版，可能与这份说明对应的本机测试版不同。完整仓库的 `release/` 存放发行包，`dist/` 可直接加载。仅下载源码 ZIP 时需先构建。需要测试主分支时，可单独下载 [main 扩展](https://github.com/Violet2726/autodl-watch/raw/refs/heads/main/release/AutoDL-Watch-edge.zip) 或 [main 源码](https://github.com/Violet2726/autodl-watch/raw/refs/heads/main/release/AutoDL-Watch-source.zip)。

**检查新版本**可点侧栏顶部的版本号。自动检查默认关闭，开启后在空闲时打开侧栏，每 24 小时最多自动查一次。发现新版会出现提示，可查看更新内容、下载扩展包。不会自动安装或打断任务。[检查与升级步骤](docs/user-guide.md#检查新版本)

**已有安装升级**时，请先核对订单、停止监控、覆盖原目录，再去 `edge://extensions` 点击原扩展的「重新加载」。回到容器实例列表，点「读取当前页」。单独覆盖文件再重启浏览器仍可能运行旧后台，不要卸载或重复安装。

## 适合谁

原实例里的环境已经配好，关机后原主机没有空闲卡，希望通过官网的「克隆实例」换台主机接着跑。扩展只支持**普通容器、同地区、按量计费、不扩容**。它不重试原机开机，不从零租用，也不能恢复已释放的实例。

## 第一次使用

1. 解压 **`AutoDL-Watch-edge.zip`** 到固定目录。如果下载链接打不开，进入[最新正式发布页](https://github.com/Violet2726/autodl-watch/releases/latest)，在 Assets 下点同名附件。
2. 在 Edge 地址栏输入 `edge://extensions`，开启「开发人员模式」，点「加载解压缩的扩展」，选择直接包含 `manifest.json` 和 `worker.js` 的目录。
3. 登录 AutoDL，打开[容器实例](https://www.autodl.com/console/instance/list)。在工具栏的「扩展」里点 **AutoDL Watch**。网页在安装前已打开时，点一次「读取当前页」即可。
4. 选择已关机的源实例，核对完整 ID。默认克隆系统盘和数据盘，只需要系统盘时取消「同时复制数据盘」。选好 GPU 型号与卡数，点「开始模拟（仅一轮）」。
5. 打开「主机」查看逐行匹配结果。若已经在克隆页，侧栏会自动读取，来源、地区和磁盘复制选项随网页确定。

侧栏自动记住最近一份有效草稿。重开时按账号、源 ID、地区和已知来源规格恢复。原来源不可用时会提示重新选择。监控许可与付费勾选不会保存。

需要改 CUDA、驱动或运行参数时，点对应的摘要。信封管理邮箱，问号打开使用说明、隐私和数据管理。按 Esc 关闭卡片。出现需人工处理的异常或订单时，优先显示任务状态。

<img src="docs/preview.png" width="340" alt="浅色侧栏，已恢复来源、型号与筛选条件。"> <img src="docs/preview-dark.png" width="340" alt="深色侧栏中的独立邮箱设置。">

*使用隔离 Edge 渲染本版侧栏，实例、库存和报价均为本机测试数据。*

## 选择运行模式

| 模式 | 没有匹配 | 符合条件时 |
| --- | --- | --- |
| 模拟检查（默认） | 一轮结束 | 选机并核价，不提交 |
| 监控提醒 | 在设定时限内继续等待 | 停止刷新，尝试发送桌面通知和提示音，由本人决定是否创建 |
| 单次抢卡（付费） | 默认持续等待，可选只查一轮 | 授权后按平台价最多尝试创建并开机 1 台 |

扩展只读网页已加载的主机行，按网页顺序选第一台配置符合、单卡现价可核实的主机，不按价格排序。多种型号满足其一即可，卡数须在同一台主机上满足。默认不指定最低 CUDA 或驱动版本，有镜像要求时再点「高级筛选」。网页 CUDA 表示驱动支持能力，不能证明镜像内安装的版本。

> [!IMPORTANT]
> 请先核实 [AutoDL 服务协议](https://www.autodl.com/docs/agreements/) 及操作许可，确认平台允许监测、所选频率或自动下单后再启用相应操作。扩展不提供平台授权，也不能保证有卡。持续等卡需保留 Edge、实例列表和克隆页。若浏览器已卸载完整后台清单，每个任务最多在原窗口补开一个后台列表进行复核。电脑休眠或浏览器关闭时无法监测。

## 可选邮箱提醒

点击侧栏顶部的**信封**。此设置默认关闭，对本机当前扩展安装的所有任务生效，桌面通知和声音仍可独立使用。

首次打开时，按卡片上的三个步骤配置。已有服务和模板可直接复制对应编号。

1. **发件服务**。在 [EmailJS](https://dashboard.emailjs.com/admin) 连接自己的邮箱，复制 Service ID。
2. **邮件模板**。在[模板页](https://dashboard.emailjs.com/admin/templates)固定收件人为本人，点侧栏的复制按钮填写主题 `AutoDL Watch · {{title}}` 和正文 `{{message}}`，保存后复制 Template ID。
3. **账户公钥**。在 [Account → General](https://dashboard.emailjs.com/admin/account) 复制 Public Key。请勿填写私钥、邮箱密码或 SMTP 授权码。

点「保存并启用」，按需允许访问 EmailJS。设置保存在浏览器本机。点「发送测试邮件」才会试发，显示「已受理」后请检查收件箱。[首次配置说明](docs/user-guide.md#首次设置)

监控命中、订单待核对和持续任务异常暂停会尝试发信。订单提醒遇到本地短间隔会先等一次。服务限流、超时或断网时不重发。模拟、缺货、临时退避及手动暂停或停止不发信。无法用邮件判断实例是否可用或迁移是否完成。

[免费计划](https://www.emailjs.com/pricing/)目前提供每月 200 次请求。使用个人发件服务时还须遵守其自身限制。项目无需自建服务器、共享账号或新增运行依赖。[详细配置和隐私](docs/user-guide.md#邮箱提醒)

## 费用和订单

> [!WARNING]
> **单次抢卡按开机时平台价计费至关机。** 报价可能变化，扩展不能锁价。停止监控、关闭浏览器和达到时限都不会关机。用完请到官网关机并核对[计费规则](https://autodl.com/docs/price/)。

- 按网页顺序选机。创建前核实单卡现价乘卡数与整机配置费完全一致，日费为零。变价会重新核对。请让选机页保持前台。
- 复制数据盘时会读取源实例「查看详情」中的配置容量，只选免费数据盘能容纳该容量的目标。选机后再查源盘，容量变化时不会报告可迁移或自动提交。不自动扩容或开启稀疏文件优化。数据盘复制进度需在官网单独核实。
- 仅自动通过一次[已识别的 GPU 兼容提示](docs/research.md#创建确认与结果)。费用弹窗和未知提示请在官网核对。点击创建本身就可能产生费用。
- 结果不明时保留记录，阻止本安装再次付费。请先[核对官网订单和新实例](docs/user-guide.md#核对结果)。创建、可用和复制完成需分别确认。重要数据请独立备份。
- 待核对订单不受关闭侧栏、修改条件或邮箱设置影响。不要清除扩展数据或用其他副本尝试重复提交。

## 隐私和反馈

扩展只在 `https://www.autodl.com/*` 读页面和操作控件，复用浏览器登录状态，不读取密码或登录 Cookie，不调用 AutoDL 业务 API。默认本地运行，无遥测。手动检查或开启自动检查时只向 GitHub 查询公开的正式版信息，不附加账号或任务数据。仅在主动启用邮箱后，发信时向 EmailJS 提交所配的服务、模板、公钥和必要的提醒内容。[权限与本地数据](docs/user-guide.md#隐私)

顶部问号内的 GitHub 按钮会在后台新标签页打开本仓库。遇到问题可先看[故障排查](docs/maintenance.md)，或在 [Issues](https://github.com/Violet2726/autodl-watch/issues) 提供版本、模式、所在页面、操作步骤、预期和实际结果。请去除账号、实例 ID、完整网址、凭据和订单信息。涉及扣费时，先在 AutoDL 核对并联系平台客服。

## 开发和许可

推荐 Node.js 24.15 或更高的 24.x、npm、Windows PowerShell 和 Edge。运行 `install.cmd` 安装锁定依赖。普通使用者只需扩展包。

| 命令 | 用途 |
| --- | --- |
| `build.cmd` | 类型检查并构建可加载的 `dist` |
| `test.cmd` | 构建、自动化测试与静态检查 |
| `release.cmd` | 完整校验、打包、解压比对及隔离 Edge 模拟验收 |

`main` 和拉取请求的 Windows 检查还会运行依赖审计，并核对 `dist/` 和 `release/` 与当前提交是否一致。[发行复核](docs/maintenance.md#发行复核)

[性能分布](docs/metrics.md) · [质量审计](docs/audit.md) · [架构](docs/architecture.md) · [网页适配](docs/research.md) · [维护指南](docs/maintenance.md#网页适配)

Copyright © 2026 Violet2726，按 [MIT 许可证](LICENSE) 分发。[GitHub 标志](https://brand.github.com/foundations/logo) 属于 GitHub, Inc.，仅用于链接项目仓库。各平台名称及标志归各自权利人所有。

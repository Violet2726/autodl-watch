# AutoDL Watch · AutoDL 选机助手

**1.0.7** ｜ Windows 10 / 11 · Microsoft Edge · Manifest V3

在已登录的 AutoDL 网页中，为已关机的普通容器寻找同地区主机。按网页顺序选择第一台符合条件的主机，复核源 ID、库存、规格、复制选项和费用。安装后不需要启动服务。

| 模式 | 命中后 |
| --- | --- |
| 模拟检查（默认） | 选机并核价，完成一轮后停止，不点击创建 |
| 监控提醒 | 备好表单并提醒，由用户在官网决定是否创建 |
| 单次抢卡 | **真实付费**。默认持续等卡，明确授权后最多尝试创建并开机 1 台。也可选择只查一轮 |

单次抢卡不设价格上限。网页报价供核对，按开机时平台价计费至关机。任务时长只限制等卡时间。授权后，助手在本次创建弹框中自动点击一次「继续」，**不判断正文，费用和兼容性提示也会通过**。请提前确认镜像兼容并接受按量计费规则。使用连续监测或自动下单前，请确认平台允许相关操作及频率。

## 安装

1. 解压 [Edge 发行包](release/AutoDL-Watch-edge.zip)，保留解压目录。已有本地项目也可直接使用 [dist](dist)。
2. 在 `edge://extensions` 开启开发人员模式，选择「加载解压缩的扩展」，指向直接包含 `manifest.json` 的扩展目录。
3. 刷新 AutoDL 实例列表和克隆页，打开扩展侧边栏。推荐从已打开的克隆页开始，保留同账号实例列表，先模拟一次。

**更新时请在原安装路径覆盖文件并重新加载。** 不要删除扩展、清空本地存储或安装第二份绕过待核对订单。先在官网核实上次结果。点击创建、平台受理、新 ID 出现、实例可用和磁盘复制完成各有不同含义。

[安装与操作](docs/user-guide.md) · [常见问题与维护](docs/maintenance.md) · [网页依据](docs/research.md) · [架构](docs/architecture.md) · [测试范围](docs/test-report.md)

## 开发与发行

[完整源码 ZIP](release/AutoDL-Watch-source.zip) 包含源码、测试、文档、依赖锁和脚本，解压后使用 Node.js 24、npm、Windows PowerShell 和 Edge。不要将源码根目录作为扩展加载。

| 双击执行 | 命令 | 用途 |
| --- | --- | --- |
| install.cmd | `npm.cmd ci` | 按锁文件安装开发依赖 |
| build.cmd | `npm.cmd run build` | 类型检查并生成 dist |
| test.cmd | `npm.cmd run verify` | 构建、自动化测试、清单与静态检查 |
| release.cmd | `npm.cmd run release` | 完整验证、打包、解压比对、隔离 Edge 加载检查 |

运行时不调用 AutoDL 业务 API，不读取 Cookie 或密码。任务、日志、预设和页面摘要只保存在本机。

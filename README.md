# AutoDL Watch

**AutoDL 选机助手** · Microsoft Edge 侧边栏扩展 · Windows 10 / 11

为已关机的 AutoDL 普通容器寻找同地区的空闲 GPU 主机。选择源实例和目标 GPU 后，助手按网页顺序匹配首台符合条件的主机，核对库存、磁盘和整机报价。

**[下载 Edge 扩展](https://github.com/Violet2726/autodl-watch/releases/download/v1.0.10/AutoDL-Watch-edge.zip)** · [下载源码](https://github.com/Violet2726/autodl-watch/releases/download/v1.0.10/AutoDL-Watch-source.zip) · [v1.0.10 发行说明与校验值](https://github.com/Violet2726/autodl-watch/releases/tag/v1.0.10)

## 快速开始

1. 解压 `AutoDL-Watch-edge.zip` 到固定目录，保留解压后的文件。
2. 打开 `edge://extensions`，开启「开发人员模式」。点击「加载解压缩的扩展」，选择直接包含 `manifest.json` 和 `worker.js` 的目录。
3. 登录 AutoDL，打开[容器实例列表](https://www.autodl.com/console/instance/list)。安装前已打开的网页需要刷新。点击工具栏中的「AutoDL 选机助手」。
4. 选择已关机的源实例，核对完整 ID，设置 GPU 型号、卡数及是否复制数据盘。点击「开始模拟（仅一轮）」检查表单和报价。

已打开克隆选机页时，侧栏自动读取该页。来源、地区和数据盘复制选项跟随网页。如需修改复制选项，请从实例列表重新进入。

## 运行模式

| 模式 | 暂无匹配 | 找到合格主机 |
| --- | --- | --- |
| 模拟检查（默认） | 检查一轮后结束 | 选中主机并核价，不提交 |
| 监控提醒 | 持续等卡 | 停止刷新并提醒，由本人决定是否创建 |
| 单次抢卡（付费） | 默认持续等卡，也可只查一轮 | 经本次授权，最多尝试创建并开机 1 台 |

助手只检查网页已加载的主机行。所需 GPU 必须在同一台主机上。默认最低 CUDA 为 13.0，按版本号比较。网页显示的是驱动支持能力，请另行确认镜像兼容性。

持续等卡时请保持 Edge、实例列表和选机页打开。默认在每轮读表结束后等待 1 秒再刷新。实际周期还包含网页加载和筛选时间。请先查阅[平台服务协议](https://www.autodl.com/docs/agreements)，确认平台允许所选频率及自动操作。

## 费用与订单

> [!WARNING]
> **单次抢卡按开机时平台价计费，不设价格上限。** 停止任务或到达等卡时限不会关机。请在 AutoDL 管理已创建的实例，并核对[计费规则](https://www.autodl.com/docs/price/)。

- 付费前核对账号、来源、主机、规格、整机小时费、零日费和零扩容。仅对本单已识别的兼容提示或完全匹配的费用明细自动继续一次。
- 结果不明时保留订单记录，禁止重复付费。仍可配置、模拟和使用监控提醒。请按[核对结果](docs/user-guide.md#核对结果)处理。
- 更新前先核实未完成订单并停止监控。在原安装目录覆盖文件，重新加载扩展并刷新 AutoDL 页面。不要通过清除数据或重装解除订单保护。

## 运行与隐私

扩展复用 Edge 中的登录状态，仅在 `https://www.autodl.com/*` 操作网页。配置、任务和日志保存在本机。扩展不调用 AutoDL 业务 API，不读取登录 Cookie 或密码，不上传用户数据。安装使用无需额外后台服务。

## 开发与验证

源码包包含 TypeScript 源码、依赖锁、测试和构建脚本。推荐使用 Node.js 24、npm、Windows PowerShell 和 Microsoft Edge。先运行 `install.cmd`，再按需执行以下脚本。

| 脚本 | 用途 |
| --- | --- |
| `build.cmd` | 类型检查并生成可加载的 `dist` 目录 |
| `test.cmd` | 构建、自动化测试和静态检查 |
| `release.cmd` | 完整验证、生成两份 ZIP、解压比对并在隔离 Edge 中检查加载和模拟流程 |

[使用指南](docs/user-guide.md) · [故障排查与维护](docs/maintenance.md) · [架构](docs/architecture.md) · [网页适配](docs/research.md) · [测试报告](docs/test-report.md)

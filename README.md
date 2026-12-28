# DSH Desks

简体中文 | [English](README.en.md)

DeepSeek Harness 桌面端的四个插件：**会话台、评审台、用量台、权限台**。可以一次全部安装，也可以只安装其中一个。

![审批一条命令后，依次查看任务结果、代码改动和用量](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/docs/media/demo.zh.gif)

## 安装

打开“插件”→“添加插件”，输入 `dsh-desks`，点击“安装”，再点击“立即启用”。四个台会一起安装。

只安装其中一个时，输入对应的包名：

| 插件 | 输入的包名 | 功能 |
|---|---|---|
| 会话台 | `dsh-session-desk` | 整理和查找会话，把工作区文件恢复到某一轮开始前或从该处分叉会话，重新生成，完成或出错时通知 |
| 评审台 | `dsh-review-desk` | 查看、评论、回退和提交代码改动，审阅计划，发布网页 |
| 用量台 | `dsh-usage-desk` | 模型设置，Token 和费用统计，余额与额度，上下文分析 |
| 权限台 | `dsh-guard-desk` | 审批规则，DSH 数据和工作区保护，MCP 工具管理，代码模式和全开模式 |

每项功能在“插件”页单独一行，不需要的可以停用。停用后恢复 DSH 原有的界面。更新时在插件详情页点击“更新”。

已安装某一个、需要全部安装时，直接安装 `dsh-desks`，原来安装的可以保留，见[同时启用合集和单个台](docs/installation.md#同时启用合集和单个台)。

安装过旧版工作台（`@miint-sunny/dsh-workbench` 或它的小包）的，先卸载旧版再安装本插件，见[安装和升级说明](docs/installation.md#从旧版工作台切换过来)。

## 会话台

<img src="https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-1.zh.webp" alt="一轮结束时的任务清单、改动、新会话提议和下一步选项" width="600">

一轮结束时列出任务清单和要决定的事，适合另开会话的工作给出“新会话提议”。会话可以设置标签、查找；“检查点”能把工作区文件恢复到某一轮开始前，也能从该处分叉会话。[详细说明](docs/session-desk.md)

## 评审台

<img src="https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-review-desk/screenshots/review-1.zh.webp" alt="代码评审面板和行评论" width="480">

在右侧栏查看改动，按范围、整个文件或单处改动暂存和回退，提交和推送，按行写评论发给模型。计划全文直接显示在对话中，HTML 可以发布成带版本的本机页面。[详细说明](docs/review-desk.md)

## 用量台

![用量主页](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-usage-desk/screenshots/usage-1.zh.webp)

按会话日志统计 Token 和估算费用，查询部分提供商的余额和额度，查看上下文构成。另外替换“设置 → 模型”页，可选在会话空闲时自动压缩。[详细说明](docs/usage-desk.md)

## 权限台

<img src="https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-1.zh.webp" alt="审批卡" width="640">

DSH 默认在沙箱中直接运行命令，放宽权限时才请求审批。若其他插件为简单 bash 命令请求人工审批，可将核验通过的命令许可存为审批规则，供同一项目和目录下的其他会话使用。智能体要改动 DSH 的会话和存储数据、移动或删除工作区文件夹时先请求审批；完全权限下和子智能体中直接阻止。另有工作区文件夹和权限、MCP 工具管理、项目记忆、代码模式和全开模式。[详细说明](docs/guard-desk.md)

## 系统要求

- DeepSeek Harness 桌面端 `>=0.3.0-rc.1 <0.5.0-0`，在范围外的版本上插件不加载。
- 已在 0.3.0-rc.5 和 0.4.0-rc.1 的独立测试环境中验证。
- 当前版本尚未在 Windows 上验证。
- “运行时防止休眠”只支持 macOS，“审批规则”需要 macOS 或 Linux。
- 按 Git 范围查看变更、暂存、提交和推送需要本机安装 Git。没有 Git 时仍可查看和回退每轮改动。

## 联网和本机数据

插件不收集和上报使用数据。插件的数据保存在本机的 `$DSH_HOME/dsh-workbench/`，卸载后保留。

插件主要在这些时候联网：查询余额和额度、汇率、模型能力数据，点击“检查连接”“获取可用模型”，推送代码，打开插件详情页时加载说明里的图片，以及预览的网页引用了外部资源时。生成标题、压缩等功能会请求模型，自行配置的 MCP 服务器等按各自的方式联网。全部地址、是否带密钥和关闭方法，见[联网和本机数据](docs/network.md)。

## 限制

- 部分功能依赖 DSH 的页面结构，DSH 升级后可能暂时不生效。
- “DSH 数据和工作区保护”用于防止误操作，无法防止有意绕过。
- 检查点不保存扩展属性和硬链接关系，不能代替备份。
- 费用是估算值，可能和账单不同。

## 参与贡献

依赖安装、构建和不启动本机 DSH 应用的测试方法见[开发和测试说明](CONTRIBUTING.md)（[English](CONTRIBUTING.en.md)）。提交 PR 时会在 GitHub 上运行完整测试。

## 许可证

MIT，见 [LICENSE](LICENSE)。来自其他项目的代码和数据见 [NOTICE](NOTICE)。

## 问题反馈

在 [GitHub Issues](https://github.com/Miint-Sunny/dsh-desks/issues) 报告问题。更新内容见 [CHANGELOG](CHANGELOG.md)，可调整的设置见[配置说明](docs/configuration.md)。

觉得有用，可以点 star。

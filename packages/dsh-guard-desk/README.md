# 权限台（dsh-guard-desk）

[English](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-guard-desk/README.en.md)

管理 DSH 中模型能做什么：审批规则、DSH 数据和工作区保护、工作区文件夹和权限、MCP 工具和预设。

![审批卡，含允许、拒绝、当前会话内允许按钮和补充说明输入框](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-1.zh.webp)

## 安装

在 DSH 桌面端打开“插件”→“添加插件”，输入 `dsh-guard-desk`，点“安装”，再点“立即启用”。更新时在插件详情页点“更新”。四个台一起安装时输入 `dsh-desks`。

## 功能

每项功能在“插件”页单独一行，可以分别启用或停用。

- **审批规则**。DSH 默认在沙箱中直接运行命令，放宽权限时才请求审批。“当前会话内允许”只对当前会话生效。若其他插件为简单 bash 命令请求人工审批，可将核验通过的命令许可存为审批规则，供同一项目和目录下的其他会话使用。涉及删除或强制覆盖的旧规则不再自动允许。

  ![审批规则页，列出已保存的规则](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-3.zh.webp)
- **DSH 数据和工作区保护**：改动 DSH 的会话和存储数据、移动或删除工作区文件夹前要求审批；完全权限下和子智能体中直接阻止。

  ![对话中一条删除 DSH 数据的命令被拦截，显示原因](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-2.zh.webp)
- **工作区文件夹和权限**：添加子文件夹和外部文件夹并设置能否写入，更换工作区主文件夹。
- **工作区信任**：默认停用。只对打过补丁的 dsh-better-sidebar 0.34.0 有效，补丁和用法见仓库 [docs/workspace-trust.md](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/workspace-trust.md)。
- **MCP 工具管理**：按项目或会话隐藏 MCP 工具，查看工具调用。
- **项目记忆**：模型读取和整理当前项目中已验证的事实。
- **代码模式和全开模式**：添加两个预设。共享 MCP 和代码导航（LSP）在 profile 的 `cordis.patch.yml` 中配置；LSP 所需的包只能用命令行安装，见[配置说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/configuration.md#lsp)。
- **按需加载工具**：代码模式先提供常用工具，其余由模型搜索后加载。

在“审批规则”一行打开“配置”，可以修改审批规则、MCP 工具管理和项目记忆共用的预设排除名单。默认排除 `whale` 和 `whale-*`。清空后，各行单独配置的排除项仍然有效。

## 联网和读写

- 插件本身不向外部地址发送请求。打开本页时，DSH 会从 `raw.githubusercontent.com` 加载图片。配置的 MCP 服务器和语言服务器按各自的方式运行和联网。
- 规则、记忆和设置保存在 `$DSH_HOME/dsh-workbench/`。选“当前会话内允许”时，命令原文也保存在这里；带密码或令牌的命令建议每次选“允许一次”。
- 更换主文件夹会改写 DSH 的会话记录和工作区登记，不移动或复制文件夹中的文件。
- 项目记忆、审批说明和两个预设为模型添加工具或提示词。审批卡中填写的补充说明会发给模型。

## 使用要求和限制

- DSH 桌面端 `>=0.3.0-rc.1 <0.5.0-0`；已在 0.3.0-rc.5 和 0.4.0-rc.1 的独立测试环境中验证。
- 当前版本尚未在 Windows 上验证。
- 审批规则需要 macOS 或 Linux。
- DSH 数据和工作区保护用于防止误操作，无法防止有意绕过。
- 文件夹权限只限制写入，不限制读取。
- 更换主文件夹需要退出 DSH。迁移前自动备份，默认 30 天内可撤销，迁移后新增的消息会保留；原有日志被改写、会话目录中出现其他文件，或工作区登记、插件数据与迁移记录冲突时，可能无法撤销。
- 使用过代码模式或全开模式的会话，在卸载权限台后无法打开，重新安装后恢复。默认预设为这两个模式之一时，卸载前先改回标准模式。
- 不能与旧版工作台（整包或旧小包）同时启用，需先在“插件”页卸载旧版，见[安装和升级说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.md)。

## 详细说明

默认值、完整限制和撤销方法见[权限台详细说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/guard-desk.md)。问题反馈：[GitHub Issues](https://github.com/Miint-Sunny/dsh-desks/issues)。

## 许可证

MIT，见 [LICENSE](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-guard-desk/LICENSE)。

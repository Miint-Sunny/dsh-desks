# DSH Desks（dsh-desks）

[English](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-desks/README.en.md)

一次安装会话台、评审台、用量台和权限台四个 DSH 桌面端插件。

![演示：审批一条命令后，依次查看任务结果、代码改动和用量](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/docs/media/demo.zh.gif)

## 安装

在 DSH 桌面端打开「插件」→「添加插件」，输入 `dsh-desks`，点「安装」，再点「立即启用」。更新时在插件详情页点「更新」。

已经单独安装的台可以保留。合集和单个台可以分别更新或卸载。如果 DSH 提示重启，请先重启再操作。两者都启用时，重复的功能只运行一次，开关会变灰。要调整这些开关，先停用单独安装的台。详见[安装和升级说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.md#同时启用合集和单个台)。

## 包含的插件

每项功能在「插件」页单独一行，可以分别启用或停用。

- [会话台](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/session-desk.md)（`dsh-session-desk`）：任务清单和下一步选项、新会话提议、提问记录、回复选中文字、会话整理、待处理会话、会话内查找、轮次导航、会话标题、会话快捷键、命令面板、检查点、重新生成和编辑消息、系统通知、运行时防止休眠、插件任务退出确认。
- [评审台](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/review-desk.md)（`dsh-review-desk`）：代码评审、计划全文、提交和变更请求命令、网页发布、浏览器视口尺寸。
- [用量台](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/usage-desk.md)（`dsh-usage-desk`）：模型设置、切换模型提示、OpenCode 会话请求头、用量主页、余额与额度、上下文分析、空闲自动压缩。
- [权限台](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/guard-desk.md)（`dsh-guard-desk`）：审批规则、DSH 数据和工作区保护、工作区文件夹和权限、工作区信任、MCP 工具管理、项目记忆、代码模式和全开模式、按需加载工具。

## 联网和读写

合集本身不带代码。各台访问的地址、读写的文件见各自的详细说明。打开本页时，DSH 会从 `raw.githubusercontent.com` 加载图片，不带密钥。插件数据保存在 `$DSH_HOME/dsh-workbench/`。

## 使用要求和限制

- DSH 桌面端 `>=0.3.0-rc.1 <0.4.0-0`；已在 0.3.0-rc.4 和 0.3.0-rc.5 的独立测试环境中验证。
- 当前版本尚未在 Windows 上验证。
- 不能与旧版工作台（整包或旧小包）同时启用，需先在「插件」页卸载旧版，见[安装和升级说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.md)。
- 检查点恢复、代码评审回退和更换工作区主文件夹会改动文件或 DSH 数据，使用前请阅读对应的详细说明。

问题反馈：[GitHub Issues](https://github.com/Miint-Sunny/dsh-desks/issues)。

## 许可证

MIT，见 [LICENSE](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-desks/LICENSE)。

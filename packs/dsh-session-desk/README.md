# 会话台（dsh-session-desk）

[English](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-session-desk/README.en.md)

在 DSH 桌面端整理、查找会话，恢复到某条消息之前，重新生成回复，在会话完成或出错时接收通知。

![一轮对话结束时，对话末尾依次显示任务清单、文件改动、新会话提议和下一步选项](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-1.zh.webp)

## 安装

在 DSH 桌面端打开“插件”→“添加插件”，输入 `dsh-session-desk`，点“安装”，再点“立即启用”。更新时在插件详情页点“更新”。四个台一起安装时输入 `dsh-desks`。

## 功能

每项功能在“插件”页单独一行，可以分别启用或停用。

- **任务清单和下一步选项**：运行中显示任务清单；需要决定时，在这一轮末尾显示问题和选项。
- **新会话提议**：模型提议另开会话，默认确认后新建；本轮唯一一条用户消息明确要求另开会话，且工作区、权限和其他选项通过核验时，可以直接新建。
- **提问记录**：提问在 DSH 官方面板回答，对话中保留问题和答案。
- **回复选中文字**：选中回答中的文字后直接回复。
- **会话整理**：颜色标签、未读标记和按日期、标签分组的“会话”页。

  ![侧边栏的“会话”页，会话按日期和颜色标签分组](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-2.zh.webp)
- **待处理会话**：集中显示等待审批、等待回答和计划待审的会话。
- **会话内查找**：按 ⌘F 查找当前会话中的文字。
- **轮次导航**：在 DSH 的轮次导航上增加拖动跳转、键盘移动和书签；右侧栏展开后留白不足时导航会隐藏。
- **会话标题**：用 `/retitle` 或会话菜单按首条和最近的对话重新生成标题。
- **会话快捷键**：切换会话、跳到第 1–9 个会话、聚焦输入框。
- **命令面板**：按 ⇧⌘P 搜索会话、操作和命令。
- **检查点**：每轮开始前保存工作区状态，可恢复文件、分叉会话，或两者同时进行。

  ![检查点的恢复预览，列出将要改动的文件](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-3.zh.webp)
- **重新生成和编辑消息**：从某条消息之前分叉出新会话并重发，原会话不变。
- **系统通知**默认在 DSH 处于后台时提醒你会话已完成、出错或需要处理。手动停止时不发通知。
- **运行时防止休眠**：智能体或后台任务运行时阻止系统休眠，仅支持 macOS。
- **插件任务退出确认**：其他插件登记的任务运行时，退出或更新 DSH 前先确认。

## 联网和读写

- 插件本身不向外部地址发送请求。打开本页时，DSH 会从 `raw.githubusercontent.com` 加载图片。重新生成标题、重新生成和编辑消息、新建的会话会请求模型，产生用量。
- 普通新会话提议没有指定模型时，优先使用上次通过普通提议选择的模型；没有可用记录时沿用当前模型。询问卡默认沿用当前会话设置。任务说明会发给所选模型；结束后把回复的开头传回原会话，原会话可能自动继续。
- 检查点和其他数据保存在 `$DSH_HOME/dsh-workbench/`，不写入仓库。
- 恢复检查点会改写、删除工作区文件，包括未被 Git 忽略的未跟踪文件。
- 任务清单和新会话提议为模型添加 `wrap_up`、`propose_session` 工具。

## 使用要求和限制

- DSH 桌面端 `>=0.3.0-rc.1 <0.5.0-0`；已在 0.3.0-rc.5 和 0.4.0-rc.1 的独立测试环境中验证。
- 当前版本尚未在 Windows 上验证。
- 会话运行中不能恢复检查点。同一工作区里其他会话或手工做的改动也可能一并被回退。只能撤销最近一次恢复，产生新检查点后不能再撤销。
- 不在 Git 仓库中的文件夹、使用 Git LFS 等内容过滤器的仓库，检查点只记录文件工具的改动，恢复时也可能改写或删除被忽略的文件。检查点不能代替备份。
- 中途插入过消息的轮次不能重发；带附件、@ 引用或技能的轮次只能重新生成，不能编辑。
- 不能与旧版工作台（整包或旧小包）同时启用，需先在“插件”页卸载旧版，见[安装和升级说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.md)。

## 详细说明

默认值、完整限制和撤销方法见[会话台详细说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/session-desk.md)。问题反馈：[GitHub Issues](https://github.com/Miint-Sunny/dsh-desks/issues)。

## 许可证

MIT，见 [LICENSE](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-session-desk/LICENSE)。

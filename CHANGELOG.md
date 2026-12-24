# 更新说明 / Changelog

## 0.4.1

- **停用提供商**：在「设置」→「模型」的提供商详情页中，可以停用和重新启用提供商。停用后，模型菜单不显示该提供商的模型，也不再查询余额和额度。API 密钥和设置保留。
- **检查点**：更换主文件夹、迁移中断或取消归档后，不再误删文件和检查点。文件和目录互换后可以完整恢复。无法确认原目录时只能分叉会话，文件保持不变。全局设置中有 Git 内容过滤器（例如 `nbstripout --global`）时，不再把过滤后的内容写回文件。
- **代码评审**：回退前会核对查看时的改动，内容有变化时需要重新查看。「生成」提交信息只使用已预览的暂存内容。断线时保留提交草稿。提交失败时显示 Git 的输出。
- **网页发布**：显示实际内联的资源数和资源警告。加载失败可以重试，删除后始终可以撤销。
- **代码模式**：收尾问题和新会话提议显示为卡片，审批代码中的操作时显示实际命令。
- **会话**：重新生成带附件的消息时只重发所选问题。重新生成标题只请求一次模型。同一会话分屏时，查找栏只在当前窗格打开。
- **系统通知**：「在通知里显示回复的第一句」现在有效。首次读取设置失败时暂停发送通知，重试成功后恢复。
- **审批和保护**：补丁、循环写入和持久终端中的目标都会检查，清理普通文件和恢复指定文件不再误拦。自动审查的拒绝理由与模型的说明分开显示。
- **额度和用量**：额度按对话实际使用的密钥查询。连续压缩后的上下文占用、切换预设后的用量分组更准确。压缩费用按生成摘要时的价格计算。
- **模型设置**：Gemini 支持 `xhigh`。整条线路已指定协议时，可以直接添加目录外模型。能力参数按每个模型实际使用的地址核对。
- **速度**：大量未读会话的恢复、用量的首次统计、改动较多的检查点和命令面板都更快。
- **更新后**：请重启 DSH，或刷新已打开的网页。

---

- **Disable a provider**: turn a provider off and back on from its details page under **Settings → Models**. While it is off, its models leave the model menu and its balance and quota are not checked. The API key and settings are kept.
- **Checkpoints**: files and checkpoints are no longer removed by mistake after you change the main folder, a move is interrupted or a session is unarchived. Swapping a file for a folder now restores completely. When the original folder cannot be verified, you can only fork the session, and files stay as they are. If your global Git settings apply a content filter, such as `nbstripout --global`, filtered content is no longer written back to your files.
- **Code review**: rollback checks the change you were looking at and asks you to review it again if it has changed. **Generate** uses only the staged changes you previewed. Commit drafts survive a lost connection, and a failed commit shows Git's output.
- **Pages**: publishing shows the actual inlined assets and any resource warnings. You can retry a failed load, and undo stays available after a page is deleted.
- **Code mode**: wrap-up questions and new session proposals appear as cards, and approvals inside a program show the actual command.
- **Sessions**: regenerating a message with attachments resends only that question. Regenerating a title makes one model request. With the same session open in two panes, find opens only in the focused one.
- **Notifications**: **Show the first line of the reply in the notification** now works. If the first settings read fails, notifications pause until a retry succeeds.
- **Approvals and protection**: targets in patches, loops and persistent terminals are all checked, and deleting ordinary files or restoring specific files is no longer blocked by mistake. The auto-review reason is shown separately from the model's explanation.
- **Quota and usage**: quota checks use the key the conversation uses. Context use after repeated compactions and usage after a preset change are more accurate. Compaction cost uses the price at the time the summary was written.
- **Model settings**: Gemini supports `xhigh`. When a whole route has a protocol set, models outside the catalog can be added directly. Capabilities are checked against each model's own address.
- **Speed**: restoring many unread sessions, the first usage calculation, checkpoints with many changes and the command palette are faster.
- **After updating**: restart DSH, or refresh any page you already have open.

## 0.4.0

- **改名为 DSH Desks，拆成四个插件**：会话台、评审台、用量台、权限台，另有一次装齐的 `dsh-desks`。
- **改从 npm 安装**：在「插件」→「添加插件」中输入名字安装，在插件详情页点「更新」。
- **从旧版工作台换过来**：先卸载旧整包或旧小包。数据、会话、检查点、审批规则、标签，以及在「插件」页改过的开关和设置都会保留。「工作区信任」改为默认停用。见[安装和升级说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.md#从旧版工作台换过来)。
- **移除的功能**：上一版 0.3.0 中的设计画布、本地审查、侧边对话、管理工作树、切换 Agent 预设、新标签页、会话顶栏和设置页图标不再提供。
- **支持 DeepSeek Harness 0.3.0**：需要 `>=0.3.0-rc.1 <0.4.0-0`。
- **英文界面**：补全了此前显示中文的界面；代码评审发进对话的消息跟随界面语言。
- **功能名称**：部分功能行改名，例如「新会话提议」「提问记录」「空闲自动压缩」「运行时防止休眠」。
- **其他**：节假日表补充 2027 年；修复「审批规则」页在打开过插件配置页后显示空白的问题。

---

- **Renamed to DSH Desks and split into four plugins**: Session Desk, Review Desk, Usage Desk and Guard Desk, plus `dsh-desks`, which installs all of them.
- **Install from npm**: enter a name under **Plugins → Add plugin**, and update with **Update** on the plugin's details page.
- **Switching from the older Workbench**: uninstall the old package or packages first. Your data, sessions, checkpoints, approval rules and labels are kept, and so are the switches and settings you changed on the Plugins page. **Workspace trust** is now off by default. See the [installation guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.en.md#switching-from-the-older-workbench).
- **Removed**: Design canvas, Local review, Side chat, Manage worktrees, Switch agent preset, New tab, Session header and Settings page icons from the previous version, 0.3.0, are no longer included.
- **DeepSeek Harness 0.3.0**: needs `>=0.3.0-rc.1 <0.4.0-0`.
- **English interface**: screens that still showed Chinese are now translated; review messages sent to the conversation follow the interface language.
- **Feature names**: several rows were renamed, for example the new session proposal, question history, idle compaction and sleep prevention rows.
- **Other**: statutory holidays for 2027 added; fixed the Approval rules page going blank after a plugin configuration page had been opened.

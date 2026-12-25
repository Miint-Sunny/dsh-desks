# 更新说明 / Changelog

## 0.4.2

建议所有用户更新。0.4.1 恢复检查点或按轮次回退时，可能误删或改错文件，界面仍显示成功；在来源不明的仓库中打开代码评审或自动保存检查点时，可能在沙箱外运行仓库配置的程序。

- **检查点**：修复恢复时误删文件或写回中间版本的问题。无法确认原件，或无法确认是由这一轮新建的文件，现在保留不动，并在预览和结果中写明原因。恢复前可以翻页查看全部文件，并单独核对将删除的文件数。检查点设置损坏或旧会话目录无法读取时，自动清理会暂停，不再提前删除检查点和撤销备份。日志写入中断后，后面记录完整的轮次仍可恢复。
- **按轮次回退**：先核对整个文件再回退，不再改到内容相同的另一段，也不会写成乱码。文件在这一轮之后又有改动时，不再自动回退，会提示对照差异手动修改。同一文件中的几处改动，可以按任意顺序逐处回退和撤销。工作目录被换成另一个项目后，不会写入。`~/.dsh` 是符号链接时，不再每次提示原件保留的位置。
- **代码评审**：查看改动和提交记录时，不再运行子仓库中的内容过滤器和仓库指定的签名验证程序。使用内容过滤器的文件，暂存、取消暂存和回退改为只能按整个文件操作。一个关联仓库无法读取时，其他仓库仍可查看和暂存。
- **新会话提议**：只有这一轮仅有一条消息，并且明确要求另开会话时，才直接新建。其余情况显示卡片，由你决定；要求先征得同意或先查看的，也显示卡片。提议撤回、过期，或准备期间收到新消息时，不再发送任务。为新会话选择模型，不再改变 DSH 的默认模型。
- **审批规则**：永久规则现在核对工作目录、程序的实际路径和调用名，无法核对时仍会询问。旧版本保存的永久规则中，涉及删除或强制覆盖的命令不再自动允许，每次都会询问，列表会写明原因。审批卡显示命令的工作目录。审计文件写满后自动轮换，永久规则可以继续使用。
- **代码模式和全开模式**：停用作为默认模式的预设后，新会话暂时使用标准模式并显示提示，不再无法新建；重新启用后恢复原来的选择。
- **模型设置**：读取失败时保留 API 密钥和草稿，并提供重试。其他窗口已修改同一个 API 密钥时显示冲突，不再覆盖。重新添加曾经删除的自定义线路时，如果旧密钥仍然保留，由你选择使用已有的密钥，或另存新密钥。
- **共享 MCP**：查看或复制代码模式、全开模式的定义时，不再显示 `env` 和 `headers` 的值、启动参数和完整网址，避免显示其中的密钥。连接仍使用完整配置。
- **更换主文件夹**：原文件夹又被添加为工作区后撤销迁移，原来的提示要求移走占用该位置的数据。现在写明原因，并提示从工作区列表中移除，不需要移动文件。
- **系统通知**：会话出错时通知“出错”，不再写成“已完成”。手动停止时不发通知，无法确认结果时通知“已结束”。
- **用量主页**：修复不常用 DSH 时，当天一有用量就显示“N 项异常”的问题。Token、模型请求和估算费用只与前 14 天里用过 DSH 的日子比较，不足 5 天时不判断。
- **工作区文件夹**：三层工作区的中间一层由上层授权可写时，会写明授权的文件夹，不再显示“只读”。
- **排除的预设**：审批规则、MCP 工具管理和项目记忆默认不处理名为 `whale` 或以 `whale-` 开头的预设。现在可以在“插件”页“审批规则”一行的“配置”中修改或清空这份名单。
- **图标间距**：只安装评审台、用量台或权限台时，不再改变消息下方官方图标的间距。
- **更新后**：桌面端直接使用新版本。用浏览器打开 DSH 的，请刷新页面。

---

- **Updating is recommended for everyone.** In 0.4.1, restoring a checkpoint or rolling back a turn could delete or change the wrong files and still report success. Opening code review or saving a checkpoint in a repository you don't trust could run programs set by that repository outside the sandbox.
- **Checkpoints**: fixed restores that could delete files or write back an intermediate version. Files whose original can't be confirmed, or that can't be confirmed as created in that turn, are now left alone, and the preview and result say why. Before restoring, you can page through every file and check how many will be deleted. If checkpoint settings are damaged or the folder of older sessions can't be read, automatic cleanup pauses instead of removing checkpoints and undo backups early. After an interrupted log write, later complete turns can still be restored.
- **Per-turn rollback**: checks the whole file before changing anything, so it no longer edits another identical block or writes garbled text. If the file changed after that turn, it is left alone and you are asked to edit it by hand using the diff. You can roll back and undo several changes in the same file in any order. If the working folder now points to a different project, nothing is written. If `~/.dsh` is a symbolic link, you no longer see a notice about the kept original after every rollback.
- **Code review**: viewing changes and commit history no longer runs content filters inside nested repositories or a signature program set by the repository. Files with content filters can now be staged, unstaged and rolled back only as whole files. If one linked repository can't be read, you can still review and stage changes in the others.
- **New session proposals**: a session starts automatically only when your turn has a single message that clearly asks for one. In every other case, including when you ask to approve or look at it first, the card waits for you. Nothing is sent if the proposal is withdrawn or expires, or if you send another message while the session is being prepared. Choosing a model for the new session no longer changes the DSH default model.
- **Approval rules**: permanent rules now check the working folder, the program's real path and the name it was called by, and DSH asks again if any of them can't be checked. Permanent rules saved by earlier versions no longer allow commands that delete or force-overwrite data; DSH asks each time and the list shows why. Approval cards show the command's working folder. When the audit log fills up, it rotates, so permanent rules keep working.
- **Code mode and Full mode**: if you turn off the preset that is your default, new sessions use Standard mode for now and show a notice instead of failing to start. Your choice comes back when you turn the preset on again.
- **Model settings**: if something fails to load, your API key and draft are kept and you can retry. If another window changed the same API key, you see a conflict instead of overwriting it. When you add back a custom route you deleted and its old key was kept, you choose whether to use that key or save a new one.
- **Shared MCP**: viewing or copying the definition of Code mode or Full mode no longer shows `env` and `headers` values, arguments or full URLs, which can contain keys. Connections still use the full configuration.
- **Changing a workspace's folder**: if the original folder was added back as a workspace, undoing the move used to tell you to move the data there. It now explains the reason and asks you to remove that workspace from the list. You don't need to move any files.
- **Notifications**: a session that fails now says **Turn failed** instead of **Completed**. Stopping a turn yourself sends no notification, and **Ended** appears when the result cannot be confirmed.
- **Usage**: fixed the “N anomalies” warning that appeared on any day with usage if you do not use DSH every day. Tokens, requests and estimated cost are now compared only with days you used DSH in the previous 14, and are not judged with fewer than 5 such days.
- **Workspace folders**: with three nested workspaces, the middle one now shows which folder makes it writable instead of **Read-only**.
- **Excluded presets**: by default, Approval rules, MCP tool management and Project memory leave out presets named `whale` or starting with `whale-`. You can now edit or clear that list: on the Plugins page, select **Configure** on the **Approval rules** row.
- **Icon spacing**: installing only Review Desk, Usage Desk or Guard Desk no longer changes the spacing of DSH's own icons below messages.
- **After updating**: the desktop app uses the new version right away. If you open DSH in a browser, refresh the page.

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

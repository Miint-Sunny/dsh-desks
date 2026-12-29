# 更新说明 / Changelog

## 0.4.5

此版本加快会话内查找和代码评审，并让更多操作可以只用键盘完成。设置和已保存的数据不变。

- **会话内查找**：在长会话中输入查找内容时，停顿缩短。在 30,000 段文字的测试会话中，查找一次由约 45 毫秒减至约 4 毫秒；包含希腊文字母 ς 或土耳其文字母 İ 的内容仍然逐字比对，速度与之前相近。焦点在查找条的任意按钮上时都可以按 Esc 关闭，关闭后焦点回到打开之前的位置，会话不会滚动。
- **代码评审**：改动的文件较多时，读取差异和整组暂存更快。在有 700 个改动文件的测试仓库中，读取差异由约 260 毫秒减至约 190 毫秒，整组暂存由约 1.0 秒减至约 0.9 秒。
- **“会话”页**：可以只用键盘选择会话、打开会话和设置标签。“设置标签”菜单支持方向键，按 Esc 关闭后焦点回到“设置标签”按钮。批量操作栏在操作后消失时，焦点移到会话列表。
- **命令面板**：搜索结果中的“显示全部”可以用上下方向键选中，按回车展开。
- **模型设置**：模型的右键菜单增加“上移”和“下移”。点击拖动手柄也会打开这个菜单，不拖动也能调整顺序。
- **其他键盘操作**：“页面”中的已发布页面列表可以用方向键移动。浏览器的“视口尺寸”菜单可以用方向键切换横向和竖向，不再需要逐个按 Tab。用键盘选中按钮和列表项时，显示焦点边框。

---

This version speeds up find in conversation and code review, and lets you do more from the keyboard. Settings and saved data are unchanged.

- **Find in conversation**: pauses while typing in long conversations are shorter. In a test conversation with 30,000 blocks of text, one search takes about 4 ms instead of about 45 ms. Text with the Greek letter ς or the Turkish letter İ is still compared character by character, at about the same speed as before. You can press Esc on any button in the find bar to close it. Focus then returns to where it was, and the conversation doesn't scroll.
- **Code review**: loading diffs and staging a whole group are faster when many files have changed. In a test repository with 700 changed files, loading the diffs takes about 190 ms instead of about 260 ms, and staging the group takes about 0.9 seconds instead of about 1.0 second.
- **Sessions page**: you can select sessions, open them and set labels with only the keyboard. The **Set label** menu supports the arrow keys, and pressing Esc returns focus to the **Set label** button. If the bulk action bar goes away after an action, focus moves to the session list.
- **Command palette**: use the up and down arrow keys to reach **Show all** in the search results, and press Enter to expand it.
- **Model settings**: a model's context menu now has **Move up** and **Move down**. Clicking the drag handle opens the same menu, so you can reorder models without dragging.
- **More keyboard support**: use the arrow keys to move through the published pages listed under **Pages**, and to switch between portrait and landscape in the browser's **Viewport size** menu. Buttons and list items show a focus outline when you reach them with the keyboard.

## 0.4.4

此版本修改界面文字，并更正几处与实际情况不符的提示。功能、设置和已保存的数据不变。

- **界面文字**：统一界面、报错、命令行和说明文档中的用语，中文改为书面语。
- **名称**：没有问题的总结卡片标题改为“本轮总结”，有问题时卡片仍以问题原文为标题；工具行由“收尾”改为“本轮总结”。“模型”页的“自定义设置”改为“高级设置”，与 DSH 0.4 一致；“恢复跟随 App”改为“恢复内置目录”，“更新模型能力参数”改为“更新模型能力数据”。
- **模型设置**：无法读取提供商的模型时，状态显示“无法读取模型”，不再显示“配置有误”。模型列表已固定，但内置目录中的模型都在列表中时，不再显示“有 0 个模型未显示”。
- **已发布的页面**：搜索没有结果时显示“未找到符合条件的页面”，不再显示从未发布过页面。删除页面后，提示离开当前页将无法撤销。
- **检查点**：预览和结果写明文件无法恢复的实际原因。恢复后说明只能撤销最近一次恢复，保存新检查点后无法撤销，恢复后又有改动的文件将跳过。
- **代码评审**：处于游离的 HEAD 时不能提交，提示改为先创建分支。“全部回退”的确认框写明只能在当前窗口撤销，刷新页面、重启 DSH 或备份过期后无法撤销，撤销时会核对文件和暂存区。

---

This version revises the wording throughout the interface and corrects a few messages that didn't match what actually happens. Features, settings and saved data are unchanged.

- **Wording**: updated terminology across the interface, error messages, command line and documentation. The Chinese text is written in a consistent style.
- **Names**: summary cards without a question now use the title **Turn summary**, while cards with a question keep the question as their title; the tool row is now **Turn summary** instead of **Wrap-up**. On the Models page, **Customized settings** is now **Advanced settings**, and **Restore App catalog** is now **Restore built-in catalog**.
- **Model settings**: when a provider's models can't be loaded, the status says **Could not load models** instead of **Configuration error**. If your model list is fixed and already has every model in the built-in catalog, the page no longer says that 0 models are missing.
- **Published pages**: a search with no results says **No matching pages** instead of saying that nothing has been published. After deleting a page, the message says that leaving the page ends the chance to undo.
- **Checkpoints**: the preview and the result give the actual reason a file can't be restored. After a restore, the message explains that only the latest restore can be undone, until a new checkpoint is saved; files changed since the restore are skipped.
- **Code review**: you can't commit on a detached HEAD, so the message now tells you to create a branch first. The confirmation for rolling back all changes says that undo is available only in this window, before a reload, restart or backup expiry, and that files and the staging area are checked before undo.

## 0.4.3

支持 DSH 0.4.0。DSH 更新到 0.4.0 后，DSH Desks 0.4.2 及更早的版本会停用，插件页显示“此插件与当前 DSH 版本不兼容”。在插件页更新到此版本后恢复使用，已保存的数据不受影响。DSH 0.3.0-rc.1 及以上的版本仍然支持。

- **启动**：配置了共享 MCP 时，DSH 不再等代码模式和全开模式连接完成才显示窗口。每个模式有两个 2 秒才能连接的服务器时，启动缩短约 4 秒。连接期间就可以发送消息，智能体会等连接完成再开始，最多等待 15 秒，可以用 `mcpWaitMs` 修改。
- **多目录工作区**：DSH 0.4 的工作区可以有多个目录。工作区保护现在包含每一个目录，“工作区设置…”会列出在“编辑工作区…”中添加的目录。
- **更换主文件夹**：支持 DSH 0.4 的工作区数据格式。属于其他工作区的会话和“未分组”中的会话不随迁，工作区的其他目录保留。并入另一个工作区时，这些目录一并加到目标工作区。有自动化任务在原工作区中新建会话时，预览会写明任务数量。在 DSH 0.3 中合并过工作区的，升级到 0.4 后不能撤销该次合并；更换过文件夹的仍可撤销。
- **检查点**：会话可以写入、但不全在检查点范围内的文件夹，会在恢复前的预览中列出，例如 DSH 0.4 工作区的其他目录、子模块和嵌套仓库。检查点范围以外的改动不会恢复。
- **工作区文件夹**：子工作区自己添加的文件夹已经包含主文件夹时，会写明是该工作区添加的，不再显示为由上层授权。
- **模型设置**：在 DSH 0.4 中，“设置”→“模型”增加“默认辅助模型”，用于生成会话标题、自动审查等任务。“重新生成标题”使用为会话标题选择的模型。
- **失效的型号**：DSH 更新后，模型目录可能移除一些型号。混用多种协议的提供商（例如 OpenCode、OpenRouter）固定了模型列表时，会因此显示“配置有误”。现在“设置”→“模型”会列出全部失效的型号和处理方法，并在模型列表中标出。全部删除后即可保存，列表中至少要保留一个可用的模型。单独修改过的型号失效时，保存会移除这些型号的全部修改，并写明是哪些型号。停用的提供商重新启用时，也会移除失效的型号。在“模型”列表页更新模型能力数据时，一家提供商无法写入不再影响其他提供商。较长的报错不再挤压标题右侧的按钮。
- **会话内查找**：DSH 0.4 的代码查看器也使用 ⌘F。焦点在代码查看器中时查找文件内容，在其他位置时查找会话。
- **上下文和空闲自动压缩**：压缩线、余量和压缩后的估计按 DSH 0.4 的规则计算。切换模型后原模型压缩失败时，DSH 0.4 会自行改用当前模型重试，插件不再重复请求。由空闲计时触发的压缩仍不会换模型。
- **新会话提议**：DSH 0.4 允许工作区重名。选择工作区时，同名的工作区会附上路径。
- **每轮末尾的卡片**：在 DSH 0.4 中可以继续选择卡片中的文字。
- **删除会话**：在 DSH 0.4 中永久删除会话后，插件会清理该会话的检查点、会话内的审批许可和未读标记。
- **用量统计**：会话和请求记录很多时，统计用量不再让 DSH 长时间停顿。在 1000 个历史会话加一个 750 轮的进行中会话的测试中，每轮结束后的统计由约 1.2 秒缩短到约 0.3 秒，界面和回复输出的最长停顿由约 0.7 秒降到约 0.01 秒。数字和费用的算法没有改变，已有的统计缓存继续使用。
- **网页发布**：发布带大图片的网页更快。发布和打开很大的网页时，DSH 的停顿更短。
- **工作区保护**：登记的工作区很多时，执行删除、移动命令和补丁前的检查更快。每次检查仍会重新核对文件夹和链接的实际位置。
- **更新后**：桌面端直接使用新版本。用浏览器打开 DSH 的，请刷新页面。

---

DSH 0.4.0 is supported. After DSH updates to 0.4.0, it turns off DSH Desks 0.4.2 and earlier, and the Plugins page says the plugin is incompatible with the current DSH version. Update to this version on the Plugins page to get everything back. Your saved data is not affected. DSH 0.3.0-rc.1 and later still work.

- **Startup**: with shared MCP configured, DSH no longer waits for Code mode and Full mode to connect before showing its window. With two servers per mode that take 2 seconds to connect, startup is about 4 seconds shorter. You can send a message while servers are still connecting. The agent starts once they have connected, or after 15 seconds at most. Use `mcpWaitMs` to change the limit.
- **Workspaces with several directories**: a DSH 0.4 workspace can have more than one directory. Workspace protection now covers each of them, and **Workspace settings…** lists the directories added in **Edit workspace…**.
- **Changing a workspace's folder**: works with the DSH 0.4 workspace data. Sessions that belong to other workspaces and sessions under **Ungrouped** stay where they are, and the workspace keeps its other directories. When you merge into another workspace, those directories are added to it. If automation tasks create sessions in the old workspace, the preview says how many. If you merged workspaces in DSH 0.3, that merge can't be undone after you upgrade to 0.4. A folder change can still be undone.
- **Checkpoints**: before restoring, the preview lists folders the session can write to that are not fully covered by the checkpoint, such as the other directories of a DSH 0.4 workspace, submodules and nested repositories. Changes outside the checkpoint are not restored.
- **Workspace folders**: if a subfolder's own workspace already includes the main folder, the row now says so instead of attributing the access to a parent workspace.
- **Model settings**: in DSH 0.4, **Settings → Models** has a **Default auxiliary model** for tasks like naming sessions and running automatic reviews. **Regenerate title** uses the model chosen for session titles.
- **Models dropped by DSH**: a DSH update can drop models from its catalog. A provider that mixes API protocols, such as OpenCode or OpenRouter, then shows **Configuration error** if its model list is fixed. **Settings → Models** now names every affected model, marks it in the list and says what to do. Remove them all and you can save again, as long as at least one usable model is left. If you had changed settings for a dropped model, saving removes all of those changes and names the models. Enabling a disabled provider also removes dropped models. When you update capability data from the Models page, one provider that can't be written no longer blocks the others. A long error no longer squeezes the button beside the title.
- **Find in a session**: the DSH 0.4 code viewer also uses ⌘F. With the focus in the code viewer, it searches the file. Anywhere else, it searches the session.
- **Context and idle compaction**: the compaction line, headroom and the estimate after compaction follow the DSH 0.4 rules. If the previous model fails after you switch models, DSH 0.4 retries with the current model itself, and the plugin no longer sends the request again. Compaction started by the idle timer still never changes models.
- **New session proposals**: DSH 0.4 allows workspaces with the same name. When you choose a workspace, those with the same name show their path.
- **Cards at the end of a turn**: you can still select the text on them in DSH 0.4.
- **Deleted sessions**: after you permanently delete a session in DSH 0.4, the plugin removes its checkpoints, the approvals allowed for that session and its unread mark.
- **Usage statistics**: calculating usage for a long history no longer freezes DSH. In a test with 1,000 past sessions and one active session of 750 turns, the update after each turn went from about 1.2 seconds to 0.3 seconds, and the longest pause in the interface and in streaming replies went from about 0.7 seconds to 0.01 seconds. Token counts and costs are calculated the same way, and your existing usage cache still works.
- **Page publishing**: publishing pages with large images is faster, and DSH pauses for less time when you publish or open very large pages.
- **Workspace protection**: checks before delete commands, move commands and patches are faster when you have many workspaces. Every check still looks up the actual location of folders and links.
- **After updating**: the desktop app uses the new version right away. If you open DSH in a browser, refresh the page.

## 0.4.2

建议所有用户更新。0.4.1 恢复检查点或按轮次回退时，可能误删或改错文件，界面仍显示成功；在来源不明的仓库中打开代码评审或自动保存检查点时，可能在沙箱外运行仓库配置的程序。

- **检查点**：修复恢复时误删文件或写回中间版本的问题。无法确认原件，或无法确认是由这一轮新建的文件，现在保留不动，并在预览和结果中写明原因。恢复前可以翻页查看全部文件，并单独核对将删除的文件数。检查点设置损坏或旧会话目录无法读取时，自动清理会暂停，不再提前删除检查点和撤销备份。日志写入中断后，后面记录完整的轮次仍可恢复。
- **按轮次回退**：先核对整个文件再回退，不再改到内容相同的另一段，也不会写成乱码。文件在这一轮之后又有改动时，不再自动回退，会提示对照差异手动修改。同一文件中的几处改动，可以按任意顺序逐处回退和撤销。工作目录被换成另一个项目后，不会写入。`~/.dsh` 是符号链接时，不再每次提示原件保留的位置。
- **代码评审**：查看改动和提交记录时，不再运行子仓库中的内容过滤器和仓库指定的签名验证程序。使用内容过滤器的文件，暂存、取消暂存和回退改为只能按整个文件操作。一个关联仓库无法读取时，其他仓库仍可查看和暂存。
- **新会话提议**：只有这一轮仅有一条消息，并且明确要求另开会话时，才直接新建。其余情况显示卡片，由你决定；要求先征得同意或先查看的，也显示卡片。提议撤回、过期，或准备期间收到新消息时，不再发送任务。为新会话选择模型，不再改变 DSH 的默认模型。
- **审批规则**：审批规则现在核对工作目录、程序的实际路径和调用名，无法核对时仍会询问。旧版本保存的审批规则中，涉及删除或强制覆盖的命令不再自动允许，每次都会询问，列表会写明原因。审批卡显示命令的工作目录。审计文件写满后自动轮换，审批规则可以继续使用。
- **代码模式和全开模式**：停用作为默认模式的预设后，新会话暂时使用标准模式并显示提示，不再无法新建；重新启用后恢复原来的选择。
- **模型设置**：读取失败时保留 API 密钥和草稿，并提供重试。其他窗口已修改同一个 API 密钥时显示冲突，不再覆盖。重新添加曾经删除的自定义线路时，如果旧密钥仍然保留，由你选择使用已有的密钥，或另存新密钥。
- **共享 MCP**：查看或复制代码模式、全开模式的定义时，不再显示 `env` 和 `headers` 的值、启动参数和完整网址，避免显示其中的密钥。连接仍使用完整配置。
- **更换主文件夹**：原文件夹又被添加为工作区后撤销迁移，原来的提示要求移走占用该位置的数据。现在写明原因，并提示从工作区列表中移除，不需要移动文件。
- **系统通知**：会话出错时通知“出错”，不再写成“已完成”。手动停止时不发通知，无法确认结果时通知“已结束”。
- **用量主页**：修复不常用 DSH 时，当天只要有用量就显示“N 项异常”的问题。Token、模型请求和估算费用只与前 14 天里使用过 DSH 的日期比较，不足 5 天时不判断。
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
- **Approval rules**: approval rules now check the working folder, the program's real path and the name it was called by, and DSH asks again if any of them can't be checked. Approval rules saved by earlier versions no longer allow commands that delete or force-overwrite data; DSH asks each time and the list shows why. Approval cards show the command's working folder. When the audit log fills up, it rotates, so approval rules keep working.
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

- **停用提供商**：在“设置”→“模型”的提供商详情页中，可以停用和重新启用提供商。停用后，模型菜单不显示该提供商的模型，也不再查询余额和额度。API 密钥和设置保留。
- **检查点**：更换主文件夹、迁移中断或取消归档后，不再误删文件和检查点。文件和目录互换后可以完整恢复。无法确认原目录时只能分叉会话，文件保持不变。Git 全局配置中有内容过滤器（例如 `nbstripout --global`）时，不再把过滤后的内容写回文件。
- **代码评审**：回退前会核对查看时的改动，内容有变化时需要重新查看。“生成”提交信息只使用已预览的暂存内容。断线时保留提交草稿。提交失败时显示 Git 的输出。
- **网页发布**：显示实际内联的资源数和资源警告。加载失败可以重试，删除后始终可以撤销。
- **代码模式**：本轮总结的问题和新会话提议显示为卡片，代码中的操作需要审批时显示实际命令。
- **会话**：重新生成带附件的消息时只重发所选的那条消息。重新生成标题只请求一次模型。同一会话分栏显示时，查找条只在当前分栏打开。
- **系统通知**：“在通知里显示回复的第一句”现在有效。首次读取设置失败时暂停发送通知，重试成功后恢复。
- **审批和保护**：补丁、循环写入和持久终端中的目标都会检查，清理普通文件和恢复指定文件不再被误拦截。自动审查的拒绝理由与模型的说明分开显示。
- **额度和用量**：额度按会话实际使用的密钥查询。连续压缩后的上下文占用、切换预设后的用量分组更准确。压缩费用按生成摘要时的价格计算。
- **模型设置**：Gemini 支持 `xhigh`。整条线路已指定协议时，可以直接添加目录外模型。模型能力数据按每个模型实际使用的地址核对。
- **速度**：大量未读会话的恢复、用量的首次统计、改动较多的检查点和命令面板都更快。
- **更新后**：请重启 DSH，或刷新已打开的网页。

---

- **Disable a provider**: turn a provider off and back on from its details page under **Settings → Models**. While it is off, its models leave the model menu and its balance and quota are not checked. The API key and settings are kept.
- **Checkpoints**: files and checkpoints are no longer removed by mistake after you change the main folder, a move is interrupted or a session is unarchived. Swapping a file for a folder now restores completely. When the original folder cannot be verified, you can only fork the session, and files stay as they are. If your global Git settings apply a content filter, such as `nbstripout --global`, filtered content is no longer written back to your files.
- **Code review**: rollback checks the change you were looking at and asks you to review it again if it has changed. **Generate** uses only the staged changes you previewed. Commit drafts survive a lost connection, and a failed commit shows Git's output.
- **Pages**: publishing shows the actual inlined assets and any resource warnings. You can retry a failed load, and undo stays available after a page is deleted.
- **Code mode**: questions in the turn summary and new session proposals appear as cards, and approvals inside a program show the actual command.
- **Sessions**: regenerating a message with attachments resends only the selected message. Regenerating a title makes one model request. When the same session is shown in split panes, the find bar opens only in the current pane.
- **Notifications**: **Show the first line of the reply in the notification** now works. If the first settings read fails, notifications pause until a retry succeeds.
- **Approvals and protection**: targets in patches, loops and persistent terminals are all checked, and deleting ordinary files or restoring specific files is no longer blocked by mistake. The auto-review reason is shown separately from the model's explanation.
- **Quota and usage**: quota checks use the key the conversation uses. Context use after repeated compactions and usage after a preset change are more accurate. Compaction cost uses the price at the time the summary was written.
- **Model settings**: Gemini supports `xhigh`. When a whole route has a protocol set, models outside the catalog can be added directly. Model capability data is checked against each model's actual address.
- **Speed**: restoring many unread sessions, the first usage calculation, checkpoints with many changes and the command palette are faster.
- **After updating**: restart DSH, or refresh any page you already have open.

## 0.4.0

- **改名为 DSH Desks，拆成四个插件**：会话台、评审台、用量台、权限台，另有一次安装四个插件的 `dsh-desks`。
- **改从 npm 安装**：在“插件”→“添加插件”中输入包名安装，在插件详情页点击“更新”。
- **从旧版工作台切换过来**：先卸载旧版整包或分包。数据、会话、检查点、审批规则、标签，以及在“插件”页改过的开关和设置都会保留。“工作区信任”改为默认停用。见[安装和升级说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.md#从旧版工作台切换过来)。
- **移除的功能**：上一版 0.3.0 中的设计画布、本地审查、侧边对话、管理工作树、切换 Agent 预设、新标签页、会话顶栏和设置页图标不再提供。
- **支持 DeepSeek Harness 0.3.0**：需要 `>=0.3.0-rc.1 <0.4.0-0`。
- **英文界面**：英文界面下此前仍显示中文的部分已补上英文；代码评审发送到会话中的消息跟随界面语言。
- **功能名称**：部分功能行改名，例如“新会话提议”“提问记录”“空闲自动压缩”“运行时防止休眠”。
- **其他**：节假日表补充 2027 年；修复“审批规则”页在打开过插件配置页后显示空白的问题。

---

- **Renamed to DSH Desks and split into four plugins**: Session Desk, Review Desk, Usage Desk and Guard Desk, plus `dsh-desks`, which installs all of them.
- **Install from npm**: enter a name under **Plugins → Add plugin**, and update with **Update** on the plugin's details page.
- **Switching from the older Workbench**: uninstall the old package or packages first. Your data, sessions, checkpoints, approval rules and labels are kept, and so are the switches and settings you changed on the Plugins page. **Workspace trust** is now off by default. See the [installation guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.en.md#switching-from-the-older-workbench).
- **Removed**: Design canvas, Local review, Side chat, Manage worktrees, Switch agent preset, New tab, Session header and Settings page icons from the previous version, 0.3.0, are no longer included.
- **DeepSeek Harness 0.3.0**: needs `>=0.3.0-rc.1 <0.4.0-0`.
- **English interface**: screens that still showed Chinese are now translated; review messages sent to the conversation follow the interface language.
- **Feature names**: several rows were renamed, for example the new session proposal, question history, idle compaction and sleep prevention rows.
- **Other**: statutory holidays for 2027 added; fixed the Approval rules page going blank after a plugin configuration page had been opened.

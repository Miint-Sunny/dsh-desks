/**
 * 回到某条消息之前（dsh-workbench/checkpoints 的网页部分）。
 * 宿主端（lib/checkpoints*.js）在每个顶层轮次开始前存工作区检查点；这里只走它的路由
 * （/api/dsh-workbench.checkpoints.*）。
 *
 * 两个入口共用一个弹窗：回答下方的图标排（conversation.chat.assistant-actions，order 30，
 * 排在「重新生成」「编辑消息」的 20 后面）多一个时钟图标；没有最终回答的已结束轮次
 * （被停止、出错）图标排不出现，在轮次末尾（conversation.chat.turnTail）补一个小按钮。
 * DSH 只在轮次有最终回答而且带 messageId 时渲染图标排（ui-chat 的 TurnTailNodeView），
 * 小按钮按这个条件的补集出现，所以每个已结束的轮次正好有一个入口。
 *
 * 只恢复文件、只分叉会话，确认两者目录一致且轮内未切换时还可一起做。分叉点和「重新生成」
 * 一样取 turn.start.seq - 1，分叉后用 rerun.js 的 clearInheritedQueue 清掉继承来的排队
 * 消息，不重发，输入框留空。两样都做时先恢复，恢复成功才分叉。弹窗的状态机是纯函数
 * reduceDialog，要显示什么由纯函数 checkpointsDialogView 算，组件只按结果渲染。
 *
 * 每个功能行一个模块，由 scripts/build-client.mjs 按顺序拼进 lib/client.js：模块之间共用
 * 同一个作用域，所以本模块的顶层名字都带 Checkpoints/CHECKPOINTS 标记（test/client-bundle.test.mjs
 * 查这一条）。拼接时下面的 import 行被去掉，用的是同一个作用域里 rerun.js 的同名导出。
 * 图标和用语的规矩见 dsh-ui-guard 的 README。
 */
import { PACKAGE_NAME, registerRowConfig } from './package.js'
import { clearInheritedQueue, INBOX_WAIT_MS, mountIconRowStyle, rerunDepsOf } from './rerun.js'
import { mountSequence, mountWindowFocusReload, workbenchPathBelow, defineFeature } from './features.js'
import { mountModuleStyle } from './style.js'
import { settingsFormLabels } from './copy.js'

/** 本功能要的 DSH 服务（并进 main.js 的 INJECT，去重；0.2.2-rc.1 的 app.asar 里核实过）。 */
const CHECKPOINTS_INJECT = ['sessions', 'uiWorkspace', 'uiSession', 'remote.agentPresets']

/** 本功能的中文界面文字；键以 `checkpoints.` 开头。 */
export const CHECKPOINTS_ZH = {
  'checkpoints.action': '回到这一轮开始前',
  'checkpoints.reason.running': '会话进行中，结束后才能回到这一轮开始前',
  'checkpoints.reason.noCheckpoint': '这一轮没有检查点',
  'checkpoints.configChanged': '此设置已在其他位置修改，请重新打开设置并核对。',
  'checkpoints.reason.expired': '这一轮的检查点已失效：仓库中的对应内容已被清理',
  'checkpoints.reason.full': '当前会话的检查点已达上限，新的轮次不再保存检查点',
  'checkpoints.reason.gitUnavailable': '未找到 Git，无法恢复此检查点中的文件',
  'checkpoints.reason.previewChanged': '文件已变化，请重新预览',
  'checkpoints.reason.busy': '正在处理另一个检查点，请稍后重试',
  'checkpoints.reason.undoStale': '无法核对此次恢复的撤销记录，不能撤销',
  'checkpoints.reason.disconnected': '和 DSH 的连接已断开',
  'checkpoints.reason.loading': '正在读取检查点…',
  'checkpoints.reason.noUndo': '没有可撤销的恢复',
  'checkpoints.reason.unavailable': '检查点暂不可用：{reason}',
  'checkpoints.reason.coverageInterrupted': '保存方式切换后，部分轮次缺少文件工具的改动记录。请从切换后的检查点恢复。',
  'checkpoints.reason.journalIncomplete': '检查点记录不完整，无法恢复这一轮的文件。请选择记录完整的轮次。',
  'checkpoints.reason.rootUnverified': '无法确认保存检查点时的工作目录，不能恢复文件',
  'checkpoints.reason.contentFilter': '仓库使用内容过滤器，无法从此检查点恢复文件。',
  'checkpoints.reason.forkOnly': '缺少可靠的目录记录，不能恢复文件。可以只分叉会话，文件保持不变。',
  'checkpoints.reason.forkDirectory': '无法在同一目录恢复文件并分叉会话，请重新预览后分别操作',
  'checkpoints.reason.currentUnverified': '无法确认当前工作目录，请重新打开会话后重试',
  'checkpoints.reason.directoryMismatch': '请先切回工作目录 {cwd}，再重试',
  'checkpoints.reason.directoryMissing': '无法访问原工作目录 {cwd}，请检查目录是否已移走或被替换',
  'checkpoints.reason.notInRepo': '工作目录 {cwd} 已不在 Git 仓库中',
  'checkpoints.reason.badRequest': '请求无效',
  'checkpoints.reason.badRequestDetail': '请求无效：{detail}',
  'checkpoints.subtitle': '第 {turn} 轮 · {question}',
  'checkpoints.subtitleTurn': '第 {turn} 轮',
  'checkpoints.option.files': '只恢复文件',
  'checkpoints.option.filesHint': '将工作区文件恢复到这一轮开始前的状态；对话不变。',
  'checkpoints.option.filesAt': '在 {cwd} 恢复文件，对话不变。',
  'checkpoints.option.repoAt': '恢复整个仓库 {cwd} 中的文件，对话不变。',
  'checkpoints.option.fork': '只分叉会话',
  'checkpoints.option.forkHint': '从此消息之前分叉，文件不变。新会话的工作目录尚未确认。',
  'checkpoints.option.forkAt': '从此消息之前分叉，新会话的工作目录为 {cwd}。文件不变。',
  'checkpoints.option.both': '恢复文件并分叉会话',
  'checkpoints.option.bothHint': '恢复文件，并在新会话中从这一轮之前继续。',
  'checkpoints.option.noFork': '当前会话不支持分叉',
  'checkpoints.button.files': '恢复文件',
  'checkpoints.button.fork': '分叉会话',
  'checkpoints.button.both': '恢复文件并分叉会话',
  'checkpoints.button.cancel': '取消',
  'checkpoints.button.retry': '重试',
  'checkpoints.button.undo': '撤销',
  'checkpoints.button.done': '完成',
  'checkpoints.close': '关闭',
  'checkpoints.working.restore': '正在恢复文件…',
  'checkpoints.working.fork': '正在分叉…',
  'checkpoints.working.undo': '正在撤销…',
  'checkpoints.loading': '正在计算将变更的文件…',
  'checkpoints.files.title': '共 {n} 个文件',
  'checkpoints.files.deletions': '将删除 {n} 个文件',
  'checkpoints.files.previous': '上一页',
  'checkpoints.files.next': '下一页',
  'checkpoints.files.page': '第 {page} 页，共 {pages} 页',
  'checkpoints.files.incomplete': '文件清单不完整，无法恢复。请重新加载插件后重试。',
  'checkpoints.tag.restore': '恢复',
  'checkpoints.tag.rename': '恢复原名和内容（现名为“{from}”）',
  'checkpoints.files.none': '本次恢复不会改动文件',
  'checkpoints.files.noneRecorded': '已记录的文件中没有需要恢复的改动',
  'checkpoints.tag.delete': '删除',
  'checkpoints.tag.binary': '恢复二进制文件',
  'checkpoints.tag.submodule': '子模块，不恢复',
  'checkpoints.tag.ignoredInside': '目录中有被忽略的文件，已跳过',
  'checkpoints.tag.ignoredNow': '已被 Git 忽略，不覆盖',
  'checkpoints.tag.ignoredBefore': '保存检查点时已被 Git 忽略，保留当前文件',
  'checkpoints.tag.unverifiedBytes': '无法核对原始编码和换行，跳过此文件',
  'checkpoints.tag.oversized': '无法恢复：文件超过 {mb} MB',
  'checkpoints.tag.oversizedNoLimit': '无法恢复：文件超过大小上限',
  'checkpoints.tag.unsafePath': '无法恢复：路径经过符号链接，或无法安全定位',
  'checkpoints.tag.changedAfter': '无法恢复：保存的文件副本缺失或损坏',
  'checkpoints.tag.skip': '不恢复',
  'checkpoints.issue.sparse': '此文件不在稀疏检出范围内，已跳过。',
  'checkpoints.issue.sparseBefore': '保存检查点时，Git 按 skip-worktree 标记跳过了此文件，未读取磁盘内容。',
  'checkpoints.issue.undoIgnored': 'Git 已忽略此文件。取消忽略后重试。',
  'checkpoints.issue.undoSparse': '请将文件纳入稀疏检出范围或取消 skip-worktree 标记后重试。',
  'checkpoints.issue.pathBlocked': '目标路径受阻，已跳过相关文件。请检查占用该路径的文件或目录。',
  'checkpoints.issue.unconfirmed': '旧记录无法确认此文件由文件工具新建，已保留。',
  'checkpoints.issue.missingOriginal': '缺少改动前的文件备份，已跳过。',
  'checkpoints.issue.pendingWrite': '无法核实文件工具是否已写入或删除此文件，已保留现状。',
  'checkpoints.issue.missingTurn': '此目录缺少中间轮次的检查点，无法核实原件，已保留现状。',
  'checkpoints.issue.nameUnverified': '无法核实磁盘上的文件名，已保留当前文件。',
  'checkpoints.issue.predates': '此文件在保存检查点前已存在，已保留。',
  'checkpoints.issue.ignoreUnverified': '无法核实保存检查点时的 Git 忽略规则，已保留此文件。',
  'checkpoints.issue.nestedRepo': '此文件属于另一个 Git 仓库或工作树，已跳过。',
  'checkpoints.issue.notAttempted': '操作已中断，此项尚未执行。',
  'checkpoints.issue.record': '{path} 已写入，但未能保存记录。{reason}',
  'checkpoints.issue.checkDisk': '请检查磁盘状态后重试。',
  'checkpoints.issue.space': '磁盘空间不足。请腾出空间后重试。',
  'checkpoints.issue.permission': '没有写入权限。请检查文件和所在目录的权限后重试。',
  'checkpoints.issue.busy': '文件被占用。请关闭正在使用它的程序后重试。',
  'checkpoints.issue.write': '写入失败。请检查文件和磁盘状态后重试。',
  'checkpoints.issue.preview': '文件在预览后有改动，已保留。请重新预览。',
  'checkpoints.issue.restore': '文件在恢复后有改动，已保留当前内容。',
  'checkpoints.undoTag.submodule': '子模块，不撤销',
  'checkpoints.undoTag.oversized': '无法撤销：文件超过 {mb} MB',
  'checkpoints.undoTag.oversizedNoLimit': '无法撤销：文件超过大小上限',
  'checkpoints.undoTag.unsafePath': '无法撤销：路径经过符号链接，或无法安全定位',
  'checkpoints.undoTag.skip': '不撤销',
  'checkpoints.note.scope': '范围为整个仓库 {repo}（当前会话目录位于 {dir}）。被 .gitignore 忽略的文件不受影响。',
  'checkpoints.note.scopeRepo': '范围为整个仓库 {repo}。被 .gitignore 忽略的文件不受影响。',
  'checkpoints.note.ignored': '被 .gitignore 忽略的文件不受影响。',
  'checkpoints.note.directory': '本轮切换过工作目录。此次使用在 {cwd} 保存的检查点。',
  'checkpoints.note.nongit': '此检查点仅记录文件工具修改的文件，不记录命令行所做的修改。',
  'checkpoints.note.uncovered': '以下文件夹中，检查点范围以外的改动不会恢复：{folders}',
  'checkpoints.note.gitignoreChanged': '检查点创建后仓库的 .gitignore 已修改，原先被忽略的文件将保留。',
  'checkpoints.note.lfsOrFilters': '仓库使用了改写文件内容的过滤器（如 Git LFS），恢复后的内容可能与检查点时不完全一致。',
  'checkpoints.footer': '恢复前将当前状态保存为检查点',
  'checkpoints.undoLine.today': '已于 {time} 恢复文件，',
  'checkpoints.undoLine.yesterday': '已于昨天 {time} 恢复文件，',
  'checkpoints.undoLine.date': '已于 {month} 月 {day} 日 {time} 恢复文件，',
  'checkpoints.result.restored': '已恢复 {n} 个文件。',
  'checkpoints.result.partial': '已恢复 {n} 个文件，{skipped} 项未恢复。',
  'checkpoints.result.undoHint': '已保存恢复前的状态。只能撤销最近一次恢复。保存新检查点后无法撤销，恢复后又有改动的文件将跳过。',
  'checkpoints.result.afterIncomplete': '恢复后的状态未能完整记录。只能撤销可核对的改动。',
  'checkpoints.result.skippedTitle': '未恢复的文件',
  'checkpoints.result.undone': '已撤销',
  'checkpoints.result.notUndoneTitle': '没有撤销的',
  'checkpoints.error.restore': '未恢复：{reason}。',
  'checkpoints.error.undo': '未撤销：{reason}。',
  'checkpoints.error.undoPartial': '已撤销 {n} 项，另有 {skipped} 项保留。',
  'checkpoints.error.undoBlocked': '未撤销，保留了 {skipped} 项。',
  'checkpoints.error.fork': '分叉失败：{reason}。',
  'checkpoints.error.preview': '无法计算将变更的文件：{reason}',
  'checkpoints.error.restoreInterrupted': '恢复中途失败：{detail}。',
  'checkpoints.error.restoreInterruptedModified': '恢复中途失败：{detail}。已修改：{paths}。',
  'checkpoints.error.undoInterrupted': '撤销中途失败：{detail}。',
  'checkpoints.error.undoInterruptedModified': '撤销中途失败：{detail}。已修改：{paths}。',
  'checkpoints.error.restoreInterruptedUnknown': '恢复中途失败：{detail}。部分文件可能已修改。',
  'checkpoints.error.undoInterruptedUnknown': '撤销中途失败：{detail}。部分文件可能已修改。',
  'checkpoints.error.undoPointUnsaved': '撤销状态无法保存：{detail}。再次撤销可能会被拒绝。',
  'checkpoints.error.untouched': '文件未发生变化',
  'checkpoints.cause.diskFull': '磁盘空间不足',
  'checkpoints.cause.permission': '没有读写权限（{target}）',
  'checkpoints.cause.fileBusy': '文件被占用（{target}）',
  'checkpoints.cause.system': '文件系统错误（{code}），详情见 DSH 日志',
  'checkpoints.cause.fileChanged': '文件已变化',
  'checkpoints.cause.fileSizeChanged': '读取期间文件大小发生变化（{target}）',
  'checkpoints.cause.backupIncomplete': '文件备份不完整',
  'checkpoints.cause.backupMissing': '文件副本缺失或损坏',
  'checkpoints.cause.nestedRepo': '路径属于另一个 Git 仓库',
  'checkpoints.cause.snapshotIncomplete': '无法确认快照完整，请检查工作区文件和目录的读取权限',
  'checkpoints.cause.gitIndex': '无法核对完整的 Git 索引',
  'checkpoints.cause.gitObject': 'Git 对象无效或与记录不符',
  'checkpoints.cause.gitFailed': '{command} 执行失败，详情见 DSH 日志',
  'checkpoints.cause.gitTimeout': '{command} 执行超时',
  'checkpoints.cause.configInvalid': '设置项“{field}”的值无效',
  'checkpoints.cause.unknown': '发生内部错误，详情见 DSH 日志',
  'checkpoints.listSeparator': '、',
  'checkpoints.notice.forked': '已从第 {turn} 轮之前分叉，原会话保留。',
  'checkpoints.notice.restoredForked': '已恢复 {n} 个文件，并从第 {turn} 轮之前分叉，原会话保留。',
  'checkpoints.notice.partialForked': '已恢复 {n} 个文件（{skipped} 项未恢复），并从第 {turn} 轮之前分叉，原会话保留。',
  'checkpoints.notice.missingOriginal': '因缺少改动前的备份，已跳过“{paths}”。',
  'checkpoints.notice.pendingWrite': '无法核实文件工具是否已写入或删除“{paths}”，已保留现状。',
  'checkpoints.notice.missingTurn': '此目录缺少中间轮次的检查点，无法核实“{paths}”的原件，已保留现状。',
  'checkpoints.notice.afterIncomplete': '{notice} 恢复后的状态未能完整记录。只能撤销可核对的改动。',
  'checkpoints.notice.queueTimeout': '已从第 {turn} 轮之前分叉。排队消息加载超时，请在发送前核对新会话的队列。',
  'checkpoints.notice.queueFailed': '已从第 {turn} 轮之前分叉。移除原消息失败（{reason}），请在发送前核对新会话的队列。',
  'checkpoints.notice.queueUnknown': '已从第 {turn} 轮之前分叉。无法确认排队消息的状态（{reason}），请在发送前核对新会话的队列。',
  'checkpoints.page.summary': '配置检查点的保留时长、存储上限和排除的会话。',
  'checkpoints.page.keepDays': '保留天数',
  'checkpoints.page.keepDaysHint': '会话的全部检查点和存储目录均超过保留天数未更新，或会话连续归档满此天数后，清理该会话的检查点。会话本身保留。',
  'checkpoints.page.maxStoreMB': '每个会话的检查点占用上限（MB）',
  'checkpoints.page.maxStoreMBHint': '达到上限后，新的轮次不再保存检查点。',
  'checkpoints.page.maxFileMB': '每个文件的检查点保存上限（MB）',
  'checkpoints.page.maxFileMBHint': '仅用于按文件保存的检查点（不在 Git 仓库中、仓库使用内容过滤器或未找到 Git）：超出上限的文件不保存内容，恢复时跳过。',
  'checkpoints.page.presets': '不为这些预设的会话保存检查点',
  'checkpoints.page.positiveInteger': '请输入大于 0 的整数',
  'checkpoints.form.unavailable': '检查点设置暂不可用',
  'checkpoints.configUnreadable': '无法读取检查点设置，已暂停按保留天数清理。请检查 checkpoints.json 的读取权限后重试。',
  'checkpoints.configMalformed': '检查点设置无效，已暂停按保留天数清理。请修复 checkpoints.json 后重试。',
}

/** 本功能的英文界面文字，键和 CHECKPOINTS_ZH 一一对应。 */
export const CHECKPOINTS_EN = {
  'checkpoints.action': 'Back to before this turn',
  'checkpoints.reason.running': 'The session is running. You can go back to before this turn after it finishes',
  'checkpoints.reason.noCheckpoint': 'This turn has no checkpoint',
  'checkpoints.configChanged': 'This setting changed elsewhere. Reopen settings and review the change.',
  'checkpoints.reason.expired': "This turn's checkpoint has expired: its contents were removed from the repository",
  'checkpoints.reason.full': "This session's checkpoints have reached the limit; new turns are not saved",
  'checkpoints.reason.gitUnavailable': 'Git was not found; files in this checkpoint cannot be restored',
  'checkpoints.reason.previewChanged': 'Files changed. Preview the changes again',
  'checkpoints.reason.busy': 'Another checkpoint is being processed. Try again later',
  'checkpoints.reason.undoStale': 'The undo record for this restore could not be verified',
  'checkpoints.reason.disconnected': 'The connection to DSH is down',
  'checkpoints.reason.loading': 'Reading checkpoints…',
  'checkpoints.reason.noUndo': 'There is no restore to undo',
  'checkpoints.reason.unavailable': 'Checkpoints are unavailable: {reason}',
  'checkpoints.reason.coverageInterrupted': 'File tool records are incomplete after a change in backup method. Choose a checkpoint after the change.',
  'checkpoints.reason.journalIncomplete': 'The checkpoint log is incomplete. Choose a turn with a complete record to restore files.',
  'checkpoints.reason.rootUnverified': 'Files cannot be restored because the checkpoint directory cannot be verified',
  'checkpoints.reason.contentFilter': 'Files cannot be restored from this checkpoint while the repository uses content filters.',
  'checkpoints.reason.forkOnly': 'The directory history is incomplete. Files cannot be restored. You can fork the session without changing files.',
  'checkpoints.reason.forkDirectory': 'Cannot restore files and fork the session in the same directory. Preview again and use the separate actions',
  'checkpoints.reason.currentUnverified': 'Cannot verify the current working directory. Reopen the session and try again',
  'checkpoints.reason.directoryMismatch': 'Switch back to the working directory {cwd} and try again',
  'checkpoints.reason.directoryMissing': 'Cannot access the original working directory {cwd}. Check whether it was moved or replaced',
  'checkpoints.reason.notInRepo': 'The working directory {cwd} is no longer in a Git repository',
  'checkpoints.reason.badRequest': 'The request is invalid',
  'checkpoints.reason.badRequestDetail': 'The request is invalid: {detail}',
  'checkpoints.subtitle': 'Turn {turn} · {question}',
  'checkpoints.subtitleTurn': 'Turn {turn}',
  'checkpoints.option.files': 'Restore files only',
  'checkpoints.option.filesHint': 'Restores workspace files to their state before this turn; the conversation is unchanged.',
  'checkpoints.option.filesAt': 'Restore files in {cwd} without changing the conversation.',
  'checkpoints.option.repoAt': 'Restore files across the entire repository at {cwd} without changing the conversation.',
  'checkpoints.option.fork': 'Fork session only',
  'checkpoints.option.forkHint': 'Fork from before this message without changing files. The new working directory is unconfirmed.',
  'checkpoints.option.forkAt': 'Fork from before this message in {cwd} without changing files.',
  'checkpoints.option.both': 'Restore files and fork session',
  'checkpoints.option.bothHint': 'Restores files and continues from before this turn in a new session.',
  'checkpoints.option.noFork': 'This session does not support forking',
  'checkpoints.button.files': 'Restore files',
  'checkpoints.button.fork': 'Fork session',
  'checkpoints.button.both': 'Restore and fork',
  'checkpoints.button.cancel': 'Cancel',
  'checkpoints.button.retry': 'Retry',
  'checkpoints.button.undo': 'Undo',
  'checkpoints.button.done': 'Done',
  'checkpoints.close': 'Close',
  'checkpoints.working.restore': 'Restoring files…',
  'checkpoints.working.fork': 'Forking…',
  'checkpoints.working.undo': 'Undoing…',
  'checkpoints.loading': 'Calculating files to change…',
  'checkpoints.files.title': 'Files ({n})',
  'checkpoints.files.deletions': 'Files to delete ({n})',
  'checkpoints.files.previous': 'Previous',
  'checkpoints.files.next': 'Next',
  'checkpoints.files.page': 'Page {page} of {pages}',
  'checkpoints.files.incomplete': 'Can’t restore files because the list is incomplete. Reload the plugin and retry.',
  'checkpoints.tag.restore': 'Restore',
  'checkpoints.tag.rename': 'Restore name and contents (currently “{from}”)',
  'checkpoints.files.none': 'This restore won’t change any files.',
  'checkpoints.files.noneRecorded': 'None of the recorded files need to be restored.',
  'checkpoints.tag.delete': 'Delete',
  'checkpoints.tag.binary': 'Restore binary file',
  'checkpoints.tag.submodule': 'Submodule, not restored',
  'checkpoints.tag.ignoredInside': 'Skipped because the folder contains ignored files',
  'checkpoints.tag.ignoredNow': 'Ignored by Git, not overwritten',
  'checkpoints.tag.ignoredBefore': 'Ignored by Git at checkpoint time. The current file will be kept.',
  'checkpoints.tag.unverifiedBytes': 'Skipped because the original encoding and line endings could not be verified.',
  'checkpoints.tag.oversized': 'Cannot restore: file exceeds {mb} MB',
  'checkpoints.tag.oversizedNoLimit': 'Cannot restore: file exceeds the size limit',
  'checkpoints.tag.unsafePath': 'Cannot restore: the path goes through a symbolic link or cannot be located safely',
  'checkpoints.tag.changedAfter': 'Cannot restore: the saved copy is missing or damaged',
  'checkpoints.tag.skip': 'Not restored',
  'checkpoints.issue.sparse': 'Skipped because this file is outside the sparse checkout.',
  'checkpoints.issue.sparseBefore': 'Git didn’t read this file from disk when saving the checkpoint because it was marked skip-worktree.',
  'checkpoints.issue.undoIgnored': 'Git ignores this file. Remove the ignore rule and retry.',
  'checkpoints.issue.undoSparse': 'Include the file in the sparse checkout or clear its skip-worktree flag, then retry.',
  'checkpoints.issue.pathBlocked': 'Skipped related files because the path is blocked. Check the files and folders at this path.',
  'checkpoints.issue.unconfirmed': 'Kept because the old record doesn’t confirm that a file tool created this file.',
  'checkpoints.issue.missingOriginal': 'Skipped because the original file wasn’t backed up.',
  'checkpoints.issue.pendingWrite': 'Kept unchanged because we couldn’t verify whether a file tool wrote or deleted this file.',
  'checkpoints.issue.missingTurn': 'Kept because this directory is missing a checkpoint for an earlier turn.',
  'checkpoints.issue.nameUnverified': 'Kept because we couldn’t verify the filename on disk.',
  'checkpoints.issue.predates': 'Kept because this file existed before the checkpoint was saved.',
  'checkpoints.issue.ignoreUnverified': 'Kept because we couldn’t verify the Git ignore rules in effect when the checkpoint was saved.',
  'checkpoints.issue.nestedRepo': 'Skipped because this file belongs to another Git repository or worktree.',
  'checkpoints.issue.notAttempted': 'The operation stopped. This item was not processed.',
  'checkpoints.issue.record': 'Changes to {path} were applied, but the result could not be recorded. {reason}',
  'checkpoints.issue.checkDisk': 'Check the disk and try again.',
  'checkpoints.issue.space': 'The disk is full. Free up space and try again.',
  'checkpoints.issue.permission': 'Write permission denied. Check file and folder permissions and try again.',
  'checkpoints.issue.busy': 'The file is in use. Close the app using it and try again.',
  'checkpoints.issue.write': 'Write failed. Check the file and disk and try again.',
  'checkpoints.issue.preview': 'The file changed after the preview. Your edits were kept. Preview again.',
  'checkpoints.issue.restore': 'The file changed after the restore. Your edits were kept.',
  'checkpoints.undoTag.submodule': 'Submodule, not undone',
  'checkpoints.undoTag.oversized': 'Cannot undo: file exceeds {mb} MB',
  'checkpoints.undoTag.oversizedNoLimit': 'Cannot undo: file exceeds the size limit',
  'checkpoints.undoTag.unsafePath': 'Cannot undo: the path goes through a symbolic link or cannot be located safely',
  'checkpoints.undoTag.skip': 'Not undone',
  'checkpoints.note.scope': "Scope: the whole repository {repo} (this session's directory is in {dir}). Files ignored by .gitignore are not affected.",
  'checkpoints.note.scopeRepo': 'Scope: the whole repository {repo}. Files ignored by .gitignore are not affected.',
  'checkpoints.note.ignored': 'Files ignored by .gitignore are not affected.',
  'checkpoints.note.directory': 'The working directory changed during this turn. This checkpoint was saved in {cwd}.',
  'checkpoints.note.nongit': 'This checkpoint covers changes made by file tools. Command-line changes are excluded.',
  'checkpoints.note.uncovered': 'Changes in these folders that are outside this checkpoint are not restored: {folders}',
  'checkpoints.note.gitignoreChanged': "The repository's .gitignore changed after the checkpoint; previously ignored files are kept.",
  'checkpoints.note.lfsOrFilters': 'The repository uses filters that rewrite file contents (such as Git LFS); restored contents may not exactly match the checkpoint.',
  'checkpoints.footer': 'The current state is saved as a checkpoint before restoring',
  'checkpoints.undoLine.today': 'Files restored at {time}. ',
  'checkpoints.undoLine.yesterday': 'Files restored yesterday at {time}. ',
  'checkpoints.undoLine.date': 'Files restored on {month}/{day} at {time}. ',
  'checkpoints.result.restored': 'Restored {n} files.',
  'checkpoints.result.partial': 'Restored {n} files; {skipped} items were not restored.',
  'checkpoints.result.undoHint': 'The pre-restore state was saved. You can undo only the latest restore, until a new checkpoint is saved. Files changed since the restore will be skipped.',
  'checkpoints.result.afterIncomplete': 'The restore record is incomplete. Only verified changes can be undone.',
  'checkpoints.result.skippedTitle': 'Files not restored',
  'checkpoints.result.undone': 'Undone',
  'checkpoints.result.notUndoneTitle': 'Not undone',
  'checkpoints.error.restore': 'Not restored: {reason}.',
  'checkpoints.error.undo': 'Not undone: {reason}.',
  'checkpoints.error.undoPartial': '{n} undone, {skipped} kept.',
  'checkpoints.error.undoBlocked': 'Nothing was undone. Kept {skipped} unchanged.',
  'checkpoints.error.fork': 'Fork failed: {reason}.',
  'checkpoints.error.preview': 'Could not calculate the files to change: {reason}',
  'checkpoints.error.restoreInterrupted': 'Restore failed partway through: {detail}.',
  'checkpoints.error.restoreInterruptedModified': 'Restore failed partway through: {detail}. Modified: {paths}.',
  'checkpoints.error.undoInterrupted': 'Undo failed partway through: {detail}.',
  'checkpoints.error.undoInterruptedModified': 'Undo failed partway through: {detail}. Modified: {paths}.',
  'checkpoints.error.restoreInterruptedUnknown': 'Restore failed partway through: {detail}. Some files may have been modified.',
  'checkpoints.error.undoInterruptedUnknown': 'Undo failed partway through: {detail}. Some files may have been modified.',
  'checkpoints.error.undoPointUnsaved': 'Undo state could not be saved: {detail}. Undoing again may be refused.',
  'checkpoints.error.untouched': 'Files are unchanged',
  'checkpoints.cause.diskFull': 'The disk is full',
  'checkpoints.cause.permission': 'Permission denied ({target})',
  'checkpoints.cause.fileBusy': 'The file is in use ({target})',
  'checkpoints.cause.system': 'File system error ({code}). See the DSH log for details',
  'checkpoints.cause.fileChanged': 'A file changed',
  'checkpoints.cause.fileSizeChanged': 'The file size changed while it was being read ({target})',
  'checkpoints.cause.backupIncomplete': 'The file backup is incomplete',
  'checkpoints.cause.backupMissing': 'A saved file copy is missing or damaged',
  'checkpoints.cause.nestedRepo': 'The path belongs to another Git repository',
  'checkpoints.cause.snapshotIncomplete': 'The snapshot may be incomplete. Check read permissions for the workspace files and folders',
  'checkpoints.cause.gitIndex': 'Unable to verify the full Git index',
  'checkpoints.cause.gitObject': 'A Git object is invalid or does not match its record',
  'checkpoints.cause.gitFailed': '{command} failed. See the DSH log for details',
  'checkpoints.cause.gitTimeout': '{command} timed out',
  'checkpoints.cause.configInvalid': 'The value of “{field}” is not valid',
  'checkpoints.cause.unknown': 'Unexpected error. See the DSH log for details',
  'checkpoints.listSeparator': ', ',
  'checkpoints.notice.forked': 'Forked from before turn {turn}. The original session is kept.',
  'checkpoints.notice.restoredForked': 'Restored {n} files and forked from before turn {turn}. The original session is kept.',
  'checkpoints.notice.partialForked': 'Restored {n} files ({skipped} items not restored) and forked from before turn {turn}. The original session is kept.',
  'checkpoints.notice.missingOriginal': 'Skipped {paths} because no original backup was available.',
  'checkpoints.notice.pendingWrite': 'Kept {paths} unchanged because we couldn’t verify whether a file tool wrote or deleted them.',
  'checkpoints.notice.missingTurn': 'Kept {paths} unchanged because this directory is missing a checkpoint for an earlier turn.',
  'checkpoints.notice.afterIncomplete': '{notice} The restore record is incomplete. Only verified changes can be undone.',
  'checkpoints.notice.queueTimeout': 'Forked from before turn {turn}. The queue timed out. Check the new session’s queue before sending.',
  'checkpoints.notice.queueFailed': 'Forked from before turn {turn}. Could not remove the original message ({reason}). Check the new session’s queue before sending.',
  'checkpoints.notice.queueUnknown': 'Forked from before turn {turn}. Queue status is unknown ({reason}). Check the new session’s queue before sending.',
  'checkpoints.page.summary': 'Configure checkpoint retention, storage limits and excluded sessions.',
  'checkpoints.page.keepDays': 'Days to keep',
  'checkpoints.page.keepDaysHint': 'Checkpoints are cleared when all checkpoints and their storage folder have remained unchanged for this many days, or when the session has been archived for this long. The session itself is kept.',
  'checkpoints.page.maxStoreMB': 'Checkpoint storage limit per session (MB)',
  'checkpoints.page.maxStoreMBHint': 'Once the limit is reached, new turns no longer save checkpoints.',
  'checkpoints.page.maxFileMB': 'Checkpoint storage limit per file (MB)',
  'checkpoints.page.maxFileMBHint': 'Applies to file-based checkpoints (outside a Git repository, with content filters, or without Git): oversized files are not saved and are skipped during restore.',
  'checkpoints.page.presets': 'Skip checkpoints for sessions on these agent presets',
  'checkpoints.page.positiveInteger': 'Enter a whole number greater than 0',
  'checkpoints.form.unavailable': 'Checkpoint settings are unavailable',
  'checkpoints.configUnreadable': 'Can’t read checkpoint settings. Age-based cleanup is paused. Check read access to checkpoints.json and retry.',
  'checkpoints.configMalformed': 'Invalid checkpoint settings. Age-based cleanup is paused. Correct checkpoints.json and retry.',
}

// ---------- 纯函数：找轮次 ----------

/**
 * 从 TurnLocation 取检查点要的坐标：轮次号和这一轮 turn/start 事件的序号。
 * @param {object | undefined} turn ChatSnapshot 里的 TurnLocation（ui-conversation 的 timeline.turns 的值）。
 * @returns {{turn: number, seq: number | undefined} | undefined} 坐标；轮次号不是整数时 undefined。
 */
function checkpointsTargetOf(turn) {
  if (!Number.isSafeInteger(turn?.turn)) return undefined
  const seq = turn.start?.seq
  return { turn: turn.turn, seq: Number.isSafeInteger(seq) ? seq : undefined }
}

/**
 * 一条助手消息属于哪一轮（照官方「分支」和 rerunTarget 的办法：turn-tail 的
 * closing.finalNode.messageId）。纯函数。
 * @param {object | null | undefined} snapshot useChat 的 ChatSnapshot。
 * @param {string} messageId 图标排条目收到的助手消息 id。
 * @returns {{turn: number, seq: number | undefined} | undefined} 这一轮的坐标；找不到时 undefined（不渲染图标）。
 */
const CHECKPOINTS_TURN_INDEX = new WeakMap()

/** 按 turns Map 懒建 messageId → turn 索引，流式每帧查找从 O(T²) 降为 O(T)。 */
function checkpointsTurnByMessage(turns, messageId) {
  let cached = CHECKPOINTS_TURN_INDEX.get(turns)
  if (cached === undefined || cached.size !== turns.size) {
    const byMessage = new Map()
    for (const turn of turns.values()) {
      const id = turn?.data?.get?.('turn-tail')?.closing?.finalNode?.messageId
      if (typeof id === 'string' && id !== '' && !byMessage.has(id)) byMessage.set(id, turn)
    }
    cached = { size: turns.size, byMessage }
    CHECKPOINTS_TURN_INDEX.set(turns, cached)
  }
  return cached.byMessage.get(messageId)
}

export function checkpointsTurnOf(snapshot, messageId) {
  if (typeof messageId !== 'string' || messageId === '') return undefined
  const turns = snapshot?.timeline?.turns
  if (!(turns instanceof Map)) return undefined
  const turn = checkpointsTurnByMessage(turns, messageId)
  return turn === undefined ? undefined : checkpointsTargetOf(turn)
}

/**
 * 轮次末尾的小按钮该不该出现：只对图标排不出现的已结束轮次（没有最终回答，或最终回答没有
 * messageId；DSH 的 TurnTailNodeView 在这两种情况下不渲染 assistant-actions）。纯函数。
 * @param {object | undefined} turn turnTail 条目收到的 TurnLocation。
 * @returns {{turn: number, seq: number | undefined} | undefined} 要出现时是这一轮的坐标，否则 undefined。
 */
export function checkpointsTailTarget(turn) {
  const tail = turn?.data?.get?.('turn-tail')
  if (tail === undefined || tail === null) return undefined
  const closing = tail.closing
  if (closing !== null && closing !== undefined && closing.finalNode?.messageId !== undefined) return undefined
  return checkpointsTargetOf(turn)
}

/**
 * 两个坐标是否相同（useChat 的比较函数，快照重发布时不触发重渲染）。
 * @param {{turn: number, seq?: number} | undefined} a 上一次的坐标。
 * @param {{turn: number, seq?: number} | undefined} b 这一次的坐标。
 * @returns {boolean} 相同是 true。
 */
function checkpointsSameTarget(a, b) {
  if (a === b) return true
  return a !== undefined && b !== undefined && a.turn === b.turn && a.seq === b.seq
}

/**
 * 这一轮的提问文字：轮次里第一个 kind 'user' 的聊天节点里的文字块（图片、文件这类块略过）。
 * @param {object | null | undefined} snapshot useChat 的 ChatSnapshot。
 * @param {number} turnNumber 轮次号。
 * @returns {string} 提问文字；找不到时空串。
 */
export function checkpointsQuestionOf(snapshot, turnNumber) {
  const keys = snapshot?.locations?.getTurn?.(turnNumber)
  if (!Array.isArray(keys)) return ''
  for (const key of keys) {
    const node = snapshot.nodes?.get?.(key)
    if (node?.kind !== 'user') continue
    const content = Array.isArray(node.data?.content) ? node.data.content : []
    return content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join(' ')
  }
  return ''
}

/** 弹窗副标题里提问最多显示的字数（「这一轮提问的前 30 个字」）。 */
const CHECKPOINTS_QUESTION_CHARS = 30

/**
 * 弹窗的副标题：「第 N 轮 · 这一轮提问的前 30 个字」，没有提问文字时只写轮次。纯函数。
 * @param {number} turn 轮次号。
 * @param {string} question 提问文字。
 * @returns {{key: string, params: Record<string, string>}} 词条和参数。
 */
export function checkpointsSubtitle(turn, question) {
  const text = String(question ?? '').replace(/\s+/g, ' ').trim()
  if (text === '') return { key: 'checkpoints.subtitleTurn', params: { turn: String(turn) } }
  const chars = Array.from(text)
  const short = chars.length > CHECKPOINTS_QUESTION_CHARS ? `${chars.slice(0, CHECKPOINTS_QUESTION_CHARS).join('')}…` : text
  return { key: 'checkpoints.subtitle', params: { turn: String(turn), question: short } }
}

// ---------- 纯函数：能不能回到这一轮 ----------

/** 最后一条检查点记录的轮次号（没有记录时 undefined）。 */
function checkpointsLastTurn(entries) {
  let last
  for (const entry of entries) if (Number.isSafeInteger(entry?.turn) && (last === undefined || entry.turn > last)) last = entry.turn
  return last
}

/**
 * 这一轮能不能回到开始前。输入是 list 的回答（eligible、full、entries、undo）加会话状态和
 * 这一轮的坐标。轮次本身的原因先于环境原因（先「没有检查点」后「会话进行中」）：
 * 等会话结束也救不了前者，提示要写救不了的那一个。full 只影响没有记录的新轮次（轮次号
 * 大于最后一条记录，或一条记录都没有），原因写成 'full'；expired 是弹窗里 preview 核对出
 * 已失效的轮次。undo 不影响入口（撤销那一行在弹窗里）。纯函数。
 * @param {{entries?: object[], eligible?: boolean, full?: boolean, undo?: object | null, running?: boolean, turn: number, seq?: number, expired?: ReadonlySet<number>}} input list 的回答、会话是否在运行、轮次号、turn/start 的序号（给了就要和记录对上）、已失效的轮次。
 * @returns {{ok: true, entry: object} | {ok: false, reason: 'no-checkpoint' | 'full' | 'expired' | 'running'}} 结果。
 */
export function checkpointAvailability({ entries, eligible, full, running, turn, seq, expired }) {
  if (eligible !== true) return { ok: false, reason: 'no-checkpoint' }
  const list = Array.isArray(entries) ? entries : []
  const entry = list.find(item => item?.turn === turn)
  const seqMismatch = entry !== undefined && Number.isSafeInteger(seq) && entry.seq !== seq
  if (entry === undefined || seqMismatch) {
    const last = checkpointsLastTurn(list)
    if (full === true && (last === undefined || turn > last)) return { ok: false, reason: 'full' }
    return { ok: false, reason: 'no-checkpoint' }
  }
  // 失效的是当前目录的树。另一份检查点仍需允许切换目录后重新预览。
  if (expired?.has?.(turn) && !list.some(item => item !== entry && item?.turn === turn)) return { ok: false, reason: 'expired' }
  if (running === true) return { ok: false, reason: 'running' }
  return { ok: true, entry }
}

/**
 * 入口按钮的状态：数据层这个会话的快照加上这一轮的坐标。还没读到 list 时是 'loading'，
 * 读失败而且没有上一份时是失败原因（断线是 'disconnected'，别的是 'unavailable'；cause 是数据层
 * 记下的那次失败，提示里写它的原因）；读到了交给 checkpointAvailability（之后再读失败也照旧用上一份）。纯函数。
 * @param {{value?: object, error?: {reason: string, message: string, detail?: string}, expired?: ReadonlySet<number>} | undefined} listState createCheckpointsApi 的 peek 结果。
 * @param {{turn: number, seq?: number, running: boolean}} target 这一轮的坐标和会话是否在运行。
 * @returns {{ok: true, entry: object} | {ok: false, reason: string, cause?: object}} 结果。
 */
export function checkpointsEntryView(listState, { turn, seq, running }) {
  if (listState?.value === undefined) {
    if (listState?.error === undefined) return { ok: false, reason: 'loading' }
    const cause = listState.error
    return { ok: false, reason: cause.reason === 'disconnected' ? 'disconnected' : 'unavailable', cause }
  }
  return checkpointAvailability({ ...listState.value, running, turn, seq, expired: listState.expired })
}

/** 原因 → 词条键（not-eligible 和 no-checkpoint 同一句）。 */
const CHECKPOINTS_REASON_KEYS = {
  'config-unreadable': 'checkpoints.configUnreadable',
  'config-malformed': 'checkpoints.configMalformed',
  running: 'checkpoints.reason.running',
  'no-checkpoint': 'checkpoints.reason.noCheckpoint',
  'not-eligible': 'checkpoints.reason.noCheckpoint',
  expired: 'checkpoints.reason.expired',
  full: 'checkpoints.reason.full',
  'git-unavailable': 'checkpoints.reason.gitUnavailable',
  'preview-incomplete': 'checkpoints.files.incomplete',
  'preview-changed': 'checkpoints.reason.previewChanged',
  'fork-directory': 'checkpoints.reason.forkDirectory',
  'coverage-interrupted': 'checkpoints.reason.coverageInterrupted',
  'journal-incomplete': 'checkpoints.reason.journalIncomplete',
  'root-unverified': 'checkpoints.reason.rootUnverified',
  'content-filter': 'checkpoints.reason.contentFilter',
  'current-unverified': 'checkpoints.reason.currentUnverified',
  busy: 'checkpoints.reason.busy',
  'undo-stale': 'checkpoints.reason.undoStale',
  disconnected: 'checkpoints.reason.disconnected',
  loading: 'checkpoints.reason.loading',
}

// 文件不能恢复时，仍可在权限允许的情况下单独分叉。
const CHECKPOINTS_FORK_ONLY = new Set(['root-unverified', 'content-filter', 'journal-incomplete', 'coverage-interrupted'])

/** 宿主在改文件之前就拒绝的原因：这几种失败时「文件没有改动」一定成立。 */
const CHECKPOINTS_UNTOUCHED_REASONS = new Set(['running', 'busy', 'expired', 'no-checkpoint', 'not-eligible', 'git-unavailable', 'not-in-repo', 'root-unverified', 'current-unverified', 'directory-mismatch', 'directory-missing', 'bad-request', 'undo-stale', 'fork-directory'])

/** 重试也没用的原因（检查点不在了、不存在）：弹窗里不给「重试」。 */
const CHECKPOINTS_FINAL_REASONS = new Set(['expired', 'no-checkpoint', 'not-eligible', 'undo-stale', 'root-unverified'])

/** 宿主的错误码 → 词条键；不认识的错误码按 unknown 写。 */
const CHECKPOINTS_CAUSE_KEYS = {
  'disk-full': 'checkpoints.cause.diskFull',
  'permission-denied': 'checkpoints.cause.permission',
  'file-busy': 'checkpoints.cause.fileBusy',
  'system-error': 'checkpoints.cause.system',
  'file-changed': 'checkpoints.cause.fileChanged',
  'file-size-changed': 'checkpoints.cause.fileSizeChanged',
  'backup-incomplete': 'checkpoints.cause.backupIncomplete',
  'backup-missing': 'checkpoints.cause.backupMissing',
  'nested-repo': 'checkpoints.cause.nestedRepo',
  'snapshot-incomplete': 'checkpoints.cause.snapshotIncomplete',
  'git-index-unverified': 'checkpoints.cause.gitIndex',
  'git-object-invalid': 'checkpoints.cause.gitObject',
  'git-failed': 'checkpoints.cause.gitFailed',
  'git-timeout': 'checkpoints.cause.gitTimeout',
  'config-invalid': 'checkpoints.cause.configInvalid',
  unknown: 'checkpoints.cause.unknown',
}

/** 配置项 → 它在配置页上的名称；页面上没有的项按原名写。 */
const CHECKPOINTS_FIELD_KEYS = {
  keepDays: 'checkpoints.page.keepDays',
  maxStoreMB: 'checkpoints.page.maxStoreMB',
  maxFileMB: 'checkpoints.page.maxFileMB',
  skipPresets: 'checkpoints.page.presets',
}

/**
 * 失败的原因：宿主给了错误码时是词条和参数；否则是网页端自己记下的原文 detail（HTTP 状态码、DSH 分叉接口的报错），
 * 去掉首尾空白和末尾的句号，句子由词条收尾；都没有时空串。
 */
function checkpointsDetailOf(failure) {
  const code = failure?.errorCode
  if (typeof code !== 'string') return String(failure?.detail ?? '').trim().replace(/[。.]+$/u, '')
  const params = { ...failure.errorParams }
  if (Object.hasOwn(CHECKPOINTS_FIELD_KEYS, params.field)) params.field = { key: CHECKPOINTS_FIELD_KEYS[params.field] }
  return { key: Object.hasOwn(CHECKPOINTS_CAUSE_KEYS, code) ? CHECKPOINTS_CAUSE_KEYS[code] : CHECKPOINTS_CAUSE_KEYS.unknown, params }
}

/**
 * 一个失败原因怎么写，句子都由本功能的中英文词条按原因码、错误码和参数写，宿主写给日志的 message 不显示。
 * 有自己词条的原因给词条：not-in-repo 写出工作目录，bad-request 有具体原因时附在后面，'unavailable'
 * 写读不到检查点列表的原因（cause）。failed 和不认识的原因没有自己的词条：按错误码写原因
 * （checkpoints.cause.*），没有错误码时显示 detail，再没有时显示原因码；调用方把它套进所在步骤的词条
 * （「未恢复：」「分叉失败：」）。纯函数。
 * @param {{reason?: string, errorCode?: string, errorParams?: object, detail?: string, cwd?: string, cause?: object} | undefined} failure 失败（数据层的 { reason, message, … }，或入口的 'loading'、'disconnected'、'unavailable'）。
 * @returns {{key: string, params?: Record<string, unknown>} | {text: string}} 词条和参数，或者直接显示的原文。
 */
export function checkpointsReasonText(failure) {
  const reason = failure?.reason
  if (Object.hasOwn(CHECKPOINTS_REASON_KEYS, reason)) return { key: CHECKPOINTS_REASON_KEYS[reason] }
  if (reason === 'directory-mismatch' || reason === 'directory-missing') {
    const key = reason === 'directory-mismatch' ? 'checkpoints.reason.directoryMismatch' : 'checkpoints.reason.directoryMissing'
    return { key, params: { cwd: String(failure.cwd ?? '') } }
  }
  if (reason === 'not-in-repo') return { key: 'checkpoints.reason.notInRepo', params: { cwd: String(failure.cwd ?? '') } }
  if (reason === 'unavailable') return { key: 'checkpoints.reason.unavailable', params: { reason: checkpointsReasonText(failure.cause) } }
  const detail = checkpointsDetailOf(failure)
  if (reason === 'bad-request') return detail === '' ? { key: 'checkpoints.reason.badRequest' } : { key: 'checkpoints.reason.badRequestDetail', params: { detail } }
  if (typeof detail !== 'string') return detail
  return { text: detail === '' ? String(reason ?? '') : detail }
}

/**
 * 写回做到一半失败（宿主答 failed，带 operation、changed、错误码）时弹窗里的那一整行：哪一种写回
 * 中途失败、原因、已经改动的文件（changed 由 checkpointsSay 按词典的分隔符拼）；changed 是 null
 * （宿主不知道改了哪些）时写「部分文件可能已修改」。不套「未恢复：」：文件可能已经改了一部分。纯函数。
 * @param {{reason: string, operation: 'restore' | 'undo', changed: string[] | null, errorCode?: string, errorParams?: object, detail?: string}} failure 失败。
 * @returns {{key: string, params: Record<string, unknown>}} 词条和参数。
 */
function checkpointsInterruptedLine(failure) {
  const detail = checkpointsDetailOf(failure) || failure.reason
  const undo = failure.operation === 'undo'
  if (failure.changed === null) return { key: undo ? 'checkpoints.error.undoInterruptedUnknown' : 'checkpoints.error.restoreInterruptedUnknown', params: { detail } }
  if (failure.changed.length === 0) return { key: undo ? 'checkpoints.error.undoInterrupted' : 'checkpoints.error.restoreInterrupted', params: { detail } }
  return {
    key: undo ? 'checkpoints.error.undoInterruptedModified' : 'checkpoints.error.restoreInterruptedModified',
    params: { detail, paths: failure.changed },
  }
}

// ---------- 纯函数：弹窗里的文字 ----------

/**
 * 三种做法：标题、说明和要不要分叉、要不要恢复文件。纯函数，文字由调用方过词典。
 * @returns {{id: 'files' | 'fork' | 'both', label: string, hint: string, forks: boolean, restoresFiles: boolean}[]} 选项，按显示顺序。
 */
export function restoreOptions() {
  return [
    { id: 'files', label: 'checkpoints.option.files', hint: 'checkpoints.option.filesHint', forks: false, restoresFiles: true },
    { id: 'fork', label: 'checkpoints.option.fork', hint: 'checkpoints.option.forkHint', forks: true, restoresFiles: false },
    { id: 'both', label: 'checkpoints.option.both', hint: 'checkpoints.option.bothHint', forks: true, restoresFiles: true },
  ]
}

/**
 * 主按钮的文字（「恢复文件」「分叉会话」「恢复文件并分叉会话」）。纯函数。
 * @param {'files' | 'fork' | 'both'} option 选中的做法。
 * @returns {string} 词条键。
 */
export function restoreButtonLabel(option) {
  if (option === 'files') return 'checkpoints.button.files'
  if (option === 'fork') return 'checkpoints.button.fork'
  return 'checkpoints.button.both'
}

/** 逐项说明适用于恢复和撤销。 */
const CHECKPOINTS_SKIP_TAGS = {
  'ignored-inside': 'checkpoints.tag.ignoredInside',
  'ignored-now': 'checkpoints.tag.ignoredNow',
  'ignored-before': 'checkpoints.tag.ignoredBefore',
  'unverified-bytes': 'checkpoints.tag.unverifiedBytes',
  'path-blocked': 'checkpoints.issue.pathBlocked',
  unconfirmed: 'checkpoints.issue.unconfirmed',
  'missing-original': 'checkpoints.issue.missingOriginal',
  'pending-write': 'checkpoints.issue.pendingWrite',
  'missing-turn': 'checkpoints.issue.missingTurn',
  'name-unverified': 'checkpoints.issue.nameUnverified',
  'predates-checkpoint': 'checkpoints.issue.predates',
  'ignore-unverified': 'checkpoints.issue.ignoreUnverified',
  'nested-repo': 'checkpoints.issue.nestedRepo',
  'not-attempted': 'checkpoints.issue.notAttempted',
  'disk-full': 'checkpoints.issue.space',
  'permission-denied': 'checkpoints.issue.permission',
  'file-busy': 'checkpoints.issue.busy',
  sparse: 'checkpoints.issue.sparse',
  'sparse-before': 'checkpoints.issue.sparseBefore',
  'write-failed': 'checkpoints.issue.write',
  'changed-since-preview': 'checkpoints.issue.preview',
  'changed-since-restore': 'checkpoints.issue.restore',
}

/** 行数：非负整数，别的当 0。 */
function checkpointsCount(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0
}

/**
 * 文件列表的一行：action 加 reason 变成行里的标签。delete 写「删除」；skip 写原因
 * （oversized 带上单个文件的上限，配置里读不到时写「大小限制」）；restore 写「恢复」，
 * 右边是「现在 → 检查点」的行数，二进制文件单独标明。纯函数。
 * @param {{path: string, action: string, added?: number, deleted?: number, binary?: boolean, reason?: string}} file preview 的 files 里的一条，或 restore、undo 结果 skipped 里的一条（当作 skip）。
 * @param {{maxFileMB?: number, undo?: boolean}} [options] 宿主配置里单个文件的上限（MB）；undo 为 true 时 skip 的原因照撤销的说法写（撤销没写回的那张列表）。
 * @returns {{path: string, tag?: {key: string, params?: Record<string, string>}, counts?: {added: number, deleted: number}}} 行。
 */
export function fileRowView(file, { maxFileMB, undo = false } = {}) {
  const path = String(file?.path ?? '')
  if (file?.action === 'delete') return { path, tag: { key: 'checkpoints.tag.delete' } }
  if (file?.action === 'restore') {
    if (file.from) return { path, tag: { key: 'checkpoints.tag.rename', params: { from: file.from } } }
    if (file.binary === true) return { path, tag: { key: 'checkpoints.tag.binary' } }
    return { path, tag: { key: 'checkpoints.tag.restore' }, counts: { added: checkpointsCount(file.added), deleted: checkpointsCount(file.deleted) } }
  }
  if (undo && file?.reason === 'ignored-now') return { path, tag: { key: 'checkpoints.issue.undoIgnored' } }
  if (undo && file?.reason === 'sparse') return { path, tag: { key: 'checkpoints.issue.undoSparse' } }
  if (Object.hasOwn(CHECKPOINTS_SKIP_TAGS, file?.reason)) return { path, tag: { key: CHECKPOINTS_SKIP_TAGS[file.reason] } }
  const tags = undo ? 'checkpoints.undoTag.' : 'checkpoints.tag.'
  if (file?.reason === 'oversized') {
    return Number.isFinite(maxFileMB) && maxFileMB > 0
      ? { path, tag: { key: tags + 'oversized', params: { mb: String(maxFileMB) } } }
      : { path, tag: { key: tags + 'oversizedNoLimit' } }
  }
  // 撤销不会产生 changed-after：撤销列表里没有它的词条。
  const reasons = { submodule: 'submodule', ...(undo ? {} : { 'changed-after': 'changedAfter' }), 'unsafe-path': 'unsafePath' }
  return { path, tag: { key: tags + (Object.hasOwn(reasons, file?.reason) ? reasons[file.reason] : 'skip') } }
}

// 清单包含跳过项。删除文件数与删去的文本行数分别统计。
export function summaryOf(preview) {
  const files = Array.isArray(preview?.files) ? preview.files : []
  let added = 0
  let deleted = 0
  let deletions = 0
  for (const file of files) {
    if (file?.action === 'delete') deletions++
    if (file?.action === 'skip' || file?.binary === true) continue
    added += checkpointsCount(file?.added)
    deleted += checkpointsCount(file?.deleted)
  }
  return { total: files.length, deletions, added, deleted }
}

/**
 * 路径最后一段（`/` 和 `\` 都算分隔；结尾的分隔符先去掉）。
 * @param {string} path 路径。
 * @returns {string} 最后一段。
 */
function checkpointsBaseName(path) {
  const trimmed = String(path ?? '').replace(/[/\\]+$/, '')
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1)
}

/**
 * 会话目录相对仓库根的路径（`/` 分隔）；不在根之内或算不出时 undefined。Windows 路径不分大小写。
 * @param {string} root 仓库根。
 * @param {string | undefined} cwd 会话工作目录。
 * @returns {string | undefined} 相对路径。
 */
function checkpointsRelativeDir(root, cwd) {
  if (typeof cwd !== 'string' || cwd === '' || typeof root !== 'string' || root === '') return undefined
  const rest = workbenchPathBelow(root, cwd)
  return rest === undefined || rest.length === 0 ? undefined : rest.join('/')
}

/**
 * 文件列表下面的说明句：git 仓库写范围（会话目录不是仓库根时带上仓库名和
 * 会话目录），不在 git 里写只记文件工具改过的文件；notes 里的 'gitignore-changed'、
 * 'lfs-or-filters' 各一句，不认识的忽略；uncovered 是会话能写、但不全在检查点范围内的文件夹。纯函数。
 * @param {{kind: string, root: string, cwdInside: boolean, notes?: string[], uncovered?: string[]}} preview preview 的回答。
 * @param {{cwd?: string}} [session] 会话列表条目的工作目录（算会话目录在仓库里的相对路径）。
 * @returns {{key: string, params?: Record<string, string>, tone: 'info' | 'warning'}[]} 说明句，按显示顺序。
 */
export function noteLines(preview, { cwd } = {}) {
  const notes = Array.isArray(preview?.notes) ? preview.notes : []
  const lines = []
  if (notes.includes('multiple-directories') && preview.cwd) {
    lines.push({ key: 'checkpoints.note.directory', params: { cwd: preview.cwd }, tone: 'info' })
  }
  if (preview?.kind === 'files' || notes.includes('nongit')) {
    lines.push({ key: 'checkpoints.note.nongit', tone: 'warning' })
  } else if (preview?.cwdInside === false) {
    const repo = checkpointsBaseName(preview.root)
    const dir = checkpointsRelativeDir(preview.root, preview.cwd ?? cwd)
    lines.push(dir === undefined
      ? { key: 'checkpoints.note.scopeRepo', params: { repo }, tone: 'info' }
      : { key: 'checkpoints.note.scope', params: { repo, dir }, tone: 'info' })
  } else {
    lines.push({ key: 'checkpoints.note.ignored', tone: 'info' })
  }
  if (preview?.uncovered?.length > 0) lines.push({ key: 'checkpoints.note.uncovered', params: { folders: preview.uncovered.join(' · ') }, tone: 'warning' })
  if (notes.includes('gitignore-changed')) lines.push({ key: 'checkpoints.note.gitignoreChanged', tone: 'info' })
  if (notes.includes('lfs-or-filters')) lines.push({ key: 'checkpoints.note.lfsOrFilters', tone: 'warning' })
  return lines
}

/** 两位数补零。 */
function checkpointsPad(value) {
  return String(value).padStart(2, '0')
}

/** 两个本地时间是不是同一天。 */
function checkpointsSameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/**
 * 弹窗最上面的撤销那一行（「你在 21:07 恢复过一次，撤销」）：今天写时分，昨天写
 * 「昨天」，更早写月日（检查点默认留 14 天，撤销点可能是几天前的）。按本地时区。纯函数。
 * @param {{time: number, turn?: number} | null | undefined} undo list 的 undo。
 * @param {number} now 现在的毫秒时间戳（测试注入）。
 * @returns {{key: string, params: Record<string, string>} | undefined} 词条和参数；没有可撤销的恢复时 undefined。
 */
export function undoLine(undo, now) {
  if (undo === null || typeof undo !== 'object' || !Number.isFinite(undo.time)) return undefined
  const at = new Date(undo.time)
  const today = new Date(now)
  const time = `${checkpointsPad(at.getHours())}:${checkpointsPad(at.getMinutes())}`
  if (checkpointsSameDay(at, today)) return { key: 'checkpoints.undoLine.today', params: { time } }
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (checkpointsSameDay(at, yesterday)) return { key: 'checkpoints.undoLine.yesterday', params: { time } }
  return { key: 'checkpoints.undoLine.date', params: { month: String(at.getMonth() + 1), day: String(at.getDate()), time } }
}

/**
 * 恢复或撤销结果的那一句。撤销成功只写「已撤销。」：撤销有没写回的项时宿主答失败，弹窗走失败视图。纯函数。
 * @param {{restored: number, skipped: object[]}} result restore、undo 的回答。
 * @param {'restore' | 'undo'} kind 哪一种结果。
 * @returns {{key: string, params: Record<string, string>}} 词条和参数。
 */
export function checkpointsResultLine(result, kind) {
  const n = String(checkpointsCount(result?.restored))
  const skipped = Array.isArray(result?.skipped) ? result.skipped.length : 0
  if (kind === 'undo') {
    if (!skipped) return { key: 'checkpoints.result.undone', params: {} }
    return n === '0'
      ? { key: 'checkpoints.error.undoBlocked', params: { skipped: String(skipped) } }
      : { key: 'checkpoints.error.undoPartial', params: { n, skipped: String(skipped) } }
  }
  return skipped === 0 ? { key: 'checkpoints.result.restored', params: { n } } : { key: 'checkpoints.result.partial', params: { n, skipped: String(skipped) } }
}

/**
 * 分叉成功后新会话输入框上方那一行提示。恢复后的状态没记全（afterIncomplete）时整句后面
 * 接上弹窗里同一句提示：分叉成功弹窗就关了，这是用户唯一看得到的地方。纯函数。
 * @param {number} turn 轮次号。
 * @param {{restored: number, skipped: object[], afterIncomplete?: true} | undefined} restored 先恢复了文件时的结果；只分叉时 undefined。
 * @returns {{key: string, params: Record<string, string | object>}} 词条和参数（checkpointsSay 读成句子）。
 */
export function checkpointsForkNotice(turn, restored) {
  const params = { turn: String(turn) }
  if (restored === undefined) return { key: 'checkpoints.notice.forked', params }
  const n = String(checkpointsCount(restored.restored))
  const skipped = Array.isArray(restored.skipped) ? restored.skipped.length : 0
  const notice = skipped === 0
    ? { key: 'checkpoints.notice.restoredForked', params: { ...params, n } }
    : { key: 'checkpoints.notice.partialForked', params: { ...params, n, skipped: String(skipped) } }
  return restored.afterIncomplete === true ? { key: 'checkpoints.notice.afterIncomplete', params: { notice } } : notice
}

// ---------- 纯函数：弹窗的状态机 ----------

/** 弹窗关着的状态。 */
const CHECKPOINTS_DIALOG_CLOSED = Object.freeze({ phase: 'closed' })

/** 三种做法的 id。 */
const CHECKPOINTS_CHOICES = ['files', 'fork', 'both']

// 分叉只能继承轮次开始之前的事件。后续进入的工作树不在这个事件前缀里。
function checkpointsCanCombine(preview) {
  return preview?.separateFork === false && typeof preview.cwd === 'string' && preview.cwd !== ''
    && preview.forkCwd === preview.cwd && !preview.notes?.includes('multiple-directories')
}

function checkpointsNeedsPreview(error) {
  return error?.step === 'restore' && (error.reason === 'preview-changed' || error.reason === 'fork-directory' || error.receiptError !== undefined || error.skipped?.length > 0)
}

/**
 * 弹窗现在用哪种布局：'open'（三个选项，正在算、算好了或算失败）、'done'（只恢复文件或撤销
 * 的结果）、'result'（恢复、分叉、撤销失败，和「两样都做」恢复完了正在分叉）。working 用
 * 进入时的布局，按钮换成正在做的样子。纯函数。
 * @param {object} state reduceDialog 的状态。
 * @returns {'open' | 'done' | 'result'} 布局。
 */
function checkpointsLayoutOf(state) {
  const { phase } = state
  if (phase === 'working') return state.from === 'open' && state.restored !== undefined ? 'result' : state.from
  if (phase === 'loading' || phase === 'ready') return 'open'
  if (phase === 'error') return state.error?.step === 'preview' ? 'open' : 'result'
  return 'done'
}

/** 「只恢复文件」有没有东西可恢复（preview 列出了要写回或删除的文件）。 */
function checkpointsPreviewChanges(preview) {
  if (Number.isSafeInteger(preview?.counts?.skip)) return preview.total > preview.counts.skip
  return preview?.files?.some(file => file.action !== 'skip') === true
}

/**
 * 在当前状态点主按钮要做什么。纯函数（reduceDialog 和组件共用，按钮可不可点由它决定）。
 * 正在算文件列表、算失败的时候只能「只分叉会话」（分叉不看文件）；「两样都做」恢复成功、
 * 分叉失败后重试只分叉（再恢复一次会顶掉恢复前存的撤销点）。
 * @param {object} state reduceDialog 的状态。
 * @returns {'restore' | 'fork' | 'both' | undefined} 要做的事；主按钮不可点时 undefined。
 */
export function checkpointsConfirmTask(state) {
  const choice = state?.choice
  if (CHECKPOINTS_FORK_ONLY.has(state?.error?.reason)) {
    return state.error.step !== 'undo' && state.forkAllowed ? 'fork' : undefined
  }
  if (choice === 'both' && !checkpointsCanCombine(state.preview)) return undefined
  switch (state?.phase) {
    case 'ready':
      if (choice === 'files') return checkpointsPreviewChanges(state.preview) ? 'restore' : undefined
      return choice === 'fork' || choice === 'both' ? choice : undefined
    case 'loading':
      return choice === 'fork' ? 'fork' : undefined
    case 'error': {
      const step = state.error?.step
      if (step === 'preview') return choice === 'fork' ? 'fork' : undefined
      if (step === 'restore') {
        if (checkpointsNeedsPreview(state.error)) return undefined
        return choice === 'files' ? 'restore' : choice === 'both' ? 'both' : undefined
      }
      if (step === 'fork') return 'fork'
      return undefined
    }
    default:
      return undefined
  }
}

/**
 * 现在能不能撤销：弹窗最上面那一行（打开着、还没开始做）、只恢复文件完成后的「撤销」、
 * 撤销失败后的「重试」。撤销那一行出不出现由组件按数据层里的 undo 决定。纯函数。
 * @param {object} state reduceDialog 的状态。
 * @returns {boolean} 能撤销是 true。
 */
function checkpointsCanUndo(state) {
  const { phase } = state ?? {}
  if (phase === 'done') return state.restored?.undoId !== undefined && state.undone === undefined
  if (phase === 'loading' || phase === 'ready') return true
  return phase === 'error' && (state.error?.step === 'preview' || state.error?.step === 'undo' ||
    CHECKPOINTS_FORK_ONLY.has(state.error?.reason) || state.error?.undoId !== undefined)
}

/**
 * 失败留 reason 和 message（缺了补上），再带上宿主给的数据字段（checkpointsFailureData）：撤销做了
 * 一部分时的 restored、skipped（弹窗列出没有撤销的项），写回中途失败的 operation、changed，原因的错误码和参数，
 * 工作目录 cwd。
 */
function checkpointsFailureOf(failure) {
  return {
    reason: typeof failure?.reason === 'string' && failure.reason !== '' ? failure.reason : 'failed',
    message: typeof failure?.message === 'string' ? failure.message : '',
    ...checkpointsFailureData(failure),
  }
}

/**
 * 弹窗的状态机。状态：closed、loading（正在算会变的文件）、ready、working、
 * done（只恢复文件的结果、撤销的结果）、error。异步结果（previewed、previewFailed、
 * succeeded、failed、undone）带打开时的 token，和当前的对不上就丢掉（关了又开时旧请求的
 * 回答）。working 时不响应关闭：宿主正在改文件，和 DSH 自己的弹窗一样等它做完。纯函数。
 * @param {object} state 当前状态（closed 用 CHECKPOINTS_DIALOG_CLOSED）。
 * @param {{type: string}} event 事件：open { token, target, forkAllowed }、previewed { token, preview }、
 *   previewFailed { token, failure }、choose { choice }、confirm、succeeded { token, step, result? }、
 *   failed { token, step, failure }、undo、undone { token, result }、close。
 * @returns {object} 新状态（没变时原样返回）。
 */
export function reduceDialog(state, event) {
  const phase = state?.phase ?? 'closed'
  switch (event?.type) {
    case 'open': {
      if (phase === 'working') return state
      const forkAllowed = event.forkAllowed === true
      const sameTarget = phase !== 'closed'
        && state.target?.sessionId === event.target?.sessionId && state.target?.turn === event.target?.turn
      const preferred = sameTarget ? state.choice : 'both'
      return { phase: 'loading', token: event.token, target: event.target, forkAllowed, choice: forkAllowed ? preferred : 'files' }
    }
    case 'previewed': {
      if (phase !== 'loading' || event.token !== state.token) return state
      const choice = state.choice === 'both' && !checkpointsCanCombine(event.preview) ? 'files' : state.choice
      return { ...state, choice, phase: 'ready', preview: event.preview }
    }
    case 'previewFailed':
      if (phase !== 'loading' || event.token !== state.token) return state
      return { ...state, phase: 'error', error: { step: 'preview', ...checkpointsFailureOf(event.failure) } }
    case 'choose': {
      if (!CHECKPOINTS_CHOICES.includes(event.choice) || event.choice === state?.choice) return state
      if (state.forkAllowed !== true && event.choice !== 'files') return state
      if (event.choice === 'both' && !checkpointsCanCombine(state.preview)) return state
      return checkpointsLayoutOf(state) === 'open' && phase !== 'working' ? { ...state, choice: event.choice } : state
    }
    case 'confirm': {
      const task = checkpointsConfirmTask(state)
      if (task === undefined) return state
      // 旧记录只允许分叉。即便失败后重试，也不能带回打开时默认的组合操作。
      return { ...state, choice: task === 'fork' ? 'fork' : state.choice, phase: 'working', task, from: checkpointsLayoutOf(state), error: undefined }
    }
    case 'succeeded':
      if (phase !== 'working' || event.token !== state.token) return state
      if (event.step === 'restore' && (state.task === 'restore' || state.task === 'both')) {
        return state.task === 'both' ? { ...state, restored: event.result } : { ...state, phase: 'done', restored: event.result }
      }
      if (event.step === 'fork' && (state.task === 'fork' || state.task === 'both')) return CHECKPOINTS_DIALOG_CLOSED
      return state
    case 'failed':
      if (phase !== 'working' || event.token !== state.token) return state
      return { ...state, ...(event.childId ? { childId: event.childId } : {}), phase: 'error', error: { step: event.step, ...checkpointsFailureOf(event.failure) } }
    case 'undo':
      if (!checkpointsCanUndo(state)) return state
      return { ...state, phase: 'working', task: 'undo', undoTarget: event.target, from: checkpointsLayoutOf(state), error: undefined }
    case 'undone':
      if (phase !== 'working' || state.task !== 'undo' || event.token !== state.token) return state
      // 旧宿主可能在成功响应里返回未撤销项。保留原撤销点的选择，不把跳过当成全部完成。
      if (event.result?.skipped?.length) {
        return { ...state, phase: 'error', error: { step: 'undo', reason: 'undo-incomplete', ...checkpointsFailureData(event.result) } }
      }
      return { ...state, phase: 'done', undone: event.result }
    case 'close':
      return phase === 'working' ? state : CHECKPOINTS_DIALOG_CLOSED
    default:
      return state
  }
}

/** 正在做某件事时主按钮上的字。 */
function checkpointsBusyLabel(state) {
  if (state.task === 'undo') return 'checkpoints.working.undo'
  if (state.task === 'fork' || (state.task === 'both' && state.restored !== undefined)) return 'checkpoints.working.fork'
  return 'checkpoints.working.restore'
}

/**
 * 弹窗这一刻要显示什么（组件只照着渲染）：撤销那一行、三个选项、正文（正在算、文件列表、
 * 结果、错误、说明）、底部的说明和按钮。按钮的 action 是组件要做的动作：close、confirm、
 * undo、retryPreview（重新打开去算文件列表）。纯函数。
 * @param {object} state reduceDialog 的状态（不是 closed）。
 * @param {{undo?: object | null, now: number, cwd?: string, home?: string, maxFileMB?: number}} context 数据层里这个会话最新的 undo、现在的时间、会话目录、宿主家目录、单个文件的上限。
 * @returns {{undoLine?: object, options?: object[], body: object[], footerNote?: string, buttons: object[]}} 显示用的描述。
 */
export function checkpointsDialogView(state, { undo, now, cwd, home, maxFileMB } = {}) {
  const working = state.phase === 'working'
  const layout = checkpointsLayoutOf(state)
  const combined = checkpointsCanCombine(state.preview)
  const options = restoreOptions().filter(item => combined || item.id !== 'both')
  const option = options.find(item => item.id === state.choice) ?? options[0]
  const view = { undoLine: undefined, options: undefined, body: [], footerNote: undefined, buttons: [] }
  const button = (id, label, variant, action, disabled = false) => ({ id, label, variant, action, disabled })
  const skippedBlock = (skipped, kind) => ({
    kind: 'skipped', title: { key: kind === 'undo' ? 'checkpoints.result.notUndoneTitle' : 'checkpoints.result.skippedTitle' },
    rows: skipped.map(item => fileRowView({ path: item?.path, action: 'skip', reason: item?.reason }, { maxFileMB, undo: kind === 'undo' })),
  })
  const resultBody = (result, kind) => {
    const skipped = Array.isArray(result?.skipped) ? result.skipped : []
    const body = [{ kind: 'result', tone: 'success', text: checkpointsResultLine(result, kind) }]
    if (skipped.length > 0) body.push(skippedBlock(skipped, kind))
    if (kind === 'restore' && result?.afterIncomplete === true) body.push({ kind: 'note', tone: 'warning', text: { key: 'checkpoints.result.afterIncomplete' } })
    return body
  }

  if (CHECKPOINTS_FORK_ONLY.has(state.error?.reason) && state.error.step !== 'undo') {
    const unverified = state.error.reason === 'root-unverified'
    const line = !unverified && undoLine(undo, now)
    if (line) view.undoLine = { text: line, disabled: false, working: false }
    const text = unverified && state.forkAllowed ? { key: 'checkpoints.reason.forkOnly' } : checkpointsReasonText(state.error)
    view.body.push({ kind: 'result', tone: 'error', text })
    view.buttons.push(button('cancel', 'checkpoints.button.cancel', state.forkAllowed ? 'ghost' : 'primary', 'close'))
    if (state.forkAllowed) view.buttons.push(button('primary', 'checkpoints.button.fork', 'primary', 'confirm'))
    return view
  }

  if (layout === 'open') {
    const line = undoLine(undo, now)
    if (line !== undefined) view.undoLine = { text: line, disabled: working, working: working && state.task === 'undo' }
    view.options = options.map(item => {
      const noFork = item.forks && state.forkAllowed !== true
      let hint = noFork ? 'checkpoints.option.noFork' : item.hint
      let params
      if (item.id === 'fork' && !noFork && state.preview?.forkCwd) {
        hint = 'checkpoints.option.forkAt'
        const { forkCwd } = state.preview
        const relative = home && home !== '/' ? workbenchPathBelow(home, forkCwd) : undefined
        params = { cwd: relative === undefined ? forkCwd : ['~', ...relative].join('/') }
      } else if (item.id === 'files' && !combined && state.preview?.root) {
        hint = state.preview.kind === 'git' ? 'checkpoints.option.repoAt' : 'checkpoints.option.filesAt'
        params = { cwd: state.preview.root }
      }
      return {
        id: item.id, label: item.label, selected: item.id === state.choice, disabled: working || noFork,
        hint, params,
      }
    })
    if (option.restoresFiles) {
      if (state.phase === 'error') {
        // 有自己词条的原因单独成句；只有错误码或原文的（failed 之类）前面写「无法计算将变更的文件：」。
        const reason = checkpointsReasonText(state.error)
        const standalone = 'key' in reason && !reason.key.startsWith('checkpoints.cause.')
        view.body.push({ kind: 'result', tone: 'error', text: standalone ? reason : { key: 'checkpoints.error.preview', params: { reason } } })
      } else if (state.preview === undefined) {
        view.body.push({ kind: 'loading', text: { key: 'checkpoints.loading' } })
      } else {
        const summary = summaryOf(state.preview)
        const rows = state.preview.files.map(file => fileRowView(file, { maxFileMB }))
        view.body.push(summary.total === 0
          ? { kind: 'note', tone: 'info', text: { key: state.preview.kind === 'files' ? 'checkpoints.files.noneRecorded' : 'checkpoints.files.none' } }
          : { kind: 'files', summary, rows })
        for (const note of noteLines(state.preview, { cwd })) view.body.push({ kind: 'note', tone: note.tone, text: { key: note.key, params: note.params } })
        view.footerNote = 'checkpoints.footer'
      }
    }
    view.buttons.push(button('cancel', 'checkpoints.button.cancel', 'ghost', 'close', working))
    if (working) {
      view.buttons.push(button('primary', checkpointsBusyLabel(state), 'primary', 'confirm', true))
    } else if (state.phase === 'error' && option.restoresFiles && !CHECKPOINTS_FINAL_REASONS.has(state.error?.reason)) {
      view.buttons.push(button('retry', 'checkpoints.button.retry', 'primary', 'retryPreview'))
    } else {
      view.buttons.push(button('primary', restoreButtonLabel(option.id), 'primary', 'confirm', checkpointsConfirmTask(state) === undefined))
    }
    return view
  }

  if (layout === 'done') {
    if (state.undone !== undefined) {
      view.body = resultBody(state.undone, 'undo')
      view.buttons.push(button('done', 'checkpoints.button.done', 'primary', 'close'))
      return view
    }
    view.body = resultBody(state.restored, 'restore')
    if (state.restored?.undoId !== undefined) {
      view.body.push({ kind: 'note', tone: 'info', text: { key: 'checkpoints.result.undoHint' } })
      view.buttons.push(button('undo', working ? 'checkpoints.working.undo' : 'checkpoints.button.undo', 'ghost', 'undo', working))
    }
    view.buttons.push(button('done', 'checkpoints.button.done', 'primary', 'close', working))
    return view
  }

  // 'result'：恢复、分叉、撤销失败；「两样都做」恢复完了正在分叉（只在按钮上写「正在分叉…」）。已经恢复了的先写结果。
  if (state.restored !== undefined) view.body.push(...resultBody(state.restored, 'restore'))
  const closeLabel = state.restored === undefined ? 'checkpoints.button.cancel' : 'checkpoints.button.done'
  if (working) {
    view.buttons.push(button('cancel', closeLabel, 'ghost', 'close', true))
    view.buttons.push(button('primary', checkpointsBusyLabel(state), 'primary', 'confirm', true))
    return view
  }
  const step = state.error?.step
  const skipped = step === 'fork' ? undefined : state.error?.skipped
  const receipt = state.error?.receiptError
  if (skipped?.length || receipt) {
    if (skipped?.length) view.body.push({ kind: 'result', tone: 'error', text: checkpointsResultLine(state.error, step) })
    if (receipt) {
      const key = receipt.reason === 'write-failed' ? 'checkpoints.issue.checkDisk' : CHECKPOINTS_SKIP_TAGS[receipt.reason]
      const text = { key: 'checkpoints.issue.record', params: { path: receipt.path, reason: { key } } }
      view.body.push({ kind: 'result', tone: 'error', text })
    }
    if (skipped?.length) view.body.push(skippedBlock(skipped, step))
  } else if (step !== 'fork' && state.error?.operation !== undefined) {
    // 写回做到一半失败（宿主答 failed，带 operation、changed、错误码）：整行由 checkpointsInterruptedLine 写。
    // 改过（或可能改过）文件的恢复写「可撤销」（结果视图里没有撤销按钮）；撤销有「重试」；
    // 宿主确知一个都没改（changed 是空数组）时才写「文件没有改动」，不知道改了哪些（null）时不写。
    view.body.push({ kind: 'result', tone: 'error', text: checkpointsInterruptedLine(state.error) })
    const untouched = Array.isArray(state.error.changed) && state.error.changed.length === 0
    const note = untouched ? 'checkpoints.error.untouched' : state.error.operation === 'restore' ? 'checkpoints.result.undoHint' : undefined
    if (note !== undefined) view.body.push({ kind: 'note', tone: 'info', text: { key: note } })
  } else {
    const errorKey = step === 'undo' ? 'checkpoints.error.undo' : step === 'fork' ? 'checkpoints.error.fork' : 'checkpoints.error.restore'
    // 撤销时的 no-checkpoint 是「恢复前」检查点不在了（另一个窗口先撤销了），不是这一轮没有检查点。
    const reason = step === 'undo' && state.error?.reason === 'no-checkpoint' ? { key: 'checkpoints.reason.noUndo' } : checkpointsReasonText(state.error)
    view.body.push({ kind: 'result', tone: 'error', text: { key: errorKey, params: { reason } } })
    if (step !== 'fork' && CHECKPOINTS_UNTOUCHED_REASONS.has(state.error?.reason)) {
      view.body.push({ kind: 'note', tone: 'info', text: { key: 'checkpoints.error.untouched' } })
    }
  }
  if (step === 'undo' && !receipt && state.error?.undoPointError !== undefined) {
    // 宿主没能把撤销进度记进撤销点：再撤销时多半答「恢复后工作区已有改动」。
    view.body.push({ kind: 'note', tone: 'warning', text: { key: 'checkpoints.error.undoPointUnsaved', params: { detail: checkpointsDetailOf(state.error.undoPointError) } } })
  }
  if (step !== 'fork' && CHECKPOINTS_FINAL_REASONS.has(state.error?.reason)) {
    view.buttons.push(button('cancel', closeLabel, 'primary', 'close'))
    return view
  }
  view.buttons.push(button('cancel', closeLabel, 'ghost', 'close'))
  if (step === 'restore' && state.error.undoId) view.buttons.push(button('undo', 'checkpoints.button.undo', 'ghost', 'undo'))
  view.buttons.push(button('retry', 'checkpoints.button.retry', 'primary', step === 'undo' ? 'undo' : checkpointsNeedsPreview(state.error) ? 'retryPreview' : 'confirm'))
  return view
}

// ---------- 数据层 ----------

/** list 的缓存时长（毫秒）：同一个会话 5 秒内不重读。 */
const CHECKPOINTS_LIST_TTL_MS = 5000

/** 路由前缀（和 DSH 网页端同源，带登录 cookie）。 */
const CHECKPOINTS_ROUTE = 'api/dsh-workbench.checkpoints.'

/** 异常的文字。 */
function checkpointsErrorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 是不是普通对象。 */
function checkpointsIsObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** list 的回答里一条记录是否合格（宿主写坏了的跳过，不让整个会话读不出来）。 */
function checkpointsEntryOk(entry) {
  return checkpointsIsObject(entry) && Number.isSafeInteger(entry.turn) && Number.isSafeInteger(entry.seq)
    && Number.isFinite(entry.time) && (entry.kind === 'git' || entry.kind === 'files')
}

function checkpointsUndoId(value) {
  return typeof value?.undoId === 'string' && value.undoId.length > 0 ? { undoId: value.undoId } : {}
}

/** 各路由成功回答的字段核对（wire 边界）：过了返回整理后的回答，不过返回 undefined。 */
const CHECKPOINTS_ADOPT = {
  list(body) {
    if (typeof body.eligible !== 'boolean' || typeof body.full !== 'boolean' || !Array.isArray(body.entries)) return undefined
    const undo = checkpointsIsObject(body.undo) && Number.isFinite(body.undo.time) ? { time: body.undo.time, turn: body.undo.turn, ...checkpointsUndoId(body.undo) } : null
    return { ok: true, eligible: body.eligible, full: body.full, entries: body.entries.filter(checkpointsEntryOk), undo }
  },
  preview(body) {
    if (typeof body.root !== 'string' || typeof body.cwdInside !== 'boolean' || (body.kind !== 'git' && body.kind !== 'files')) return undefined
    if (!Array.isArray(body.files) || !Number.isSafeInteger(body.total) || typeof body.truncated !== 'boolean') return undefined
    const { files, manifest } = body
    const incomplete = { ok: false, reason: 'preview-incomplete' }
    if (body.truncated || body.total !== files.length || files.some(file =>
      !checkpointsIsObject(file) || !file.path || typeof file.path !== 'string' || !['delete', 'restore', 'skip'].includes(file.action))) return incomplete
    if (manifest !== undefined) {
      const changes = files.filter(file => file.action !== 'skip')
      if (!Array.isArray(manifest) || changes.length !== manifest.length || manifest.some((item, index) =>
        item?.path !== changes[index].path || !item.after || (item.after.kind === 'absent') !== (changes[index].action === 'delete'))) return incomplete
    }
    const notes = Array.isArray(body.notes) ? body.notes.filter(note => typeof note === 'string') : []
    const preview = { ok: true, root: body.root, cwdInside: body.cwdInside, kind: body.kind, files, total: body.total, truncated: body.truncated, notes }
    for (const key of ['version', 'cwd', 'forkCwd']) if (typeof body[key] === 'string') preview[key] = body[key]
    if (typeof body.separateFork === 'boolean') preview.separateFork = body.separateFork
    if (Array.isArray(body.uncovered)) preview.uncovered = body.uncovered.filter(folder => typeof folder === 'string')
    if (Array.isArray(body.manifest)) preview.manifest = body.manifest
    if (body.counts) preview.counts = body.counts
    return preview
  },
  restore(body) {
    if (!Number.isSafeInteger(body.restored) || !Array.isArray(body.skipped)) return undefined
    const adopted = { ok: true, ...checkpointsUndoId(body), restored: body.restored, skipped: body.skipped.filter(item => checkpointsIsObject(item) && typeof item.path === 'string') }
    return body.afterIncomplete === true ? { ...adopted, afterIncomplete: true } : adopted
  },
  config(body) {
    return checkpointsIsObject(body.config) ? { ok: true, config: body.config } : undefined
  },
}

/** 回答里的错误码和参数：errorCode 要是字符串，参数只留字符串和数字；不合格时答 {}。 */
function checkpointsCauseData(source) {
  if (typeof source?.errorCode !== 'string') return {}
  const params = Object.entries(checkpointsIsObject(source.errorParams) ? source.errorParams : {})
    .filter(([, value]) => typeof value === 'string' || typeof value === 'number')
  return { errorCode: source.errorCode, ...(params.length === 0 ? {} : { errorParams: Object.fromEntries(params) }) }
}

/**
 * 失败回答里的数据字段：核过类型才留，类型不对的丢掉。errorCode、errorParams 是
 * 原因的错误码和参数，detail 是网页端记下的原文，cwd 是 not-in-repo 的工作目录；operation 是 'restore' 或 'undo' 时才和 changed 一起留，changed 是数组
 * 时只留字符串，不是数组（宿主答 null，不知道改了哪些）时为 null；撤销做了一部分时的 restored、skipped
 * 照 restore 的成功回答核；undoPointError 是撤销没做完时撤销进度没存上的错误码和参数。
 * @param {unknown} source 宿主的失败回答，或数据层整理过的失败。
 * @returns {{errorCode?: string, errorParams?: object, detail?: string, cwd?: string, undoPointError?: object, operation?: 'restore' | 'undo', changed?: string[] | null, restored?: number, skipped?: object[]}} 数据字段。
 */
function checkpointsFailureData(source) {
  const data = {}
  if (!checkpointsIsObject(source)) return data
  Object.assign(data, checkpointsCauseData(source))
  if (typeof source.detail === 'string') data.detail = source.detail
  if (typeof source.cwd === 'string') data.cwd = source.cwd
  const undoPointError = checkpointsCauseData(source.undoPointError)
  if (undoPointError.errorCode !== undefined) data.undoPointError = undoPointError
  const receipt = source.receiptError
  if (typeof receipt?.path === 'string' && ['disk-full', 'permission-denied', 'file-busy', 'write-failed'].includes(receipt.reason)) {
    data.receiptError = { path: receipt.path, reason: receipt.reason }
  }
  if (source.operation === 'restore' || source.operation === 'undo') {
    data.operation = source.operation
    data.changed = Array.isArray(source.changed) ? source.changed.filter(path => typeof path === 'string') : null
  }
  const partial = CHECKPOINTS_ADOPT.restore(source)
  if (partial !== undefined) {
    data.restored = partial.restored
    data.skipped = partial.skipped
    if (partial.undoId) data.undoId = partial.undoId
  }
  return data
}

/**
 * 客户端的数据层：宿主是真身，这里是缓存加订阅。所有调用的失败统一成 { ok: false, reason,
 * message } 加回答里的数据字段（checkpointsFailureData）：fetch 抛错是
 * 'disconnected'，回答不是接口里的样子是 'failed'，HTTP 状态码同时记进 message 和 detail。
 * message 只供排查，界面上的句子由 checkpointsReasonText 写。list 每个会话缓存 5 秒；invalidate 作废（不清掉上一份，
 * 入口照旧显示），有入口挂着的会话马上重读，作废前发出的请求的回答丢掉（可能早于恢复）。
 * restore、undo 之后不论成败都作废那个会话（失败多半是另一个窗口先恢复或撤销了，undo
 * 那一行要跟着变）。preview 答 expired 时记下这一轮，入口跟着置灰。
 * @param {(input: string, init?: object) => Promise<{status: number, json: () => Promise<unknown>}>} fetchImpl fetch（测试注入假的）。
 * @param {{now?: () => number, ttlMs?: number}} [options] 时钟和缓存时长（测试注入）。
 * @returns {object} 数据层：list、peek、watch、subscribe、invalidate、preview、restore、undo、config.read/write/peek。
 */
export function createCheckpointsApi(fetchImpl, { now = () => Date.now(), ttlMs = CHECKPOINTS_LIST_TTL_MS } = {}) {
  /** 会话 id → 快照 { value?, error?, expired }：内容变了才换对象，订阅者按身份比较。 */
  const states = new Map()
  /** 会话 id → 上一次 list 的回答（成功或失败）和读到的时间。 */
  const answers = new Map()
  /** 会话 id → 在路上的 list 请求。 */
  const pending = new Map()
  /** 会话 id → 挂着的入口数。 */
  const watchers = new Map()
  const listeners = new Set()
  let configValue
  const setState = (sessionId, patch) => {
    const previous = states.get(sessionId) ?? { value: undefined, error: undefined, expired: new Set() }
    states.set(sessionId, { ...previous, ...patch })
    for (const listener of listeners) listener()
  }

  /** 发一个请求，回答统一成接口里的成功或失败。 */
  const call = async (route, method, body) => {
    let response
    try {
      response = await fetchImpl(CHECKPOINTS_ROUTE + route, {
        method,
        credentials: 'same-origin',
        ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      })
    } catch (error) {
      return { ok: false, reason: 'disconnected', message: checkpointsErrorMessage(error) }
    }
    let parsed
    try {
      parsed = await response.json()
    } catch {
      // 回答不是 JSON（路由不在时 DSH 的 404 页、登录过期的 401 这类）：按下面的 HTTP 状态码报。
      parsed = undefined
    }
    const status = `HTTP ${response.status}`
    if (checkpointsIsObject(parsed) && parsed.ok === false && typeof parsed.reason === 'string' && parsed.reason !== '') {
      const message = typeof parsed.message === 'string' && parsed.message !== '' ? parsed.message : status
      return { ok: false, reason: parsed.reason, message, ...checkpointsFailureData(parsed) }
    }
    if (checkpointsIsObject(parsed) && parsed.ok === true) {
      const name = route.split('?')[0]
      const adopted = CHECKPOINTS_ADOPT[name === 'undo' ? 'restore' : name](parsed)
      if (adopted !== undefined) return adopted
    }
    return { ok: false, reason: 'failed', message: status, detail: status }
  }

  const list = (sessionId) => {
    const answer = answers.get(sessionId)
    if (answer !== undefined && now() - answer.at < ttlMs) return Promise.resolve(answer.result)
    const inFlight = pending.get(sessionId)
    if (inFlight !== undefined) return inFlight
    const request = call(`list?sessionId=${encodeURIComponent(sessionId)}`, 'GET').then(result => {
      // 作废之后（pending 被换掉）才到的回答可能早于那次恢复，丢掉。
      if (pending.get(sessionId) !== request) return result
      pending.delete(sessionId)
      answers.set(sessionId, { at: now(), result })
      const previous = states.get(sessionId)
      if (result.ok) {
        const { ok, ...value } = result
        if (JSON.stringify(previous?.value) !== JSON.stringify(value) || previous?.error !== undefined) setState(sessionId, { value, error: undefined })
      } else {
        const error = checkpointsFailureOf(result)
        if (JSON.stringify(previous?.error) !== JSON.stringify(error)) setState(sessionId, { error })
      }
      return result
    })
    pending.set(sessionId, request)
    return request
  }

  const invalidate = (sessionId) => {
    const ids = sessionId === undefined ? [...new Set([...answers.keys(), ...pending.keys(), ...watchers.keys()])] : [sessionId]
    for (const id of ids) {
      answers.delete(id)
      pending.delete(id)
      if ((watchers.get(id) ?? 0) > 0) void list(id)
    }
  }

  const markExpired = (sessionId, turn, expired) => {
    const current = states.get(sessionId)?.expired ?? new Set()
    if (current.has(turn) === expired) return
    const next = new Set(current)
    if (expired) next.add(turn)
    else next.delete(turn)
    setState(sessionId, { expired: next })
  }

  return {
    list,
    invalidate,
    /** 这个会话现在的快照（没读过时 undefined）；内容没变时是同一个对象。 */
    peek: (sessionId) => states.get(sessionId),
    /** 有入口挂在这个会话上：缓存过期了就读一次；返回撤销函数。 */
    watch(sessionId) {
      watchers.set(sessionId, (watchers.get(sessionId) ?? 0) + 1)
      void list(sessionId)
      return () => {
        const count = (watchers.get(sessionId) ?? 1) - 1
        if (count > 0) watchers.set(sessionId, count)
        else watchers.delete(sessionId)
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async preview(sessionId, turn) {
      const result = await call('preview', 'POST', { sessionId, turn })
      if (result.ok || result.reason === 'expired') markExpired(sessionId, turn, !result.ok)
      return result
    },
    async restore(sessionId, turn, version, cwd, manifest, fork) {
      const result = await call('restore', 'POST', { sessionId, turn, version, cwd, manifest, ...(fork ? { fork: true } : {}) })
      invalidate(sessionId)
      return result
    },
    async undo(sessionId, undoId) {
      const result = await call('undo', 'POST', { sessionId, undoId })
      invalidate(sessionId)
      return result
    },
    config: {
      async read() {
        const result = await call('config', 'GET')
        if (result.ok) configValue = result.config
        return result
      },
      async write(config, base) {
        const result = await call('config', 'POST', base ? { config, base } : config)
        if (result.ok) configValue = result.config
        return result
      },
      /** 上一次读到或写成的配置（没有时 undefined）。 */
      peek: () => configValue,
    },
  }
}

/**
 * sessionStatus 两个快照之间结束了运行的会话（running 由真变假，或从快照里消失）：它们
 * 刚结束一轮，list 要作废重读。纯函数。
 * @param {Map<string, {running?: boolean}> | null | undefined} prev 上一个快照。
 * @param {Map<string, {running?: boolean}>} next 当前快照。
 * @returns {string[]} 会话 id。
 */
export function checkpointsStoppedSessions(prev, next) {
  if (!(prev instanceof Map) || !(next instanceof Map)) return []
  const stopped = []
  for (const [sessionId, status] of prev) if (status?.running === true && next.get(sessionId)?.running !== true) stopped.push(sessionId)
  return stopped
}

/**
 * 看着会话状态，一轮结束就作废那个会话的 list；返回停止函数。
 * @param {{getSnapshot: () => Map<string, object>, subscribe: (listener: () => void) => () => void, onStopped: (sessionId: string) => void}} deps 会话状态（ctx.uiSession.sessionStatus）和回调。
 * @returns {() => void} 停止函数。
 */
export function startCheckpointsRunWatcher(deps) {
  let prev = deps.getSnapshot()
  return deps.subscribe(() => {
    const next = deps.getSnapshot()
    for (const sessionId of checkpointsStoppedSessions(prev, next)) deps.onStopped(sessionId)
    prev = next
  })
}

// ---------- 恢复、撤销和分叉 ----------

/**
 * 分叉出新会话、切过去、清掉继承来的排队消息，不重发（输入框留空），在新会话的输入框上方
 * 提示。依赖全部注入，测试用假的。分叉失败（fork、持有子会话、等它就绪）抛出，
 * 调用方写在弹窗里；排队消息清不掉不抛：子会话已经打开，在它的输入框上方报错。
 * @param {object} deps 依赖：fork、using、openSession、inputFor、t、warn；可选 inboxWaitMs。
 * @param {{sessionId: string, atSeq: number, turn: number, childId?: string, onCreated?: (id: string) => void, restored?: {restored: number, skipped: object[], afterIncomplete?: true}}} request 源会话、分叉点、轮次号、重试时沿用的子会话、创建回调和恢复结果。
 * @returns {Promise<{outcome: 'forked' | 'queue-failed', childId: string}>} 结局。
 * @throws {Error} 分叉失败时。
 */
export async function checkpointsForkSession(deps, request) {
  let childId = request.childId
  if (childId === undefined) {
    // 子会话创建后，挂接工作区或更新标题仍可能失败。创建时就记下 ID 供重试。
    const onCreated = id => { childId = id; request.onCreated?.(id) }
    const created = await deps.fork({ sessionId: request.sessionId, atSeq: request.atSeq, increaseTitle: true, onCreated })
    if (childId === undefined) onCreated(created)
  }
  return deps.using(childId, { source: 'workbenchCheckpoints' }, async reference => {
    await reference.ready
    deps.openSession(childId)
    let outcome = 'forked'
    let level = 'info'
    const notices = [checkpointsForkNotice(request.turn, request.restored)]
    for (const [reason, key] of [
      ['missing-original', 'checkpoints.notice.missingOriginal'],
      ['pending-write', 'checkpoints.notice.pendingWrite'],
      ['missing-turn', 'checkpoints.notice.missingTurn'],
    ]) {
      const paths = request.restored?.skipped?.filter(item => item.reason === reason).map(item => item.path)
      if (paths?.length) notices.push({ key, params: { paths } })
    }
    try {
      await clearInheritedQueue(reference.binding.session, deps.inboxWaitMs ?? INBOX_WAIT_MS, deps.t)
    } catch (error) {
      outcome = 'queue-failed'
      level = 'error'
      if (request.restored === undefined) notices.length = 0
      notices.push(error?.code === 'queue-timeout'
        ? { key: 'checkpoints.notice.queueTimeout', params: { turn: String(request.turn) } }
        : { key: error?.code === 'queue-remove-refused' ? 'checkpoints.notice.queueFailed' : 'checkpoints.notice.queueUnknown',
            params: { turn: String(request.turn), reason: checkpointsErrorMessage(error) } })
    }
    try {
      deps.inputFor(reference.binding.ctx)?.notify(level, notices.map(notice => checkpointsSay(deps.t, notice)).join('\n'))
    } catch (error) {
      // 提示发不出去（conversation 服务没装上之类）不影响结果：会话已经分叉并切过去。
      deps.warn?.(`dsh-workbench/checkpoints: 显示分叉提示失败：${checkpointsErrorMessage(error)}`)
    }
    return { outcome, childId }
  })
}

/**
 * 点了主按钮或「撤销」之后的那串请求，结果按事件派发给 reduceDialog（组件卸载了派发也无害）。
 * 恢复失败不分叉；「两样都做」恢复成功后先派发 succeeded(restore) 再分叉；已经恢复过
 * （context.restored）时只分叉。
 * @param {'restore' | 'fork' | 'both' | 'undo'} task 要做的事（checkpointsConfirmTask 或 'undo'）。
 * @param {{token: number, sessionId: string, turn: number, atSeq: number, restored?: object}} context 弹窗的 token、坐标、分叉点、已经恢复过时的结果。
 * @param {{api: object, fork: object}} deps 数据层和 checkpointsForkSession 的依赖。
 * @param {(event: object) => void} dispatch 派发事件。
 * @returns {Promise<void>} 做完时。
 */
export async function runCheckpointsTask(task, context, deps, dispatch) {
  const { token, sessionId, turn } = context
  if (task === 'both' && !checkpointsCanCombine(context)) {
    dispatch({ type: 'failed', token, step: 'restore', failure: { reason: 'fork-directory' } })
    return
  }
  if (task === 'undo') {
    const result = await deps.api.undo(sessionId, context.restored?.undoId ?? context.undoId)
    dispatch(result.ok ? { type: 'undone', token, result } : { type: 'failed', token, step: 'undo', failure: result })
    return
  }
  let restored = context.restored
  if (task === 'restore' || (task === 'both' && restored === undefined)) {
    const result = await deps.api.restore(sessionId, turn, context.version, context.cwd, context.manifest, task === 'both')
    if (!result.ok) {
      dispatch({ type: 'failed', token, step: 'restore', failure: result })
      return
    }
    restored = { ...checkpointsUndoId(result), restored: result.restored, skipped: result.skipped, ...(result.afterIncomplete === true ? { afterIncomplete: true } : {}) }
    dispatch({ type: 'succeeded', token, step: 'restore', result: restored })
    if (task === 'restore') return
  }
  let childId = context.childId
  try {
    await checkpointsForkSession(deps.fork, { sessionId, atSeq: context.atSeq, turn, restored, childId, onCreated: id => { childId = id } })
  } catch (error) {
    // DSH 分叉接口抛出的原文：弹窗原样附在「分叉失败：」后面。
    const detail = checkpointsErrorMessage(error)
    dispatch({ type: 'failed', token, step: 'fork', ...(childId ? { childId } : {}), failure: { reason: 'failed', message: detail, detail } })
    return
  }
  dispatch({ type: 'succeeded', token, step: 'fork' })
}

// ---------- 行配置（宿主是真身） ----------

/** 配置页里能改的数字（waitSeconds 不在页上，保存时原样带回去）。 */
const CHECKPOINTS_NUMBER_FIELDS = ['keepDays', 'maxStoreMB', 'maxFileMB']

/**
 * 配置 → 配置页的草稿（数字变成输入框里的文字；读到的配置里缺的数字是空串，保存前要填）。纯函数。
 * @param {object} config 宿主的配置。
 * @returns {{keepDays: string, maxStoreMB: string, maxFileMB: string, skipPresets: string[]}} 草稿。
 */
export function checkpointsConfigDraft(config) {
  const draft = { skipPresets: Array.isArray(config?.skipPresets) ? config.skipPresets.filter(item => typeof item === 'string') : [] }
  for (const field of CHECKPOINTS_NUMBER_FIELDS) draft[field] = Number.isFinite(config?.[field]) ? String(config[field]) : ''
  return draft
}

/**
 * 草稿 → 要 POST 的整份配置：数字要是正整数（不合格的列在 invalid 里，不能保存），别的字段
 * 照读到的原样带回去（POST 体是整份配置，宿主缺字段答 400）。纯函数。
 * @param {object} loaded 读到的配置。
 * @param {{keepDays: string, maxStoreMB: string, maxFileMB: string, skipPresets: string[]}} draft 草稿。
 * @returns {{config: object, invalid: string[]}} 整份配置和不合格的字段名。
 */
export function checkpointsConfigFromDraft(loaded, draft) {
  const config = { ...loaded, skipPresets: [...draft.skipPresets] }
  const invalid = []
  for (const field of CHECKPOINTS_NUMBER_FIELDS) {
    const text = String(draft[field] ?? '').trim()
    const value = /^\d+$/.test(text) ? Number(text) : Number.NaN
    if (Number.isSafeInteger(value) && value > 0) config[field] = value
    else invalid.push(field)
  }
  return { config, invalid }
}

/**
 * 配置页里勾上、取消一个预设。纯函数。
 * @param {string[]} presets 现在勾上的预设。
 * @param {string} id 点的预设。
 * @returns {string[]} 新的勾选。
 */
export function checkpointsTogglePreset(presets, id) {
  return presets.includes(id) ? presets.filter(item => item !== id) : [...presets, id]
}

// ---------- 界面 ----------

/**
 * 把纯函数给的 { key, params } 或 { text } 过词典。参数可以是 { key } 或 { text }（先过词典），也可以是
 * 字符串数组（用词典的 checkpoints.listSeparator 连起来：中文「、」，英文「, 」）。
 * @param {(key: string, params?: Record<string, string>) => string} t 词典（DSH 的 locale.bind）。
 * @param {{key: string, params?: Record<string, unknown>} | {text: string} | undefined} view 纯函数给的文字。
 * @returns {string} 界面上的文字。
 */
export function checkpointsSay(t, view) {
  if (view === undefined) return ''
  if ('text' in view) return view.text
  const params = {}
  for (const [name, value] of Object.entries(view.params ?? {})) {
    if (Array.isArray(value)) params[name] = value.join(t('checkpoints.listSeparator'))
    else params[name] = typeof value === 'object' ? checkpointsSay(t, value) : value
  }
  return t(view.key, params)
}

/** 订阅数据层里一个会话的快照，并在挂着时让数据层读它的 list。 */
function useCheckpointsList(api, sessionId) {
  const state = React.useSyncExternalStore(api.subscribe, () => api.peek(sessionId))
  useEffect(() => api.watch(sessionId), [api, sessionId])
  return state
}

/**
 * 一个入口：按钮（图标排里的图标，或轮次末尾的小按钮）加它的弹窗。弹窗状态在这个组件里，
 * 入口置灰也不卸载它；请求的结果按事件派发。分叉会切走主对话区，组件跟着卸载也无害
 * （那时只剩分叉这一步，提示发在新会话里）。
 * @param {object} props app、api、variant（'icon' | 'button'）、会话 id、这一轮的坐标和提问、会话是否在运行、能不能分叉、会话目录。
 * @returns {unknown} React 节点。
 */
function CheckpointsEntry({ app, api, variant, sessionId, target, question, running, forkAllowed, cwd }) {
  const t = app.t
  const listState = useCheckpointsList(api, sessionId)
  const [dialog, dispatch] = React.useReducer(reduceDialog, CHECKPOINTS_DIALOG_CLOSED)
  const tokenRef = useRef(0)
  const availability = checkpointsEntryView(listState, { turn: target.turn, seq: target.seq, running })
  const blocked = !availability.ok
  const label = t('checkpoints.action')
  const forkSeq = target.seq ?? (availability.ok ? availability.entry.seq : undefined)
  const canFork = forkAllowed === true && Number.isSafeInteger(forkSeq) && forkSeq > 0
  const openDialog = () => {
    tokenRef.current += 1
    const token = tokenRef.current
    dispatch({ type: 'open', token, target: { sessionId, turn: target.turn }, forkAllowed: canFork })
    void api.list(sessionId)
    // 文件列表等配置一起到再画：不能恢复的大文件标签要写单个文件的上限（maxFileMB）。config.read 不抛错。
    const configReady = api.config.peek() === undefined ? api.config.read() : undefined
    void Promise.all([api.preview(sessionId, target.turn), configReady]).then(([result]) => {
      dispatch(result.ok ? { type: 'previewed', token, preview: result } : { type: 'previewFailed', token, failure: result })
    })
  }
  const start = (task, undoId) => {
    const { version, cwd, manifest, separateFork, forkCwd, notes } = dialog.preview ?? {}
    const context = { token: tokenRef.current, sessionId, turn: target.turn, atSeq: forkSeq - 1, restored: dialog.restored, childId: dialog.childId, version, cwd, manifest, separateFork, forkCwd, notes, undoId }
    void runCheckpointsTask(task, context, { api, fork: rerunDepsOf(app) }, dispatch)
  }
  const act = (action) => {
    if (action === 'close') {
      dispatch({ type: 'close' })
    } else if (action === 'retryPreview') {
      openDialog()
    } else if (action === 'undo') {
      if (reduceDialog(dialog, { type: 'undo' }) === dialog) return
      // 失败后列表会重读。连旧版无标识的选择也要保留，不能误撤销新点。
      const selected = dialog.undoTarget ?? { undoId: dialog.error?.undoId ?? listState?.value?.undo?.undoId }
      dispatch({ type: 'undo', target: selected })
      start('undo', selected.undoId)
    } else if (action === 'confirm') {
      const task = checkpointsConfirmTask(dialog)
      if (task === undefined) return
      dispatch({ type: 'confirm' })
      start(task)
    }
  }
  const hint = blocked ? availability : availability.entry
  const tooltip = hint.reason ? checkpointsSay(t, checkpointsReasonText(hint)) : label
  const onClick = blocked ? undefined : openDialog
  const icon = h(ui.IconClockOutlineRegular, { size: 14 })
  const trigger = variant === 'icon'
    ? h(ui.Tooltip, { label: tooltip, side: 'bottom' },
      h('button', {
        type: 'button', className: 'dwb-cp-act', 'aria-label': label,
        'aria-disabled': blocked || undefined, 'aria-haspopup': 'dialog', onClick,
      }, icon))
    : h(ui.Tooltip, { label: tooltip, side: 'bottom', disabled: !hint.reason },
      h(ui.Button, {
        variant: 'ghost', size: 'sm', className: 'dwb-cp-tailbtn', icon,
        'aria-disabled': blocked || undefined, 'aria-haspopup': 'dialog', onClick,
      }, label))
  return h(Fragment, null,
    trigger,
    dialog.phase === 'closed' ? null : h(CheckpointsDialog, {
      t, dialog, act, dispatch, subtitle: checkpointsSubtitle(target.turn, question),
      context: { undo: listState?.value?.undo ?? null, now: Date.now(), cwd, home: app.ctx.remote?.$host?.home, maxFileMB: api.config.peek()?.maxFileMB },
    }))
}

/** 弹窗：照 checkpointsDialogView 的描述渲染 ui.Modal（ui.Modal 自己 portal 到 body）。 */
function CheckpointsDialog({ t, dialog, act, dispatch, subtitle, context }) {
  const view = checkpointsDialogView(dialog, context)
  const say = value => checkpointsSay(t, value)
  const footer = h('div', { className: 'dwb-cp-foot' },
    h('span', { className: 'dwb-cp-foot-note' }, view.footerNote === undefined ? null : t(view.footerNote)),
    ...view.buttons.map(item => h(ui.Button, {
      key: item.id, variant: item.variant === 'primary' ? 'primary' : 'outline', disabled: item.disabled,
      onClick: () => { act(item.action) },
    }, t(item.label))))
  return h(ui.Modal, {
    open: true, onClose: () => { act('close') }, closeLabel: t('checkpoints.close'),
    title: t('checkpoints.action'), description: say(subtitle), className: 'dwb-cp-modal', footer,
  },
  h('div', { className: 'dwb-cp-body' },
    view.undoLine === undefined ? null : h('div', { className: 'dwb-cp-undo' },
      h(ui.IconInfoOutlineRegular, { size: 14 }),
      h('span', null, say(view.undoLine.text)),
      h('button', {
        type: 'button', className: 'dwb-cp-link', disabled: view.undoLine.disabled, onClick: () => { act('undo') },
      }, t(view.undoLine.working ? 'checkpoints.working.undo' : 'checkpoints.button.undo'))),
    view.options === undefined ? null : h('div', { className: 'dwb-cp-options', role: 'radiogroup', 'aria-label': t('checkpoints.action') },
      view.options.map(option => h('label', {
        key: option.id, className: 'dwb-cp-opt', 'data-on': option.selected || undefined, 'data-disabled': option.disabled || undefined,
      },
      h('input', {
        type: 'radio', name: 'dwb-cp-choice', checked: option.selected, disabled: option.disabled,
        onChange: () => { dispatch({ type: 'choose', choice: option.id }) },
      }),
      h('span', { className: 'dwb-cp-opt-title' }, t(option.label)),
      h('span', { className: 'dwb-cp-opt-hint' }, t(option.hint, option.params))))),
    ...view.body.map((block, at) => h(CheckpointsBlock, { key: at, t, block }))))
}

const CHECKPOINTS_PAGE_SIZE = 50

function CheckpointsBlock({ t, block }) {
  const [page, setPage] = useState(0)
  const say = value => checkpointsSay(t, value)
  const counts = ({ added, deleted }) => !added && !deleted ? null : h('span', { className: 'dwb-cp-counts' },
    h('span', { className: 'dwb-cp-add' }, `+${added}`),
    h('span', { className: 'dwb-cp-del' }, `−${deleted}`))
  if (block.kind === 'loading') {
    return h('div', { className: 'dwb-cp-line', role: 'status' }, h(ui.IconLoadingOutlineRegular, { size: 14 }), h('span', null, say(block.text)))
  }
  if (block.kind === 'files' || block.kind === 'skipped') {
    const { summary, rows } = block
    const title = summary ? t('checkpoints.files.title', { n: String(summary.total) }) : say(block.title)
    const pages = Math.ceil(rows.length / CHECKPOINTS_PAGE_SIZE)
    const current = Math.max(0, Math.min(page, pages - 1))
    const start = current * CHECKPOINTS_PAGE_SIZE
    const pageButton = (offset, label) => h(ui.Button, {
      size: 'sm', variant: 'ghost', disabled: current + offset < 0 || current + offset >= pages,
      onClick: () => setPage(current + offset),
    }, t(label))
    return h('div', { className: 'dwb-cp-files' },
      h('div', { className: 'dwb-cp-fh' },
        h('span', null, title),
        summary ? h('span', { className: 'dwb-cp-delete-total' }, t('checkpoints.files.deletions', { n: String(summary.deletions) })) : null,
        summary ? counts(summary) : null),
      h('ul', { key: start, className: 'dwb-cp-rows', tabIndex: 0, 'aria-label': title },
        rows.slice(start, start + CHECKPOINTS_PAGE_SIZE).map((row, at) => {
          const issue = !row.counts && row.tag.key !== 'checkpoints.tag.delete'
          return h('li', { key: at, className: 'dwb-cp-row', 'data-issue': issue || undefined },
            h(ui.FileTypeIcon, { path: row.path, size: 14 }),
            h('span', { className: 'dwb-cp-path' }, row.path),
            row.counts ? counts(row.counts) : null,
            h('span', { className: 'dwb-cp-tag' }, say(row.tag)))
        })),
      pages > 1 ? h('div', { className: 'dwb-cp-pages' },
        pageButton(-1, 'checkpoints.files.previous'),
        h('span', { role: 'status' }, t('checkpoints.files.page', { page: String(current + 1), pages: String(pages) })),
        pageButton(1, 'checkpoints.files.next')) : null)
  }
  if (block.kind === 'result') {
    return h('div', { className: 'dwb-cp-result', 'data-tone': block.tone, role: block.tone === 'error' ? 'alert' : 'status' },
      block.tone === 'error' ? h(ui.IconWarningOutlineRegular, { size: 16 }) : h(ui.IconCheckCircleOutlineRegular, { size: 16 }),
      h('span', null, say(block.text)))
  }
  return h('div', { className: 'dwb-cp-line', 'data-tone': block.tone },
    block.tone === 'warning' ? h(ui.IconWarningOutlineRegular, { size: 14 }) : h(ui.IconInfoOutlineRegular, { size: 14 }),
    h('span', null, say(block.text)))
}

/** 图标排条目：从 messageId 找这一轮，找不到不渲染。钩子都在提前返回之前调用。 */
function CheckpointsAction(props) {
  const { app, api, sessionId, messageId, useChat, useSession, useAccess, useSessions } = props
  const target = useChat(snapshot => checkpointsTurnOf(snapshot, messageId), checkpointsSameTarget)
  const question = useChat(snapshot => (target === undefined ? '' : checkpointsQuestionOf(snapshot, target.turn)), Object.is)
  const running = useSession(session => session.running === true)
  const forkAllowed = useAccess('session/fork')
  const cwd = useSessions(state => state.byId[sessionId]?.cwd)
  const side = useSessions(state => state.byId[sessionId]?.origin === 'side')
  if (target === undefined || side) return null
  return h(CheckpointsEntry, { app, api, variant: 'icon', sessionId, target, question, running, forkAllowed, cwd })
}

/** 轮次末尾的小按钮：只给图标排不出现的已结束轮次；侧边对话不存检查点，不显示。钩子都在提前返回之前调用。 */
function CheckpointsTail(props) {
  const { app, api, sessionId, turn, useChat, useSession, useAccess, useSessions } = props
  const target = checkpointsTailTarget(turn)
  const question = useChat(snapshot => (target === undefined ? '' : checkpointsQuestionOf(snapshot, target.turn)), Object.is)
  const running = useSession(session => session.running === true)
  const forkAllowed = useAccess('session/fork')
  const cwd = useSessions(state => state.byId[sessionId]?.cwd)
  const side = useSessions(state => state.byId[sessionId]?.origin === 'side')
  if (target === undefined || side) return null
  return h('div', { className: 'dwb-cp-tail' },
    h(CheckpointsEntry, { app, api, variant: 'button', sessionId, target, question, running, forkAllowed, cwd }))
}

/** 行配置页：保留天数、每个会话最多占用、每个文件最多保存（maxFileMB）、不保存这些预设的会话。 */
function CheckpointsConfigPage({ app, api }) {
  const t = app.t
  const [loaded, setLoaded] = useState(undefined)
  const [draft, setDraft] = useState(undefined)
  const [presets, setPresets] = useState([])
  const [unavailable, setUnavailable] = useState(undefined)
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(undefined)
  useEffect(() => {
    let live = true
    void (async () => {
      const result = await api.config.read()
      if (!live) return
      if (!result.ok) {
        setUnavailable(result.reason)
        return
      }
      setLoaded(result.config)
      setDraft(checkpointsConfigDraft(result.config))
      // 预设列表和系统通知的配置页同一个来源（智能体预设注册表）。
      const roster = await app.ctx.remote.agentPresets?.list?.()
      if (live && roster?.ok) setPresets(roster.value.presets)
    })()
    return () => { live = false }
  }, [attempt])
  const labels = settingsFormLabels(t, failed, 'checkpoints.form.unavailable')
  if (unavailable) {
    const key = CHECKPOINTS_REASON_KEYS[unavailable] ?? 'checkpoints.form.unavailable'
    return h('div', { className: 'dwb-notify-page' },
      h('p', { role: 'alert' }, t(key)),
      h(ui.Button, { size: 'sm', onClick: () => {
        setUnavailable(undefined)
        setAttempt(value => value + 1)
      } }, t('checkpoints.button.retry')))
  }
  if (draft === undefined) return null
  const { config, invalid } = checkpointsConfigFromDraft(loaded, draft)
  const dirty = JSON.stringify(config) !== JSON.stringify(loaded)
  const edit = patch => {
    setDraft(current => ({ ...current, ...patch }))
    setFailed(undefined)
  }
  const save = async () => {
    setSaving(true)
    const result = await api.config.write(config, loaded)
    setSaving(false)
    if (!result.ok) {
      setFailed(result.reason === 'config-changed' ? t('checkpoints.configChanged') : checkpointsSay(t, checkpointsReasonText(result)))
      return
    }
    setLoaded(result.config)
    setDraft(checkpointsConfigDraft(result.config))
    setFailed(undefined)
  }
  const numberField = (field, labelKey, hintKey) => h(ui.SettingsValueField, {
    id: `dwb-cp-${field}`, label: t(labelKey), hint: t(hintKey), numeric: true, text: draft[field],
    invalid: invalid.includes(field), invalidLabel: t('checkpoints.page.positiveInteger'), disabled: saving,
    onEdit: text => { edit({ [field]: text }) },
  })
  return h('div', { className: 'dwb-notify-page' },
    h('p', { className: 'dwb-notify-hint' }, t('checkpoints.page.summary')),
    h(ui.SettingsForm, {
      labels,
      state: { available: true, writable: true, dirty, invalid: invalid.length > 0, saving, failed: failed !== undefined },
      onSave: () => { void save() },
      onDiscard: () => {
        setDraft(checkpointsConfigDraft(loaded))
        setFailed(undefined)
      },
    },
    numberField('keepDays', 'checkpoints.page.keepDays', 'checkpoints.page.keepDaysHint'),
    numberField('maxStoreMB', 'checkpoints.page.maxStoreMB', 'checkpoints.page.maxStoreMBHint'),
    numberField('maxFileMB', 'checkpoints.page.maxFileMB', 'checkpoints.page.maxFileMBHint'),
    h('div', { className: 'dwb-notify-group' },
      h('h4', null, t('checkpoints.page.presets')),
      ...presets.map(preset => h(ui.Checkbox, {
        key: preset.id, checked: draft.skipPresets.includes(preset.id), label: preset.name ?? preset.id, disabled: saving,
        onChange: () => { edit({ skipPresets: checkpointsTogglePreset(draft.skipPresets, preset.id) }) },
      })))))
}

/** plugins.row.config 的条目：summary 一句话，page 是配置页。 */
function CheckpointsConfigEntry(props) {
  const { app, api, view } = props
  return view === 'summary' ? app.t('checkpoints.page.summary') : h(CheckpointsConfigPage, { app, api })
}

// ---------- 挂载 ----------

/** 本功能自己的样式（style.js 是共用文件，不往里加）。悬停只改底色，不让别的元素出现。 */
const CHECKPOINTS_CSS = `
.dwb-cp-act{display:inline-flex;align-items:center;justify-content:center;width:calc(28px + var(--dsh-content-font-delta, 0px));height:calc(28px + var(--dsh-content-font-delta, 0px));padding:6px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.dwb-cp-act svg{width:calc(17px + var(--dsh-content-font-delta, 0px));height:calc(17px + var(--dsh-content-font-delta, 0px))}
.dwb-cp-act:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.dwb-cp-act[aria-disabled=true]{cursor:default;opacity:.4}
.dwb-cp-act[aria-disabled=true]:hover{background:transparent;color:var(--dsw-alias-label-tertiary)}
.dwb-cp-tail{display:flex;padding:2px 0}
.dwb-cp-tailbtn[aria-disabled=true]{cursor:default;opacity:.45}
.dwb-cp-modal{width:min(520px,calc(100vw - 32px));max-height:100%;container-type:inline-size}
.dwb-cp-modal>:has(.dwb-cp-body){min-height:0;overflow-y:auto}
.dwb-cp-body{display:flex;flex-direction:column;gap:10px;font-size:13px;line-height:20px}
.dwb-cp-undo{display:flex;align-items:center;gap:6px;padding:8px 12px;border-radius:var(--dsw-radius-lg);background:transparent;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dwb-cp-undo:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dwb-cp-undo svg{flex:none}
.dwb-cp-link{border:none;padding:0;background:transparent;color:var(--dsw-alias-link);font:inherit;cursor:pointer}
.dwb-cp-link:disabled{cursor:default;opacity:.6}
.dwb-cp-options{display:flex;flex-direction:column;gap:6px}
.dwb-cp-opt{display:grid;grid-template-columns:20px minmax(0,1fr);gap:1px 8px;padding:9px 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);cursor:pointer}
.dwb-cp-opt[data-on]{border-color:var(--dsw-alias-state-business-primary)}
.dwb-cp-opt[data-disabled]{cursor:default;opacity:.55}
.dwb-cp-opt input{margin:4px 0 0;accent-color:var(--dsw-alias-brand-primary)}
.dwb-cp-opt-title{font-size:13px;font-weight:500;line-height:22px;color:var(--dsw-alias-label-primary)}
.dwb-cp-opt-hint{grid-column:2;overflow-wrap:anywhere;user-select:text;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dwb-cp-files{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);overflow:hidden}
.dwb-cp-delete-total{color:var(--dsw-alias-label-primary);font-weight:500}
.dwb-cp-fh{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;padding:7px 12px;font-size:12px;color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-1)}
.dwb-cp-rows{margin:0;padding:0;list-style:none;max-height:240px;overflow-y:auto}
.dwb-cp-row{display:flex;align-items:center;gap:8px;padding:5px 12px;border-top:.5px solid var(--dsw-alias-border-l1)}
.dwb-cp-row svg{flex:none}
.dwb-cp-path{flex:1 1 auto;overflow-wrap:anywhere;white-space:pre-wrap;user-select:text;min-width:0;font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:12px}
.dwb-cp-counts{display:flex;gap:6px;flex:none;font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:12px}
.dwb-cp-add{color:var(--dsw-alias-state-success-primary)}
.dwb-cp-del{color:var(--dsw-alias-state-error-primary)}
.dwb-cp-tag{flex:none;font-size:12px;line-height:16px;padding:0 6px;border-radius:var(--dsw-radius-xs);border:.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dwb-cp-row[data-issue]{display:grid;grid-template-columns:14px minmax(0,1fr);row-gap:2px;overflow-wrap:anywhere;user-select:text}
.dwb-cp-row[data-issue] .dwb-cp-tag{grid-column:2;white-space:normal;line-height:1.5;border:0;padding:0}
.dwb-cp-pages{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px;padding:6px 12px;font-size:12px;color:var(--dsw-alias-label-tertiary);border-top:.5px solid var(--dsw-alias-border-l1)}
.dwb-cp-line{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dwb-cp-line svg{flex:none;margin-top:2px}
.dwb-cp-line[data-tone=warning] svg{color:var(--dsw-alias-state-warn-primary)}
.dwb-cp-result{display:flex;align-items:center;gap:8px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary)}
.dwb-cp-result svg{flex:none}
.dwb-cp-result>span,.dwb-cp-line>span{min-width:0;overflow-wrap:anywhere;user-select:text}
.dwb-cp-result[data-tone=success] svg{color:var(--dsw-alias-state-success-primary)}
.dwb-cp-result[data-tone=error] svg{color:var(--dsw-alias-state-error-primary)}
.dwb-cp-foot{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;width:100%}
.dwb-cp-foot-note{flex:1 1 0;min-width:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dwb-cp-foot-note:empty{display:none}
.dwb-cp-foot>button{flex:none;white-space:nowrap}
@container (max-width:460px){.dwb-cp-foot-note{flex-basis:100%}}
@container (max-width:285px){.dwb-cp-foot>button{padding-inline:8px}}
`

/** 窗口重新获得焦点时作废 list（另一个窗口可能恢复过）；返回移除函数（没有 window 的环境是 no-op）。 */
function mountCheckpointsFocusReload(reload) {
  return mountWindowFocusReload(reload)
}

/**
 * 挂载本功能的界面（插件页里这一行开着时调用）：图标排条目、轮次末尾的小按钮、行配置页、
 * 样式，和数据层的作废时机（一轮结束、窗口重新获得焦点、连接重置）。
 * @param {{ctx: object, store: object, t: Function}} app 入口上下文。
 * @param {{fetch?: Function}} [options] 测试注入的 fetch。
 * @returns {() => void} 撤销函数：这一行关掉时调用，撤掉本功能注册的全部界面。
 */
export function applyCheckpoints(app, { fetch: fetchImpl = (...args) => globalThis.fetch(...args) } = {}) {
  const { ctx } = app
  const api = createCheckpointsApi(fetchImpl)
  const disposers = [mountModuleStyle('dsh-workbench-checkpoints', CHECKPOINTS_CSS)]
  const keep = (dispose) => { disposers.push(dispose) }
  keep(ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register(
    // 排在「重新生成」「编辑消息」（rerun，order 20）后面；官方点赞点踩是 10。
    { name: 'conversation.chat.assistant-actions', id: 'dsh-workbench-checkpoints', order: 30, locale: PACKAGE_NAME },
    (props) => h(CheckpointsAction, { app, api, ...props }))))
  keep(ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
    // 排在官方交付物、计划、日程、动作卡片（0、20）和收尾框（20）后面。
    { name: 'conversation.chat.turnTail', id: 'dsh-workbench-checkpoints', order: 90, locale: PACKAGE_NAME },
    (props) => h(CheckpointsTail, { app, api, ...props }))))
  for (const dispose of registerRowConfig(ctx, 'checkpoints', (props) => h(CheckpointsConfigEntry, { app, api, ...props }))) keep(dispose)
  keep(ctx.effect(() => ctx.on('connection/reset', () => { api.invalidate() }), '@miint-sunny/dsh-workbench/checkpoints: refetch on reconnect'))
  keep(mountCheckpointsFocusReload(() => { api.invalidate() }))
  keep(ctx.effect(() => startCheckpointsRunWatcher({
    getSnapshot: () => ctx.uiSession.sessionStatus.getSnapshot(),
    subscribe: (listener) => ctx.uiSession.sessionStatus.subscribe(listener),
    onStopped: (sessionId) => { api.invalidate(sessionId) },
  }), '@miint-sunny/dsh-workbench/checkpoints: refetch when a turn ends'))
  return () => {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  }
}

defineFeature('checkpoints', { inject: CHECKPOINTS_INJECT, zh: CHECKPOINTS_ZH, en: CHECKPOINTS_EN, mount: app => mountSequence(app, mountIconRowStyle, applyCheckpoints) })

# Session Desk guide

[简体中文](session-desk.md) · [Plugin page](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-session-desk/README.en.md) · [Home](../README.en.md)

Each feature of Session Desk (`dsh-session-desk`) has its own row on the Plugins page. Turning a row off restores the DSH interface it replaced. Change settings under **Configure** on the row. `$DSH_HOME` is the DSH data directory.

![The end of a turn showing the task list, file changes, a new session proposal and next-step options](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-1.en.webp)

## Changes to your files: restoring a checkpoint

The plugin tries to save a checkpoint at the start of each turn and the first time you switch to another working directory during that turn. If the local working directory disappears and DSH switches back to the original project, the plugin tries to save a checkpoint there before the tool runs. **Back to before this turn** under a reply restores files, forks the session, or both. The preview shows 50 entries per page and a separate deletion count. You can review every path and action before confirming.

![A checkpoint restore preview listing the files that will change](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-3.en.webp)

### Scope

- **Git snapshots** cover the entire working tree, including untracked files that Git does not ignore. Restoring rewrites files and deletes files created after the snapshot. It leaves ignored files alone and skips submodules, nested repositories and files outside a sparse checkout.
- **File tool changes only.** Outside Git, in repositories with content filters such as Git LFS, or when Git is unavailable, the plugin backs up files before a file tool changes them. Only writes and deletions the tool confirms can be restored. Edits by other programs and shell commands are not recorded separately. An empty preview means only that none of the recorded files need to be restored.

File tool backups do not follow Git ignore rules. Even an ignored file can be overwritten or, if a file tool created it, deleted. Check the preview and back up important files separately. The list excludes paths that were only checked before a patch and verified as unchanged at the end of the turn. Older records without write confirmations can still restore saved originals. If a file didn’t exist at the time and the record doesn’t confirm that a file tool created it, the preview explains why and the restore keeps the file.

If the same directory switches to Git snapshots in the same session, the plugin continues tracking file tool changes for earlier file backups. If older checkpoints lack these records, choose a checkpoint after the switch.

Subagent sessions, side chats and sessions without a working directory get no checkpoints. The plugin checks the selected preset at the start of the turn. Excluding a preset leaves existing checkpoints available. If the checkpoint data directory is inside a repository, checkpoints are disabled for the whole repository.

### Storage and cleanup

The plugin cleans up a session’s checkpoints together. By default it removes them when all checkpoints and their storage directory have gone more than 14 days without an update, the session has stayed archived for 14 days, or the plugin confirms the session was deleted. If a session disappears from the list, the plugin checks it individually. Cleanup skips sessions still in use and those involved in an unfinished workspace move or undo.

If the settings are unreadable or invalid, the plugin pauses age-based cleanup. Check `$DSH_HOME/dsh-workbench/checkpoints.json` and select **Retry** in checkpoint settings. A broken link to older sessions doesn’t count as proof that a session was deleted. If the plugin can’t verify a session’s checkpoint records or the storage directory’s modification time, it keeps the checkpoints and undo backups until the next cleanup check.

Before saving a new checkpoint, the plugin checks how much space the session already uses. By default it stops saving new checkpoints above 2048 MB. A single write can exceed this threshold. The plugin removes temporary Git objects used for comparisons after previewing or confirming a restore.

If the plugin can’t save a file tool’s confirmation, it keeps it in memory and tries again with the next entry for that directory in the same turn or at the end of the turn. Until the save succeeds, you can’t restore that checkpoint or earlier ones that depend on it. If you quit DSH or reload the plugin before then, restore skips files whose changes it can’t verify. The preview and results explain why.

If a whole turn is missing from a directory’s file tool history, you can still restore files backed up before the gap. A turn that used a parent directory or subdirectory also counts as a gap if the current directory has no checkpoint for that turn. Files first backed up after the gap stay as they are. To restore those files, choose a checkpoint after the gap.

If a log entry is cut short, you can’t restore files from turns that depend on it. Later turns with complete records still support restore and undo.

By default, the first tool waits up to 5 seconds. If the Git snapshot is still pending when the tool starts, the plugin discards the late snapshot. In directories with existing file backups, it continues to record file tool changes.

If the first backup times out and a file tool changes the file, the plugin records the missing backup for that turn. Restores that include the turn skip the file and explain why in the preview and results. You can still restore later turns separately. Check that the turn you need has a checkpoint.

### Undo

Files are backed up before each write. When a file replaces a directory or vice versa, the plugin performs confirmed deletions first. For file tool backups, the preview flags paths blocked by other files or folders. Restore and undo skip the related deletions and writes. If an empty directory occupies the original file’s path, the restore replaces it with the file.

For file tool backups on a case-insensitive disk, the plugin checks the actual filename when the old and new names differ only in case or Unicode composition. It restores the original name and contents together. If the plugin can’t verify the filename or skips either name, it leaves the current name and contents unchanged.

Undo touches only files that were written and whose content, type and permissions have not changed since. Only the latest restore can be undone, and not after the session has a newer checkpoint.

If files were skipped because of ignore rules or sparse checkout, you can retry after changing them; items already undone are not written again.

### What cannot be restored

- Extended attributes, macOS resource forks, hard link relationships, some empty directory structures and filename changes that Git didn’t record.
- Git records only whether a file is executable. Other permissions of existing files are kept; new files follow the process umask.
- New Git checkpoints preserve the working tree’s original encoding and line endings. If an older checkpoint or a repository rule prevents verification of the original bytes, the preview and restore result explain why the file is skipped. Starting with 0.4.2, checkpoints record which files Git skipped reading because of the `skip-worktree` flag. Restoring those checkpoints leaves these files unchanged even if you later clear the flag.
- New Git checkpoints record rules from `.gitignore`, `.git/info/exclude` and the global ignore file. Files ignored at the time stay protected even after you remove the rule. Incomplete rules prevent deletion of files they might cover. If Git skipped the working tree’s `.gitignore` when saving the checkpoint or the plugin can’t verify its original bytes, restore skips deletions in that directory and its subdirectories.
- Before deleting a file, the plugin also checks its status change time (`ctime`) and keeps it if that time predates the turn. If an older checkpoint lacks the turn’s start time, the plugin keeps files whose `ctime` predates the checkpoint.
- Files over the per-file limit (2 MB by default) when only file tool changes are recorded.

Checkpoints are not a backup.

### Other limits

- Git checkpoints saved in 0.4.0 and 0.4.1 don’t record which files had the `skip-worktree` flag. If you clear the flag after saving one of these checkpoints, restoring it may overwrite the current file with the version in the Git index at the time of the checkpoint. Back up those files separately and check the restore preview first.
- A checkpoint covers the session’s working directory, or the whole repository if that directory is in a Git repository. Other folders the session can write to are not covered, such as the other directories of a DSH 0.4 workspace and external folders. Changes in them are not restored. The preview lists these folders.
- Checkpoints and undo records stay with the original folder, so switch back to that folder under its original name before you restore files or undo a restore. If an older checkpoint’s directory conflicts with the session after a move, you may need to undo the move first.
- If a Git content filter applies to files in the working tree or the snapshot, you can’t preview or restore files from that snapshot. This includes rules in global settings and ignored `.gitattributes` files. You can still fork the session or undo an earlier restore with per-file backups.
- Restore and undo are unavailable while the session is running. Two restores or undo operations cannot run at the same time in the same directory or in nested directories. Changes made by other sessions or by hand may also be rolled back; check the file list first.
- If the directory changed during a turn, or a fork would return to a different directory, restore files and fork separately. When the original directory cannot be verified, only forking is offered and files stay unchanged.
- Restore and undo on a local disk because network drives can handle renames differently. Pause saves and autosaves in other programs during the operation to avoid losing edits that undo can’t recover.
- If DSH quits unexpectedly during another restore, the previous undo record may be lost. Undo the previous restore first if you need to reverse it.
- If the parent repository tracks files in a nested repository, restoring the parent after moving the nested repository’s `.git` can overwrite or delete files there. Keep the nested `.git` in place, back up your files and check that directory in the preview.
- If the process exits during a write, `.dwb-restore-*` files may remain; check them before removing.
- Undo points created after a downgrade may be invisible to a newer version.

## Conversation and sessions

### Task list and next-step options

The task list appears at the end of the conversation while a turn runs and collapses to one line afterwards. When a decision is needed, the model can call `wrap_up`. If it calls the tool several times in a turn, the card shows the last successful result. Select an option or type your own answer. Your message quotes the original question. To choose the recommended first option, press Cmd+Enter (Ctrl+Enter on Windows) with an empty input. Closing the card sends nothing. Subagents have no `wrap_up`.

PTC mode also shows turn summary cards and new session proposals. Reopening a conversation restores the cards without starting any sessions again.

### New session proposals

The model can propose a new session for a task. The model selected for the new session receives the task brief. Review the title and brief on the card. Open **Options** to change the workspace, worktree, agent preset, model, reasoning effort or permissions.

- When the same session is open in multiple panes, Cmd+Enter (Ctrl+Enter on Windows) runs the recommended action in the focused pane. If the pane is unclear and the choices differ, select the button in the pane you want to use.
- A regular proposal uses the specified model first. If none is specified, it prefers the last model used to start a session from a regular proposal. It uses the current model if that choice is unavailable or there is no previous choice. A different provider may therefore receive the brief. The selection for a new session leaves the DSH default model and provider unchanged.
- When models share a name, the card summary and **Options** show the provider. If a short name matches several models, specify the model as `provider/model`.
- By default you choose **New session** to start. A session can start automatically only if you send a single message in this turn and explicitly ask for a separate session. If you send more than one message, give a negative instruction, request a delay or confirmation, or ask for advice, you decide on the card. Before sending the brief, the plugin checks again that the workspace is the same and permissions have not increased. If it cannot confirm both, you can decide on the card. If only certain providers may receive the task, check the target model first or turn off **New session proposals** on the Plugins page.
- If the workspace or agent preset specified in a proposal has been removed, the card keeps the original selection. Choose a replacement in **Options** before starting the session.
- Starting with Full access from a session without it asks for confirmation first.
- The model can also ask whether to start a new session. The question card inherits the current session settings by default and ignores the last model choice. Change the settings in **Options** or save a preference in **Don’t ask again**. If the settings differ from the summary when you start, the card updates the options and waits for you to confirm again. While options are loading or if they fail to load, **New session** and **Always create a new session** are unavailable. You can still handle the task in the current session or retry a failed load.
- Before automatically creating a session and again before sending the brief, the plugin checks the original session for pending messages you sent to steer the current turn. If it finds one, it stops, archives any empty session it created and leaves the card for you to decide. This also applies to **Always create a new session**.
- If a proposal expires or is withdrawn before sending, the plugin cancels the task and archives any empty session it created. Once sending begins, the proposal can no longer be withdrawn.
- Turning off **New session proposals** cancels a new session if its first message has yet to be sent. Tasks already sent continue running.
- At most three cards per turn, no repeats for the same task, and sessions started from a card cannot propose more.
- When the new session finishes, needs action, fails or stops, it reports its status to the original session. The report includes up to the first 300 characters of the latest nonempty assistant reply. The model in the original session receives that excerpt. If the report file is busy, the plugin retries while it is running. You can open the new session to check progress if the report is delayed.
- A report can wake the original session when it is idle with no queued messages or pending input and related sessions have finished or are waiting for input. This uses tokens. By default, the limit is 10 consecutive automatic wake-ups.

Preference and API details are in the [configuration guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/configuration.en.md).

### Question history

Answer questions in DSH’s panel. The conversation keeps the questions and answers. The plugin supplements the last 50 question records. Once the model continues, a question still shows as waiting only if DSH’s panel accepts an answer.

### Reply to selected text

Selecting response text adds **Reply** next to **Quote text**. Add the quote and reply to the input, or send it at once. While a plan awaits review, sending a reply requests changes. If you’re editing a command in the input, the reply stays in the reply box until you can add it.

### Session organizer and pending sessions

Use **Sessions** in the sidebar to group sessions by date or label, assign color labels and filter for unread sessions. Search matches the session title and the name of the working folder. If a rename fails, **Manage labels** keeps the name you typed. Turning off the organizer removes this page.

**Needs action** lists sessions waiting for approval, an answer or a plan review. Shift+Cmd+J (Ctrl+Shift+J on Windows) opens the next matching request. After reconnecting, you can open confirmed requests while older ones remain visible but unavailable until confirmed. You can open subagent requests, but you can’t label them.

![The Sessions page in the sidebar, with sessions grouped by date and color label](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-2.en.webp)

### Find in conversation and turn navigation

Cmd+F (Ctrl+F on Windows) searches the focused conversation pane. Press Enter for the next match. If the same session is open in the main area and the right sidebar, only the focused pane shows the find bar. Search covers loaded content. Choose **Load all** to include earlier turns. You can retry if loading fails. Words split across text nodes may not match. The code viewer in DSH 0.4 uses the same shortcut: it searches the file when the focus is in the code, and the conversation everywhere else.

DSH shows turn navigation when there’s enough space to the left of the conversation. Opening the right sidebar can hide it. Hover to preview a turn, drag to jump, use the arrow keys to move up or down, or bookmark a turn. Bookmarks stay in this browser and work across interface languages. The plugin settings show when DSH’s page structure is incompatible.

### Session titles

DSH still names new sessions from the first message. `/retitle` or **Regenerate title** in the session menu sends the first message and recent conversation to the model and replaces the current title, including one you edited by hand. Each regeneration makes one model request. DSH 0.4 and later use the auxiliary model chosen for session titles, and earlier versions use the session’s current model. If you pin a model in this row’s configuration, that model is used.

Periodic updates are off by default. They only update automatically generated titles and leave manually edited titles and subagent sessions unchanged. If the first attempt yields a temporary title, the plugin still sends the first message and recent conversation to the model for one retry at the end of a turn after a new user message. To prevent the retry, turn off **Session titles** on the Plugins page. See the [configuration guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/configuration.en.md) for the interval and model settings.

### Session shortcuts

The session menu can open a session in the right sidebar. Shift+Cmd+[ and Shift+Cmd+] move to the previous and next session, Cmd+1…9 jump to the first nine sessions, Shift+Cmd+H focuses the input (Ctrl instead of Cmd on Windows). Collapsed groups are not counted. With the official side conversation plugin, use `/btw` to branch from the session in the main area. To branch from another session in the right sidebar, open it in the main area first. The session organizer row provides Option+Cmd+U to toggle unread.

### Command palette

Shift+Cmd+P (Ctrl+Shift+P on Windows) searches sessions, actions, both sidebars and commands. Start with `/` to search commands only. Choosing a command adds it to the input without sending it. With the official side conversation plugin, choose **Side conversation** in the right sidebar group to fork the current session and continue in the right sidebar.

## Regenerate and edit message

Regenerating or editing a message forks a new session from before that message and resends it there. You can regenerate turns with images, files, @ references or skills, but you can’t edit them. You can’t resend a turn with messages sent mid-turn, a turn in a running session or a turn in a session that can’t fork.

When regenerating a message with attachments, the plugin resends only the selected question. If it can’t distinguish inherited messages from messages added after the fork, it stops and asks you to check the new session’s queue. If the session was created but renaming, attaching it to a workspace or loading it failed, retrying from the original action uses that same session.

You can choose to archive the original session after a successful resend. If the settings can’t be read, you can retry on the settings page. The original session stays unarchived in the meantime.

Session Desk reduces the spacing between icons below messages when **Regenerate and edit message** or **Checkpoints** is on. Turn both off to restore DSH’s default spacing.

## Notifications and running state

- **System notifications** appear when DSH is in the background by default. **Completed or failed** shows **Completed** or **Turn failed** for the current turn, or **Ended** if the result is unavailable. You won’t get an alert when you stop a turn yourself. You can set separate alerts for approvals, questions and plan reviews, exclude presets or show the first line of the reply. If the initial settings request fails, notifications pause until the settings load successfully on reconnect or when you retry in Settings.
- **Prevent sleep while running**: keeps the system awake while agents or background jobs run; macOS only, on AC power by default.
- **Quit confirmation for plugin tasks**: when another plugin registers work through the `workbenchBusy` service, an item shows under Background jobs and DSH asks before quitting or updating. Stopping the item does not end the work early. Marker files are in `$DSH_HOME/dsh-workbench/busy/`.

## Defaults

| Feature | Default |
| --- | --- |
| Checkpoints | [Storage and cleanup](#storage-and-cleanup) per session. Default cleanup period of 14 days. Saving pauses above 2048 MB. The 2 MB per-file limit applies when only file tool changes are recorded. The first tool call waits up to 5 seconds |
| New session proposals | Ask every time (`ask`); cards kept 7 days (`proposalExpiryDays`); 10 wake-ups (`autoWakeLimit`) |
| Regenerate and edit message | The original session is not archived |
| System notifications | All four events on; foreground notifications and reply preview off |
| Prevent sleep while running | Released 1 minute after everything is idle; not on battery |
| Quit confirmation for plugin tasks | One registration lasts at most 30 minutes |
| Session titles | 6 recent messages. Periodic updates off, one retry for a temporary title |

## Network and files

When you open the plugin’s details page, DSH loads the images from `raw.githubusercontent.com`. Generating titles (including a retry for a temporary title), regenerating and editing messages, starting new sessions and automatically waking the original session all use model tokens. See [New session proposals](#new-session-proposals) for where task briefs and excerpts go. Notifications and sleep prevention use local system features. Checkpoints use local Git and leave the repository index, HEAD and refs unchanged.

Data is kept in `$DSH_HOME/dsh-workbench/` and stays after uninstalling. The task list and new session proposals add tools and prompt text for the model.

## Limits of status records

- If you enable periodic title updates, reopening a session can trigger an update one prompt early. Periodic updates are off by default.
- When the unread list reaches 5000 entries, the order of removal may be affected.
- After a reconnect to the same host, a deleted session can briefly return to the unread list until the host restarts.
- Restoring unread marks at startup and a simultaneous read can override each other once.
- If saving keeps failing until the host exits, the last change can be lost.

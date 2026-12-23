# Session Desk guide

[简体中文](session-desk.md) · [Plugin page](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-session-desk/README.en.md) · [Home](../README.en.md)

Each feature of Session Desk (`dsh-session-desk`) has its own row on the Plugins page. Turning a row off restores the DSH interface it replaced. Change settings under **Configure** on the row. `$DSH_HOME` is the DSH data directory.

![The end of a turn showing the task list, file changes, a new session proposal and next-step options](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-1.en.webp)

## Changes to your files: restoring a checkpoint

A checkpoint is saved before every turn and when a session first switches to another working directory. **Back to before this turn** under a reply restores files, forks the session, or both. You preview the affected files first.

![A checkpoint restore preview listing the files that will change](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-3.en.webp)

### Scope

- **Git snapshots** cover the entire working tree, including untracked files that Git does not ignore. Restoring rewrites files and deletes files created after the snapshot. It leaves ignored files alone and skips submodules, nested repositories and files outside a sparse checkout.
- **File tool changes only.** Outside Git, in repositories with content filters such as Git LFS, or when Git is unavailable, the plugin saves a file’s state before a file tool changes it. It does not separately record edits by shell commands or other programs. Git ignore rules do not apply. Even an ignored file can be overwritten or, if a file tool created it, deleted. Check the preview and back up important files separately.

Subagent sessions, side chats, sessions without a working directory and excluded presets get no checkpoints. If the checkpoint data directory is inside a repository, checkpoints are disabled for the whole repository.

### Storage and cleanup

The plugin cleans up a session’s checkpoints together. By default it removes them if all checkpoints and their storage directory have gone more than 14 days without an update, the session has been archived for 14 days, or the session has been deleted. Older snapshots in an active session can last longer than 14 days. Deleting the session can shorten that time.

Before saving a new checkpoint, the plugin checks how much space the session already uses. By default it stops saving new checkpoints above 2048 MB. A single write can exceed this threshold. Check that the turn you need has a checkpoint.

### Undo

Files are backed up before each write. Undo touches only files that were written and whose content, type and permissions have not changed since. Only the latest restore can be undone, and not after the session has a newer checkpoint.

If files were skipped because of ignore rules or sparse checkout, you can retry after changing them; items already undone are not written again.

### What cannot be restored

- Extended attributes, macOS resource forks, hard link relationships, some empty directory structures and case-only renames.
- Git records only whether a file is executable. Other permissions of existing files are kept; new files follow the process umask.
- Line endings and encoding in Git objects can differ from the working tree; check the result if you use `eol=crlf` or `working-tree-encoding`.
- Files over the per-file limit (2 MB by default) when only file tool changes are recorded.

Checkpoints are not a backup.

### Other limits

- Checkpoints and undo records stay with the original folder, so switch back to that folder under its original name before you restore files or undo a restore.
- No restore or undo while the session is running. Only the current session is checked: changes made by other sessions in the same workspace, or by hand, are restored too. Check the list of files before you restore.
- If the directory changed during a turn, or a fork would return to a different directory, restore files and fork separately. When the original directory cannot be verified, only forking is offered and files stay unchanged.
- Restore and undo on a local disk; rename semantics differ on network drives. A file edited by another program during the operation can be overwritten.
- If the process exits during a write, `.dwb-restore-*` files may remain; check them before removing.
- Undo points created after a downgrade may be invisible to a newer version.

## Conversation and sessions

### Task list and next-step options

The task list shows at the end of the conversation while a turn runs and collapses to one line afterwards. When a decision is needed, the model calls `wrap_up` to show a question with options. Choosing one sends the matching message, or type your own answer. The first option is the recommended one; press Cmd+Enter (Ctrl+Enter on Windows) with an empty input to choose it. Closing sends nothing. Subagents have no `wrap_up`.

### New session proposals

The model can propose a new session for a task. The model selected for the new session receives the task brief. Review the title and brief on the card. Open **Options** to change the workspace, worktree, agent preset, model, reasoning effort or permissions.

- A regular proposal uses the specified model first. If none is specified, it prefers the last model used to start a session from a regular proposal. It uses the current model if that choice is unavailable or there is no previous choice. A different provider may therefore receive the brief.
- By default you choose **New session** to start. When you explicitly ask for a separate session in this turn, it can start without confirmation in the same workspace with no increase in permissions. If only certain providers may receive the task, check the target model first or turn off **New session proposals** on the Plugins page.
- Starting with Full access from a session without it asks for confirmation first.
- The model can also ask whether to start a new session. The question card inherits the current session settings by default and ignores the last model choice. Change the settings in **Options** or save a preference in **Don’t ask again**.
- At most three cards per turn, no repeats for the same task, and sessions started from a card cannot propose more.
- When the new session finishes, needs action, fails or stops, it reports its status to the original session. The report includes up to the first 300 characters of the latest nonempty assistant reply. The model in the original session receives that excerpt.
- A report can wake the original session when it is idle with no queued messages or pending input and related sessions have finished or are waiting for input. This uses tokens. By default, the limit is 10 consecutive automatic wake-ups.

Preference and API details are in the [configuration guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/configuration.en.md).

### Question history

Questions are answered in DSH’s panel; the conversation keeps the questions and answers.

### Reply to selected text

Selecting response text adds **Reply** next to **Quote text**. Add the quote and reply to the input, or send it at once. While a plan awaits review, sending a reply requests changes.

### Session organizer and pending sessions

The organizer provides color labels, an unread mark and a **Sessions** page in the sidebar, grouped by date and label. Pending sessions lists, under **Needs action** on that page, sessions waiting for approval, an answer or a plan review, and removes them once handled; Shift+Cmd+J (Ctrl+Shift+J on Windows) opens the next one. Without the organizer there is no such page.

![The Sessions page in the sidebar, with sessions grouped by date and color label](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-2.en.webp)

### Find in conversation and turn navigation

Cmd+F (Ctrl+F on Windows) searches the text shown in the current conversation; Enter goes to the next match. Words split across text nodes may not match.

Turn navigation also appears with the right sidebar open. Preview, drag or use the arrow keys, and bookmark turns; bookmarks stay in this browser. It depends on DSH’s page structure; the row settings say when it cannot take effect.

### Session titles

DSH still names new sessions from the first message. `/retitle` or **Regenerate title** in the session menu sends the first message and recent conversation to the model and replaces the current title, including one you edited by hand.

Periodic updates are off by default. If the first attempt yields a temporary title, the plugin still sends the first message and recent conversation to the model for one retry at the end of a turn after a new user message. To prevent the retry, turn off **Session titles** on the Plugins page. See the [configuration guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/configuration.en.md) for the interval and model settings.

### Session shortcuts

The session menu can open a session in the right sidebar. Shift+Cmd+[ and Shift+Cmd+] move to the previous and next session, Cmd+1…9 jump to the first nine sessions, Shift+Cmd+H focuses the input (Ctrl instead of Cmd on Windows). Collapsed groups are not counted. With the official side chat plugin, `/btw` is added. The session organizer row provides Option+Cmd+U to toggle unread.

### Command palette

Shift+Cmd+P (Ctrl+Shift+P on Windows) searches sessions, actions, both sidebars and commands; a leading `/` searches commands only. Commands are put in the input and not sent.

## Regenerate and edit message

Forks a new session from before the message and resends; the original stays. Turns with images, files, @ references or skills can be regenerated but not edited. Turns with messages sent mid-turn, running sessions and sessions that cannot fork cannot be resent.

## Notifications and running state

- **System notifications**: when a session finishes, or waits for approval, an answer or a plan review, while DSH is not in the foreground. Presets can be excluded.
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

- When the unread list reaches 5000 entries, the order of removal may be affected.
- After a reconnect to the same host, a deleted session can briefly return to the unread list until the host restarts.
- Restoring unread marks at startup and a simultaneous read can override each other once.
- If saving keeps failing until the host exits, the last change can be lost.

# Session Desk (dsh-session-desk)

[简体中文](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-session-desk/README.md)

Organize and find sessions in the DSH desktop app, go back to before a message, regenerate replies and get notified when a turn completes or fails.

![The end of a turn showing the task list, file changes, a new session proposal and next-step options](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-1.en.webp)

## Install

In the DSH desktop app, open **Plugins → Add plugin**, enter `dsh-session-desk`, click **Install**, then **Enable now**. To update, click **Update** on the plugin details page. Enter `dsh-desks` to install all four desks.

## Features

Each feature has its own row on the Plugins page and can be turned on or off separately.

- **Task list and next-step options**: shows the task list while a turn runs, and a question with options when a decision is needed.
- **New session proposals**: the model proposes a separate session and you confirm by default; a session may start immediately when the only user message in the turn explicitly requests one and the workspace, permissions and other options pass validation.
- **Question history**: questions are answered in DSH’s own panel; the conversation keeps questions and answers.
- **Reply to selected text**: select text in a response and reply to it.
- **Session organizer**: color labels, an unread mark and a Sessions page grouped by date and label.

  ![The Sessions page in the sidebar, with sessions grouped by date and color label](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-2.en.webp)
- **Pending sessions**: lists sessions waiting for approval, an answer or a plan review.
- **Find in conversation**: press Cmd+F to search the current conversation.
- **Turn navigation**: adds drag-to-jump, keyboard movement and bookmarks to DSH's turn navigation; the navigation hides when opening the right sidebar leaves too little room.
- **Session titles**: `/retitle` or the session menu renames a session from its first and recent messages.
- **Session shortcuts**: switch sessions, jump to sessions 1–9 and focus the input.
- **Command palette**: press Shift+Cmd+P to search sessions, actions and commands.
- **Checkpoints**: saves the workspace before every turn; restore files, fork the session, or both.

  ![A checkpoint restore preview listing the files that will change](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-3.en.webp)
- **Regenerate and edit message**: forks a new session from before a message and resends; the original stays.
- **System notifications** alert you when a session completes, fails or needs action. By default, alerts appear while DSH is in the background. Stopping a turn yourself sends no notification.
- **Prevent sleep while running**: keeps the system awake while agents or background jobs run (macOS only).
- **Quit confirmation for plugin tasks**: asks before DSH quits or updates while another plugin has work running.

## Network and files

- The plugin sends no requests to external addresses itself. When you open this page, DSH loads its images from `raw.githubusercontent.com`. New titles, regenerated or edited messages and new sessions call your model and use tokens.
- For a regular new session proposal with no model given, the last model selected through a regular proposal is used when available; otherwise the current model is used. Question cards default to the current session’s settings. The task brief goes to that model; when the session finishes, the start of its reply goes back to the original session, which may continue on its own.
- Checkpoints and other data are kept in `$DSH_HOME/dsh-workbench/`, not in your repository.
- Restoring a checkpoint rewrites and deletes workspace files, including untracked files that Git does not ignore.
- The task list and new session proposals add the `wrap_up` and `propose_session` tools for the model.

## Requirements and limitations

- DSH desktop app `>=0.3.0-rc.1 <0.5.0-0`; verified in isolated test setups on 0.3.0-rc.5 and 0.4.0-rc.1.
- The current version has not been verified on Windows.
- No restore while the session is running. Changes made by other sessions in the same workspace, or by hand, may also be rolled back. Only the latest restore can be undone, and not after a newer checkpoint exists.
- Outside a Git repository, or in one that uses content filters such as Git LFS, checkpoints record only edits made by file tools, and restoring may also change or delete ignored files. They are not a backup.
- Turns with messages sent mid-turn cannot be resent; turns with attachments, @ references or skills can be regenerated but not edited.
- It cannot be enabled together with the older Workbench plugin (the full package or its smaller packages). Uninstall that on the Plugins page first; see the [installation guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.en.md).

## More information

Defaults, all limitations and how to undo changes are in the [Session Desk guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/session-desk.en.md). Report problems in [GitHub Issues](https://github.com/Miint-Sunny/dsh-desks/issues).

## License

MIT, see [LICENSE](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-session-desk/LICENSE).

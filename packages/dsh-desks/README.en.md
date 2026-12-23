# DSH Desks (dsh-desks)

[简体中文](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-desks/README.md)

Installs Session Desk, Review Desk, Usage Desk and Guard Desk for the DSH desktop app in one step.

![Demo: approving a command, then viewing the result, the code changes and usage](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/docs/media/demo.en.gif)

## Install

In the DSH desktop app, open **Plugins → Add plugin**, enter `dsh-desks`, click **Install**, then **Enable now**. To update, click **Update** on the plugin details page.

You can keep any desks you installed separately. You can update or uninstall them independently of the collection. If DSH asks you to restart, do that first. When both are enabled, shared features run once and their switches are unavailable. To change a switch, disable the separately installed desk first. See the [installation guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.en.md#using-the-collection-and-individual-desks-together).

## Included plugins

Each feature has its own row on the Plugins page and can be turned on or off separately.

- [Session Desk](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/session-desk.en.md) (`dsh-session-desk`): Task list and next-step options, New session proposals, Question history, Reply to selected text, Session organizer, Pending sessions, Find in conversation, Turn navigation, Session titles, Session shortcuts, Command palette, Checkpoints, Regenerate and edit message, System notifications, Prevent sleep while running, Quit confirmation for plugin tasks.
- [Review Desk](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/review-desk.en.md) (`dsh-review-desk`): Review, Full plan, Commit and change request commands, Page publishing, Browser viewport size.
- [Usage Desk](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/usage-desk.en.md) (`dsh-usage-desk`): Model settings, Model switch prompt, OpenCode session header, Usage overview, Balances and quotas, Context breakdown, Auto-compact when idle.
- [Guard Desk](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/guard-desk.en.md) (`dsh-guard-desk`): Approval rules, DSH data and workspace protection, Workspace folders and permissions, Workspace trust, MCP tool management, Project memory, Code mode and Full mode, On-demand tool loading.

## Network and files

This package contains no code of its own. Each desk’s guide lists the addresses it contacts and the files it reads and writes. When you open this page, DSH loads its images from `raw.githubusercontent.com`, without any key. Plugin data is kept in `$DSH_HOME/dsh-workbench/`.

## Requirements and limitations

- DSH desktop app `>=0.3.0-rc.1 <0.4.0-0`; verified in isolated test setups on 0.3.0-rc.4 and 0.3.0-rc.5.
- The current version has not been verified on Windows.
- It cannot be enabled together with the older Workbench plugin (the full package or its smaller packages). Uninstall that on the Plugins page first; see the [installation guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.en.md).
- Checkpoint restore, rollback in the Review tab and changing a workspace’s main folder change files or DSH data. Read the matching guide before using them.

Report problems in [GitHub Issues](https://github.com/Miint-Sunny/dsh-desks/issues).

## License

MIT, see [LICENSE](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-desks/LICENSE).

# DSH Desks

[简体中文](README.md) | English

Four plugins for the DeepSeek Harness desktop app: **Session Desk, Review Desk, Usage Desk and Guard Desk**. Install all of them at once, or just one.

![Approving a command, then viewing the result, the code changes and usage](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/docs/media/demo.en.gif)

## Install

Open **Plugins → Add plugin**, enter `dsh-desks`, click **Install**, then **Enable now**. This installs all four desks.

To install only one, enter its name:

| Plugin | Name to enter | What it does |
|---|---|---|
| Session Desk | `dsh-session-desk` | Organize and search sessions, restore workspace files to before a turn or fork a session from there, regenerate, get notified when a turn completes or fails |
| Review Desk | `dsh-review-desk` | Read, comment on, roll back and commit code changes, review plans, publish pages |
| Usage Desk | `dsh-usage-desk` | Model settings, token and cost statistics, balances and quotas, context breakdown |
| Guard Desk | `dsh-guard-desk` | Approval rules, protection for DSH data and workspaces, MCP tool management, Code mode and Full mode |

Each feature has its own row on the Plugins page. Turn off a feature to restore DSH's own interface. To update, click **Update** on the plugin's details page.

If you installed one desk first and now want all four, install `dsh-desks`; the one you have can stay. See [using both](docs/installation.en.md#using-the-collection-and-individual-desks-together).

If you have the older Workbench plugin (`@miint-sunny/dsh-workbench` or one of its smaller packages), uninstall it first. See [Switching from the older Workbench](docs/installation.en.md#switching-from-the-older-workbench).

## Session Desk

<img src="https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-session-desk/screenshots/session-1.en.webp" alt="Task list, changes, a new session proposal and next-step options at the end of a turn" width="600">

At the end of a turn it lists the tasks and any open decision, and offers a new session proposal for work that belongs elsewhere. Sessions can be labelled and searched; checkpoints restore workspace files to before a turn and can also fork a session from there. [Details](docs/session-desk.en.md)

## Review Desk

<img src="https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-review-desk/screenshots/review-1.en.webp" alt="Review tab with line comments" width="480">

Read changes in the right sidebar; stage and roll back by scope, file or change; commit and push; send line comments to the model. Full plans show in the conversation, and HTML files can be published as versioned local pages. [Details](docs/review-desk.en.md)

## Usage Desk

![Usage overview](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-usage-desk/screenshots/usage-1.en.webp)

Token and estimated-cost statistics from session logs, balances and quotas for some providers, and a breakdown of what fills the context. It also replaces Settings → Models and can compact idle sessions automatically if you turn that on. [Details](docs/usage-desk.en.md)

## Guard Desk

<img src="https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-1.en.webp" alt="Approval card" width="640">

By default, DSH runs commands in a sandbox without asking and requests approval only to widen permissions. If another plugin requests manual approval for a simple bash command, you can save a verified command permission as an approval rule for other sessions in the same project and directory. Guard Desk asks before an agent changes DSH's session or storage data or moves or deletes a workspace folder; under Full access and in subagents the action is blocked. It also provides Workspace folders and permissions, MCP tool management, project memory, Code mode and Full mode. [Details](docs/guard-desk.en.md)

## Requirements

- DeepSeek Harness desktop app `>=0.3.0-rc.1 <0.5.0-0`. Other versions do not load the plugins.
- Verified in isolated test setups on 0.3.0-rc.5 and 0.4.0-rc.1.
- The current version has not been verified on Windows.
- **Prevent sleep while running** is macOS only. **Approval rules** need macOS or Linux.
- Viewing Git changes, staging, committing and pushing require Git. You can still view and roll back per-turn changes without it.

## Network and local data

The plugins collect and report no usage data. Their data stays on your computer in `$DSH_HOME/dsh-workbench/` and is kept after uninstalling.

They use the network mainly to query balances and quotas, the exchange rate and model capability data, when you click **Check connection** or **Fetch available models**, when you push code, when you open a plugin's details page and its description contains images, and when a page you preview refers to outside resources. Features such as title generation and compaction send requests to a model, and MCP servers you configure connect on their own. For every address, whether a key is sent and how to turn it off, see [Network and local data](docs/network.en.md).

## Limitations

- Some features depend on DSH's page structure and may stop working for a while after a DSH upgrade.
- **DSH data and workspace protection** guards against mistakes. It cannot stop a deliberate bypass.
- Checkpoints do not keep extended attributes or hard links and are not a backup.
- Costs are estimates and can differ from your bill.

## Contributing

See [Development and testing](CONTRIBUTING.en.md) for dependency setup, builds, and test commands that do not launch the DSH app on your machine. Pull requests run the full test suite on GitHub.

## License

MIT, see [LICENSE](LICENSE). Code and data from other projects are listed in [NOTICE](NOTICE).

## Feedback

Report problems in [GitHub Issues](https://github.com/Miint-Sunny/dsh-desks/issues). Changes are listed in the [CHANGELOG](CHANGELOG.md); settings are described in [configuration](docs/configuration.en.md).

If this is useful, a star is welcome.

# Guard Desk (dsh-guard-desk)

[简体中文](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-guard-desk/README.md)

Control what the model can do in DSH: approval rules, protection for DSH data and workspaces, workspace folders and permissions, MCP tools and presets.

![An approval card with allow, reject and allow-in-this-session buttons and a note field](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-1.en.webp)

## Install

In the DSH desktop app, open **Plugins → Add plugin**, enter `dsh-guard-desk`, click **Install**, then **Enable now**. To update, click **Update** on the plugin details page. Enter `dsh-desks` to install all four desks.

## Features

Each feature has its own row on the Plugins page and can be turned on or off separately.

- **Approval rules**. By default, DSH runs commands in a sandbox without asking and requests approval only to widen permissions. **Allow in this session** applies only to this session. If an additional manual check asks about a simple bash command, you can save a verified permission as an approval rule for other sessions in the same project and directory. Old rules for destructive commands now require approval each time.

  ![The Approval rules page listing saved rules](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-3.en.webp)
- **DSH data and workspace protection**: asks before DSH's session and storage data is changed or a workspace folder is moved or deleted; blocks under Full access and in subagents.

  ![A command that would delete DSH data is stopped in the conversation, with the reason shown](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-2.en.webp)
- **Workspace folders and permissions**: add subfolders and external folders, set write access, and change a workspace’s main folder.
- **Workspace trust**: off by default. Works only with a patched dsh-better-sidebar 0.34.0; the patch and instructions are in [docs/workspace-trust.en.md](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/workspace-trust.en.md).
- **MCP tool management**: hide MCP tools per project or session and view tool calls.
- **Project memory**: the model reads and consolidates verified facts about the project.
- **Code mode and Full mode**: adds two presets. Shared MCP and code navigation (LSP) are configured in the profile's `cordis.patch.yml`; the LSP packages can only be installed from the command line, see [configuration](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/configuration.en.md#lsp).
- **On-demand tool loading**: Code mode starts with common tools and the model searches for the rest.

Select **Configure** on the **Approval rules** row to edit the list of presets excluded from Approval rules, MCP tool management and Project memory. The defaults are `whale` and `whale-*`. Clearing this list keeps each feature’s own exclusions.

## Network and files

- The plugin sends no requests to external addresses itself. When you open this page, DSH loads its images from `raw.githubusercontent.com`. MCP servers and language servers you configure run and connect as they normally do.
- Rules, memory and settings are kept in `$DSH_HOME/dsh-workbench/`. **Allow in this session** also stores the full command there; for commands that contain a password or token, choose **Allow once** each time.
- Changing the main folder rewrites DSH’s session records and workspace registry; it does not move or copy the files in the folder.
- Project memory, approval explanations and the two presets add tools or prompt text for the model. Notes you add on an approval card are sent to the model.

## Requirements and limitations

- DSH desktop app `>=0.3.0-rc.1 <0.5.0-0`; verified in isolated test setups on 0.3.0-rc.5 and 0.4.0-rc.1.
- The current version has not been verified on Windows.
- Approval rules need macOS or Linux.
- DSH data and workspace protection guards against mistakes; it cannot stop a deliberate bypass.
- Folder permissions limit writing, not reading.
- Changing the main folder requires quitting DSH. A backup is made first and the move can be undone for 30 days by default, keeping complete messages added since. It may not be possible to undo if earlier logs were rewritten, files were added to a session folder, or the workspace registry or plugin data conflicts with the move record.
- Sessions that used Code mode or Full mode cannot be opened after Guard Desk is uninstalled, until you install it again. If either is your default preset, switch to Standard mode first.
- It cannot be enabled together with the older Workbench plugin (the full package or its smaller packages). Uninstall that on the Plugins page first; see the [installation guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.en.md).

## More information

Defaults, all limitations and how to undo changes are in the [Guard Desk guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/guard-desk.en.md). Report problems in [GitHub Issues](https://github.com/Miint-Sunny/dsh-desks/issues).

## License

MIT, see [LICENSE](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-guard-desk/LICENSE).

# Guard Desk guide

[简体中文](guard-desk.md) · [Plugin page](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-guard-desk/README.en.md) · [Home](../README.en.md)

Each feature of Guard Desk (`dsh-guard-desk`) has its own row on the Plugins page. Turning a row off restores the DSH interface. `$DSH_HOME` is the DSH data directory.

## Approval rules

By default, the DSH desktop app runs commands in a sandbox without asking and requests approval only to widen permissions, so you’ll rarely see a request you can save as an approval rule. You can’t save rules for requests for broader sandbox permissions, workspace protection prompts or requests that automatic review denied. Automatic review is an experimental DSH feature that you turn on yourself.

- **Allow in this session** covers matching operations in the current session only. Some session permissions can’t be saved as approval rules.
- **Approval rules** can apply across sessions in the same project and working directory. If an extra plugin or hook requests ordinary manual approval for a simple local bash command, choose **Allow in this session**. While the original session is active, verified commands offer **Save as approval rule** in **Settings → Approval rules**. A saved rule allows a command only when the program, environment, sandbox and arguments match. If automatic review is on, it still runs.

Commands that delete data or overwrite previous work, such as `git commit --amend`, require approval each time. Older rules stay in the list with an explanation of why they no longer allow these commands automatically. Right-click a rule to turn it off or remove it.

![The Approval rules page listing saved rules](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-3.en.webp)

**Choose Allow once each time a command contains a password, token or other sensitive information.** Choosing **Allow in this session** saves the entire command in plain text on your computer. The same command can then run again in that session without a prompt.

When you save an approval rule, the plugin rejects arguments that start with `Authorization:` and those that start with `-` or `--` and contain `password`, `secret`, `token` or `credential`. These checks ignore case. Sensitive information in other forms may be saved with the rule.

The approval card shows the command or files under review. Check the working directory before approving a bash or PowerShell command. If the path is relative or differs from the resolved directory, the card shows both, even when **Allow in this session** is unavailable. If the system can’t resolve the directory, the card shows the absolute path the tool uses.

For DSH’s `run_code`, the card shows the code when the whole program needs approval, or just the individual operation when a tool inside the program needs approval. Scroll within the card to read a long command. With the card body focused, press Enter to allow once or Esc to reject. Use **Allow in this session** to grant a session permission.

The model receives your **Note** as a user message when you reject a request or when the approved tool succeeds. Keep secrets out of notes. A tool error or cancellation can prevent delivery.

**Approval explanations** is off by default. It asks the model to explain the operation and why it needs approval. When automatic review denies an operation and asks you to decide, the card shows the reviewer’s reason separately from the model’s explanation. Turning off explanations does not affect notes.

Before saving, check the working directory, sandbox mode and arguments in the confirmation dialog. While the rule is being saved, Cancel is unavailable and Esc keeps the dialog open.

![An approval card with allow, reject and allow-in-this-session buttons and a note field](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-1.en.webp)

Saving rules requires local bash on macOS or Linux. Approval rules check the actual working directory, the program path and the name used to invoke it. If a check is inconclusive, DSH asks for approval. You cannot save rules for commands with pipes, redirections or expansions. Windows uses standard approval.

In **Settings → Approval rules**, newly saved approval rules show the name used to invoke the program and its resolved path. You can search by either one. Older rules without a recorded name still show the program path and match commands as before.

## DSH data and workspace protection

Asks for approval when an agent may change `$DSH_HOME/sessions` or `$DSH_HOME/storages` (`~/.dsh` when unset), or move, rename or delete a registered workspace root; approval rules do not allow it automatically. In DSH 0.4 and later, a workspace can have several directories, and each one is protected as a root. It also asks when a command names a protected folder but its effect cannot be determined. Under Full access and in subagents the action is blocked.

Protection checks and approval cards use the same list of patch files and move destinations. Relative paths in a persistent terminal follow its starting directory and subsequent confirmed directory changes. The plugin checks each known output path in a loop. Deleting matched files with `find … -type f … -exec` or restoring specific files with `git restore --staged` or `git checkout --` does not trigger a warning just because another workspace is nested elsewhere in the project.

![A command that would delete DSH data is stopped in the conversation, with the reason shown](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-2.en.webp)

This guards against mistakes; **it cannot stop a deliberate bypass**. Abbreviated arguments, escapes, paths built in an interpreter, uncommon tools, external scripts and binaries, commands sent in pieces, existing hard links and background jobs started earlier may be missed. When unpacking archives only the target folder is checked.

## Workspace folders and permissions

**Workspace settings…** in the sidebar workspace menu renames a workspace and adds subfolders and external folders. A subfolder becomes its own workspace. By default, its sessions can’t write to the main folder. Under Workspace Write, external folders are writable like the main folder. The filesystem root, your home directory and its parents, and the DSH data directory cannot be added.

In DSH 0.4 and later, DSH’s own **Edit workspace…** can add more directories to a workspace. **Workspace settings…** lists them, but you add, remove and reorder them in **Edit workspace…**.

Suppose `/A`, `/A/B` and `/A/B/C` are workspaces. If A lets sessions in C write to A, they can also write to B. In B’s settings, the row for C shows that the main folder is writable via `/A/`. **Grant here** gives C separate access to B. Switching back to **Inherit** revokes only B’s grant. To revoke A’s grant, change it in A’s settings. If C’s own workspace includes B or a folder above it, the row says so, and you remove that folder in C’s settings.

Removing a subfolder’s workspace immediately revokes the extra write permissions the plugin granted to its sessions. Reading is unrestricted. Background jobs started before a folder was made read-only or removed can still write to it until they exit. A shell command can modify a file in the main folder through an existing hard link in the subfolder. Settings are in `$DSH_HOME/dsh-workbench/workspace-folders.json`. Programs that can run commands on this computer can call DSH’s local API directly. The plugin’s token does not prevent those calls.

### Operations that rewrite DSH data: changing the main folder

**Scope.** The workspace is pointed at the new folder, or merged into a workspace already there. Sessions, forks, subagent sessions, project memory, workspace trust and folder settings move with it, which rewrites DSH’s session records and workspace registry. No file in either folder is moved or copied, untracked files included.

In DSH 0.4 and later, the workspace registry decides which workspace a session belongs to. Sessions that belong to another workspace, sessions under **Ungrouped**, and sessions of this workspace that use another folder stay where they are, and the preview says how many there are of the last two. The workspace keeps its other directories. When it is merged into another workspace, those directories are added to that workspace. Its sessions that use another folder then belong to that workspace and keep their folder.

**Not moved.** Checkpoints and undo records stay with the original folder. The preview shows how many checkpoints will stay there. MCP project rules, approval rules, published pages, other plugins’ data and sessions in subfolders also stay in place. If the new folder already has project memory, the old project memory stays where it is. If another workspace also uses the old folder, project memory and workspace trust stay there, and you need to trust the new folder again. Old paths in conversation text are not updated.

**Preview.** The plugin refreshes the preview if you rename the workspace, remove a subfolder’s workspace or change folder settings that will be merged. When you merge workspaces, the preview shows how many automation tasks create sessions in the old workspace. Choose another workspace for those tasks after the merge. A move is blocked if any session being moved has a turn or background job in progress, or if DSH uses SQLite session storage. It is also blocked, with no data changed, if the plugin doesn’t support the format of the workspace registry.

**Quitting and reopening.** DSH must quit before a move, undo or recovery. On macOS, when the plugin recognizes the app bundle, it reopens DSH with the same data directory. macOS may ask for Automation permission when the plugin requests that DSH quit. If you decline, press Cmd+Q to quit. On other desktops, follow the prompts to quit and restart DSH manually. Interactive terminals also require a manual restart. If DSH runs as a background command, the plugin runs the original command again.

When the plugin uses the desktop app’s modules to verify sessions, it reads their contents and checks write locks. Verification leaves older logs in their original format. If a move is interrupted, follow the recovery prompt after reopening DSH before continuing those sessions.

**Undo.** The plugin makes a backup first. Use the prompt after restart or workspace settings to undo the move within 30 days by default (`moveUndoDays`). Records are in `$DSH_HOME/dsh-workbench/workspace-moves/`. Undo preserves complete messages appended after the move and compatible settings changes. Rewriting the original log, adding files to a session folder, or introducing conflicts in the workspace registry or plugin data can prevent undo. A folder change made in DSH 0.3 can still be undone after you upgrade to 0.4, but a workspace merge can’t.

## Workspace trust

Off by default. Works only with a patched dsh-better-sidebar 0.34.0; the patch and instructions are in [docs/workspace-trust.en.md](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/workspace-trust.en.md).

## Excluded Agent presets

On the **Plugins** page, open Guard Desk or the collection and select **Approval rules → Configure**. Enter one preset ID per line. A trailing `*` matches a prefix. The defaults exclude `whale` and `whale-*`, which covers IDs such as `whale-dream`. Clear the list and save to remove all shared exclusions.

Changes take effect when you save. For excluded presets, Guard Desk leaves approvals to DSH, skips new session permissions, ignores MCP visibility rules, skips new MCP calls in statistics and leaves out project memory tools. Explicit `skipPresets` entries still apply. See [configuration](configuration.en.md#excluded-agent-presets) for details. Workspace protection, notifications, checkpoints and usage groups are unaffected.

## MCP tool management

Hide MCP tools per project or session without changing server configuration. You can hide tools as a group only when the plugin can verify their server from a directly configured MCP client. DSH-managed tools and tools loaded by a shared preset may have an unverified source. Manage them by their full tool names. Tools registered directly in the session are read-only.

Project and session rules apply together. Showing a tool in one scope leaves any restrictions in the other scope in place. Counts start when this feature starts and cover ordinary MCP calls only. They exclude calls made inside `run_code`.

Closing or archiving a session keeps its visibility rules. At startup and when DSH releases a session, the plugin removes that session’s rules only after confirming that the session has been deleted and is no longer in use. Project rules stay in place. After restoring a backup of the rules file, refresh the MCP page to apply the restored settings.

## Project memory

The model uses `memory_view` and `memory_write` to read and consolidate verified facts about the current project; Git worktrees of a repository share them. Subagents do not get these tools. Limit 16 KiB by default (`maxBytes`); data is in `$DSH_HOME/dsh-workbench/memory/`.

## Code mode and Full mode

Both presets use the current DSH Standard mode tools. Their names follow the interface language. By default, Code mode loads less-used tools on demand and Full mode loads all tool definitions from the start. The **On-demand tool loading** switch and its `presets` setting determine which modes load tools on demand.

If Code mode or Full mode is your default, keep **Approval rules** enabled when you turn off **Code mode and Full mode** on the Plugins page. This lets new sessions use Standard mode temporarily and shows a notice above the input that your default mode is unavailable. If you turn off **Approval rules** too, the notice disappears and you may be unable to start a new session after restarting DSH.

Re-enable **Code mode and Full mode** to use your saved default for new sessions again. Once a conversation has started, the session keeps its recorded mode. If DSH reuses a blank session while the presets are off, that session switches to Standard mode and keeps it after you re-enable the presets.

You may need to re-enable the feature to reopen sessions that used either mode. Before uninstalling Guard Desk, switch your default to Standard mode. After uninstalling, reinstall Guard Desk to reopen those sessions.

### Configuring shared MCP and LSP

Set this by row ID in the profile’s `cordis.patch.yml` and restart DSH. Restart also after editing a JSON file.

```yaml
- id: dsh-workbench-presets
  config:
    locale: en
    configFile: /absolute/path/lsp.json
    mcpConfigFile: /absolute/path/mcp.json
```

All three are optional. Paths must be absolute; `~` and environment variables are not expanded. The plugin only reads the files.

#### MCP file

```json
{
  "version": 1,
  "target": "dsh-desktop",
  "servers": [
    {
      "name": "@deepseek-ai/dsh-mcp-client",
      "disabled": false,
      "config": {
        "serverName": "example",
        "transport": "stdio",
        "command": "/absolute/path/to/node",
        "args": ["/absolute/path/to/server.mjs"]
      }
    },
    {
      "name": "@deepseek-ai/dsh-mcp-client",
      "config": {
        "serverName": "remote",
        "transport": "streamable-http",
        "url": "https://mcp.example.com/mcp",
        "headers": {}
      }
    }
  ]
}
```

| Field | Requirement |
| --- | --- |
| `version` | Must be `1` |
| `target` | Must be `"dsh-desktop"` |
| `servers` | Array; order is kept |
| `servers[].name` | Must be `"@deepseek-ai/dsh-mcp-client"` |
| `servers[].disabled` | Optional; a boolean if present |
| `config.serverName` | 1–32 letters, digits, underscores or hyphens; unique |
| `config.transport` | `"stdio"` or `"streamable-http"` |
| Other `config` fields | Passed to DSH’s MCP client: `command`, `args`, `env`, `cwd` for `stdio`; `url`, `headers` for `streamable-http` |

`failOnStartupError` is always `false`. The file may contain credentials; do not commit it or attach it to issues.

In Code mode and Full mode, the preset viewer and copied YAML show each shared MCP server’s name, transport and command name or address, with the address cut to host and port. They show the number of arguments and the keys in `env` and `headers`, with values shown as `***`. This also applies to disabled servers. Enabled servers still start with the full configuration from the file.

**What “Shared MCP not loaded” means**

- The plugin skips the whole file if the path is relative, the file is unreadable, the JSON is invalid, or the version, target, server list, names, transports or disabled flags fail the checks above.
- The same message appears if just one server lacks a startup command or cannot connect. Other servers can still go online and provide tools. Code mode and Full mode remain available.
- Servers connect in the background after DSH starts, and no status is shown while they connect. Messages sent during this time wait up to 15 seconds. To change the limit, see `mcpWaitMs` in [Configuration](configuration.en.md#mcp).

To stop every server in this file, set `disabled` to `true` for each one, save the file and restart DSH.

#### LSP file

```json
{
  "lsp": {
    "nodePath": "/absolute/path/to/node",
    "serverPath": "/absolute/path/to/typescript-language-server/lib/cli.mjs",
    "typescriptPath": "/absolute/path/to/typescript/lib/tsserver.js"
  }
}
```

| Field | Requirement |
| --- | --- |
| `lsp.nodePath` | Absolute path of an executable Node.js |
| `lsp.serverPath` | Absolute path of the `typescript-language-server` entry file |
| `lsp.typescriptPath` | Absolute path of `tsserver.js` |

`lsp` takes no other fields. You can also put the `lsp` object straight in the row config. Install `@deepseek-ai/dsh-lsp`, `@deepseek-ai/dsh-lsp-stdio` and `@deepseek-ai/dsh-tool-lsp` in exactly your DSH version; the command is in the [configuration guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/configuration.en.md).

**When it is wrong.** The preset description ends with one of these; both presets still work.

| Shown | Cause |
| --- | --- |
| “LSP disabled (packages not installed)” | Not all three packages |
| “LSP disabled (package version mismatch)” | Versions differ from DSH |
| “LSP disabled (language server not configured)” | No configuration; unreadable or malformed file; missing, extra or relative fields; not a file or no permission |
| “LSP disabled (components could not load)” | A package failed to load |
| “LSP enabled” | Configuration is valid |

With packages missing, paths are not checked.

## On-demand tool loading

Applies to Code mode by default. The first request offers the common tools and `workbench_discover_tools`; the model searches for other tools and loads them. Subagents follow the parent’s preset (`subagents`). The row also accepts `residentTools`, `presets`, `maxResults`, `maxSelect` and `maxQueryChars`. Turned off, Code mode loads all tools.

## Defaults

| Feature | Default |
| --- | --- |
| Project memory | `maxBytes: 16384` |
| Excluded Agent presets | `whale`, `whale-*` |
| Undo period for moving a workspace | `moveUndoDays: 30` |
| On-demand tool loading | `presets: ["dsh-workbench-coding"]`, `subagents: true` |
| Approval explanations | Off |
| Workspace trust | Off |

## Network and files

When you open the plugin’s details page, DSH loads the images from `raw.githubusercontent.com`. MCP servers and language servers you configure can access the network. Project memory, approval explanations and the two presets add tools or prompt text for the model. [Approval card notes](#approval-rules) enter the conversation.

Rules, session permissions, memory and settings stay in `$DSH_HOME/dsh-workbench/`. `approval-rules.json` stores approval rules. `approval-session-allows.json` stores session permissions and can include commands in plain text.

Guard Desk writes audit records for approval rules to `approval-rules-audit.jsonl` in the same directory. The default limit is 16 MiB per file (`maxAuditBytes`). Before a record would exceed that limit, Guard Desk renames the current file to `approval-rules-audit.jsonl.1`, replacing the previous archive, and writes the record to a new file. It keeps the current file and one archive, up to 32 MiB in total by default. If you still see an audit error, check the free disk space and write permissions for this directory.

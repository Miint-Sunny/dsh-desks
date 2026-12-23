# Guard Desk guide

[简体中文](guard-desk.md) · [Plugin page](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-guard-desk/README.en.md) · [Home](../README.en.md)

Each feature of Guard Desk (`dsh-guard-desk`) has its own row on the Plugins page. Turning a row off restores the DSH interface. `$DSH_HOME` is the DSH data directory.

## Approval rules

Saves confirmed rules (project, directory, executable and arguments) for simple bash commands and allows matching commands. Official automatic review still runs and the sandbox setting is unchanged. Manage rules in **Settings → Approval rules**.

![The Approval rules page listing saved rules](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-3.en.webp)

Commands containing passwords or tokens cannot be saved as rules. If the approval card still offers **Allow in this session**, choosing it saves the entire command in plain text on your computer. The same command can then run again in that session without a prompt. Choose **Allow once** each time for these commands.

Whether you approve or reject a request, the model receives the **Note** as a user message. Keep secrets out of it. **Approval explanations** is a separate setting, off by default. It asks the model to explain the action and why it needs approval. Turning it off still allows notes to reach the model.

![An approval card with allow, reject and allow-in-this-session buttons and a note field](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-1.en.webp)

Saving rules requires local bash on macOS or Linux. You cannot save rules for commands with pipes, redirections or expansions. Windows uses standard approval.

## DSH data and workspace protection

Asks for approval when an agent may change `$DSH_HOME/sessions` or `$DSH_HOME/storages` (`~/.dsh` when unset), or move, rename or delete a registered workspace root; approval rules never answer for you. It also asks when a command names a protected folder but its effect cannot be determined. Under Full access and in subagents the action is blocked.

![A command that would delete DSH data is stopped in the conversation, with the reason shown](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-2.en.webp)

This guards against mistakes; **it cannot stop a deliberate bypass**. Abbreviated arguments, escapes, paths built in an interpreter, uncommon tools, external scripts and binaries, commands sent in pieces, existing hard links and background jobs started earlier may be missed. When unpacking archives only the target folder is checked.

## Workspace folders and permissions

**Workspace settings…** in the sidebar workspace menu renames a workspace and adds subfolders and external folders. A subfolder becomes its own workspace whose sessions cannot write the main folder unless set to writable. Under Workspace Write, external folders are writable like the main folder. The filesystem root, your home directory and its parents, and the DSH data directory cannot be added.

Limits: only writing is restricted, not reading. Background jobs started before a folder was made read-only or removed can still write to it until they exit; an existing hard link in a subfolder to a main folder file can be changed from the shell. Settings are in `$DSH_HOME/dsh-workbench/workspace-folders.json`. Programs able to run commands on this computer can call DSH’s local API directly; the plugin’s token does not stop that.

### Changes to your data: changing the main folder

**Scope.** The workspace is pointed at the new folder, or merged into a workspace already there. Sessions, forks, subagent sessions, project memory, workspace trust and folder settings move with it, which rewrites DSH’s session records and workspace registry. No file in either folder is moved or copied, untracked files included.

**Not moved.** Checkpoints and undo records stay with the original folder. MCP project rules, approval rules, published pages, other plugins’ data and sessions in subfolders also stay in place. If the new folder already has project memory, the old project memory stays where it is. Old paths in conversation text are not updated.

**Process.** DSH has to quit. The macOS app is asked to quit (macOS may ask for Automation permission; otherwise press Cmd+Q); elsewhere quit and restart it yourself. A move is blocked while sessions or background jobs run, or with SQLite session storage.

**Undo.** The plugin makes a backup first. Use the prompt after restart or workspace settings to undo the move within 30 days by default (`moveUndoDays`). Records are in `$DSH_HOME/dsh-workbench/workspace-moves/`. If you keep chatting, undo preserves complete entries appended to the log. Rewriting the original log, adding other files to the session folder or creating a conflict in the workspace registry can block undo.

## Workspace trust

Off by default. Works only with a patched dsh-better-sidebar 0.34.0; the patch and instructions are in [docs/workspace-trust.en.md](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/workspace-trust.en.md).

## MCP tool management

Hide MCP servers and tools per project or session and view calls observed since startup. Server configuration is not changed.

## Project memory

The model uses `memory_view` and `memory_write` to read and consolidate verified facts about the current project; Git worktrees of a repository share them. Subagents do not get these tools. Limit 16 KiB by default (`maxBytes`); data is in `$DSH_HOME/dsh-workbench/memory/`.

## Code mode and Full mode

Adds two presets with the current DSH Standard mode tools: Code mode loads less-used tools on demand, Full mode loads every tool definition from the start. Names follow the interface language.

Sessions that used either mode cannot be opened after Guard Desk is uninstalled, until you install it again. If either is your default preset, switch to Standard mode first.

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

**What “Shared MCP not loaded” means**

- The plugin skips the whole file if the path is relative, the file is unreadable, the JSON is invalid, or the version, target, server list, names, transports or disabled flags fail the checks above.
- The same message appears if just one server lacks a startup command or cannot connect. Other servers can still go online and provide tools. Code mode and Full mode remain available.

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
| Undo period for moving a workspace | `moveUndoDays: 30` |
| On-demand tool loading | `presets: ["dsh-workbench-coding"]`, `subagents: true` |
| Approval explanations | Off |
| Workspace trust | Off |

## Network and files

When you open the plugin’s details page, DSH loads the images from `raw.githubusercontent.com`. MCP servers and language servers you configure can access the network. Project memory, approval explanations and the two presets add tools or prompt text for the model. [Approval card notes](#approval-rules) enter the conversation.

Rules, session permissions, memory and settings stay in `$DSH_HOME/dsh-workbench/`. `approval-rules.json` stores approval rules. `approval-session-allows.json` stores session permissions and can include commands in plain text.

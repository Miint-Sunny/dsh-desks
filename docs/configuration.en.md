# Configuration

[中文](configuration.md) · [Back to README](../README.en.md)

Most feature rows need no configuration. This page covers the settings you can change. Row IDs start with `dsh-workbench-` and are the same whether you install the collection or single desks.

Guard Desk (part of the collection) provides two presets, Code mode and Full mode, using the tools from the current DSH App's Standard mode. Code mode loads some tools on demand; Full mode includes all tool definitions from the first request.

## Presets

Configure the Code mode and Full mode row by its row ID in the profile's `cordis.patch.yml`:

```yaml
- id: dsh-workbench-presets
  config:
    locale: en
    configFile: /absolute/path/lsp.json
    mcpConfigFile: /absolute/path/mcp.json
```

`locale` accepts `zh` or `en`. When omitted, it follows the DSH interface language, falling back to the system language when unavailable. Both file paths are optional. Paths must be absolute; `~` and environment variables are not expanded. The plugin only reads these two files and does not change them.

If LSP or MCP fails to load, both base presets remain available. Their descriptions show the loading status.

## LSP

LSP requires `@deepseek-ai/dsh-lsp`, `@deepseek-ai/dsh-lsp-stdio` and `@deepseek-ai/dsh-tool-lsp` at exactly the current App version, plus a language server that you provide. The plugin does not scan your home directory or download servers.

Fully quit DSH, then use the App-bundled `dsh`. Replace `<DSH-version>` with the full App version, including its rc suffix:

```sh
dsh plugin --profile desktop add --save-exact \
  "@deepseek-ai/dsh-lsp@<DSH-version>" \
  "@deepseek-ai/dsh-lsp-stdio@<DSH-version>" \
  "@deepseek-ai/dsh-tool-lsp@<DSH-version>"
```

The JSON file referenced by `configFile` has this format. All three paths must point to files, not directories:

```json
{
  "lsp": {
    "nodePath": "/absolute/path/to/node",
    "serverPath": "/absolute/path/to/typescript-language-server/lib/cli.mjs",
    "typescriptPath": "/absolute/path/to/typescript/lib/tsserver.js"
  }
}
```

You can also put the `lsp` object directly in the preset row configuration. Missing packages, version mismatches or files that cannot load disable LSP while leaving other tools available. After configuration, start DSH and check the preset description and language server status.

## MCP

`mcpConfigFile` points to a UTF-8 JSON file with top-level fields `version: 1`, `target: "dsh-desktop"` and a `servers` array. For example:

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
    }
  ]
}
```

Each entry's `name` must be `@deepseek-ai/dsh-mcp-client`. `serverName` must be unique and contain 1–32 ASCII letters, digits, underscores or hyphens. `transport` accepts `stdio` and `streamable-http`; other fields follow the current App's official MCP client configuration. `disabled` is optional and must be a boolean when present.

For both presets the plugin loads only the enabled servers you list, in order. An invalid file structure, server name or transport prevents the entire file from loading. If one server fails to start, the others can still connect. Both cases show “Shared MCP not loaded” and leave the base presets available. See [shared MCP configuration](guard-desk.en.md#mcp-file) to stop all servers. The file may contain credentials. Keep it out of commits and issue reports.

After DSH starts, the plugin connects to these servers in the background, so the window does not wait for them. While they connect, the preset descriptions show no MCP status. They show “Shared MCP not loaded” as soon as one server fails, or “Shared MCP loaded” once every server has connected.

A message you send while servers are connecting appears in the conversation right away, and the agent starts once every server has connected or failed. The wait ends 15 seconds after connecting began. Servers that connect later become available from the agent's next step. To change the limit, set `mcpWaitMs` in the preset row's `config`, in milliseconds. `0` turns the wait off. **Continue generating** and, in DSH 0.4 and later, **Resume queue** start right away without waiting.

The preset viewer and copied YAML show a summary for enabled and disabled servers. It lists the keys in `env` and `headers`, the number of arguments, and the command filename or the address up to host and port. Servers still start with the full configuration.

## Excluded Agent presets

Open Guard Desk or the collection on the **Plugins** page and select **Configure** on the **Approval rules** row. Approval rules, MCP tool management and Project memory share this list. Changes take effect when you save. The other two features keep using the saved list when Approval rules is off.

Enter one case-sensitive preset ID per line. The default `whale` matches only that ID. The other default, `whale-*`, matches all IDs starting with `whale-`. Enter up to 128 items of up to 128 characters each. Spaces aren’t allowed. Use `*` only after a nonempty prefix. Clear the list and save to remove all shared exclusions.

Until you first save this list, MCP tool management excludes the exact IDs in its `skipPresets` in addition to the defaults. For Project memory, an explicit `skipPresets` replaces the default exact IDs and keeps the `whale-*` prefix. For example, `skipPresets: []` allows memory for `whale` and still excludes `whale-dream`.

After you save, all three features use the new list. MCP tool management and Project memory also exclude the exact IDs you explicitly listed in their respective `skipPresets`. The shared list is stored in `$DSH_HOME/dsh-workbench/guard-presets.json`. Saving it leaves the original row settings intact.

## On-demand tool loading

The on-demand tool loading row in Guard Desk is on by default, with `presets` containing only `dsh-workbench-coding` (Code mode). It does not change Full mode or official presets.

## DSH data and workspace protection

The `dsh-workbench-workspace-guard` row protects `sessions/` and `storages/` under the active data directory. This directory defaults to `~/.dsh` when `DSH_HOME` is unset. Choosing a custom directory leaves the old default unprotected. The plugin also checks attempts to move, rename or delete a registered workspace root.

A main session in Read Only, Workspace Write or Auto review asks for manual approval if an action would change a protected target or a command names a protected folder but its effect is unclear. Approval rules cannot answer this request. Full access and subagents block these actions. Handle files yourself in Finder. To move a workspace, choose “Change folder…” in workspace settings.

The plugin remembers explicit `cd` targets separately for each terminal in each session when checking relative paths. An unclear target clears the previous location. Extraction checks cover the destination folder only. It does not inspect archive contents. Recognized reads and ordinary commands that do not involve protected folders follow the usual permission rules.

### Known limitations

This check helps prevent mistakes. It cannot prevent deliberate bypasses. It may miss abbreviated commands or options, escape sequences, paths assembled in an interpreter and uncommon tools. A failed directory change or input split across calls may leave the terminal in a different directory from the one recorded.

## New session proposals

The `dsh-workbench-session-cards` row accepts an optional `locale` option (`zh` or `en`), following the DSH interface language when omitted.

The row also accepts an optional `autoWakeLimit` positive integer, defaulting to `10`. It limits consecutive automatic parent-session wakeups caused by child-session notices without a new user message. A user message in the parent session resets the count.

Pending new-session cards are kept for 7 days by default. The optional `proposalExpiryDays` setting must be a positive integer. Cards expire after that many days, checked when cards are read or the session is active, with no polling timer.

The `propose_session` tool accepts an optional boolean parameter `ask`:

- If omitted or `false`, the tool shows a regular proposal at the end of the turn or starts a session immediately under the `userQuote` rules. If no model is specified, it prefers the last model used to start a session from a regular proposal. See [New session proposals](session-desk.en.md#new-session-proposals).
- With `true`, the model can supply only `title` and `brief`. It cannot prefill `options` or `userQuote`. It can ask once per turn, subject to the three-card limit and the duplicate-title check. The tool returns immediately using your preference. By default a question card appears at the end of the turn. You can edit **Options** on the card. This type of proposal neither uses nor updates the last model saved for regular proposals.

The model can call `propose_session({ title, withdraw: true })` to withdraw a pending card it proposed in this session, omitting `brief`. Withdrawal is recorded as a `plugin:dsh-workbench/session-card` event. If the card was started, closed, expired or cannot be found, the result explains why and tells the model not to propose the same task again. Pending cards expire after 7 days by default, configurable with `proposalExpiryDays`.

The preference for handling `ask: true` proposals is stored in `$DSH_HOME/dsh-workbench/session-cards-prefs.json`:

```json
{
  "ownSession": "ask"
}
```

Valid values for `ownSession` are `ask` (ask each time, default), `always-new` (always create a new session) and `always-here` (always handle in this session). A missing or invalid file defaults to `ask`. The host reads the file on each `ask: true` call without caching. Under `always-new`, the session starts automatically only when the current session options pass validation and stay within the current workspace and permission; otherwise the tool falls back to a pending question card at the end of the turn. Under `always-here`, the tool returns handle-here directly so the model continues in the same turn.

When you select **New session** or **Always create a new session** on a question card, the settings depend on whether you edited **Options**.

- With no edits, the request omits `options`. The new session inherits the current workspace, agent preset, model, reasoning effort and permissions without creating a worktree. The plugin checks again before sending the brief. If it cannot reuse the settings, the card explains why. Edit the options and try again.
- With edits, the request includes `options`. The plugin validates your choices and applies them, including changes to the workspace, worktree, model and permissions. Invalid options prevent the session from starting.

**Handle in this session** and **Always handle in this session** send a user message to continue in the current session.

An “Always” choice first tries to save the preference. If that fails, your previous preference stays in effect and the plugin still attempts the action. If the action succeeds but the preference was not saved, the response is `{"ok":true,"notSaved":true}`. If the settings cannot be inherited, the response gives the reason, for example `{"ok":false,"error":{"code":"ask-not-inheritable","reason":"workspace"}}`, without `notSaved`, and the card stays available.

If the action succeeds but the session log cannot record it, the action route returns `503 record-pending`. A retry first records the action that already happened. Repeating the same choice returns the original result. Trying the other choice returns `409 card-decided` to avoid sending a second message or starting another session. Until the record is written, the executed action is kept in `$DSH_HOME/dsh-workbench/session-card-receipts/`; it is deleted once the record is written.

The host exposes the authenticated preference route `GET/POST /api/dsh-workbench.session-cards.prefs`:

- `GET`: returns the current preference object `{ "ownSession": "ask" | "always-new" | "always-here" }`.
- `POST`: accepts `{ "ownSession": ... }`, validates it and atomically writes `$DSH_HOME/dsh-workbench/session-cards-prefs.json`, returning `200` `{ "ok": true, "config": { "ownSession": "..." } }`; malformed JSON or invalid values return `400` `{ "ok": false, "message": "..." }`.

## Session titles

Every option of the `dsh-workbench-session-title` row has a default, and none is set explicitly by default. To change one, use Configure on this row in Plugins, or configure it by row ID in the profile `cordis.patch.yml`:

```yaml
- id: dsh-workbench-session-title
  config:
    refreshEveryPrompts: 10
```

| Option | Default | Meaning |
| --- | --- | --- |
| `tailMessages` | 6 | How many recent messages (user and assistant) to sample when the title uses context |
| `refreshEveryPrompts` | 0 | Refresh automatically generated titles at the end of a turn after this many new user text messages. Manually edited titles and subagent sessions are not updated automatically. `0` disables periodic updates. A temporary first title still gets one retry at the end of a turn after a new user message |
| `headMaxChars` | 2000 | Characters kept from the first user message |
| `messageMaxChars` | 1500 | Characters kept from each recent message |
| `maxInputChars` | 8000 | Total characters of conversation in one request; older messages in the middle go first, the first and the latest are always kept |
| `targetWords`, `targetCjkCharacters` | 6, 12 | Title length targets: words for non-CJK languages, characters for CJK languages |
| `maxOutputTokens` | 2048 | Output token limit of the title request, including the model’s reasoning tokens |
| `titleEfforts` | `off`, `none`, `minimal`, `low` | Reasoning effort of the title request when none is explicitly selected for title generation: the first level the model supports in the listed order; in DSH 0.4 an effort explicitly selected for session titles takes priority; otherwise the model default |
| `timeoutMs` | 60000 | Timeout of one title request in milliseconds, at most 600000 |
| `provider`, `model` | Not set | Pins the model of the title request; set both together. When not set, DSH 0.4 and later use the auxiliary model chosen for session titles, and earlier versions follow the model of the session's latest request |

Everything sent to the model is first logged as DSH's `session/title-llm-request` event, with the title provider recorded as `dsh-session-title-headtail`. For moving from the standalone plugin, see the [installation guide](installation.en.md#migrating-from-the-standalone-plugins).

## Model settings

The `dsh-workbench-model-settings` row accepts optional settings for the automatic model capability refresh interval and fetch limits. Configure them via Configure on this row in Plugins, or by row ID in the profile `cordis.patch.yml`.

```yaml
- id: dsh-workbench-model-settings
  config:
    capabilitiesRefreshDays: 7
    capabilitiesTimeoutMs: 20000
    capabilitiesMaxBytes: 16777216
    capabilitiesMinModels: 1
    capabilitiesMaxModelDropPercent: 30
    capabilitiesMaxPriceRatio: 10
    capabilitiesMaxContextRatio: 4
```

| Option | Default | Allowed range | Meaning |
| --- | --- | --- | --- |
| `capabilitiesRefreshDays` | `7` | `0` or a positive integer | Refresh in the background when opening Models or Usage after this many days, with `0` disabling automatic refresh |
| `capabilitiesTimeoutMs` | `20000` | `100`–`300000` (integer) | Timeout per source fetch in milliseconds |
| `capabilitiesMaxBytes` | `16777216` (16 MiB) | `1024`–`67108864` (64 MiB, integer) | Maximum response size per source in bytes |
| `capabilitiesMinModels` | `1` | `1`–`100000` (integer) | Minimum valid models parsed from tracked providers on `models.dev` |
| `capabilitiesMaxModelDropPercent` | `30` | `0`–`100` (number) | Retain the previous source when its count drops by more than this percentage, with `0` applying this rule to any decrease |
| `capabilitiesMaxPriceRatio` | `10` | `1` or greater (number) | Keep the previous price when a model price changes by this ratio or more |
| `capabilitiesMaxContextRatio` | `4` | `1` or greater (number) | Keep the previous context window when it changes by this ratio or more, including endpoint narrowing |

The first four settings require integers. The model count drop percentage and the price and context window ratios accept decimals. Unknown fields and out-of-range values fail validation.

Startup and reads of the capability table make no network requests. `GET /api/dsh-workbench.model-capabilities` merges a valid `live` cache from `$DSH_HOME/dsh-workbench/model-capabilities.json` with the bundled data for each source. Models and prices found only in the cache remain available even if the cache is older. For a matching model from the same source, the cache takes precedence only if its last refresh is newer than the bundled data. If the refresh time is missing, the plugin compares generation dates. A missing or invalid cache leaves only the bundled data.

Opening Models or the Usage home page sends one `POST /api/dsh-workbench.model-capabilities/open`. The host checks the active data date against `capabilitiesRefreshDays` and refreshes in the background when due. Startup and read-only routes read local data. Failed automatic refreshes silently keep the previous data. The last attempt is saved atomically in `model-capabilities-refresh.json` alongside the cache, preserving the 24-hour automatic retry interval across restarts. Concurrent page openings share one fetch. An HTTP 429 response ends the request.

Automatic refresh and Update model capability data share the same implementation and use only `https://models.dev/api.json` and `https://openrouter.ai/api/v1/models`. Requests carry public-data headers, reject redirects and use the time and size limits above. A single-source request or stream/JSON read failure cancels the other in-flight request. The capability table is replaced atomically after both sources pass validation. The manual action calls `POST /api/dsh-workbench.model-capabilities/refresh`. Failures preserve the cache and return an error (504 for timeout, 502 for upstream errors, size limits, malformed JSON, redirects or failed validation, and 500 for internal storage errors). The UI then reads the current table to prepare the change list.

Refreshing updates the capability table. Its date appears beside Update model capability data. If a whole source is retained, the date is accompanied by “The last refresh was incomplete and was not adopted”. The host checks both raw sources separately before merging. A source below 70% of its last adopted model count keeps its previous data. The first live refresh uses bundled data as its baseline. A price change of at least 10 times or a context-window change of at least 4 times keeps the previous value until the next successful refresh reports the same new value. The row settings above configure these thresholds. Models missing from upstream retain their last known data. Once real data replaces a provisional entry, the retained real data continues to apply. Entries checked against official documentation keep their priority.

Suggested capability values and effective model settings are shown separately. Opening or refreshing a page leaves model rows intact. Confirming the ordinary change list updates model capability data. Maximum output tokens are entered manually and preserved through refresh, candidate prefill and capability data updates. Models that are no longer in the built-in catalog are the exception: all of their changes are removed, as described below. On a provider detail page, confirming updates the draft, and Save writes it.

Usage pricing checks `prices` in `usage.json`, then default rules, then vendor prices in the merged capability table. After an upgrade, estimates can still use prices found only in an older cache. The separate `usage-prices.json` stores only the catalog lookup result (including currency and long-context tiers), or an “unpriced” marker, by UTC date and original model ID. User prices and default rules are applied from the current configuration whenever usage is displayed, so changing or removing a rule uses the new configuration. Existing usage with no recorded price is recorded from the active capability table and then stays fixed. Unpriced dates can be filled when a price becomes available, then stay fixed. If the price file is missing or damaged, readable records and the damaged file are preserved. The plugin estimates missing dates at current prices without listing each date on the Usage page. If a write fails, previously saved prices remain in effect and the plugin retries on the next read.

If a refresh fails, the provider page identifies the missing data and keeps your draft. Click **Retry** to refresh in place. API key changes are unavailable while the key status is unknown. If the current model catalog fails to load, the page keeps the last known default and pauses model list saves.

If settings change in another window, click **Reload** to fetch the latest settings. The page replaces your draft only after the refresh succeeds.

Before replacing or clearing an API key, the plugin checks its credential name, which providers share it and whether it has changed. If another window changed the key, the current window keeps the new value and reports the conflict. The host tracks change numbers in memory and starts a new sequence after a restart.

If the list of disabled providers fails to load, Model settings keeps your API key draft. Click **Retry** to check which providers share the key. You can still edit and save the API endpoint separately.

Built-in models save only the IDs and fields the user edited in `modelOverrides`. Saving other settings does not rebuild model overrides. Nonempty fixed `models` and nonempty `modelOverrides` are mutually exclusive. Effective inherited settings are checked before writing. An empty `models: []` follows the catalog. Deleting, reordering or renaming models, or adding outside-catalog models, continues to use a fixed list. Conflicts with inherited overrides show a reason and block saving.

A DSH update can drop models from the built-in catalog. DSH then rejects `modelOverrides` for those models. If a provider mixes API protocols and the route does not set one, DSH also rejects a fixed list that contains them. Providers with a single protocol, or with a protocol set for the route, can keep using models outside the catalog in a fixed list.

- Models with their own changes: saving the provider removes every override for that ID, including the maximum output tokens, and keeps the others. Updating capability data from the Models page only does this for providers that have data to update. For the others, open the provider page and save.
- Models in a fixed list: remove them on the provider page. The list needs at least one usable model.
- Disabled providers: enabling one removes the models DSH rejects and their overrides. If its fixed list has no usable model left, it stays disabled. Delete the provider and add it again.

The removed models are named on the provider page before and after saving, on the Models page before and after updating, and after a provider is enabled. Nothing is removed while the catalog is loading, cannot be loaded or is empty. Enabling a provider removes only the models DSH names when it rejects the write. Overrides from inherited settings are never removed here. Ask the settings owner to remove them.

For providers that follow the built-in catalog, wait for it to load before editing the model list. If it fails to load, click **Retry** to keep your draft and try again. You can still edit a fixed list.

In the model picker, **Add all** and **Remove all** apply to the filtered results. If the change fails, the picker explains why and keeps both the catalog and the models outside it unchanged.

For a fixed list, the provider’s details page counts models that appear in the current built-in catalog but are missing from your list. **Restore built-in catalog** previews the models it will add back (names collapsed by default), the edits it will keep and the order in the built-in catalog.

The plugin tries to move models outside the built-in catalog to separate entries for their protocols. If it cannot move a model or the destination already has the same ID, the preview explains why and blocks confirmation. If a model's protocol cannot be determined, remove the model from the list first, then restore the built-in catalog. Reopen the preview if settings change. Confirming updates the model draft. Click **Save** at the bottom to apply it.

On the DeepSeek API page, **Restore defaults** shows the inherited model list immediately. Further edits start from that list. Saving without further edits removes only the custom model list.

DSH's own Models page cannot display the `modelOverrides` saved by Model settings. To remove local changes to individual models, choose Restore defaults on the provider page and save. For a fixed list, review Restore built-in catalog first. Changes inherited from the base configuration must be handled there.

Usage and the Today sidebar card automatically convert estimates to CNY. Overview requests carry `rmb=1`, and the host computes the RMB statistics (the monitor's estimated cost, per-turn cost, session concentration and the week comparison) with the USD/CNY mid-rate (China Foreign Exchange Trade System data relayed by Frankfurter, fixed endpoint `https://api.frankfurter.dev/v2/providers/cfets/rate/usd/cny`, no API key; redirects rejected, 4 second timeout, 4 KB response limit). A record from today is used as is; otherwise the host fetches once and stores it in `$DSH_HOME/dsh-workbench/usage-rate.json` (written atomically with mode 0600, no local information in it), and the same day does not go out again. When the fetch fails, the most recent stored rate is used, whatever day it is from, and no retry happens for 10 minutes after a failure; amounts fall back to per-currency when no valid record is available. `GET /api/dsh-workbench.usage.rate` can still be read on its own and answers 502 on failure with `error.reason` (`network`, `timeout`, `http`, `disallowed` or `invalid`) and the upstream status in `error.status`. A missing, corrupt or non-USD/CNY cache file counts as absent. Usage shows the rate and its publication date. The record lives in the page's localStorage (`dsh-workbench.usage.rmb`) and is shared by the sidebar card. The `usdCny` field in `usage.json` takes no part in the conversion.

Provider names on the usage page come from the same source as the model settings page (`lib/provider-catalog.js` plus the display name in DSH's provider directory): catalog products show their product name, families split by site or billing plan carry the route label (MiniMax · 国内), custom providers show their own display name, and anything unknown shows the raw Provider ID. Reading the overview asks DSH's LLM service once for the registered and configurable providers (read-only, no network); without that service only names found in the table are shown.

## Usage statistics

Usage overview reads these optional fields from `$DSH_HOME/dsh-workbench/usage.json`. Refresh the page after editing the file. The Context page has separate settings.

| Field | Default | Description |
| --- | --- | --- |
| `baselineDays` | 14 | Number of preceding calendar days to consider. Use a positive integer. Only days with a main model request in the selected scope qualify. The window never extends further back to fill gaps. |
| `baselineMinDays` | 5 | Minimum number of comparable days for token counts, model requests, estimated costs and breakdowns. Use a positive integer no greater than `baselineDays`. If omitted for a window shorter than 5 days, the minimum defaults to the window length. |
| `zThreshold` | 3 | Minimum absolute z-score for an anomaly. Must be positive. A retry today still triggers a warning when there are normally none. |
| `anomalyMinShare` | 0.05 | Minimum share of today's total within a breakdown, from 0 to 1. Set to 0 to disable the share threshold. |

With too few comparable days, the z-score is unavailable. Cost samples include explicit zero prices and exclude unpriced days. When viewing a single currency, only days with a recorded price in that currency count.

## Model switch prompt

The `dsh-workbench-model-switch` row accepts an optional `minReloadTokens` option: the prompt is not shown when the amount of content to re-read after switching models is below this token count. It defaults to 20000 and must be an integer of at least 0. To change it, use Configure on this row in Plugins, or configure it by row ID in the profile `cordis.patch.yml`:

```yaml
- id: dsh-workbench-model-switch
  config:
    minReloadTokens: 50000
```

The amount to re-read comes from DSH's context pressure projection (`projectedTokens` of `contextPressure`): the input tokens of the latest request plus later changes to the session surface; after a compaction the shadowed part is subtracted and the summary size is added. When that number is unavailable (no request with usage yet), the threshold is not compared and the prompt is shown as before. The web client reads the threshold from the host route `GET /api/dsh-workbench.model-switch.config`; when it cannot be read, the prompt is shown as before as well.

Proportional scaling is attempted only when the session event window shows that the latest change to the context was a compaction and no request with usage has followed. The reason is that the shadowed part subtracted from `projectedTokens` comes from DSH's own estimate (`shadowedTokenCount` of `compaction/summary` and `compaction/prune`), so the number is too high when that estimate is too low: the shadowed part is scaled by the ratio of the real input of the last request (`pressureTokens`) to DSH's estimate at that same moment, where the estimate at that moment is the current estimate (the sum of `systemTokens`, `toolsTokens` and `messageTokens` of `contextBreakdown`) minus the change after compaction (`projectedTokens − pressureTokens`). This comes from how DSH meters tokens; the plugin only corrects it in the prompt and does not change DSH itself. When no compaction is recognized (including when the session event window cannot be read), valid `projectedTokens` is used instead. Whenever either path fails to produce a reliable estimate (missing or invalid `projectedTokens`, or missing scaling inputs such as `shadowedTokenCount` or `contextBreakdown` when scaling is needed), the number counts as unavailable: the body uses the sentence without a number, the threshold is not compared, and the prompt is still shown.

When Compact ends with the error indicating the summary is not smaller than the shadowed content (or when session events cannot be read and the pre-compaction reload estimate is below 2000), the prompt switches to showing only the one-line notice ("This compaction did not reduce the context size."), closes after about 4 seconds, and is dismissed for this session and this direction of the model switch in the current window; switching to another pair clears any error or notice from the previous pair.

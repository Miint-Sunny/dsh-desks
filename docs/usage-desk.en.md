# Usage Desk guide

[简体中文](usage-desk.md) · [Plugin page](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-usage-desk/README.en.md) · [Home](../README.en.md)

Each feature of Usage Desk (`dsh-usage-desk`) has its own row on the Plugins page. Turning a row off restores the DSH interface. `$DSH_HOME` is the DSH data directory.

## Model settings

Replaces **Settings → Models**: categories on the left, providers on the right. An added provider opens its details page; one not yet added opens a form. Providers, models, the default model and API keys stay stored in DSH. Turn the row off to get DSH’s page back.

![The Model settings page with provider categories on the left and providers on the right](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-usage-desk/screenshots/usage-2.en.webp)

### Providers and models

- Ready-made cards for Volcengine Ark (Agent Plan, Coding Plan, API); a custom provider with the same address counts as added.
- If a custom route’s credential name already has an API key, Usage Desk keeps your draft and waits for your choice before saving the route. Select **Use the existing API key** to use that key for the new address, or **Use a separate API key** to save a new key under a different credential name.
- A MiniMax M Plan subscription key goes on the China or International line of the MiniMax card. It is not interchangeable with a pay-as-you-go key, and each line takes one of them.
- On a provider’s details page, you can replace or clear keys, edit the model list or disable the provider. Disabling it hides its models and stops balance and quota checks. DSH keeps the API key and settings. **Check connection** sends a short test message to the model and uses tokens.
- **Fetch available models** detects the protocol automatically on custom routes. After certain request errors or an unexpected list format, the plugin tries other protocols. Each attempt sends the configured key. Select a protocol manually to avoid these retries.
- If a custom provider shares a name with a built-in provider, the original routes stay in **Common**. You can open either provider from **All** or search results. You can also right-click a model in the bundled catalog to make it the default.
- When you add a model outside the catalog for a provider such as OpenCode or OpenRouter, it uses the protocol set for the whole route, if any. On mixed routes, each protocol has its own group. You can reorder models within each group. Check the protocol inferred from the model ID and change it if needed.
- You can set reasoning effort for models outside the catalog. The Gemini API supports `minimal`, `low`, `medium`, `high` and `xhigh`.
- In DSH 0.4 and later, **Default auxiliary model** appears below the list. DSH uses it for tasks such as naming sessions and running automatic reviews, and your choice is saved right away. To choose a model for one task, open the settings of its plugin on the Plugins page.

### Updating model capabilities

Capability data comes from `models.dev` and `openrouter.ai`. When you open Model settings or Usage, the plugin refreshes data older than 7 days in the background. You can also refresh it manually. The plugin uses each model’s API address to fill in and check its capabilities. It writes changes to model settings only after you confirm the list and keeps your maximum output token limits. Unusual price or context window changes are applied only after two consistent refreshes. See the [configuration guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/configuration.en.md).

### Limits of Model settings

- **Advanced settings** edits the display name and API protocol (custom providers only), API address and retry policy. Provider ID and credential name are read-only; other fields need the profile’s `cordis.patch.yml`.
- Account-based lines show status only. Only the DeepSeek account has a sign-in entry on the Models page.
- Deleting the provider of the default model does not choose another default.
- When a provider mixes protocols and no protocol is set for the route, models outside the catalog are stored separately by protocol. The plugin identifies these entries by provider ID, protocol and the protocol suffix in the display name. Removing or changing that suffix makes the entry appear as a custom provider.
- DSH’s own Models page does not show built-in model overrides saved here. To remove local changes to individual models, choose Restore defaults on the provider page and save. For a fixed list, review Restore built-in catalog first. Changes inherited from the base configuration must be handled there.
- Volcengine Ark Coding Plan and Agent Plan are, by their terms, for AI coding tools only.

## Model switch prompt

When you switch providers or models mid-session, a prompt above the input offers to compact the context or switch back if the estimated number of tokens to reread reaches the threshold (20,000 by default). Changing reasoning effort alone does not trigger the prompt. If the estimate is unreliable, the prompt omits the count. The plugin reloads the threshold after reconnecting or when plugin settings change.

**Don’t show again** turns off all model switch prompts. If local storage is available, the setting survives a reload. To turn prompts back on, enable **Prompt when switching models** next to the title in **Settings → Models**. This requires **Model settings**.

After you click **Compact** in the prompt and compaction finishes, or when this compaction does not reduce the context size, the prompt is dismissed for this session and this direction of the model switch in the current window. After a reload, it checks again the next time you switch.

## OpenCode session header

For models you add outside the OpenCode or OpenCode Go catalog in **Model settings**, the plugin sends the session ID to the model’s configured API address. If you use a relay, the relay receives the ID. Usage Desk stops adding the header if the DSH provider directory shows that a separate plugin row has taken over the route.

To stop adding the ID, turn off **OpenCode session header** on the Plugins page. Turning off **Model settings** alone leaves the header enabled. Some models require the ID. Check your default model and current sessions and switch models if needed before turning off the header or uninstalling Usage Desk.

## Usage overview

Usage overview shows token counts, request status, cache hits and estimated costs from session logs. You can select a time range, view trends and explore breakdowns. The plugin reads data when you open or refresh the page, without polling. If you switch presets, usage follows the active preset.

![The Usage overview with token usage, estimated cost and a trend chart](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-usage-desk/screenshots/usage-1.en.webp)

The monitor and the Today sidebar card use the same anomaly flags. By default, token counts, model requests and estimated costs need at least 5 comparable days with model requests in the selected scope over the preceding 14 days. Both the daily and 24-hour charts compare totals from midnight through the same hour on those days. With fewer samples, the charts omit the median and percentile band, and the metrics do not count toward the normal total.

Session, model, tool and provider breakdowns use the same dates. A model you did not use on a day you used DSH contributes zero for that day. Usage totals and breakdowns with no z-score do not trigger alerts. A retry today still triggers a warning if there are normally none. See [Usage statistics](configuration.en.md#usage-statistics) for the thresholds.

For each model ID, the plugin checks your configured prices, default rules, saved vendor prices for that day and the current vendor price list, in that order. Vendor unit prices are kept per UTC date in `$DSH_HOME/dsh-workbench/usage-prices.json`, and capability updates do not rewrite them. Unpriced usage is left out of totals. Estimates can differ from subscription or relay billing.

Amounts are converted to CNY, marked “≈” with the rate and its date. When there is no rate for today, `api.frankfurter.dev` is asked once; after a failure the latest rate is used and no retry happens for 10 minutes; with no rate at all, currencies are listed separately.

## Balances and quotas

Usage Desk uses your configured keys to check the DeepSeek balance and OpenCode Go, GLM Coding Plan and MiniMax M Plan quotas. Built-in routes must use the official domain for that site and HTTPS on the default port (443); GLM Coding Plan checks only the China site (open.bigmodel.cn). Changing the API path does not affect checks. If you switch to a relay domain, HTTP or a different port, Usage Desk skips that route and hides cached results. MiniMax checks require a subscription key starting with `sk-cp-`. The plugin uses third-party notes to interpret quotas for text models only.

If the route names a credential, the plugin uses only that credential and skips the check if it’s missing. Otherwise, DeepSeek uses its default key name. Other supported routes use their own API key records. A built-in route falls back to its default key name only if it has no record. The plugin skips sign-in credentials. If the DSH provider directory shows that a separate plugin row has taken over a route, Usage Desk skips quota checks for the original route.

Opening **Usage overview** or expanding the **Today** card in the sidebar loads balances and quotas. If you pin the card open, it can also reload them when you reopen the window or a session ends. Results stay cached for 5 minutes by default. Refresh manually to bypass the cache. When you expand the sidebar again, the card checks for missed usage and changes between peak and off-peak hours. Turning off **Balances and quotas** on the Plugins page stops queries and removes the figures from the open page and card.

## Context breakdown

`/context` opens the context page, which shows what the system prompt, tools, skills, memory and tool results take up, plus recent requests and compaction history. Viewing it does not call the model. After repeated compactions or tool result pruning, the breakdown counts only the content still in context. The page hides the DSH compaction line if automatic compaction is off, the model has its own policy or the threshold is unknown.

Compaction history shows when compaction started. The cost uses the time the summary was generated and any saved price for that day. For scheduled idle compaction, the estimate uses the scheduled time and input length and accounts for cache hits and misses. Estimates leave daily price records unchanged.

![The context breakdown page showing tokens used by the system prompt, tools and messages](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-usage-desk/screenshots/usage-3.en.webp)

## Auto-compact when idle

The idle timer is off by default. When enabled, automatic compaction can run once context usage reaches the threshold and the session has been idle for the selected time. By default, at least 20,000 tokens must be compactable. It applies to Standard, Code and Full modes by default. Existing prompt choices are saved immediately. Enter and save the text when first choosing a custom prompt. For one-time instructions, add them after `/compact`.

The compaction command follows the active session preset. If idle compaction hits a rate limit, it pauses across all sessions, including queued sessions, for 30 minutes by default.

After you switch models, DSH may still use the previous model for manual or mid-turn compaction. If that model fails, the same messages are sent to the current model for one retry. A different provider may receive the messages, and the retry can use extra tokens. Compaction started by the idle timer never retries with another model.

In DSH 0.3, the plugin makes this retry and skips it if the previous model has already returned content. To prevent the retry, turn off the entire **Auto-compact when idle** row on the Plugins page. Turning off the timer alone still allows retries. From DSH 0.4, DSH makes this retry itself, so turning off the row doesn’t prevent it.

## Defaults

| Feature | Default |
| --- | --- |
| Balances and quotas | 300 s cache, 10 s timeout |
| Auto-compact when idle | Timer off by default. Choose 15, 30, 60, 120 or 240 minutes. Requires at least 20,000 tokens to compact |
| Model switch prompt | `minReloadTokens: 20000` |
| Capability data | `capabilitiesRefreshDays: 7` (`0` turns automatic refresh off) |
| Check connection | At most 16 output tokens, 20 s timeout |

## Network and files

The addresses, timing, keys and how to turn each off are in the table on the [plugin page](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-usage-desk/README.en.md). Capability requests carry only public headers and refuse redirects.

Usage Desk reads all session logs the first time it calculates usage. Later refreshes reuse valid summaries and reread only new or changed logs and those that need recalculation. When you delete a session, its recorded usage still counts and the plugin clears its title from the summary. Usage Desk stores statistics, price records, capability data and settings in `$DSH_HOME/dsh-workbench/`. Enabled providers and models use DSH settings. Usage Desk and the collection share a separate file for each profile’s disabled providers in that directory, `disabled-providers/<profile>.json` (mode 0600). Special characters in profile names are URL-encoded. API keys stay in DSH credentials.

See [NOTICE](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-usage-desk/NOTICE) for third-party code and data.

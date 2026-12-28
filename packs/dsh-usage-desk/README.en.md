# Usage Desk (dsh-usage-desk)

[简体中文](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-usage-desk/README.md)

Model settings, token and cost statistics, balances and quotas, and context breakdown for the DSH desktop app.

![The Usage overview with token usage, estimated cost and a trend chart](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-usage-desk/screenshots/usage-1.en.webp)

## Install

In the DSH desktop app, open **Plugins → Add plugin**, enter `dsh-usage-desk`, click **Install**, then **Enable now**. To update, click **Update** on the plugin details page. Enter `dsh-desks` to install all four desks.

## Features

Each feature has its own row on the Plugins page and can be turned on or off separately.

- **Model settings**: replaces Settings → Models; providers and keys stay in DSH.

  ![The Model settings page with provider categories on the left and providers on the right](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-usage-desk/screenshots/usage-2.en.webp)
- **Model switch prompt**: when a mid-session switch means re-reading a lot, offers to compact or switch back.
- **OpenCode session header**: adds the session ID that OpenCode models outside the catalog require.
- **Usage overview**: tokens, request status and estimated cost from session logs.
- **Balances and quotas**: DeepSeek balance; OpenCode Go, GLM Coding Plan and MiniMax M Plan quotas. Only routes with an official API address are queried; GLM Coding Plan is checked on the China site only.
- **Context breakdown**: context composition, recent requests and compaction history.

  ![The context breakdown page showing tokens used by the system prompt, tools and messages](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-usage-desk/screenshots/usage-3.en.webp)
- **Auto-compact when idle**: compacts a session once context usage reaches the threshold and it has been idle for a set time, when the conditions are met; off by default.

## Network and files

| Address | When | Key | How to turn off |
|---|---|---|---|
| `api.deepseek.com`, `opencode.ai`, `open.bigmodel.cn`, `www.minimax.cn`, `www.minimax.io` | When you open or refresh Usage or expand the Today card; a pinned card also reloads when the window reopens or a session ends | The provider’s key | Turn off **Balances and quotas** |
| `api.frankfurter.dev` (USD/CNY rate) | Reading usage when there is no rate for today | None | Turn off **Usage overview** |
| `models.dev`, `openrouter.ai` (model capability data) | Opening Model settings or Usage when data is over 7 days old, or a manual update | None | Set `capabilitiesRefreshDays: 0` to turn off automatic updates; manual updates are sent only when you click |
| Your configured provider | **Check connection** (sends the model a test message) and **Fetch available models** (may retry with another protocol) | That provider’s key | Sent only when clicked |
| `raw.githubusercontent.com` (images on this page) | When you open this page; loaded by DSH | None | Sent only when this page is open |

- Compaction calls your model and uses tokens. After you switch models, if the previous model fails during manual or mid-turn compaction, the same messages are sent to the current model for one retry; compaction started by the idle timer never changes models. In DSH 0.3, turn off the entire **Auto-compact when idle** row on the Plugins page to prevent the retry. From DSH 0.4, DSH makes this retry itself, so turning off the row doesn't prevent it.
- The OpenCode session ID is sent to the address you configured; if that is a relay, the relay receives it.
- Reads all session logs. Statistics and settings are kept in `$DSH_HOME/dsh-workbench/`; providers and models are written to DSH settings, keys to DSH credentials.

## Requirements and limitations

- DSH desktop app `>=0.3.0-rc.1 <0.5.0-0`; verified in isolated test setups on 0.3.0-rc.5 and 0.4.0-rc.1.
- The current version has not been verified on Windows.
- Costs are estimates and can differ from subscription or relay billing.
- DSH’s own Models page does not show the built-in model overrides saved here. To remove local changes to individual models, choose Restore defaults on the provider page and save; for a fixed list, review Restore built-in catalog first; changes inherited from the base configuration must be handled there.
- It cannot be enabled together with the older Workbench plugin (the full package or its smaller packages). Uninstall that on the Plugins page first; see the [installation guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.en.md).

## More information

Defaults, all limitations and how to undo changes are in the [Usage Desk guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/usage-desk.en.md). Report problems in [GitHub Issues](https://github.com/Miint-Sunny/dsh-desks/issues).

## License

MIT, see [LICENSE](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-usage-desk/LICENSE). Third-party code is listed in [NOTICE](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-usage-desk/NOTICE).

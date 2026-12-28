# Network and local data

[简体中文](network.md) · [Back to the home page](../README.en.md)

The plugins collect and report no usage data. These are all the outbound requests involved in using them.

| Address | When | Sends a key | How to turn off |
|---|---|---|---|
| `api.deepseek.com/user/balance`, `opencode.ai/zen/go/v1/usage`, `open.bigmodel.cn/api/monitor/usage/quota/limit`, `www.minimax.cn/v1/token_plan/remains`, `www.minimax.io/v1/token_plan/remains` | When you open Usage, expand the Today card in the sidebar, or click refresh; a pinned card also reloads when the window reopens or a session ends. Results are cached for 5 minutes by default. Only providers with a key and an official API address are queried | Yes, that provider's key | Turn off **Balances and quotas** |
| `api.frankfurter.dev` (USD to CNY rate) | When Usage or the Today card reads data and there is no rate for today | No | Turn off **Usage overview** |
| `models.dev/api.json`, `openrouter.ai/api/v1/models` (model capability data) | In the background when you open Settings → Models or Usage and the data is over 7 days old; when you click Update model capability data | No | Automatic updates: set `capabilitiesRefreshDays` to `0` (see [configuration](configuration.en.md#model-settings)); all: turn off **Model settings** |
| The endpoint of a provider you added | When you click **Check connection** (sends the model a test message) or **Fetch available models** (may retry with another protocol) | Yes, that provider's key | Nothing is sent unless you click |
| The git remote of the current repository | When you push from the Review tab. `pre-push` hooks do not run; use the command line for repositories with Git LFS or pre-push checks | git's own credentials | Nothing is sent unless you click |
| `raw.githubusercontent.com` (images in the description) | When you open a plugin's details page | No | Nothing is sent unless you open the page |
| `cdnjs.cloudflare.com`, `cdn.jsdelivr.net`, `unpkg.com`, `fonts.googleapis.com`, `fonts.gstatic.com` | When you preview a published page that refers to resources there | No | Turn off **Page publishing** |

## What uses tokens

These go through DSH to your model, or are run by the model, and use tokens:

- Regenerating a session title (`/retitle`, the session menu, or at an interval you set; periodic updates are off by default). If a session only got a temporary title, it is retried once.
- Generating a commit message, sending review comments, **Regenerate** and **Edit message**.
- Sessions started from a new session proposal. For a regular proposal with no model given, the last model selected through a regular proposal is used when available; otherwise the current model is used. Question cards default to the current session’s settings. When the session finishes, the start of the reply goes back to the original session, which may continue on its own.
- Compacting context (by hand, or automatically once you turn on idle compaction; off by default). After a model switch, manual or mid-turn compaction may send the same messages to the current model for one retry. Idle compaction never switches models for a retry.
- `/commit`, `/push`, `/pr`, `/fix-ci`: the model runs git or gh commands, with the usual approvals. `/fix-ci` asks it to commit and push the fix.

## Other network use

DeepSeek account sign-in on the Models page uses DSH's own sign-in service. The **OpenCode session header** row adds a session ID for OpenCode models outside the catalog; if you use a relay, the relay receives it too. Scripts in published pages do not run by default; once you run them, a page can navigate to another site and send its content there. MCP servers and language servers that you configure, and your repository's commit hooks and content filters, use the network as they normally do. If you set up the optional [**Workspace trust**](workspace-trust.en.md) row and trust a workspace, scripts in previewed pages can access the network.

## Local data

- The plugins keep their own data in `$DSH_HOME/dsh-workbench/` (`~/.dsh/dsh-workbench/` by default). It stays after uninstalling.
- Usage statistics read all session logs. Model settings writes providers to DSH settings and keys to DSH credentials.
- Restoring a checkpoint rewrites workspace files; staging, rollback and commit in the Review tab change your repository; changing a workspace's main folder rewrites DSH's session records and workspace registry.

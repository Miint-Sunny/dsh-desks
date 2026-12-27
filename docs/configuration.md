# 配置说明

[English](configuration.en.md) · [返回 README](../README.md)

多数功能行不需要配置。本页说明可以调整的项目。行 ID 以 `dsh-workbench-` 开头，装合集和装单个台时相同。

权限台（合集包含权限台）提供代码模式和全开模式两个预设，工具从当前 DSH App 的标准模式读取。代码模式按需加载部分工具，全开模式从首个请求起加载全部工具定义。

## 预设

在 profile 的 `cordis.patch.yml` 中按行 ID 配置「代码模式和全开模式」行：

```yaml
- id: dsh-workbench-presets
  config:
    locale: zh
    configFile: /absolute/path/lsp.json
    mcpConfigFile: /absolute/path/mcp.json
```

`locale` 可为 `zh` 或 `en`；省略时跟随 DSH 界面语言，读取不到时跟随系统语言。两个文件路径均可省略。路径必须是绝对路径，`~` 和环境变量不会自动展开。插件只读取这两个配置文件，不修改。

LSP 或 MCP 加载失败时，两个基础预设仍可使用。预设说明会显示加载状态。

## LSP

LSP 需要与当前 App 版本完全一致的 `@deepseek-ai/dsh-lsp`、`@deepseek-ai/dsh-lsp-stdio`、`@deepseek-ai/dsh-tool-lsp`，以及自己准备的语言服务器。插件不会扫描主目录或下载服务器。

完全退出 DSH 后，使用 App 自带的 `dsh`。把 `<DSH版本>` 替换为 App 的完整版本号，包括 rc 后缀：

```sh
dsh plugin --profile desktop add --save-exact \
  "@deepseek-ai/dsh-lsp@<DSH版本>" \
  "@deepseek-ai/dsh-lsp-stdio@<DSH版本>" \
  "@deepseek-ai/dsh-tool-lsp@<DSH版本>"
```

`configFile` 指定的 JSON 格式如下。三个路径必须指向实际文件，不能填写目录：

```json
{
  "lsp": {
    "nodePath": "/absolute/path/to/node",
    "serverPath": "/absolute/path/to/typescript-language-server/lib/cli.mjs",
    "typescriptPath": "/absolute/path/to/typescript/lib/tsserver.js"
  }
}
```

也可以直接在预设行配置中填写 `lsp` 对象。缺包、版本不符或文件无法加载时不启用 LSP，其他工具仍然可用。配置完成后启动 DSH，检查预设说明及语言服务器状态。

## MCP

`mcpConfigFile` 指定一个 UTF-8 JSON 文件，顶层字段为 `version: 1`、`target: "dsh-desktop"` 和 `servers` 数组。例如：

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

每个条目的 `name` 必须为 `@deepseek-ai/dsh-mcp-client`。`serverName` 必须唯一，由 1–32 个英文字母、数字、下划线或连字符组成。`transport` 支持 `stdio` 和 `streamable-http`；其余字段遵循当前 App 的官方 MCP 客户端配置。`disabled` 可省略，填写时必须为布尔值。

插件按原顺序加载这两个预设中明确配置且已启用的服务器。文件格式、服务器名称或传输类型不合规时，整份配置都不会加载。单个服务器启动失败时，其他服务器仍可联网。两种情况都显示「共享 MCP 未加载」，基础预设仍可用。停用方法见[共享 MCP 配置](guard-desk.md#mcp-文件)。配置可能包含凭据，请勿提交或附在问题报告中。

DSH 启动后，插件在后台连接这些服务器，窗口不等待连接完成。连接期间，预设说明不显示 MCP 的加载状态。有服务器连接失败时显示「共享 MCP 未加载」，全部连接后显示「已加载共享 MCP」。

连接期间发送的消息立即显示在对话中，所有服务器连接成功或失败后，智能体再开始处理。从开始连接算起，最多等待 15 秒。超过后直接开始，之后连接成功的服务器从智能体的下一步起可用。要修改等待时间，请在预设行的 `config` 中填写 `mcpWaitMs`，单位为毫秒，`0` 表示不等待。点击「继续生成」，或在 DSH 0.4 及以上点击「继续发送队列」时，不等待连接。

查看或复制预设定义时，启用和停用的服务器都只显示摘要。`env` 和 `headers` 只列键名，启动参数只列个数。命令只显示文件名，地址只显示到主机和端口。加载服务器仍使用完整配置。

## 排除的 Agent 预设

在「插件」页打开权限台或合集，点击「审批规则」一行的「配置」。审批规则、MCP 工具管理和项目记忆共用这份名单，保存后立即生效。停用「审批规则」后，另外两项仍读取已保存的名单。

每行填写一个预设 ID，区分大小写。默认的 `whale` 只匹配该 ID，`whale-*` 匹配所有以 `whale-` 开头的 ID。最多 128 项，每项最多 128 个字符。不能含空格，`*` 只能写在非空前缀后。清空并保存后，共用名单不再排除任何预设。

首次保存前，MCP 工具管理的 `skipPresets` 在默认名单之外按完整 ID 排除。项目记忆如果配置过 `skipPresets`，仍以该列表替换默认的精确名称，并保留 `whale-*`。例如，`skipPresets: []` 允许 `whale` 使用记忆，但仍排除 `whale-dream`。

保存后，三项功能使用新名单。MCP 工具管理和项目记忆还会分别排除各自 `skipPresets` 中明确填写的 ID。共用名单保存在 `$DSH_HOME/dsh-workbench/guard-presets.json`，不改动原有行配置。

## 按需加载工具

权限台中的「按需加载工具」行默认启用，`presets` 仅包含 `dsh-workbench-coding`（代码模式）。它不改变全开模式或官方预设。

## DSH 数据和工作区保护

`dsh-workbench-workspace-guard` 保护实际数据目录下的 `sessions/` 和 `storages/`。未设置 `DSH_HOME` 时，数据目录默认为 `~/.dsh`。设置了其他目录后，原来的默认目录不会额外受保护。插件还会检查移动、改名或删除已登记工作区根文件夹的操作。

改动受保护的目标，或命令提到该文件夹却无法确认操作时，“仅可查看”“工作区内修改”和“自动审查”下的主会话会请求人工审批。审批规则不会代答。完全权限下和子智能体中直接拒绝。请在访达中自行处理文件。要移动工作区，请在工作区设置中选择“更换文件夹…”。

插件按会话和终端分别记住明确的 `cd` 目标，用于检查后续相对路径。切换目标不明确时，不再沿用之前的目录。解压只检查目标文件夹，不读取压缩包内容。只读命令和未涉及受保护文件夹的普通命令仍按原有权限处理。

### 已知限制

这项检查用于防止误操作，无法防止有意绕过。命令或参数缩写、转义、解释器中拼接的路径和少见工具可能无法识别。持久终端的实际目录可能因切换失败或分次输入而与记录不同。

## 新会话提议

`dsh-workbench-session-cards` 行支持可选的 `locale` 配置项（`zh` 或 `en`），省略时跟随 DSH 界面语言。

这行还支持可选的 `autoWakeLimit` 配置项，必须是正整数，默认 `10`。它限制没有用户新消息时，子会话通知连续自动唤醒父会话的次数；用户在父会话里发消息后计数清零。

待处理新会话卡片默认保留 `7` 天。可选配置 `proposalExpiryDays` 必须是正整数，超过该天数后卡片自动过期。系统在读取卡片或会话活动时检查过期状态，不运行定时轮询。

`propose_session` 工具接受可选布尔参数 `ask`：

- 省略或填 `false` 时，在当前轮次末尾显示普通提议卡，或按 `userQuote` 规则直接新建会话。未指定模型时，插件会优先沿用上次通过普通提议选择的可用模型。详见[新会话提议](session-desk.md#新会话提议)。
- 填 `true` 时，模型只能提供 `title` 和 `brief`，不能预填 `options` 或 `userQuote`。每轮最多询问一次，计入每轮三张卡片的限额，同名任务不会重复提议。工具按当前偏好立即返回，不等待回答。默认在轮末显示询问卡，你可以在「选项」中修改设置。询问卡不会沿用或更改普通提议记录的模型。

模型可以调用 `propose_session({ title, withdraw: true })` 撤回本会话提出且仍待决定的卡片，此时省略 `brief`。撤回会写入 `plugin:dsh-workbench/session-card` 事件；已开始、已关闭、已过期或找不到的卡片会返回原因，并提醒模型不要重提同一件事。待处理卡片默认保留 7 天，`proposalExpiryDays` 可调整该期限。

「模型提议另开会话时」的偏好保存在 `$DSH_HOME/dsh-workbench/session-cards-prefs.json`：

```json
{
  "ownSession": "ask"
}
```

`ownSession` 可选值为 `ask`（每次询问，默认）、`always-new`（总是新建会话）和 `always-here`（总是在当前会话处理）。文件缺失或校验失败时按 `ask` 处理。宿主每次执行 `ask: true` 都直接读取磁盘文件，不缓存。处于 `always-new` 时，只有当前会话选项通过校验且不越过当前会话的工作区和权限时才直接新建，否则改为在轮末出待处理卡片；处于 `always-here` 时按在当前会话处理直接返回，让模型在同一轮接着做。

在询问卡上选择「新建会话」或「总是新建会话」时，插件按以下方式确定新会话的设置。

- 未修改「选项」时，请求不带 `options`。新会话沿用当前会话的工作区、Agent 预设、模型、推理等级和权限，不新建工作树。发送任务说明前还会核对一次。无法沿用时，卡片会说明原因，修改选项后可重试。
- 修改过「选项」时，请求带上 `options`。插件校验后按你的选择新建会话，工作区、工作树、模型和权限都可以改变。选项无效时不会新建。

选择「在当前会话处理」或「总是在当前会话处理」时，插件以你的名义在当前会话发送一条消息。

选择「总是……」时先尝试保存偏好。保存失败时，原有偏好继续生效，插件仍会尝试本次操作。操作成功但偏好未保存时，返回 `{"ok":true,"notSaved":true}`。无法沿用当前设置时，返回 `{"ok":false,"error":{"code":"ask-not-inheritable","reason":"workspace"}}` 这样的原因，不含 `notSaved`，卡片保留供再次选择。

如果动作已经执行，但会话日志暂时写不进去，动作路由返回 `503 record-pending`。再次选择会先补记已执行的动作。重试相同选择会返回原结果；选择另一个动作会返回 `409 card-decided`，避免重复发消息或创建会话。补记之前，已执行的动作暂存在 `$DSH_HOME/dsh-workbench/session-card-receipts/`，补记成功后删除。

宿主提供受官方会话鉴权保护的配置路由 `GET/POST /api/dsh-workbench.session-cards.prefs`：

- `GET`：返回当前偏好对象 `{ "ownSession": "ask" | "always-new" | "always-here" }`。
- `POST`：接收 `{ "ownSession": ... }`，校验通过后原子写入 `$DSH_HOME/dsh-workbench/session-cards-prefs.json`，返回 `200` `{ "ok": true, "config": { "ownSession": "..." } }`；请求体不是合法 JSON 或字段校验失败时返回 `400` `{ "ok": false, "message": "..." }`。

## 会话标题

`dsh-workbench-session-title` 行的配置项都有默认值，默认不写显式配置。要改时在「插件」页这一行的「配置」中设置，或在 profile 的 `cordis.patch.yml` 中按行 ID 配置：

```yaml
- id: dsh-workbench-session-title
  config:
    refreshEveryPrompts: 10
```

| 配置项 | 默认 | 含义 |
| --- | --- | --- |
| `tailMessages` | 6 | 参考上下文时取最近多少条对话（用户和助手都算） |
| `refreshEveryPrompts` | 0 | 设置更新标题的间隔，按新增的用户消息数计算。达到间隔后在轮末更新。`0` 关闭定期更新。首次只有临时标题时，有新用户消息后仍会在轮末重试一次 |
| `headMaxChars` | 2000 | 首条用户消息最多保留的字符数 |
| `messageMaxChars` | 1500 | 最近对话里每条消息最多保留的字符数 |
| `maxInputChars` | 8000 | 一次请求里对话内容的总字符上限；超出时先丢中间较早的消息，首条和最新一条始终保留 |
| `targetWords`、`targetCjkCharacters` | 6、12 | 标题长度目标：非中日韩语言的词数，中日韩语言的字数 |
| `maxOutputTokens` | 2048 | 标题请求的输出 token 上限；关不掉思考的模型要靠它给思考留出空间，能关思考时模型写完标题就停 |
| `titleEfforts` | `off`、`none`、`minimal`、`low` | 标题请求的思考档位：取模型声明的第一个；都没有就用模型默认档位 |
| `timeoutMs` | 60000 | 单次标题请求的超时，毫秒，最大 600000 |
| `provider`、`model` | 不设 | 固定标题请求用的模型，两项必须同时设置。不设时，DSH 0.4 及以上使用为会话标题选择的辅助模型，较早的版本跟随会话最近一次请求用的模型 |

每次发给模型的内容先以 DSH 的 `session/title-llm-request` 事件记进会话日志，标题提供方记为 `dsh-session-title-headtail`。从独立插件迁移见[安装和升级说明](installation.md#从独立插件迁移)。

## 模型设置

`dsh-workbench-model-settings` 行支持以下可选配置项，控制模型能力数据的自动刷新周期、请求与校验上限。在「插件」页这一行的「配置」中设置，或在 profile 的 `cordis.patch.yml` 中按行 ID 配置。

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

| 配置项 | 默认 | 允许范围 | 含义 |
| --- | --- | --- | --- |
| `capabilitiesRefreshDays` | `7` | `0` 或正整数 | 打开模型设置或用量主页时，能力数据过期多少天后在后台刷新；`0` 关闭自动刷新 |
| `capabilitiesTimeoutMs` | `20000` | `100`–`300000`（整数） | 单个来源抓取的超时时间（毫秒） |
| `capabilitiesMaxBytes` | `16777216`（16 MiB） | `1024`–`67108864`（64 MiB，整数） | 单个来源响应体的字节上限 |
| `capabilitiesMinModels` | `1` | `1`–`100000`（整数） | `models.dev` 追踪提供商中至少需要解析出的有效模型数 |
| `capabilitiesMaxModelDropPercent` | `30` | `0`–`100`（数字） | 单个来源模型数下降超过此比例时沿用该来源上次数据，`0` 对任何下降执行此规则 |
| `capabilitiesMaxPriceRatio` | `10` | `1` 或更大（数字） | 单个模型价格倍率达到此值时，暂时保留旧价格 |
| `capabilitiesMaxContextRatio` | `4` | `1` 或更大（数字） | 上下文窗口倍率达到此值时，暂时保留旧值，包括提供商地址的收窄值 |

前四项只接受整数，模型数下降比例、价格倍率和上下文窗口倍率可以填小数。未知字段或超出范围的值无法通过校验。

插件启动和读取能力表时都不联网。`GET /api/dsh-workbench.model-capabilities` 会把 `$DSH_HOME/dsh-workbench/model-capabilities.json` 中通过校验、来源为 `live` 的缓存与随包数据按来源合并。仅在缓存中的模型和价格即使较旧也会保留。同一来源有同名模型时，缓存的刷新时间晚于随包数据的生成时间才优先用缓存。缓存没有刷新时间时，改用生成时间比较。缓存缺失或无效时只用随包数据。

打开模型设置或用量主页时，页面发送一次 `POST /api/dsh-workbench.model-capabilities/open`。宿主按当前数据日期和 `capabilitiesRefreshDays` 判断是否需要后台刷新。启动和只读接口只读取本地数据。自动刷新失败沿用旧数据并静默结束，上次尝试时间原子保存在同目录的 `model-capabilities-refresh.json` 中，重启后仍遵守 24 小时的自动重试间隔。多个页面同时打开会共用一次抓取，HTTP 429 响应结束本次请求。

自动刷新和手动「更新模型能力参数」共用同一实现，只访问固定地址 `https://models.dev/api.json` 与 `https://openrouter.ai/api/v1/models`。请求只带公开数据请求头，拒绝 HTTP 重定向，沿用上表的时间与大小限制。单路请求或响应读取失败会取消仍在进行中的另一路，数据集校验在两路均返回后运行。校验通过后才原子替换能力表。手动入口调用 `POST /api/dsh-workbench.model-capabilities/refresh`，失败时返回错误并保留旧缓存（超时为 504，上游错误、大小超限、非法 JSON、重定向或校验失败为 502，写盘等内部错误为 500），界面读取当前能力表继续列出改动清单。

刷新只更新能力表，数据日期显示在“更新模型能力参数”入口旁。整份来源没有采用时，日期旁显示“上次刷新的数据不完整，未采用”。来源与字段的合理性判断由宿主完成。先分别比较两个原始来源，模型数不到上次采用数量的七成时，该来源沿用上次数据；首次实时刷新使用随包数据作基线。单个模型的价格变化达到 10 倍或上下文窗口变化达到 4 倍，先保留旧值，下一次成功刷新仍报告同一新值时才采用。阈值使用上表的行配置。上游不再列出的模型保留最后一次已知数据，暂定条目一旦获得真实数据便继续使用保留的数据。已核对官方文档的条目继续优先。

能力表中的建议值和当前生效的模型设置分别展示。打开或刷新页面不会写入用户模型行，确认普通改动清单后才更新模型参数。最大输出 token 数由用户手动填写，刷新、候选预填和能力参数更新都保留用户值。App 目录中已没有的型号除外，它们的修改会整项移除，见下文。提供商详情页确认参数更新只修改草稿，点击底栏“保存”后写入。

用量计价依次采用 `usage.json` 中的 `prices`、默认规则和合并后能力表中的原厂价格。升级后，旧缓存里独有的价格仍可用于估算。`usage-prices.json` 按 UTC 日期和原始模型 ID 记录原厂价格（含币种和长上下文档位）或“未计价”标记。用户价格和默认规则不会写入这个文件，每次显示都按当前设置重新计算。首次查到单价后，该日单价固定。未计价的日期可在查到价格后补记。文件缺失或损坏时保留可读记录及原损坏文件，缺少的日期按当前价格估算。页面不逐日列出估算日期。补写失败时，已保存的单价仍然有效，下次读取时重试。

详情页重新读取数据失败时，会说明哪些数据无法读取，并保留草稿。点击「重试」可在原页继续。API 密钥状态未知时，不能修改密钥。当前模型目录读取失败时，页面保留上次的默认模型标记，暂时不能保存模型列表。

如果其他窗口已修改设置，点击「重新加载」会重新读取最新设置。读取成功后，当前草稿才会被替换。

修改或清除密钥前，插件会核对凭据名、共用线路和密钥版本。其他窗口已修改同名密钥时，当前窗口会保留新值并提示冲突。宿主只在内存中记录密钥变更序号，重启后需重新核对。

如果无法读取已停用的提供商，插件会保留密钥草稿。点「重试」后，插件会重新核对哪些线路共用密钥。在此之前，仍可单独修改和保存 API 地址等设置。

内置模型只保存用户实际编辑的 ID 和字段，使用 `modelOverrides`。没有编辑模型时，保存其他设置不会重建模型覆盖。非空固定 `models` 列表与非空 `modelOverrides` 互斥，写入前合并上级配置检查。`models: []` 按没有固定列表处理。删除、重排、修改模型 ID 或添加目录外模型后继续使用固定列表；遇到上级覆盖冲突时显示原因并阻止保存。

DSH 更新后，App 目录可能去掉一些型号。DSH 不接受含有这些型号的 `modelOverrides`。提供商混用多种协议、又没有为整条线路指定协议时，也不接受含有这些型号的固定列表。协议统一或已经指定协议的提供商，固定列表中的目录外型号可以继续使用。

- 单独修改过的型号：保存该提供商时，移除这个 ID 的全部覆盖，包括最大输出 token 数，其他覆盖不变。在「模型」列表页更新能力参数时，只处理这次有参数要更新的提供商，其余的请打开详情页保存。
- 固定列表中的型号：由用户在详情页删除，列表中至少保留一个可用的型号。
- 已停用的提供商：重新启用时，移除 DSH 拒绝的型号和它们的覆盖。固定列表中没有可用的型号时不启用，需要删除该提供商后重新添加。

移除了哪些型号，会写在详情页（保存前后）、列表页（更新前后）和重新启用后的提示中。目录读取失败、为空或正在读取时，不移除任何内容；重新启用时，只移除 DSH 拒绝写入时指出的型号。上级配置中的覆盖不移除，需要由该配置的维护者处理。

跟随 App 目录的线路需要先读到目录，才能编辑模型列表。读取失败时，点「重试」即可重新读取，不会丢失已填写的设置。已有的固定列表仍可编辑。

「获取可用模型」中的「添加全部」和「删除全部」按当前筛选结果操作。如果无法完成，选择器会说明原因，模型目录和「目录外的模型」都保持原样。

使用固定列表时，提供商详情页会显示 App 目录中已有、固定列表里缺少的模型数量。点「恢复跟随 App」可预览将补回的模型、要保留的修改和 App 目录中的排列顺序。模型名默认收起，展开即可查看。

固定列表中有 App 目录外的模型时，插件会尝试将它们移到对应协议的附属条目中。无法迁移或附属条目中已有相同 ID 时，预览会列出原因，不能确认。无法确定协议的型号，先从模型列表中删除，再恢复跟随 App。预览期间设置有变动，请重新打开预览。确认只更新模型草稿，点底栏「保存」后才会生效。

在 DeepSeek API 详情页点「恢复默认」后，页面立即显示上级设置中的模型。继续添加或编辑模型时，以这份列表为准。直接保存则只撤销自定义模型列表。

DSH 自带的模型页看不到「模型设置」保存的 `modelOverrides`。停用「模型设置」、改在自带页面编辑同一提供商之前，先在该提供商的模型列表中点“恢复默认”，保存后再切换。

用量页和侧边栏「今日用量」自动换算人民币。读取概览时带 `rmb=1`，宿主用美元兑人民币的中间价（Frankfurter 转发的中国外汇交易中心数据，固定地址 `https://api.frankfurter.dev/v2/providers/cfets/rate/usd/cny`，不用密钥；拒绝重定向，超时 4 秒，响应体上限 4 KB）另算按人民币的统计（监控的估算费用、每轮费用、会话集中度、本周对比）。本机当天已有记录就直接用；没有就取一次并写进 `$DSH_HOME/dsh-workbench/usage-rate.json`（原子写、权限 0600，不含任何本机信息），同一天不再出网；取不到时用最近一次记下的汇率（不管是哪一天），取失败后 10 分钟内不再重试；没有有效记录时按币种分列。`GET /api/dsh-workbench.usage.rate` 仍可单独读当天汇率，取不到时答 502，`error.reason` 是原因代码（`network`、`timeout`、`http`、`disallowed`、`invalid`），`error.status` 是上游的 HTTP 状态码。缓存文件缺失、损坏或不是美元兑人民币时当没有。用量页注明汇率和中间价的发布日期。这条记录记在页面的 localStorage（`dsh-workbench.usage.rmb`），侧边栏卡片使用同一条。`usage.json` 中的 `usdCny` 字段不参与换算。

用量页上提供方的名字和模型设置页是同一个来源（`lib/provider-catalog.js` 的产品名表，加上 DSH 提供商目录里这一行的显示名称）：表里的写产品名，按站点或计费方式分几条线路的那几家带上线路标签（MiniMax · 国内），自定义的写自己的显示名称，都查不到的原样写 Provider ID。读概览时宿主向 DSH 的提供商服务要一次已注册的提供商和可配置的目录（只读，不联网）；没有这个服务或读不到时，只有表里查得到的名字。

## 用量统计

用量主页从 `$DSH_HOME/dsh-workbench/usage.json` 读取以下可选字段。修改后刷新用量主页即可。上下文页的同名配置独立生效。

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `baselineDays` | 14 | 回溯的日历天数，正整数，不含当天。只选当前统计范围内有模型主请求的日期，不向窗口外补足天数。 |
| `baselineMinDays` | 5 | 计算 Token、模型请求、估算费用和明细偏离值所需的最少可比天数。必须是正整数，不能超过 `baselineDays`。只配置了不足 5 天的窗口时，默认采用窗口天数。 |
| `zThreshold` | 3 | z 值的绝对值达到此值才标异常，必须大于 0。平时没有重试而当天有重试时仍标异常。 |
| `anomalyMinShare` | 0.05 | 明细项占同一维度当日总量的最小比例，取值为 0 到 1。设为 0 可取消占比限制。 |

可比天数不足时不计算 z 值。未计价的日期不计入费用样本，已计价且费用为 0 的日期计入。只看单个币种时，按该币种的计价记录计算天数。

## 切换模型提示

`dsh-workbench-model-switch` 行支持可选的 `minReloadTokens` 配置项：换模型后要重新读入的量小于它就不显示抽屉。默认 20000，必须是不小于 0 的整数。要改时在「插件」页这一行的「配置」中设置，或在 profile 的 `cordis.patch.yml` 中按行 ID 配置：

```yaml
- id: dsh-workbench-model-switch
  config:
    minReloadTokens: 50000
```

要重新读入的量取自 DSH 的上下文占用投影（`contextPressure` 的 `projectedTokens`）：最近一次请求的输入 token，加上之后会话表面的增减；会话压缩过就减去被压掉的部分、加上总结的大小。拿不到这个数字时（还没有带用量的请求）不比较门槛，照旧显示抽屉。网页端从宿主路由 `GET /api/dsh-workbench.model-switch.config` 读门槛，读不到时同样照旧显示。

在会话事件窗口中识别到最近一次影响上下文的是压缩且之后还没有带用量的请求时，才尝试对 `projectedTokens` 做比例校正（因里面减掉的被压部分用的是 DSH 自己的估算 `compaction/summary` / `compaction/prune` 的 `shadowedTokenCount`，估算比实际少算时数字会虚高）：按「上次请求的实际输入（`pressureTokens`）÷ 同一时刻 DSH 的估算」的比例校正被压掉的部分，同一时刻的估算 = 现在的估算（`contextBreakdown` 的 `systemTokens`、`toolsTokens`、`messageTokens` 之和）减去压完之后的增减（`projectedTokens − pressureTokens`）。这是 DSH 的 token 计量方式造成的，插件只在抽屉里绕开，不改 DSH 本身。没有识别到这次压缩（包括读不到会话事件窗口）时，使用有效的 `projectedTokens`。无论哪条路径得不到可靠估算（缺少或无效的 `projectedTokens`，或需要校正时缺少 `shadowedTokenCount`、`contextBreakdown` 等校正数据），都当作拿不到可靠数字：正文改用不带数字的那句，门槛不比较，照旧显示。

点击「压缩」后，若这次 `compaction/end` 带回总结不比原文短的错误（客户端读不到会话事件时，若压缩前估算的要重新读入的量小于 2000 也按此处理），抽屉改为只显示「前面可压缩的内容短于压缩所需长度，无需压缩。」，约 4 秒后收起，并在当前窗口内不再为这一对模型显示；换到另一对模型时清除上一对的报错与该说明。

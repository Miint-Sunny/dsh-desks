# 权限台详细说明

[English](guard-desk.en.md) · [插件说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-guard-desk/README.md) · [返回首页](../README.md)

权限台（`dsh-guard-desk`）的每项功能在「插件」页单独一行，停用后恢复 DSH 原有界面。`$DSH_HOME` 表示 DSH 数据目录。

## 审批规则

在「设置 → 审批规则」中可以管理简单 bash 命令的规则。项目、目录、可执行文件和参数都符合已确认的规则时，插件自动允许该命令。DSH 的自动审查和沙箱设置保持不变。

![审批规则页，列出已保存的规则](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-3.zh.webp)

**命令含密码、令牌等敏感信息时，请每次选择「允许一次」。** 选择「当前会话内允许」会在本机明文保存整条命令，同一会话再次执行相同命令时可直接获准。

保存审批规则时，插件会拒绝以 `Authorization:` 开头的参数，以及以 `-` 或 `--` 开头且包含 `password`、`secret`、`token` 或 `credential` 的参数，匹配时不区分大小写。其他写法中的敏感信息可能随参数一起保存到规则中。

审批卡会显示待审批的命令或文件。使用 DSH 的 `run_code` 时，审批整个程序会显示代码，审批内部工具调用时只显示该次操作。命令未完全显示时，可在卡片内滚动查看。卡片正文获得焦点时，按 Enter 允许一次，按 Esc 拒绝。选择「当前会话内允许」请使用对应按钮。

拒绝请求或批准的工具成功执行后，「补充说明」会作为用户消息交给模型，请勿填写机密。工具执行出错或请求被取消时，补充说明可能不会送达。

「审批说明」默认关闭，开启后会要求模型解释操作和原因。自动审查拒绝操作并转交人工审批时，卡片会保留审查方的拒绝理由，另列模型的说明。关闭此设置不影响补充说明的发送。

在「审批规则」页可核对会话许可的工作目录、沙箱模式和文件操作。选择「存为审批规则」后，先核对确认框中的工作目录、沙箱模式和参数，再保存。

![审批卡，含允许、拒绝、当前会话内允许按钮和补充说明输入框](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-1.zh.webp)

保存规则需要在 macOS 或 Linux 上使用本机 bash。包含管道、重定向或展开的命令不能存成规则。Windows 使用普通审批。

## DSH 数据和工作区保护

智能体要改动 `$DSH_HOME/sessions` 或 `$DSH_HOME/storages`（未设置时为 `~/.dsh`），或移动、改名、删除已登记的工作区根文件夹时，请求人工审批，审批规则不会代答。无法确认操作但命令提到受保护文件夹时也会询问。完全权限下和子智能体中直接阻止。

保护检查和审批卡按同一份补丁清单识别文件和移动目标。持久终端按打开时的目录和后续已确认的目录变化检查相对路径。循环中的写重定向会逐个检查已知目标。用 `find … -type f … -exec` 删除筛选出的普通文件，或用 `git restore --staged`、`git checkout --` 恢复指定文件时，不会因为项目中另有无关的子工作区而触发根目录保护。

![对话中一条删除 DSH 数据的命令被拦下，显示原因](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-guard-desk/screenshots/guard-2.zh.webp)

这项检查用于防止误操作，**无法防止有意绕过**。命令或参数缩写、转义、解释器中拼接的路径、少见工具、外部脚本和二进制程序、拆开发送的命令、已有硬链接和启用前启动的后台任务可能漏检。解压时只检查目标文件夹。

## 工作区文件夹和权限

侧边栏工作区右键菜单的「工作区设置…」可以改名、添加子文件夹和外部文件夹。子文件夹单独成为工作区，其会话默认不能写主文件夹，可设为可写。外部文件夹在「工作区内修改」权限下与主文件夹一样可写。根目录、主目录及其上级和 DSH 数据目录不能添加为外部文件夹。

移除子工作区后，插件会立即收回授予该工作区会话的额外写权限。只限制写入，读取不受限制。设为只读或移除之前已启动的后台作业，退出前仍能写入原文件夹。子文件夹中指向主文件夹文件的既有硬链接可用命令行改写。设置保存在 `$DSH_HOME/dsh-workbench/workspace-folders.json`。本机能执行命令的程序可以直接调用 DSH 本机接口，插件的令牌无法阻止。

### 会动用户文件的操作：更换主文件夹

**范围。** 工作区改指向新文件夹，或并入那里已有的工作区。会话、分叉会话、子智能体会话、项目记忆、工作区信任和文件夹设置一起迁移，需改写 DSH 的会话记录和工作区登记。不移动、不复制文件夹中的任何文件，也不涉及未跟踪文件。

**不迁移。** 检查点和撤销记录仍指向原文件夹。预览会列出留在原位置的检查点数量。MCP 项目规则、审批规则、发布的页面、其他插件数据和子文件夹中的会话也不迁移。新位置已有项目记忆时，原记忆保留在原位置。对话正文中的旧路径不更新。

**预览。** 预览后改名、移除子工作区或更改将合并的文件夹设置时，插件会重新检查迁移内容。如果要迁移的会话中仍有轮次或后台任务在运行，或 DSH 使用 SQLite 存储会话，就无法迁移。

**退出和重开。** 迁移、撤销或恢复都需要先退出 DSH。在 macOS 上，插件识别到应用包后会在操作结束时用同一数据目录重开 DSH。请求退出时，macOS 可能询问是否允许“自动化”。如果未授权，请按 ⌘Q 退出。其他桌面环境请按提示手动退出并重新启动。在交互式终端中也需要自行退出和启动，后台命令启动的 DSH 会按原命令重开。

使用桌面应用的模块核对会话时，插件会读取会话内容并检查写锁。旧日志不会因核对而升级。若迁移中断，请在重开后按提示恢复，再继续相关会话。

**撤销。** 迁移前自动备份。重启后可以在提示中或工作区设置里撤销，默认期限为 30 天（`moveUndoDays`）。记录保存在 `$DSH_HOME/dsh-workbench/workspace-moves/`。迁移后继续聊天，只要新消息完整追加在原日志末尾，撤销时也会保留。原日志被改写、会话目录多出其他文件或工作区登记有冲突时，无法撤销。

## 工作区信任

默认停用。只对打过补丁的 dsh-better-sidebar 0.34.0 有效，补丁和用法见仓库 [docs/workspace-trust.md](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/workspace-trust.md)。

## MCP 工具管理

按项目或会话隐藏 MCP 工具，不修改服务器配置。只有能从直接配置的 MCP 客户端核实归属的工具，才能按服务器批量隐藏。DSH 托管或通过共享预设加载的工具可能列在「来源未核实」中，请按完整工具名管理。直接登记在会话里的工具只读。

项目和会话的隐藏规则同时生效。在其中一个范围显示工具，另一个范围的隐藏仍然有效。统计从本功能启动时开始，只计普通 MCP 工具调用，不含 `run_code` 内部派发。

关闭或归档会话会保留隐藏规则。插件在启动和释放会话时核对记录，确认会话已删除且未在使用时，自动清理该会话的隐藏规则。项目规则不受影响。恢复规则文件备份后，刷新 MCP 页即可应用备份中的设置。

## 项目记忆

模型用 `memory_view`、`memory_write` 读取和整理当前项目中已验证的事实，同一仓库的 Git 工作树共享。子智能体没有这两个工具。默认上限 16 KiB（`maxBytes`），数据在 `$DSH_HOME/dsh-workbench/memory/`。

## 代码模式和全开模式

两个预设都使用当前 DSH 标准模式的工具，名称跟随界面语言。默认情况下，代码模式按需加载不常用工具，全开模式从一开始就加载全部工具定义。实际加载方式取决于「按需加载工具」的开关和 `presets` 配置。

使用过这两个模式的会话在卸载权限台后无法打开，重新安装后恢复。默认预设为其中之一时，卸载前先改回标准模式。

### 配置共享 MCP 和 LSP

在 profile 的 `cordis.patch.yml` 中按行 ID 配置，修改后重启 DSH。JSON 文件内容改变后也需重启：

```yaml
- id: dsh-workbench-presets
  config:
    locale: zh
    configFile: /absolute/path/lsp.json
    mcpConfigFile: /absolute/path/mcp.json
```

三项都可省略。路径必须是绝对路径，`~` 和环境变量不展开。插件只读这两个文件。

#### MCP 文件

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

| 字段 | 要求 |
| --- | --- |
| `version` | 必须为 `1` |
| `target` | 必须为 `"dsh-desktop"` |
| `servers` | 数组；顺序保持不变 |
| `servers[].name` | 必须为 `"@deepseek-ai/dsh-mcp-client"` |
| `servers[].disabled` | 可省略；填写时必须是布尔值 |
| `config.serverName` | 1–32 个英文字母、数字、下划线或连字符，不重复 |
| `config.transport` | `"stdio"` 或 `"streamable-http"` |
| `config` 的其他字段 | 原样交给 DSH 的 MCP 客户端：`stdio` 用 `command`、`args`、`env`、`cwd`；`streamable-http` 用 `url`、`headers` |

`failOnStartupError` 固定为 `false`。文件可能包含凭据，不要提交到代码仓库或附在问题报告中。

**「共享 MCP 未加载」的含义**

- 路径不是绝对路径、文件无法读取、JSON 格式错误，或版本、目标、服务器列表、名称、传输类型、停用状态不符合上表要求时，插件跳过整份文件。
- 只有个别服务器缺少启动命令或无法连接时，也会显示同一提示。其他服务器仍可联网并提供工具。代码模式和全开模式仍可使用。

要停止这份配置中的所有服务器，请将每个服务器的 `disabled` 设为 `true`，保存文件并重启 DSH。

#### LSP 文件

```json
{
  "lsp": {
    "nodePath": "/absolute/path/to/node",
    "serverPath": "/absolute/path/to/typescript-language-server/lib/cli.mjs",
    "typescriptPath": "/absolute/path/to/typescript/lib/tsserver.js"
  }
}
```

| 字段 | 要求 |
| --- | --- |
| `lsp.nodePath` | 可执行的 Node.js 文件的绝对路径 |
| `lsp.serverPath` | `typescript-language-server` 入口文件的绝对路径 |
| `lsp.typescriptPath` | `tsserver.js` 的绝对路径 |

`lsp` 中不能有其他字段。也可以不用文件，直接在行配置中写 `lsp` 对象。还需安装与 DSH 版本完全一致的 `@deepseek-ai/dsh-lsp`、`@deepseek-ai/dsh-lsp-stdio`、`@deepseek-ai/dsh-tool-lsp`，安装命令见[配置说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/configuration.md)。

**写错时的表现。** 预设说明末尾显示以下之一，两个预设仍可使用：

| 显示 | 原因 |
| --- | --- |
| 「LSP 未启用（未安装对应包）」 | 三个包不齐 |
| 「LSP 未启用（包版本与 DSH 不一致）」 | 包版本不符 |
| 「LSP 未启用（未配置语言服务器）」 | 没有配置；文件读不到或格式错误；字段缺失、多余或不是绝对路径；指向的不是文件或没有权限 |
| 「LSP 未启用（组件无法加载）」 | 包无法加载 |
| 「已启用 LSP」 | 配置有效 |

缺包时只提示缺包，不检查路径。

## 按需加载工具

默认用于代码模式。首次请求只提供常用工具和 `workbench_discover_tools`，其他工具由模型搜索后加载。子智能体沿用父会话的预设（`subagents`）。行配置还可调整 `residentTools`、`presets`、`maxResults`、`maxSelect`、`maxQueryChars`。停用后代码模式加载全部工具。

## 默认值

| 功能 | 默认值 |
| --- | --- |
| 项目记忆 | `maxBytes: 16384` |
| 更换主文件夹的撤销期 | `moveUndoDays: 30` |
| 按需加载工具 | `presets: ["dsh-workbench-coding"]`，`subagents: true` |
| 审批说明 | 关闭 |
| 工作区信任 | 停用 |

## 联网和读写

在「插件」页打开详情页时，DSH 会从 `raw.githubusercontent.com` 加载说明里的图片。配置的 MCP 服务器和语言服务器可以联网。项目记忆、审批说明和两个预设为模型添加工具或提示词。审批卡的[补充说明](#审批规则)会进入对话。

规则、会话许可、记忆和设置保存在 `$DSH_HOME/dsh-workbench/`。`approval-rules.json` 保存审批规则，`approval-session-allows.json` 保存会话许可，其中可包含命令原文。

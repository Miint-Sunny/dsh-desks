# 用量台（dsh-usage-desk）

[English](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-usage-desk/README.en.md)

DSH 桌面端的模型设置、Token 和费用统计、余额与额度、上下文分析。

![用量主页，显示 Token 用量、估算费用和按时间的趋势图](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-usage-desk/screenshots/usage-1.zh.webp)

## 安装

在 DSH 桌面端打开「插件」→「添加插件」，输入 `dsh-usage-desk`，点「安装」，再点「立即启用」。更新时在插件详情页点「更新」。四个台一起安装时输入 `dsh-desks`。

## 功能

每项功能在「插件」页单独一行，可以分别启用或停用。

- **模型设置**：替换「设置 → 模型」页，提供商和密钥仍保存在 DSH 中。

  ![模型设置页，左侧为提供商分类，右侧为提供商列表](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-usage-desk/screenshots/usage-2.zh.webp)
- **切换模型提示**：会话中途换模型且需要重新读取较多内容时，提示先压缩或换回。
- **OpenCode 会话请求头**：为模型目录之外的 OpenCode 模型附带所需的会话 ID。
- **用量主页**：按会话日志统计 Token、请求状态和估算费用。
- **余额与额度**：查询 DeepSeek 余额，OpenCode Go、GLM Coding Plan、MiniMax M Plan 额度。只查询 API 地址为官方地址的线路。
- **上下文分析**：查看上下文构成、最近请求和压缩记录。

  ![上下文分析页，显示系统提示词、工具和消息各占多少 Token](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-usage-desk/screenshots/usage-3.zh.webp)
- **空闲自动压缩**：会话空闲达到设定时长后自动压缩，默认关闭。

## 联网和读写

| 访问地址 | 时机 | 密钥 | 关闭方法 |
|---|---|---|---|
| `api.deepseek.com`、`opencode.ai`、`open.bigmodel.cn`、`www.minimax.cn`、`www.minimax.io` | 打开或刷新用量页、展开「今日用量」卡片时；卡片固定后，重新打开窗口或会话结束时也会读取 | 带对应提供商的密钥 | 停用「余额与额度」 |
| `api.frankfurter.dev`（美元兑人民币汇率） | 读取用量且当天没有汇率时 | 不带 | 停用「用量主页」 |
| `models.dev`、`openrouter.ai`（模型能力数据） | 数据超过 7 天后打开模型设置或用量主页，或手动更新 | 不带 | 手动更新之外的请求：`capabilitiesRefreshDays: 0` |
| 所配置的提供商 | 点「检查连接」（向模型发一条测试消息）或「获取可用模型」（可能换协议重试）时 | 带该提供商的密钥 | 不点击即不发送 |
| `raw.githubusercontent.com`（本页的图片） | 打开本页时，由 DSH 加载 | 不带 | 不打开本页即不发送 |

- 压缩会请求模型，产生用量。会话中换过模型时，原模型没有响应会改用当前模型重试一次；停用「空闲自动压缩」这一行后不再重试。
- OpenCode 会话 ID 随请求发给所配置的地址，改用中转时中转也会收到。
- 读取全部会话日志。统计和设置保存在 `$DSH_HOME/dsh-workbench/`；提供商和模型写入 DSH 设置，密钥写入 DSH 凭据。

## 使用要求和限制

- DSH 桌面端 `>=0.3.0-rc.1 <0.4.0-0`；已在 0.3.0-rc.4 和 0.3.0-rc.5 的独立测试环境中验证。
- 当前版本尚未在 Windows 上验证。
- 费用是估算值，可能与订阅或中转服务的账单不同。
- DSH 官方模型页看不到本插件保存的内置模型字段覆盖；停用「模型设置」前，先恢复默认并保存。
- 不能与旧版工作台（整包或旧小包）同时启用，需先在「插件」页卸载旧版，见[安装和升级说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.md)。

## 详细说明

默认值、完整限制和撤销方法见[用量台详细说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/usage-desk.md)。问题反馈：[GitHub Issues](https://github.com/Miint-Sunny/dsh-desks/issues)。

## 许可证

MIT，见 [LICENSE](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-usage-desk/LICENSE)。第三方来源见 [NOTICE](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-usage-desk/NOTICE)。

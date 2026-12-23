# 更新说明 / Changelog

## 0.4.0

- **改名为 DSH Desks，拆成四个插件**：会话台、评审台、用量台、权限台，另有一次装齐的 `dsh-desks`。
- **改从 npm 安装**：在「插件」→「添加插件」中输入名字安装，在插件详情页点「更新」。
- **从旧版工作台换过来**：先卸载旧整包或旧小包。数据、会话、检查点、审批规则、标签，以及在「插件」页改过的开关和设置都会保留。「工作区信任」改为默认停用。见[安装和升级说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.md#从旧版工作台换过来)。
- **移除的功能**：上一版 0.3.0 中的设计画布、本地审查、侧边对话、管理工作树、切换 Agent 预设、新标签页、会话顶栏和设置页图标不再提供。
- **支持 DeepSeek Harness 0.3.0**：需要 `>=0.3.0-rc.1 <0.4.0-0`。
- **英文界面**：补全了此前显示中文的界面；代码评审发进对话的消息跟随界面语言。
- **功能名称**：部分功能行改名，例如「新会话提议」「提问记录」「空闲自动压缩」「运行时防止休眠」。
- **其他**：节假日表补充 2027 年；修复「审批规则」页在打开过插件配置页后显示空白的问题。

---

- **Renamed to DSH Desks and split into four plugins**: Session Desk, Review Desk, Usage Desk and Guard Desk, plus `dsh-desks`, which installs all of them.
- **Install from npm**: enter a name under **Plugins → Add plugin**, and update with **Update** on the plugin's details page.
- **Switching from the older Workbench**: uninstall the old package or packages first. Your data, sessions, checkpoints, approval rules and labels are kept, and so are the switches and settings you changed on the Plugins page. **Workspace trust** is now off by default. See the [installation guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.en.md#switching-from-the-older-workbench).
- **Removed**: Design canvas, Local review, Side chat, Manage worktrees, Switch agent preset, New tab, Session header and Settings page icons from the previous version, 0.3.0, are no longer included.
- **DeepSeek Harness 0.3.0**: needs `>=0.3.0-rc.1 <0.4.0-0`.
- **English interface**: screens that still showed Chinese are now translated; review messages sent to the conversation follow the interface language.
- **Feature names**: several rows were renamed, for example the new session proposal, question history, idle compaction and sleep prevention rows.
- **Other**: statutory holidays for 2027 added; fixed the Approval rules page going blank after a plugin configuration page had been opened.

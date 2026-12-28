# 评审台（dsh-review-desk）

[English](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-review-desk/README.en.md)

在 DSH 桌面端查看、评论、回退和提交代码改动，审阅计划，发布网页。

![右侧栏的代码评审面板，显示文件差异和写在某一行的评论](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-review-desk/screenshots/review-1.zh.webp)

## 安装

在 DSH 桌面端打开“插件”→“添加插件”，输入 `dsh-review-desk`，点“安装”，再点“立即启用”。更新时在插件详情页点“更新”。四个台一起安装时输入 `dsh-desks`。

## 功能

每项功能在“插件”页单独一行，可以分别启用或停用。

- **代码评审**：查看未暂存、已暂存、未提交、分支和每一轮的改动；暂存、回退、提交、推送，按行评论发给模型。
- **计划全文**：计划直接显示在对话中；选中文字回复需要会话台的“回复选中文字”。

  ![对话中直接显示的待审计划全文](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-review-desk/screenshots/review-2.zh.webp)
- **提交和变更请求命令**：`/commit`、`/push`、`/pr`、`/fix-ci` 交给模型执行，审批方式不变；`/fix-ci` 会要求模型修复后提交并推送。
- **网页发布**：把工作区中的 HTML 保存为带版本的本机页面。

  ![右侧栏中打开的已发布页面和版本选择](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-review-desk/screenshots/review-3.zh.webp)
- **浏览器视口尺寸**：让右侧栏浏览器按手机、平板、桌面或自定义尺寸排版。

## 联网和读写

- “推送”用本机的 Git 和已有的远程仓库凭据推送当前分支，不强制推送，也不运行 `pre-push` 钩子；使用 Git LFS 或推送前检查的仓库请用命令行推送。
- 提交框的“生成”把已暂存的差异和近期提交标题发给模型。凭据按文件名和内容规则跳过，识别不到的仍会发送，生成前请检查暂存内容。
- 行评论连同对应的原文和文件路径发给模型。
- 暂存、回退、提交直接改动仓库和工作区；按 Git 范围回退未跟踪文件时，文件在 macOS 上移到废纸篓，在其他系统上移到用户数据目录下的 Trash/files；按轮次回退新建的文件时，原件保存在插件数据目录。
- 已发布的页面保存在 `$DSH_HOME/dsh-workbench/`，不上传。查看页面时，可能从 cdnjs、jsDelivr、unpkg 和 Google Fonts 加载脚本、样式和字体，不带密钥。
- 网页发布为模型添加 `publish_page` 工具。
- 打开本页时，DSH 会从 `raw.githubusercontent.com` 加载图片，不带密钥。

## 使用要求和限制

- DSH 桌面端 `>=0.3.0-rc.1 <0.5.0-0`；已在 0.3.0-rc.5 和 0.4.0-rc.1 的独立测试环境中验证。
- 当前版本尚未在 Windows 上验证。
- 暂存、提交和推送需要本机安装 Git，没有 Git 时仍可查看和回退每一轮的改动；`/pr` 和 `/fix-ci` 通常需要 gh。
- 回退要求会话已停止。Git 范围的回退只能在当前窗口撤销，刷新页面、重启 DSH 或备份过期后不能撤销，撤销时会核对文件和暂存区；按轮次的回退请在重启 DSH 前撤销。
- 发布的页面默认不运行脚本。选择运行脚本后，页面可以跳转到其他网站并带走页面内容。
- 不能与旧版工作台（整包或旧小包）同时启用，需先在“插件”页卸载旧版，见[安装和升级说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.md)。

## 详细说明

默认值、完整限制和撤销方法见[评审台详细说明](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/review-desk.md)。问题反馈：[GitHub Issues](https://github.com/Miint-Sunny/dsh-desks/issues)。

## 许可证

MIT，见 [LICENSE](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-review-desk/LICENSE)。

# 工作区信任

简体中文 | [English](workspace-trust.en.md) · [返回首页](../README.md)

“工作区信任”是权限台中默认停用的一行。它只对打过补丁的 [dsh-better-sidebar](https://github.com/omdsh-dev/DSH-better-sidebar) 0.34.0 有效，只影响 DSH 桌面端的 HTML 预览。不使用 dsh-better-sidebar 时，保持停用即可。

## 补丁的作用

没有打补丁时，dsh-better-sidebar 在桌面端预览 HTML，会自己读取页面引用的本地资源并内联进预览，页面脚本在沙箱中运行，不区分工作区是否可信。

打补丁并启用“工作区信任”后：

| 工作区 | 预览 |
|---|---|
| 未信任 | 只显示页面本身的静态内容，不运行脚本，不读取本地和网络资源。预览上方的说明条中有“信任此工作区”按钮 |
| 已信任 | 运行页面脚本，读取工作区内页面引用的样式、脚本、图片、字体、音视频和字幕 |

- 直接打开 HTML 文件时，插件检查文件的真实路径是否在已信任的工作区内。即使文件名或所在文件夹以 `.` 开头，工作区内的主页面仍可运行脚本。
- 页面引用的本地资源有额外限制。工作区外的资源、文件名或目录名以 `.` 开头的资源都不会加载。解析符号链接后也要满足这些条件。
- 单个资源最多 16 MiB，每个页面最多 256 个、合计 64 MiB。
- 根目录、主目录及其上级目录，以及主目录下的 `Downloads`、`Desktop`、`Documents` 本身不能设为信任，主目录以及 `Downloads`、`Desktop`、`Documents` 下面的子目录可以。
- 受信任页面的脚本可以读取获准加载的资源并将内容发到外部。请只信任来源可靠的工作区。
- 撤销：在“设置 → 工作区信任”中点击“撤销信任”。

只打补丁、不启用“工作区信任”时，预览一律是静态内容，不读取本地资源。

## 打补丁

补丁只适用于 0.34.0。下面的步骤在 macOS 上的 DSH 0.3.0-rc.4 中测试过。命令中的 `~/.dsh` 是默认数据目录；设置过 `DSH_HOME` 时换成实际目录。

先完全退出 DSH，然后在终端执行：

```sh
DSH="/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"
P="$HOME/.dsh/profiles/desktop"

# 1. 安装固定版本（已安装 0.34.0 时也执行一次，把版本固定下来）
"$DSH" plugin --profile desktop add --save-exact dsh-better-sidebar@0.34.0

# 2. 下载补丁
mkdir -p "$P/patches"
curl -fLo "$P/patches/dsh-better-sidebar-0.34.0.workspace-trust-v3.patch" \
  "https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/docs/patches/dsh-better-sidebar-0.34.0.workspace-trust-v3.patch"

# 3. 备份后登记补丁
cp "$P/pnpm-workspace.yaml" "$P/pnpm-workspace.yaml.bak"
```

在 `~/.dsh/profiles/desktop/pnpm-workspace.yaml` 末尾加上下面两行。文件里已经有 `patchedDependencies:` 时，只在它下面加第二行。

```yaml
patchedDependencies:
  dsh-better-sidebar@0.34.0: patches/dsh-better-sidebar-0.34.0.workspace-trust-v3.patch
```

然后应用并核对：

```sh
"$DSH" plugin --profile desktop install
grep -c "workspace-trust patch" "$P/node_modules/dsh-better-sidebar/lib/client.js"
```

输出 `3` 表示补丁已打上。打开 DSH，在“插件”页启用权限台中的“工作区信任”。

## 更新或卸载 dsh-better-sidebar 之前

补丁按版本号登记。未删除登记就卸载或换版本时，DSH 会报 `ERR_PNPM_UNUSED_PATCH`，操作失败。先按下一节移除补丁。其他插件的安装和更新不受影响。

## 移除补丁

1. 在“插件”页停用“工作区信任”，然后完全退出 DSH。
2. 在 `pnpm-workspace.yaml` 中删除 `dsh-better-sidebar@0.34.0:` 这一行；`patchedDependencies:` 下没有其他条目时，一起删除。
3. 执行 `"$DSH" plugin --profile desktop install`。
4. 再执行上面的 `grep` 命令，输出 `0` 表示已恢复原样。`patches/` 中的补丁文件可以删除。

## 来源

补丁修改的是 dsh-better-sidebar 0.34.0 的 `lib/client.js` 和 `lib/client-editor.js`，其中包含原项目的代码片段。dsh-better-sidebar 以 MIT 许可发布，版权声明为 Copyright (c) 2026 dsh-external，许可全文见 [patches/dsh-better-sidebar.LICENSE](patches/dsh-better-sidebar.LICENSE)。补丁文件：[patches/dsh-better-sidebar-0.34.0.workspace-trust-v3.patch](patches/dsh-better-sidebar-0.34.0.workspace-trust-v3.patch)。

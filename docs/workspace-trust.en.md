# Workspace trust

[简体中文](workspace-trust.md) | English · [Back to the home page](../README.en.md)

Workspace trust is a Guard Desk row that is off by default. It works only with a patched [dsh-better-sidebar](https://github.com/omdsh-dev/DSH-better-sidebar) 0.34.0 and only affects HTML previews in the DSH desktop app. If you do not use dsh-better-sidebar, leave it off.

## What the patch does

Without the patch, when dsh-better-sidebar previews HTML in the desktop app, it reads the local resources the page refers to by itself, inlines them into the preview and runs the page's scripts in a sandbox, whether or not you trust the workspace.

With the patch and Workspace trust turned on:

| Workspace | Preview |
|---|---|
| Not trusted | Only the page's static content: no scripts, no local or network resources. A notice above the preview has a **Trust this workspace** button |
| Trusted | Page scripts run, and styles, scripts, images, fonts, audio, video and subtitles that the page refers to inside the workspace are read |

- When you open an HTML file directly, the plugin checks whether its real path is inside the trusted workspace. The main page can run scripts even if the filename or a folder name starts with `.`.
- Local resources referenced by the page face extra checks. The plugin blocks resources outside the workspace and files or folders whose names start with `.`. The same checks apply after resolving symbolic links.
- Each resource can be up to 16 MiB; each page up to 256 resources and 64 MiB in total.
- Root folders, the home folder and its parent folders, and `Downloads`, `Desktop` and `Documents` in the home folder cannot be trusted; folders under the home folder and under those three folders can.
- Scripts on a trusted page can read permitted resources and send their contents elsewhere. Trust only projects you know.
- To revoke: **Revoke trust** under **Settings → Workspace trust**.

With the patch but Workspace trust off, previews are always static and read no local resources.

## Apply the patch

The patch applies to 0.34.0 only. These steps were tested on macOS with DSH 0.3.0-rc.4. `~/.dsh` is the default data directory; if you set `DSH_HOME`, use that directory.

Fully quit DSH, then run in a terminal:

```sh
DSH="/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"
P="$HOME/.dsh/profiles/desktop"

# 1. Install the exact version (run this even if 0.34.0 is installed, to pin it)
"$DSH" plugin --profile desktop add --save-exact dsh-better-sidebar@0.34.0

# 2. Download the patch
mkdir -p "$P/patches"
curl -fLo "$P/patches/dsh-better-sidebar-0.34.0.workspace-trust-v3.patch" \
  "https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/docs/patches/dsh-better-sidebar-0.34.0.workspace-trust-v3.patch"

# 3. Back up before registering the patch
cp "$P/pnpm-workspace.yaml" "$P/pnpm-workspace.yaml.bak"
```

Add these two lines at the end of `~/.dsh/profiles/desktop/pnpm-workspace.yaml`. If the file already has `patchedDependencies:`, add only the second line under it.

```yaml
patchedDependencies:
  dsh-better-sidebar@0.34.0: patches/dsh-better-sidebar-0.34.0.workspace-trust-v3.patch
```

Then apply and check:

```sh
"$DSH" plugin --profile desktop install
grep -c "workspace-trust patch" "$P/node_modules/dsh-better-sidebar/lib/client.js"
```

`3` means the patch is applied. Open DSH and turn on Workspace trust under Guard Desk on the Plugins page.

## Before updating or uninstalling dsh-better-sidebar

The patch is registered for one version. If you uninstall or change the version without removing the entry, DSH reports `ERR_PNPM_UNUSED_PATCH` and the operation fails. Remove the patch first, as below. Installing and updating other plugins is not affected.

## Remove the patch

1. Turn off Workspace trust on the Plugins page, then fully quit DSH.
2. In `pnpm-workspace.yaml`, delete the `dsh-better-sidebar@0.34.0:` line, and `patchedDependencies:` too if nothing else is under it.
3. Run `"$DSH" plugin --profile desktop install`.
4. Run the `grep` command above again; `0` means the original files are back. You can delete the file in `patches/`.

## Source

The patch changes `lib/client.js` and `lib/client-editor.js` of dsh-better-sidebar 0.34.0 and contains excerpts of that project's code. dsh-better-sidebar is released under the MIT license, Copyright (c) 2026 dsh-external; the license text is in [patches/dsh-better-sidebar.LICENSE](patches/dsh-better-sidebar.LICENSE). Patch file: [patches/dsh-better-sidebar-0.34.0.workspace-trust-v3.patch](patches/dsh-better-sidebar-0.34.0.workspace-trust-v3.patch).

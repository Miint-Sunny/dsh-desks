# Install and upgrade DSH Desks

[简体中文](installation.md) | English · [Back to the home page](../README.en.md)

Supports the DeepSeek Harness desktop app `>=0.3.0-rc.1 <0.5.0-0`. Verified in isolated test setups on 0.3.0-rc.5 and 0.4.0-rc.1; the current version has not been verified on Windows. The plugins are downloaded from npm, so installing needs access to npm.

## Install

1. Open **Plugins → Add plugin**.
2. Enter a name, click **Install**, then **Enable now**.

| You want | Name to enter |
|---|---|
| All four desks | `dsh-desks` |
| Session Desk | `dsh-session-desk` |
| Review Desk | `dsh-review-desk` |
| Usage Desk | `dsh-usage-desk` |
| Guard Desk | `dsh-guard-desk` |

`dsh-desks` installs all four desks. You can also install just the desks you need. If you already have one or more desks, you can keep them when you install the collection.

## Using the collection and individual desks together

If DSH asks you to restart, do so before updating or uninstalling either package. When you install a desk after the collection, DSH may keep the collection's components running until you restart.

DSH runs one copy of each desk. For example, when Session Desk and the collection are both enabled, the **Session Desk** row shows **Off** on one details page and remains active on the other.

Both details pages list the desk's features, but the switches for shared features are disabled. To change a switch and keep all four desks running, disable the separately installed desk on the Plugins page, then change the switch in the collection.

Feature switches saved by row ID and settings stored by the plugins carry over when you switch between installation methods. For example, if you turn off **Find in conversation** and select **Archive the original session after forking** under **Regenerate and edit message**, both choices still apply when you switch to the collection.

If you edit your profile's `cordis.patch.yml` by hand, use just the `id` to identify a feature row. The collection and individual desks use different module names. An override that includes `name` applies only when the name matches.

## Install from the command line

Open DSH Desktop once, then fully quit the app. On macOS, run the `dsh` that ships with the app:

```sh
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add dsh-desks
```

For a single desk, replace `dsh-desks` with its name. Reopen the app and check the Plugins page.

## Update

Open the details page for the package you want to update and click **Update**. Updating the collection updates all four desks together. You can also update an individual desk separately. When both are enabled, DSH runs the version specified by the collection. The version shown on the individual desk's details page may differ.

## Uninstall

Open the plugin's details page and click **Uninstall**. From the command line, quit the app and use `remove` in place of `add` in the command above. Uninstalling the collection leaves any desks you installed separately. If you uninstall an individual desk, it remains available through the collection.

Two things to check first:

- Guard Desk (or the collection): sessions that used Code mode or Full mode cannot be opened after uninstalling, until you install it again. If your default preset is one of these modes, switch back to Standard mode first.
- Usage Desk (or the collection): DSH's own Models page does not show built-in model fields that you changed in Model settings. To keep editing the same provider there, first remove the changes saved by the plugin: choose **Restore defaults** on the provider page and save. For a fixed list, review **Restore built-in catalog** first. Changes inherited from the base configuration must be handled there.
  Check your default model and current sessions too. Uninstalling stops the plugin from adding the session ID to requests for OpenCode and OpenCode Go models outside the catalog. Switch models first if yours requires that header. Removing the changes leaves [those models](usage-desk.en.md#opencode-session-header) in place.

Checkpoints, published pages, project memory, approval rules, labels and settings in `$DSH_HOME/dsh-workbench/` (`~/.dsh/dsh-workbench/` by default) stay after uninstalling.

## Switching from the older Workbench

The older Workbench means the full package `@miint-sunny/dsh-workbench` and the seven smaller ones: `@miint-sunny/dsh-workbench-usage`, `-checkpoints`, `-review`, `-navigation`, `-pages`, `-settings` and `-essentials`. They cannot be enabled together with the desks.

1. On the Plugins page, uninstall every old package you have.
2. Install `dsh-desks` or the desks you need, as above.
3. Restart DSH.

You keep the data in `$DSH_HOME/dsh-workbench/`, your sessions, checkpoints, approval rules and labels. Features you turned off on the Plugins page stay off, and settings you changed with **Configure** are kept.

**The default for Workspace trust has changed.** It was on by default in the full package and is off by default in Guard Desk. If you use a patched dsh-better-sidebar 0.34.0 and want to keep using [Workspace trust](workspace-trust.en.md), turn that row back on in Plugins.

If you edited your profile's `cordis.patch.yml` by hand, feature overrides identified only by `id` still apply. DSH ignores an override whose `name` still refers to the old package. Keep the feature row's `id` and remove the old `name` from that override.

Design canvas, Local review, Side chat, Manage worktrees, Switch agent preset, New tab, Session header and Settings page icons from the older 0.3.0 are no longer included.

If you install only some desks, the data of the other features stays where it is and is used again once you install the matching desk. Sessions that used Code mode or Full mode need Guard Desk to open.

### If you see “older Workbench”

A notice on the Plugins page saying an older Workbench was detected, with the old package name in parentheses, means that package is still installed and the new desk was not loaded. Uninstall that package, then restart DSH. Uninstall it even if you have already turned it off and the notice remains.

## Migrating from the standalone plugins

Two earlier standalone plugins, `@miint-sunny/dsh-model-settings` and `@miint-sunny/dsh-session-title-headtail`, are now part of Usage Desk (Model settings, OpenCode session header) and Session Desk (session titles) and are no longer published on their own. Uninstall them on the Plugins page, install the matching desk, then restart DSH.

- While both are installed, the matching feature rows do not load and the Plugins page names the old plugin. The old plugin keeps working and the other rows are not affected.
- Providers, models, API keys and the default model are kept in DSH settings and credentials, and session titles in the session log, so switching loses none of them.
- Settings written in the profile under the old row IDs (`model-settings`, `model-settings-opencode-session`, `session-title-headtail`) do not carry over. The new row IDs are `dsh-workbench-model-settings`, `dsh-workbench-opencode-session` and `dsh-workbench-session-title`.

## If installation fails

Check your DSH version, then look for rows that are not running and their errors on the plugin's details page. If that does not help, report it in [GitHub Issues](https://github.com/Miint-Sunny/dsh-desks/issues) with the DSH version, plugin name and version, system version, steps and the full error. Do not attach keys, tokens or private conversations.

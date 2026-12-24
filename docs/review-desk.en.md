# Review Desk guide

[简体中文](review-desk.md) · [Plugin page](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-review-desk/README.en.md) · [Home](../README.en.md)

Each feature of Review Desk (`dsh-review-desk`) has its own row on the Plugins page. Turning a row off restores the DSH interface.

## Review

The **Review** tab in the right sidebar shows unstaged, staged, uncommitted, branch and per-turn changes. Open it from the changes card at the end of a turn, the sidebar guide page or the session’s **More actions**. It replaces the “Changes in turn N” page.

![The Review tab in the right sidebar with a file diff and a line comment](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-review-desk/screenshots/review-1.en.webp)

- Stage and unstage a scope, a file or a single change, also while the session runs.
- If you lose the connection, the commit dialog keeps your draft. On reconnect, the panel checks the repository, branch and staging area again. It never resubmits a commit automatically.
- Commits run the repository’s commit hooks. If a commit fails, the dialog shows up to 20 lines of Git output when available. Some staging operations and whole-file rollbacks run configured content filters. These programs can access the network.
- The panel pushes the current branch to the target shown in the commit box. It never force-pushes and skips the `pre-push` hook. If your repository uses Git LFS or relies on pre-push checks, run `git push` from the command line. You can create a branch first if HEAD is detached.
- **Generate** in the commit box makes a separate model request. If the staging area has changed since you opened the dialog, the panel asks you to review the changes again before contacting the model. Check the staged changes and the last 10 commit subjects for sensitive information first. Unstage sensitive changes. If a subject contains a secret, write the message yourself.
- You can send line comments to the model together. Choose **Add to input** to check the text and paths first. You can keep editing comments after reloading the tab.

### Changes to your files: rollback

**Scope.** In the unstaged scope you can roll back everything, one file or one change; in the uncommitted scope, one file at a time. Staged and branch scopes cannot be rolled back. Per-turn rollback supports text changes and the creation or deletion of empty files. It cannot restore binary files, files above the comparison limit, renames or permission changes. When DSH returns a partial file list, the panel shows how many files are listed and how many changed. Review progress covers the listed files only. If the selected lines or their contents change, review the new diff before rolling back. No rollback or undo while the session runs. If files no longer match the diff on screen, the action is refused and the view reloads.

**Git scopes.** In the uncommitted scope, a deletion or rename is read-only if a local file at the original path is missing from the diff. If the repository or the changes differ when you confirm **Roll back all**, review and confirm again. Rolling back an untracked file moves it to the Trash on macOS or to `Trash/files` in the user data directory on other systems. On Windows it skips the Recycle Bin. You can undo only in the current window, before reloading the page. Undo multiple rollbacks of a file in reverse order. If the file has changed, the undo button stays available. You can retry once the file matches its state after the rollback.

**Per-turn rollback.** Rolling back a whole file created in that turn removes it from the workspace and keeps the original in `$DSH_HOME/dsh-workbench/review/.review-originals/`. It skips the Trash. Rollback records last 30 days by default. Later edits can prevent undo. If the panel loses the turn summary after a DSH restart, the undo button disappears. Undo before restarting.

**Originals on another volume.** If the workspace and plugin data are on different volumes, per-turn rollback keeps the original and a record of its absolute path in a `.dwb-recovery-*` folder beside the file. The panel shows the location. Exclude these folders before staging everything to avoid committing file contents and local paths. The plugin does not clean them up automatically. Close editors that still have the original open and remove the folders manually once you no longer need the originals.

**What cannot be restored.** Files over the backup size limit cannot be rolled back; file metadata such as extended attributes is not backed up. Rollback does not replace version control or backups.

### Other limits

- Git is required.
- The Agent preset menu shows "Commit message generation (internal)". It only serves **Generate commit message**; do not select it.

## Full plan

A plan awaiting review shows in full in the conversation as soon as it is submitted. Only the plan currently awaiting a decision is marked **Plan review**. Sending a reply during review requests changes. Replying to selected text needs Session Desk’s **Reply to selected text**. Turning the row off restores the stock plan card and sidebar preview.

![A plan awaiting review shown in full in the conversation](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-review-desk/screenshots/review-2.en.webp)

## Commit and change request commands

Each command sends a message asking the model to act in the current session. Existing permissions and approval rules apply. The model can push without another prompt if it already has permission. For diagnosis alone, ask in chat and skip `/fix-ci`.

- `/commit` asks the model to commit only this session’s changes without pushing.
- `/push` asks it to check the branch and remote, then push the current branch without forcing.
- `/pr` asks it to create a change request for this session’s changes.
- `/fix-ci` asks it to investigate and fix failed checks, commit and push the fix, then check the results again.

`/pr` and `/fix-ci` usually need gh. Commands follow the DSH interface language. You can set `locale` on the row to `zh` or `en`.

## Page publishing

The model saves workspace HTML and its local assets as versioned pages with `publish_page`; the file preview toolbar can publish too. View pages in the right sidebar and the sidebar **Pages** panel. If you switch sessions or leave the file preview during publishing, the list updates without opening the page over your current view.

![A published page open in the right sidebar with its version selector](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-review-desk/screenshots/review-3.en.webp)

- Pages are kept in `$DSH_HOME/dsh-workbench/pages/` and not uploaded.
- Pages show in a sandbox with scripts off by default. The preview blocks fetch, form submission and external images.
- The resource policy allows scripts and styles from cdnjs, jsDelivr and unpkg, and styles and fonts from Google Fonts.
- Once you run scripts, a page can navigate to another site and send its content there. The browser remembers the choice.
- Use relative paths for local assets. Site-root paths starting with `/` and local URLs with query strings stay unchanged. After publishing manually, expand the resource warnings in the preview to see the first 10. The model’s tool row shows inline asset counts when the saved result includes them.
- Retry a temporary load failure on the same version. After deleting a page, you can undo while the preview stays open, even if the list refreshes.
- Up to 4 MiB per inlined asset, 16 MiB and 64 assets per version. Deleted pages are kept for 30 days.

## Browser viewport size

Adds **Viewport size** to the sidebar browser toolbar: Phone, Tablet, Desktop or custom (240 to 3840 pixels), with rotation. When editing a custom size, rotation swaps the width and height in the inputs. Choose **Apply** or press Enter to resize the page. Only layout width and height change; touch, pixel ratio and user agent are not emulated. Each tab keeps its size.

## Defaults

Settings of the Review row:

| Setting | Default |
| --- | --- |
| `keepDays` (rollback records) | 30 |
| `maxFileBytes` (one file) | 512 KiB |
| `maxDiffBytes` (whole diff) | 4 MiB |
| `maxBackupBytes` (one file in a rollback backup) | 16 MiB |
| `maxCommitDiffBytes` (diff for the commit message) | 64 KiB |
| `maxCommits` | 200 |
| `gitTimeoutMs` | 30000 |
| `commitModel` | unset |

## Network and files

**Push** uses local Git and your remote credentials. See [Review](#review) for when hooks and filters run. Viewing a published page may contact the CDN and font addresses above, without any key. When you open the plugin's details page, DSH loads the images in the description from `raw.githubusercontent.com`.

- To generate a commit message, the plugin sends the staged file list and diff and the last 10 commit subjects to the model. It uses filename and content rules to filter sensitive information and skips the contents of binary files and files it identifies as sensitive. Passwords and tokens the rules miss can still reach the model.
- Line comments include the original line, line number and file path. They go to the model without this filtering. In a workspace with multiple repositories, comments outside the first repository include the absolute path on your computer.
- Staging, rollback and commits change your repository and workspace. Page publishing adds the `publish_page` tool for the model.

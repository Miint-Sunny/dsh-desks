# Review Desk (dsh-review-desk)

[简体中文](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-review-desk/README.md)

Read, comment on, roll back and commit code changes in the DSH desktop app, review plans and publish pages.

![The Review tab in the right sidebar with a file diff and a line comment](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-review-desk/screenshots/review-1.en.webp)

## Install

In the DSH desktop app, open **Plugins → Add plugin**, enter `dsh-review-desk`, click **Install**, then **Enable now**. To update, click **Update** on the plugin details page. Enter `dsh-desks` to install all four desks.

## Features

Each feature has its own row on the Plugins page and can be turned on or off separately.

- **Review**: unstaged, staged, uncommitted, branch and per-turn changes; stage, roll back, commit and push, and send line comments to the model.
- **Full plan**: the plan shows in the conversation; replying to selected text needs Session Desk’s **Reply to selected text**.

  ![A plan awaiting review shown in full in the conversation](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-review-desk/screenshots/review-2.en.webp)
- **Commit and change request commands**: `/commit`, `/push`, `/pr` and `/fix-ci` are carried out by the model, with the usual approvals; `/fix-ci` asks it to commit and push the fix.
- **Page publishing**: saves workspace HTML as versioned local pages.

  ![A published page open in the right sidebar with its version selector](https://raw.githubusercontent.com/Miint-Sunny/dsh-desks/main/packages/dsh-review-desk/screenshots/review-3.en.webp)
- **Browser viewport size**: lays out the sidebar browser at phone, tablet, desktop or a custom size.

## Network and files

- **Push** pushes the current branch with your local Git and remote credentials, never with force. `pre-push` hooks do not run; use the command line for repositories with Git LFS or pre-push checks.
- **Generate commit message** sends the staged diff and recent commit subjects to your model. Credentials are skipped by file name and content rules; anything the rules miss is sent, so check what is staged first.
- Line comments are sent to the model with the lines they refer to and the file path.
- Staging, rollback and commit change your repository and workspace; rolling back an untracked file from a Git scope moves it to the Trash on macOS and to Trash/files under the user data directory on other systems; rolling back a file created in a turn keeps the original in the plugin data folder.
- Published pages are kept in `$DSH_HOME/dsh-workbench/` and are not uploaded. Viewing a page may load scripts, styles and fonts from cdnjs, jsDelivr, unpkg and Google Fonts, without any key.
- Page publishing adds the `publish_page` tool for the model.
- When you open this page, DSH loads its images from `raw.githubusercontent.com`, without any key.

## Requirements and limitations

- DSH desktop app `>=0.3.0-rc.1 <0.5.0-0`; verified in isolated test setups on 0.3.0-rc.5 and 0.4.0-rc.1.
- The current version has not been verified on Windows.
- Staging, committing and pushing need Git installed; without Git you can still view and roll back each turn's changes; `/pr` and `/fix-ci` usually need gh.
- Rollback needs an idle session. A rollback of Git changes can only be undone in the same window, before a reload, restart or backup expiry, and files and the staging area are checked before undo; undo a per-turn rollback before you restart DSH.
- Published pages do not run scripts by default. Once you run them, a page can navigate to another site and send its content there.
- It cannot be enabled together with the older Workbench plugin (the full package or its smaller packages). Uninstall that on the Plugins page first; see the [installation guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/installation.en.md).

## More information

Defaults, all limitations and how to undo changes are in the [Review Desk guide](https://github.com/Miint-Sunny/dsh-desks/blob/main/docs/review-desk.en.md). Report problems in [GitHub Issues](https://github.com/Miint-Sunny/dsh-desks/issues).

## License

MIT, see [LICENSE](https://github.com/Miint-Sunny/dsh-desks/blob/main/packages/dsh-review-desk/LICENSE).

# 开发和测试说明

简体中文 | [English](CONTRIBUTING.en.md)

## 环境准备

- Node.js 版本须符合 `package.json` 的 `engines.node`（`^24.22.3 || >=26.13.1`，即 Node 24.22.3 及以上、26.13.1 及以上的版本），并安装 git。不装 DSH 桌面端也能跑大部分测试。
- 在仓库根目录安装依赖（`--legacy-peer-deps` 不能省，因为 DSH 的 peer 依赖由桌面端提供）：

```sh
npm ci --legacy-peer-deps
```

- `npm run build` 只生成 `lib/client.js`（已 gitignore，不提交）；`npm test` 会先构建再跑 `test/*.test.mjs`。

## 不启动本机 DSH 应用的测试方法

下面的测试命令不会启动本机的 DSH 应用。把 `DSH_APP` 和 `DSH_PROTOCOL_APP` 一起设成不存在的路径（macOS / Linux，sh / bash）：

```sh
DSH_APP=/nonexistent/dsh-app DSH_PROTOCOL_APP=/nonexistent/dsh-app npm test
```

单跑一个测试文件时，网页端测试需要先构建：

```sh
npm run build
DSH_APP=/nonexistent/dsh-app DSH_PROTOCOL_APP=/nonexistent/dsh-app node --test --test-concurrency=4 test/<文件>.test.mjs
```

为什么要设这两个变量：需要桌面端运行时的测试在变量未设置时会回退查找 `/Applications/DeepSeek Harness.app`（部分测试先读 `DSH_PROTOCOL_APP`），本机装着正式 DSH 应用时会调用包里的可执行程序。两个变量都指向不存在的路径后，这些测试跳过并写明原因（`这台机器没有 DSH App` 或 `requires a disposable DSH_APP`），退出码仍为 0。

## 跳过项和需要本机材料的测试

- 依赖 App 可执行文件的测试、设了 `DSH_APP_ASAR` 才跑的 `app.asar` 选择器测试、设了 `DWB_APP_MODULES` 才跑的 App 代码核对、设了 `DSH_LSP_CONFIG` 和 `DSH_LSP_FIXTURES` 才跑的 LSP 夹具测试、设了 `DSH_UPSTREAM_ROOT` 才跑的上游源码对照，在条件不满足时都带原因跳过。跳过表示这条环境未覆盖该用例，不等于已验证通过。
- 界面文字守卫（`test/ui-guard.test.mjs`）使用开发依赖 `dsh-ui-guard`，找不到包时提示先 `npm ci` 并跳过。守卫核对 `ui-guard.json` 后需要 `app.asar` 里的官方词典和图标：没有 `app.asar` 时跳过并写明原因；有 `app.asar` 时只读取归档文件，不启动 App。`DSH_APP_ASAR` 只在指向真实存在的 `app.asar` 时设置（指向不存在的文件会让 `session-status-selector` 测试报错）。
- 要覆盖需要 App 的测试，先复制一份一次性 DSH App 副本放在链接插件目录之外，再把 `DSH_APP` 和 `DSH_PROTOCOL_APP` 都指向该副本；不要指向正在日常使用的正式 App。
- 如果当前 shell 注入了 `GIT_EDITOR`、`GIT_TERMINAL_PROMPT`、其他 `GIT_CONFIG_*` 或导出的 bash 函数（`BASH_FUNC_*`），审批规则的可执行文件检查会拒绝这些环境并报 `unverified-environment`。换普通终端运行，或在命令前加 `env -u GIT_EDITOR -u GIT_TERMINAL_PROMPT`（以及其他具体变量名）移除这些变量。这是环境校验行为，不要跳过这些测试。

## 提交修改

- 发起 PR 时，`.github/workflows/ci.yml` 在 `macos-26` 上构建并运行整套测试；标签发版在发布到 npm 前运行同一套测试。推送分支不会运行测试，请先在本机运行。
- 提交前运行 `npm run public:check`，核对公开文件清单和隐私规则。新增的 `test/*.mjs` 要登记进 `public-files.json`，只在本机运行的测试在 `test/public-release.test.mjs` 的 `localOnlyTestFiles` 里写明原因；只在本机用的 `scripts/` 脚本不登记进 `public-files.json` 就不会导出。`ui-guard.json` 的 `copyExclusions` 只能引用公开导出中包含的文件。

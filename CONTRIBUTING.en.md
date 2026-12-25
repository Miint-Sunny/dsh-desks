# Development and testing

[简体中文](CONTRIBUTING.md) | English

## Setup

- Use a Node.js version matching `engines.node` in `package.json` (`^24.22.3 || >=26.13.1`: Node 24.22.3 or later on 24.x, or 26.13.1 or later), plus git. Most tests run without the DSH desktop app installed.
- Install dependencies at the repository root (`--legacy-peer-deps` is required because DSH provides the peer dependencies in the app):

```sh
npm ci --legacy-peer-deps
```

- `npm run build` generates `lib/client.js` (gitignored, never committed). `npm test` builds first and then runs `test/*.test.mjs`.

## Run tests without launching the DSH app on your machine

The test commands below do not launch the DSH app on your machine. Point both `DSH_APP` and `DSH_PROTOCOL_APP` at a path that does not exist (macOS / Linux, sh / bash):

```sh
DSH_APP=/nonexistent/dsh-app DSH_PROTOCOL_APP=/nonexistent/dsh-app npm test
```

To run a single test file, build first if it exercises the web client:

```sh
npm run build
DSH_APP=/nonexistent/dsh-app DSH_PROTOCOL_APP=/nonexistent/dsh-app node --test --test-concurrency=4 test/<file>.test.mjs
```

Why set both variables: tests that need the desktop runtime fall back to `/Applications/DeepSeek Harness.app` when the variables are unset (some read `DSH_PROTOCOL_APP` first), and call executables inside the bundle if the official DSH app is installed there. When both variables point to a nonexistent path, those tests skip with an explicit reason (`这台机器没有 DSH App` or `requires a disposable DSH_APP`) and the command still exits with code 0.

## Skips and local-only inputs

- Tests that need an App binary, the `app.asar` selector tests (only run when `DSH_APP_ASAR` is set), App code cross-checks (`DWB_APP_MODULES`), cached LSP fixtures (`DSH_LSP_CONFIG` and `DSH_LSP_FIXTURES`), and upstream source comparisons (`DSH_UPSTREAM_ROOT`) all skip with a stated reason when their conditions are not met. A skip means the case was not exercised in this environment, not that it passed.
- The UI copy guard (`test/ui-guard.test.mjs`) uses the `dsh-ui-guard` devDependency and skips with a prompt to run `npm ci` if the package is missing. After validating `ui-guard.json`, the guard needs official dictionaries and icons from `app.asar`: without one it skips with a reason; with one it only reads the archive and never launches the app. Set `DSH_APP_ASAR` only to a real, existing `app.asar` file (pointing it at a nonexistent file makes the `session-status-selector` test fail).
- To cover tests that need the App, make a disposable DSH App copy outside any plugin-linked directories and point both `DSH_APP` and `DSH_PROTOCOL_APP` at that copy. Do not point them at the production app you use day to day.
- If your shell injects `GIT_EDITOR`, `GIT_TERMINAL_PROMPT`, other `GIT_CONFIG_*` variables, or exported bash functions (`BASH_FUNC_*`), the approval-rule executable check rejects them with `unverified-environment`. Run in a plain terminal, or prefix the command with `env -u GIT_EDITOR -u GIT_TERMINAL_PROMPT` (plus the specific variable names involved) to remove them. This is an environment check; do not skip those tests.

## Submitting changes

- Pull requests run `.github/workflows/ci.yml`, which builds and runs the full test suite on `macos-26`. Tag releases run the same suite before publishing to npm. Branch pushes do not run tests, so run them on your machine first.
- Before committing, run `npm run public:check` to check the public file manifest and privacy rules. Register new `test/*.mjs` files in `public-files.json`, and list tests meant only for a local checkout in `localOnlyTestFiles` in `test/public-release.test.mjs` with a reason; a `scripts/` helper that is not listed in `public-files.json` is not exported. Every `copyExclusions` key in `ui-guard.json` must refer to a file included in the public export.

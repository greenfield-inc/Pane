# Contributing to Pane

Thank you for your interest in contributing to Pane! We welcome contributions from the community and are excited to work with you.

Pane is an open source project created by [Dcouple Inc](https://dcouple.ai). Dcouple builds AI software focused on decoupling humans from interfaces to make work feel less like work and more like thought.

## Right to Contribute this Code
- You represent and warrant that You are legally entitled to contribute the code you contribute to Pane
- You represent and warrant that each of Your Contributions is Your original creation. You represent and warrant that, to Your knowledge, none of Your Contributions infringe, violate, or misappropriate any third party intellectual property or other proprietary rights.

## Getting Started

You need patched Node 22.23.4+ (22.x), 24.22.1+ (24.x), or 26.12.1+ (26.x), and pnpm 10. `.nvmrc` pins 22.23.4. If you don't
have pnpm 10, `corepack enable` provides the version pinned in `package.json`.

1. Fork the repository on GitHub and clone your fork.
2. Install dependencies, install the pre-push hook, rebuild native modules
   for Electron, and build the main process:
   ```bash
   pnpm run setup
   ```
   Setup warns that it can't link `node_modules/.bin/runpane` (the local CLI
   isn't built yet) and lists ignored build scripts. Both are harmless.
   The pre-push hook lints the files a push changes and, when they touch code
   or config, runs `pnpm typecheck`, in a few seconds. It keeps a pre-push
   hook you already have and prints the line to add to it, and it never
   writes to a `core.hooksPath` folder outside the clone. A worktree without
   `node_modules` pushes unchecked, with a note. `git push --no-verify` skips
   it.
3. Create a branch:
   ```bash
   git checkout -b feature/your-feature-name
   ```

## Running the App

```bash
PANE_DIR=~/.pane_test pnpm dev
```

`pnpm dev` starts Vite, the main-process TypeScript watcher and Electron. It
re-bundles the preload script whenever the watcher overwrites it. Don't use
`pnpm electron-dev` to run the app: its watcher overwrites the bundled preload,
so the window can open on the browser fallback screen. It exists only to start
Vite for Playwright.

To try the `runpane` CLI against your dev build, build it with
`pnpm --filter runpane build` and run `node packages/runpane/dist/cli.js doctor --json`
with the same `PANE_DIR`.

Keep the TypeScript and Python CLIs' `--json` output byte-identical: the TypeScript client rebuilds each daemon result in its `boundary.object` schema's field order (`packages/runpane/src/boundaryDecoder.ts`), while the Python client prints the daemon's result as received, so list schema fields in the daemon's insertion order (`generation` last, as `withRunpaneAction` appends it) and print non-ASCII the same way (`ensure_ascii=False` in Python).

Development runs write renderer and main-process output to `frontend-debug.log`
and `backend-debug.log` in the repository root. Both are reset at startup.

### Running a dev build safely

A dev build is the same app as an installed Pane. It keeps its own data, but it
shares the browser profile, keychain and agent configuration with the installed
app:

- **Machine-wide state is left to the installed Pane.** Only a packaged Pane on
  `~/.pane` changes the login item (`syncAutoStartOnBoot`). A dev desktop build
  never runs `tailscale serve`, so it can't re-point or remove the installed
  Pane's Workspaces (`:8443`) or phone-page handlers, even with
  `workspaces.enabled` in its config.
- **A second Pane on one data directory** (one whose daemon socket another Pane
  already serves) runs no scrollback retention, archive cleanup, reserve
  worktree cleanup or upgrade-time git config cleanup, starts no remote host
  listener, leaves Tailscale Serve alone, and on quit leaves the other Pane's
  daemon socket in place. It logs `Another Pane already serves <dir>` at startup. Quit it and
  give it its own `PANE_DIR`.
- **The daemon socket** of each Pane lives in a `/tmp/pane-daemon-<uid>-<hash>`
  folder named for its data directory, outside `PANE_DIR`. To clean up a test
  instance, quit it (that removes its socket) and delete its own `PANE_DIR`;
  `runpane doctor --pane-dir <dir> --json` prints its socket as
  `daemon.endpoint.path`. Never `rm` a `/tmp/pane-daemon-*` glob: it also takes
  the installed Pane's socket, and the local `runpane` CLI and `pane` MCP
  server fail with ENOENT until Pane re-creates it (within 5 s).
- **Analytics** are off in an unpackaged build and wherever `CI` is set. A
  packaged build sends them by default, also in a fresh data directory. To keep
  a packaged QA instance quiet, write `analytics.enabled: false` to its `config.json` before
  the first launch, or launch it with `RUNPANE_TELEMETRY_DISABLED=1`; either
  stops all analytics, error reports and the heartbeat. Instances with their
  own `PANE_DIR` or `--pane-dir` send no install heartbeat.
- **Pane data** (`sessions.db`, `config.json`, skills): a dev (unpackaged)
  build with neither `PANE_DIR` nor `--pane-dir` uses `~/.pane_dev`, never the
  installed app's `~/.pane`, and says so at startup. `~/.pane_dev` lasts across
  runs and may hold old data, so still set `PANE_DIR` for `pnpm dev`, Playwright
  runs and scripts. Only an explicit `PANE_DIR=~/.pane` points a dev build at
  real data. Keep the path short, like `~/.pane_test`: a long path pushes Pane's
  Unix sockets past their 104-character limit.
- **Pane secrets** on macOS live in your login keychain, which `PANE_DIR` does
  not move. A dev build with its own `PANE_DIR` uses its own service,
  `Pane (<data directory>)`, so it never reads or deletes the installed app's
  secrets, but its items (several for a value over 1 KB) stay in your keychain
  until you delete them.
- **Phone access certificates**: every new data directory is a new computer
  with its own `<id>.runpane.net` certificate, and all computers share Let's
  Encrypt's weekly limit for runpane.net. A dev (unpackaged) build orders from
  Let's Encrypt staging, then Google Trust Services staging when Let's Encrypt
  refuses, so phones and browsers don't trust it and pairing a real phone fails
  at the TLS step. To test real pairing, launch with
  `PANE_ACME_DIRECTORY=https://acme-v02.api.letsencrypt.org/directory` and reuse
  one data directory, so its certificate is ordered once. `PANE_ACME_DIRECTORY`
  pins that one CA; `PANE_ACME_FALLBACK_DIRECTORY` adds a fallback to it.
- **Electron's browser profile** (localStorage, cache, cookies) is not covered
  by `PANE_DIR`. An unpackaged build uses the same profile folder as the
  installed app (`~/Library/Application Support/Pane` on macOS). `pnpm dev`
  and `pnpm electron-dev`, and therefore Playwright, can't change it. That
  includes the browser tab logins in `Partitions/pane-browser`, so an
  unisolated dev build is signed in wherever the installed app is, and its
  Settings → Privacy → Clear browser data signs the installed app out. To isolate
  it, build once and launch Electron yourself with `--user-data-dir`:
  ```bash
  pnpm run build:frontend && pnpm run build:main
  NODE_ENV=production pnpm exec electron . \
    --pane-dir="$HOME/.pane_test" \
    --user-data-dir="$HOME/.pane_test/chromium-user-data"
  ```
  `NODE_ENV=production` loads the built renderer from `frontend/dist`, so no
  Vite server is needed. Rebuild after changes.
- **Agent instruction files** are not covered by `PANE_DIR`. While Approvals is
  on, the dev build keeps Pane's Notify block in `~/.claude/CLAUDE.md` and
  `~/.codex/AGENTS.md`, as the installed app does. Point `CLAUDE_CONFIG_DIR`
  and `CODEX_HOME` at temporary folders, or set
  `PANE_DISABLE_OS_INTEGRATION=1` to leave them alone.
- **Focus**: on macOS a launched Pane comes to the front and pulls the person
  out of the app they are in, and out of its Space when it is full screen. A
  test, benchmark or script that launches Pane sets `PANE_TEST_NO_ACTIVATE=1`
  (as `tests/isolatedPane.ts` and the benchmarks do): Pane then never becomes
  the active app, shows its window inactive and behind, never goes full screen,
  and keeps approval cards inside its window. Don't set it when you launch Pane
  to use it yourself.
- **The launch animation** plays over the app the first time a fresh data
  directory opens (`frontend/src/launchIntro/`). Set
  `PANE_DISABLE_LAUNCH_INTRO=1` to start straight in the app; the Playwright
  launchers set it. Click the Pane mark at the top left to replay it.
- A copy of a real `sessions.db` makes the dev build reconcile reserve worktrees
  in the real repositories it lists. Use a fresh data directory unless you need
  real data.

The renderer selection race tests run with `PANE_DIR=/tmp/pane_test pnpm test:renderer-selection`.
They mount the production sidebar and views in Chromium with a controllable Electron transport;
they do not launch Electron or use a Pane data directory. Install Chromium with
`pnpm exec playwright install chromium` first.

### Native modules

`better-sqlite3-multiple-ciphers` is compiled for one runtime at a time.
Vitest runs on Node and the app runs on Electron, so switch between them:

```bash
pnpm rebuild better-sqlite3-multiple-ciphers  # before main unit tests
pnpm electron:rebuild                         # before running the app again
```

`pnpm run setup` leaves the module built for Electron, so run the `pnpm rebuild`
before your first main test run. It downloads a ready build; `npm rebuild`
often compiles one from source instead. `pnpm dev` rebuilds for Electron only on its
first run or after `package.json` changes; it doesn't notice a `pnpm rebuild`, so
run `pnpm electron:rebuild` yourself before starting the app again. A batch of
main tests failing with `NODE_MODULE_VERSION` means the module is built for the
wrong runtime, not that your change broke something.

The build for Electron is compiled from source, because none can be downloaded
for this Electron version. That takes minutes, so it happens once per computer:
`scripts/electron-sqlite.mjs` keeps a copy in your user cache folder, and
`pnpm install`, `pnpm dev` and `pnpm electron:rebuild` in any worktree reuse it.
A new Electron or SQLite version, or other compiler flags, get their own copy.
`pnpm electron:rebuild --force` compiles again and replaces the copy.

## Tests

```bash
pnpm typecheck
pnpm lint
pnpm --filter frontend test
pnpm --filter main exec vitest run
pnpm test:ci:minimal
```

`pnpm typecheck` runs `bun check` (Bun's TypeScript 7 checker, from the `bun`
dev dependency) on every project the root `tsconfig.check.json` lists, the renderer
tests included, in about 3 seconds. `main` and `packages/runpane` are checked
through their `tsconfig.check.json`, because TypeScript 7 has no
`moduleResolution: node`. `pnpm build:main` compiles with TypeScript 7 too
(`main/tsconfig.build.json`); `typescript` 5.x still builds `packages/runpane`,
and editors use it. `pnpm typecheck:tsc` runs the previous checkers (TypeScript 7
through the `@typescript/native` alias, and 5.x for `main` and
`packages/runpane`) when you want to compare. A new tsconfig joins the
references in the root `tsconfig.check.json`. The repo root has no
`tsconfig.json`: Vite would load one for files outside `frontend/` and follow
its references to tsconfigs (such as `native`'s `expo/tsconfig.base`) that the
frontend-only install of the PWA preview deploy lacks.

To test approvals' timers without waiting, start a dev build with
`PANE_APPROVALS_STALE_AFTER_MS` (3 days), `PANE_APPROVALS_PUSH_AFTER_MS` (about
90 seconds) or `PANE_APPROVALS_RELAY_AFTER_MS` (10 minutes).

- `pnpm --filter main test` runs Vitest in watch mode; use `exec vitest run`
  for a single pass, as CI does. Main tests live next to the code as
  `*.test.ts`.
- Vitest points `PANE_DIR` at a temporary directory, so unit tests never touch
  your real data. They do still see your shell environment: with
  `OPENROUTER_API_KEY` set, one main test fails (#721). Unset it for the run.
- Playwright tests live in `tests/*.spec.ts`. Install the browser once with
  `pnpm exec playwright install chromium`. `pnpm test:ci:minimal` runs the
  browser suite CI runs: every spec `playwright.ci.minimal.config.ts` lists,
  with the chat composer specs at a desktop and a phone size. It builds the
  renderer and runs the specs that open the app's own pages on that build
  (`BROWSER_SPECS`). Specs that load a source module in the page (a `/@fs/`
  fixture, a `/src/` store) run on Vite's dev server (`SOURCE_SPECS` and the
  chat composer specs).
- `playwright.ci.stabilizing.config.ts` (browser) and
  `playwright.ci.stabilizing-electron.config.ts` (Electron) list specs that CI
  runs and reports but `CI result` does not wait for, each with the reason in
  its comment. A spec moves back to its required config once that is fixed.
  A failed Electron run uploads its traces and screenshots as the
  `electron-test-results-<suite>-<shard>` artifact.
- `pnpm test:chat-tabs` runs the chat tab journeys: it launches Electron from
  `main/dist` (run `pnpm build:main` first) with the scripted ACP agent, each
  test in its own temporary `PANE_DIR`, and serves the renderer from plain Vite.
  CI runs the specs `playwright.chat-tabs.config.ts` lists, in four shards, with
  `PANE_ELECTRON_E2E=1` so the remote browser and browser auth specs run too.
- A new spec runs only once a CI config lists it: CI fails until it is in
  `playwright.ci.minimal.config.ts`, `playwright.chat-tabs.config.ts`, or the
  `NOT_IN_CI` list in `scripts/ci-test-inventory.mjs` with its reason.
- The tests load the renderer from Vite in Chromium, with a mocked Electron API
  (`tests/electronApiMock.ts`). `pnpm test:ci:minimal` starts Vite alone, on
  `PLAYWRIGHT_PORT` (4521) and the port after it. To
  start Vite, `pnpm test` runs `pnpm electron-dev` on port
  `4521`, which also opens an Electron window against your data directory, so
  set `PANE_DIR` for the run. Don't run two Playwright commands on the
  same port at once: the second can attach to or kill the first one's server.
  Two suites that build the renderer (`pnpm test:ci:minimal`, the WebGL and
  stabilizing configs) can't run side by side in one worktree on any port: both
  write `frontend/dist`.
  Use `PLAYWRIGHT_PORT` to separate them:
  ```bash
  PANE_DIR=~/.pane_test PLAYWRIGHT_PORT=4530 pnpm test -- tests/smoke.spec.ts
  ```
- File editor/preview lifecycle regressions can also run without a dev app or
  daemon: `pnpm exec playwright test -c playwright.file-preview.config.ts`.
  They mount the real components with controlled IPC and replace only Monaco's
  UI adapter, so deferred reads, autosave and preview cleanup execute normally.
- Add Playwright tests for user-visible flows, and mock external services
  where you can.

## Debugging

- Main-process crash traces cite `main/dist/main/src/**/*.js`, not the
  TypeScript source. Build `main/` (`pnpm --filter main build`) and read the
  cited line and column in `dist`. Don't compile a single file on its own: the
  line numbers shift.
- `pnpm perf:scan` runs the dev app with React Scan and prints
  `[render-evidence]` summaries. React Scan never ships in production builds.
- To measure dropped frames while terminal output streams, see the header of
  `tests/terminal-frames.perf.spec.ts`.

Terminal timing diagnostics are opt-in. Set `PANE_TERMINAL_TIMING=1` before
launching an isolated app to log bounded main-process event-loop delay and PTY
write-call durations every ten seconds. In renderer DevTools, set
`localStorage.setItem('pane:terminalTiming', '1')` and reload; read
`window.paneTerminalTiming.snapshot()` for input IPC round-trip, output parsing,
write-to-next-render notification, and renderer event-loop delay. Remove that
storage key and reload to disable. Each metric retains at most 128 numeric
samples and a count; no keystrokes, output, or panel identifiers are captured.
Input round-trip ends when the input handler returns (PTY-host writes may still
be queued), and xterm render notification is not physical display presentation.
These independent intervals do not identify an output chunk as an input echo.
Background browser timer throttling can affect event-loop samples.

### Testing remote clients on a flapping link

`scripts/flapping-link-proxy.mjs` is a TCP proxy that cuts the link on and off
the way a weak cellular or Tailscale path does. Put it in front of an isolated
dev host and point a phone, PWA, glasses or desktop client at the proxy's port
instead of the host's:

```bash
node scripts/flapping-link-proxy.mjs --target 127.0.0.1:HOST_PORT --host 0.0.0.0 --seed 1
```

It prints its port, its seed, and each phase with a timestamp:

- **UP** (20-60 s): bytes pass untouched, including SSE streams and WebSocket
  upgrades.
- **DOWN** (5-80 s): open connections stay open but no bytes move either way,
  and new connections are accepted but never reach the host. The client sees a
  hang, not an error.
- **REFUSING** (1 s after each DOWN): new connections are reset. A drop shorter
  than 15 s then delivers the held bytes on the old connections; a longer drop
  resets them.

`--seed` repeats a schedule. `--scale 0.1` runs every duration ten times faster.
`--up`, `--down` (ranges in seconds), `--long-drop` and `--refuse` change the
defaults. `--latency 50` adds a 50 ms round trip in every phase, in order and
across drops, plus one more before a new connection's first bytes (its TCP
handshake). It doesn't model TLS, which a Tailscale or HTTPS route pays 1-2
more round trips for, nor jitter or bandwidth. Tests import `start()` from the
script and drive the phases with `forceDown()` and `forceUp()`, and read the
bytes it carried with `bytes()` and when it last delivered with
`lastDelivered()`; see
`scripts/flapping-link-proxy.test.mjs`, run by `pnpm test:flapping-proxy`.

### Measuring another machine's Sessions on one computer

`pnpm test:remote-switch` runs two isolated Panes from `pnpm build:main` (each
with its own data folder, Electron profile and HOME; Workspaces off, and
Tailscale off through `PANE_DISABLE_TAILSCALE=1`, so neither probes your real
machines) and links them through the proxy: the host serves its remote API on
`127.0.0.1` with a paired token, and the desktop saves it as a computer whose
only route is the proxy (`tests/remoteRig.ts`). Chats run the scripted agent.
It reports how long Enter on the host's Session takes to move the window and
show the chat, the bytes over the link per open and per idle minute, arrow-key
cursor moves at 30 key repeats a second (idle, and while a switch is in
flight), and when a cut link shows as offline.
Run `pnpm build:frontend` first. `REMOTE_SWITCH_RTT_MS` sets the latency
(default 50), `REMOTE_SWITCH_OPENS` and `REMOTE_SWITCH_IDLE_MS` the samples.
From a Pane terminal, unset `BROWSER` first: it points into your real `~/.pane`,
and the isolation check refuses to start.

### Testing a Session move on one computer

A Session move normally reaches the other machine over Tailscale. To move one
between two isolated dev instances on one computer, give each its own
`PANE_DIR` and `HOME` (see [Running a dev build safely](#running-a-dev-build-safely)),
and start the source with `PANE_MOVE_TEST_PEERS`, a JSON list naming the
target and its Pane folder:

```bash
PANE_MOVE_TEST_PEERS='[{"name":"robert-b","paneDir":"/tmp/pane-b/pane"}]' PANE_DIR=/tmp/pane-a/pane HOME=/tmp/pane-a/Users/alice pnpm dev
```

The target then appears in **Move to machine…**, and the move reaches it
through its daemon socket under that folder, never the network. Start the
target with `PANE_MOVE_TEST_PEERS` too (naming the source, so you can also move
back): a dev build that has test peers handles the move's incoming calls as
remote commands, the way they arrive over Tailscale, so it hits the same checks
as a real move. Packaged builds ignore the variable. Profile sync uses the same peers, so three
instances that name each other in `PANE_MOVE_TEST_PEERS` sync profiles among
themselves.

## Code Style

- TypeScript throughout; no explicit `any` (use a specific type, or `unknown`
  with narrowing).
- `pnpm lint` runs Oxlint, the boundary-decoder conformance check, the
  agent-facts check and Knip; `pnpm lint:code` runs all but Knip. Blocking lint
  is the floor for new code. See [docs/lint/oxlint.md](docs/lint/oxlint.md) and
  [docs/lint/anti-slop.md](docs/lint/anti-slop.md). Review checks that need
  judgment are in [docs/lint/decision-lints.md](docs/lint/decision-lints.md).
- Two-space indentation. `camelCase` for variables and functions, `PascalCase`
  for React components and types, `kebab-case` for other filenames.
- There is no formatter; follow the surrounding code. The pre-push hook
  (`scripts/pre-push.mjs`) runs Oxlint, the agent-facts and boundary-decoder
  conformance checks and the type check on what you push.

## How Pane reports errors

Every failure, refusal, skip or fallback tells a person or an agent what
happened, why, what changed, and what to do next.

- `message` is sentences: what happened, the underlying reason (quoted, not
  replaced), and what was or was not changed ("Nothing was changed.", "The
  Pane was kept."). `next` is the step to take: the exact command or setting.
- When a destructive step is unsure, keep the data and say so.
- Main and daemon handlers throw `PaneError(code, message, next)` from
  `shared/paneError.ts`; `reasonOf(error)` quotes a cause inside a sentence.
  The daemon socket and HTTP API send `{ code, message, next }`. Electron IPC
  keeps only text, so the renderer gets `Error [<code>]: <message> Next: <next>`;
  `ipcErrorCode` reads the code back and `ipcErrorMessage` shows the rest.
- The `runpane` CLI throws `RunpaneError` (`packages/runpane/src/errors.ts`)
  and prints every failure one way: the message and a `Next:` line on stderr,
  and with `--json` also `{ "ok": false, "error": { "code", "message", "next" } }`
  on stdout, exit 1. MCP tools return the message, `Next:` and `Code:` lines.
- A fallback that changes behavior says so in its result, for example with a
  `reason` field.
- The renderer shows a reason without Electron's "Error invoking remote
  method" wrapper (`ipcErrorMessage`, `useErrorStore.showError`), and a user
  action that fails shows an error instead of only logging it.
- Messages never include secrets, tokens or credentials. Paths and ids are fine.

## Making Changes

### Before You Start

1. Check existing issues to avoid duplicates.
2. For significant changes, open an issue first to discuss.
3. Make sure your branch is up to date with `main`.

### Commit Guidelines

- Write clear, concise commit messages in the present tense ("Add feature", not "Added feature").
- Keep commits focused, and reference issues when applicable ("Fix diff flicker, closes #123").

### Pull Request Process

1. Update or delete any doc your change makes wrong (see the docs rule in
   [AGENTS.md](AGENTS.md#docs)).
2. Add tests for new functionality, and make sure `pnpm typecheck`, `pnpm lint`
   and the tests pass. `pnpm check:fast` runs, in a few minutes, the checks
   behind most red CI runs: the type check and lint, the offline markdown link
   check (when [lychee](https://lychee.cli.rs) is installed), the renderer-test
   type check, and the unit tests your branch's changes reach in each workspace
   it changed. Run it before you push; it does not replace CI.
3. If you added or updated dependencies, run `pnpm run generate-notices` and
   commit the updated `NOTICES` file.
4. Open the pull request with a clear description, linked issues, the commands
   you ran, and screenshots for UI changes.

CI runs typecheck, lint, a markdown link check, unit tests on Linux and
Windows, and the Playwright smoke suite. CI retries nothing: a test, link
check or download that fails once fails the run. A flaky test is a bug to fix
in its own PR. `Repeat Changed Tests` runs the test files your PR adds or
changes 10 times (fewer when 10 would take over 12 minutes; the job summary
says how many), so a new flaky test fails on your PR. It leaves out specs that
launch Electron. To run it on your branch's commits:
`REPEAT_BASE=origin/main node scripts/repeat-changed-tests.mjs unit` (or
`browser`). React Doctor also comments on new React
findings in `frontend/`; it is advisory. To see its findings before you push:

```bash
pnpm exec react-doctor frontend --scope changed
```

Maintainers attach PR screenshots by uploading them to the `pr-assets-2` release
(`gh release upload pr-assets-2 <file> --clobber`, named
`pr-<number>-<name>-<hash>.png`) and linking the release download URL.
The older `pr-assets` release is full (GitHub allows 1,000 assets per
release); images already there keep working.

Releases, CI and deploys are covered in [RUNBOOK.md](RUNBOOK.md).

### Merging

A pull request is ready to merge when `CI result` is green and its review is
done. Watch only the required check (`gh pr checks <number> --required`; a PR
based on another branch has no required checks, so watch its `CI result`
check by name until it targets `main`). `CI result` waits for every
`Code Quality` job, Markdown Links included. The other workflows' checks
(Native Android Build, Native OTA Updates, Native Runtime, React Doctor, Notes
Native QA, the package builds) are advisory: look at them when they fail, but
they never hold a merge.

A single pull request is squash-merged.

A stack (each pull request based on the one below) is merged bottom-up with
**Create a merge commit**, never squash, and nothing is rebased between merges:

1. Before the first merge, bring the stack up to date once: each branch must
   contain the final head of the branch below it. If one does not, merge the
   branch below into it, bottom to top in one pass, and let CI run on all of
   them at the same time. Never rebase or force-push a branch another pull
   request is based on.
2. Merge the bottom pull request with a merge commit.
3. Point the next one at `main` (`gh pr edit <number> --base main`; branches
   are not deleted on merge here, so GitHub does not do it). Its diff now shows
   only its own commits, and the green `CI result` on its head still counts.
   Do not rebase or push it.
4. Merge it with a merge commit, and repeat up the stack.

When the merge queue is on ([RUNBOOK.md](RUNBOOK.md#merge-queue)), every
merge above, a stack's included, adds the pull request to the queue instead
(`gh pr merge <number>` does this too). It reaches `main` only after `CI result`
passes on the merge group, which runs every `Code Quality` job, and the queue
uses its own merge method in place of the one named above.

Agents merge only when the person asks for that pull request.

### Manual Testing

Test UI and packaging changes in a packaged build for your platform
(`pnpm build:mac`, `pnpm build:linux:x64` on x64 Linux,
`pnpm build:linux:arm64` on ARM64 Linux, or `pnpm build:win:x64`; output in
`dist-electron/`). Packaging builds the `pane-direct` helper (`direct/`) with
Rust (https://rustup.rs); without cargo, a local package leaves it out and
warns, and direct paths stay off. The x64 Linux build scans
native modules with `objdump`
(from binutils) and fails if one needs a CPU newer than generic x86-64; if your
compiler defaults higher, export `CFLAGS` and `CXXFLAGS` as
`-march=x86-64 -mtune=generic` before `pnpm install`. The packaged app can show problems that development mode
hides. Check that you can create a pane, run an agent, use git operations and
run scripts, and that settings persist after a restart.

## Reporting Issues

When reporting issues, please include:
- Pane version
- Operating system
- Steps to reproduce
- Expected vs actual behavior
- Screenshots if applicable
- Relevant error messages

## Feature Requests

We love hearing ideas for new features! When suggesting features:
- Explain the use case
- Describe the expected behavior
- Consider how it fits with existing features
- Be open to discussion and alternatives

## Code of Conduct

### Our Standards

- Be respectful and inclusive
- Welcome newcomers and help them get started
- Accept constructive criticism gracefully
- Focus on what's best for the community
- Show empathy towards others

### Unacceptable Behavior

- Harassment or discrimination
- Trolling or insulting comments
- Public or private harassment
- Publishing others' private information
- Other unprofessional conduct

## Questions?

Feel free to:
- Open an issue for questions
- Join discussions in existing issues
- Reach out to maintainers

## License

By contributing, you agree that your contributions will be licensed under the AGPL-3.0 License.

Thank you for contributing to Pane! 🎉

### Native rebuild scope

`pnpm electron:rebuild` uses `--only better-sqlite3-multiple-ciphers` to avoid
rebuilding unrelated transitive modules such as `msgpackr-extract`.
`@lydell/node-pty` uses prebuilt N-API binaries and needs no Electron rebuild.
The rebuild targets the host architecture. Use `pnpm rebuild
better-sqlite3-multiple-ciphers` for Node tests, then `pnpm electron:rebuild`
before running Electron again; only one ABI can be installed at a time.

For native update/reconnect QA, set `PANE_DISABLE_OS_INTEGRATION=1` as well as an isolated `PANE_DIR` and `--user-data-dir`. This disables login-item, URL-protocol, MCP-registration, and managed home-skill writes (including removal when the setting is off). It does not stop Tailscale discovery: a test build on a Mac with Tailscale still lists and probes your real machines unless `PANE_DISABLE_TAILSCALE=1` is set too, which makes the app and both `runpane` CLIs (npm and Python) find no Tailscale (`tests/isolatedPane.ts` sets both). Use an isolated app/install target; it does not make a real user installation a safe test target. Close every test app and supervisor after collecting evidence.

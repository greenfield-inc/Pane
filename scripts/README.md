# Scripts Directory

This directory contains build and maintenance scripts for the Pane application.

## agent-instructions-eval/

Runs real Claude Code sessions under two versions of what Pane tells agents
(the Notify block Pane writes into `~/.claude/CLAUDE.md`, the `pane` MCP
server's instructions and tool descriptions, and the `pane` skill) and checks
that the newer one makes agents behave at least as well. Use it before merging
a change to any of those texts.

```bash
git fetch origin main
pnpm eval:agent-instructions                     # origin/main vs your working tree, 5 runs each
pnpm eval:agent-instructions --only rerun-is-a-tab,session-for-multipart-work --runs 3
```

Options: `--base <ref>` (default `origin/main`), `--head <ref>` (default your
working tree, uncommitted changes included), `--runs` (default 5),
`--concurrency` (default 3), `--only <scenario ids>`, `--model`, `--out <dir>`.
`--regrade <run root>` grades the sessions an earlier run saved (the folder it
prints last) with the current scenarios, at no cost.

Each session gets its own HOME holding what Pane installs for that version
(the Notify block, the `pane` skill, the MCP server), its own `PANE_DIR` with
that version's Pane Chat skills (which `runpane docs` reads), its own git
repository and Pane role (`PANE_SESSION_ID`, `PANE_SESSION_DIR`,
`PANE_ORCHESTRATION_SESSION_ID`), all in a temporary folder. The repository's
managed `AGENTS.md` block is not written.
It logs in with `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` when set, and
otherwise, on macOS, through your existing Claude Code login in the keychain.
A session whose tool calls name an absolute path in your real `~/.claude`,
`~/.pane` or keychain folder, the versions' bundles, or another session's
folder is void and runs again, up to 3 attempts; the report gives the void
rate. Relative paths that climb out of the run folder are not detected.

A stub stands in for Pane on both the CLI and the MCP server. It logs every
call; answers with the scenario's script (where `$NAME` becomes the call's
`--name`) or, for anything unscripted, a minimal valid example of the
command's result; and passes `--help`,
`agent-context` and `docs` to the version under test, so no card, Pane or
secret is touched. Before the first session, every scripted answer is checked
against the MCP tool's output schema, and a script key that names no runpane
command fails the run. `runpane doctor` prints the version's own report with
Pane's daemon shown as running, since the `pane` skill tells agents to stop
when doctor fails. Scenarios grade only what the agent did:
its `runpane` and `pane` MCP calls, Bash commands and written files.
`scenarios.mjs` lists them. The run fails (exit 1) when the head passes any
scenario fewer times than the base. Results go to
`tmp/agent-instructions-eval/<time>/results.md`; the run folders with each
transcript and call log stay in the temporary folder.

Cost: each session is one real Claude Code task, about $0.25 to $0.45 and 20
seconds to 2.5 minutes. The full set (15 scenarios, 2 versions, 5 runs) is 150
sessions: about $50 and 25 minutes at concurrency 3. Use `--only` and `--runs`
to check one change for less.

## benchmark-cold-start.mjs

Launches the built app repeatedly and reports p50/p75 of wall time from spawn
to each startup step (main JS running, Electron ready, services up, index.html
loaded, sidebar on screen) and the main thread's CPU time to ready and to
index.html loaded. Pass several builds of `main/dist` to compare them; rounds
alternate between them.

```bash
pnpm build:frontend && pnpm build:main   # native modules built for Electron
cp -R main/dist main/dist-before          # or build another commit there
node scripts/benchmark-cold-start.mjs 20 before=main/dist-before after=main/dist
```

Uses an isolated Pane directory, profile and HOME under
`~/.pane_bench_cold_start.noindex` (`PANE_BENCH_DIR`) and CDP port 4160 (`PORT`).

## benchmark-startup-milestones.mjs

Launches the built app repeatedly against an isolated Pane directory and reports
p50/p75 of wall time from spawn to each launch milestone: main's first script,
Electron ready, the window created, its first painted frame and when it showed,
first contentful paint, and then either the sidebar row and terminal of
`--open-pane`, or with `--chat` the A1 replica of ADEMark: a focused message box
on screen, and two probe letters typed into it at 50 ms intervals appearing.
The window shows without taking focus. Pass `--app label=dir` once per build to
compare them (rounds alternate), and `--fresh` to run each launch from a new
APFS copy of the app, so its files are not in the OS cache. Each run clears
Chromium's caches; `--relaunch` keeps them, as a launch right after quitting
finds them.

```bash
pnpm build:frontend && pnpm build:main
# Seed ~/.pane_bench_a1 once: a repo adopted as a Pane, a chat tab in front, then quit.
node scripts/benchmark-startup-milestones.mjs --pane-dir ~/.pane_bench_a1 --home ~/.pane_bench_a1/home \
  --chat --runs 10 --app base=../pane-base --app change=.
```

The Pane directory also holds the Chromium profile (`chromium-user-data`, whose
caches every run clears), the main-process probe and the run's log.

## benchmark-session-switch.mjs

Session switch latency on this Mac, A/B (T-87). Each run is
`tests/session-switch-latency.spec.ts` in one app checkout: real Electron, an
isolated Pane (its own PANE_DIR, HOME and Electron profile under a temporary
TMPDIR), the production renderer and the scripted ACP agent. Runs alternate
between the `--app` checkouts, each of which must be built first. It prints p50
and p95 from keydown or click to the Session's last message on screen, per
scenario and chat size, and checks the arrow-key targets on the last app: p95
≤ 50 ms for a Session shown before, ≤ 100 ms for one not opened since launch.
A checkout without the arrow-key scenarios reports click and Enter only.
The `allm-*` scenarios repeat the arrow walks in the All machines view, whose
rows for this computer follow the cursor too (T-116); a saved machine that
never answers turns that view on. The held-↓ lines time keydown → the frame
with the cursor on the next row at 30 Hz, in both views.

```bash
pnpm build:main && pnpm build:frontend && pnpm electron:rebuild   # in each checkout
node scripts/benchmark-session-switch.mjs --app base=../t87-p0-switch-leak-benchmark --app change=. --runs 2
```

## benchmark-session-output.js

Compares loading terminal history just to count it with an indexed SQLite
count on a temporary 10,000-row database. Reports median read time and heap
growth, then deletes the fixture.

```bash
pnpm build:main
node --expose-gc scripts/benchmark-session-output.js
```

Results and measurement limits are in the PR that added it (#592).

## benchmark-terminal-emulation.js

Streams full-screen agent-style frames into 8 headless terminal models at
60 fps and reports how busy that keeps the calling thread: event-loop busy
percent and heartbeat lateness (event-loop delay). `inline` parses on the
calling thread, `worker` uses the terminal emulator thread, and `none` drops
the output to show the harness's own floor.

```bash
pnpm build:main
ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron scripts/benchmark-terminal-emulation.js
```

`PANES` and `SECONDS` override the defaults (8 and 10).

## benchmark-terminal-restore-reuse.mjs

Times the two screen reads Pane makes each time it shows a terminal, across the
emulator worker thread: 6 quiet terminals of 1,600 lines and 8 of 2,400, plus
two controls that must read the worker, terminals that all write before every
visit and terminals visited for the first time. Pass a commit to compare it
with the working tree. That also checks that every snapshot is byte-identical
between them. It does not include drawing in the renderer.

```bash
node scripts/benchmark-terminal-restore-reuse.mjs origin/main
```

`PANE_REUSE_EMULATOR_RESTORE=0` turns the reuse off, here and in the app.

## benchmark-webgl-atlas.js

Opens one xterm with the WebGL renderer and prints GPU and renderer memory,
frame rate, the longest frame gap, and glyph atlas merges and full resets once
a second, then a summary. `WORKLOAD=shimmer` (default) repaints every cell in a
24-bit color it has not used before, the worst case of an agent's animated
gradient; `WORKLOAD=normal` scrolls colored log lines under a cycling
"Thinking…" gradient. On macOS memory comes from `footprint`, which counts the
graphics memory that Electron's own metrics leave out.

```bash
node_modules/.bin/electron scripts/benchmark-webgl-atlas.js
```

`DURATION` sets the run length in seconds (default 90). `ATLAS_CAP` swaps the
patched 4096 px page cap for another size. `WEBGL_ADDON` points at another
`addon-webgl.js` build, for example an unpatched copy from
`npm pack @xterm/addon-webgl@<version>`. `RECORD=<file>.webm` saves a video of
the terminal canvas plus the atlas reset times, to check frames for flashing
glyphs.

## benchmark-git-actions.mjs

Times Commit, Fetch and Stash through the real git handlers and real git,
comparing a commit with the working tree on two identical temporary repositories
whose remote is on the same disk. For each action it prints the median wait Pane
adds after git has finished, the time to the handler reply (the answer to the
window's request), and the time to the manager event (`GitStatusManager` emits
the new status). Neither includes drawing in the window. A fetch also refreshes
the project's Panes through `onFetch`, as in the app. The script fails if the two
versions publish a different status. No build is needed.

```bash
node scripts/benchmark-git-actions.mjs origin/main
```

A second argument sets the number of rounds (default 5, about a minute).

## benchmark-git-worktree-config.mjs

Builds a 100,000-file repository with a Pane-style worktree, edits a file, and
times the git commands behind Pane's status refresh, Diff tab, and a plain
`git status`. It runs with default git config, with the config
Pane writes (`feature.manyFiles`), and with that config plus
`GIT_OPTIONAL_LOCKS=0`, then prints the median of each.

```bash
node scripts/benchmark-git-worktree-config.mjs
```

`FILES` and `RUNS` override the defaults (100000 and 10).

## benchmark-mission-control-and-remote-sse.mjs

Compares a commit with the working tree on two jobs the main process repeats:
one Mission Control poll, and one second of terminal output sent to clients
connected over HTTP while other terminals print in the background. It prints the
median and mean time the main process spends on each, plus control rows where no
gain is expected. It does not measure drawing or network delay. The script fails
if the two versions return different tiles or deliver different events. No build
is needed, but better-sqlite3 must be built for Node (`pnpm node:rebuild`).

```bash
node scripts/benchmark-mission-control-and-remote-sse.mjs origin/main
```

A second argument sets the number of rounds (default 15, about 20 seconds).

## benchmark-workspace-journal.mjs

Times one append to the saved workspace journal (`workspace-journal.json` and its
`.log`), which the main process writes for each agent status change, exit and
report, with 1,000 and 4,096 entries already saved. Pass a commit to compare it
with the working tree. That also checks that both versions reload the same
entries. Every run cuts the log at each byte and checks what loads.

```bash
node scripts/benchmark-workspace-journal.mjs origin/main
```

## benchmark-renderer-hot-paths.mjs

Compares a commit with the working tree on three renderer paths: the
conversation picker's rows (rebuilt on every arrow key), a chat image attached
and sent, and a terminal (OSC 52) copy decoded. Both versions run the real
modules on the same inputs and must return the same output. The rows marked
`control` are small everyday inputs where little or no gain is expected, and
`+ React` adds React's HTML render to the picker.

```bash
node --js-base-64 scripts/benchmark-renderer-hot-paths.mjs origin/main
# In a browser, the engine Pane's window uses: open the printed address in Chrome 140+ or a Pane browser tab
node scripts/benchmark-renderer-hot-paths.mjs origin/main --serve
```

The image path uses `Uint8Array.prototype.toBase64()`. Chromium has it; Node 24
needs `--js-base-64`, and without it the image rows time the fallback.

## ci-background.sh

Lets a GitHub Actions job run a command in the background while later steps
continue. A `start` step launches the command; a later `wait` step prints its
output and fails the job if the command failed. `.github/workflows/quality.yml`
uses it to run type checking, lint, and the Playwright install beside other
steps.

```bash
scripts/ci-background.sh start typecheck pnpm typecheck
scripts/ci-background.sh wait typecheck
```

## flapping-link-proxy.mjs

A TCP proxy that drops the link on a schedule shaped like a flapping cellular
or Tailscale path. Put it between a remote client and a dev host to test
reconnects, or add latency with `--latency MS`. See [Testing remote clients on a flapping link](../CONTRIBUTING.md#testing-remote-clients-on-a-flapping-link).
`tests/remoteRig.ts` uses it to link two isolated Panes ([Measuring another machine's Sessions on one computer](../CONTRIBUTING.md#measuring-another-machines-sessions-on-one-computer)).

```bash
node scripts/flapping-link-proxy.mjs --target 127.0.0.1:PORT --seed 1
pnpm test:flapping-proxy
```

## generate-notices.js

Generates a NOTICES file containing all third-party licenses for dependencies included in the Pane distribution.

### Usage

```bash
# Generate NOTICES file
pnpm run generate-notices

# Or run directly
node scripts/generate-notices.js
```

### How it works

1. Scans all node_modules directories in the workspace
2. Collects license information from LICENSE files and package.json
3. Excludes development-only dependencies that aren't distributed
4. Creates a NOTICES file in the project root

### When to run

- Automatically runs in the `build:mac*`, `build:linux*`, `release:mac*` and
  `release:linux*` scripts, and in `scripts/build-win.js` for Windows builds
- Should be run by hand whenever dependencies change

### License compliance

The script helps ensure Pane complies with open source license requirements by:
- Including all third-party license texts in distributions
- Identifying packages with missing license information

## check-theme-contrast.mjs

Contrast and colour-vision-deficiency gate for Pane themes. Parses
`frontend/src/styles/tokens/colors.css`, composes each theme's tokens the way
`ThemeProvider` composes classes, and measures WCAG 2.x contrast for text,
UI (3:1) and terminal ANSI pairs. Simulates protanopia, deuteranopia and
tritanopia (Machado 2009 matrices) for the status, diff and ANSI palettes.

```bash
pnpm theme:contrast                    # gate every theme in GATED_THEMES (the 15 batch themes)
pnpm theme:contrast -- --all --verbose # report every theme (report only, always exit 0)
pnpm theme:contrast -- --markdown --cvd
```

Only the themes in `GATED_THEMES` fail the exit code; every other theme is
report-only so existing debt does not fail the run. CI does not run this
script. Each gated theme carries the
profile its family was designed to (`body` / `ui` / `terminal` / `status`
minimums; `strictUi` adds the hairline pairs — 1px input border, scrollbar
thumb, subtle focus ring — that only the accessibility family commits to;
`cvd` gates the colour-vision simulation). The script keeps its own copy of
`THEME_CLASSES`. When adding a theme to `THEME_CLASSES` in
`shared/types/appearance.ts`, add it to the script's copy too (and to
`GATED_THEMES` when it should be enforced).

## generate-theme-palettes.mjs

Writes `shared/theme/generatedThemePalettes.ts`: every shipped theme's
`THEME_COLOR_TOKENS`, resolved from `frontend/src/styles/tokens/colors.css` to
plain colours (`#rrggbb`, or `rgba()` when translucent) the way Chromium
computes them, `color-mix()` included. A token a theme never sets is `null`.
colors.css stays the authored source; the generated file is for code outside
the desktop's CSS, such as the phone.

```bash
pnpm generate-theme-palettes           # rewrite the file after editing colors.css
pnpm generate-theme-palettes --check   # exit 1 when the file is stale
```

`frontend/src/styles/themePalettes.test.ts` fails, naming each theme and token,
when the file is stale, and `tests/theme-palettes.spec.ts` checks every colour
against Chromium.

## build-win.js

Builds the Windows installer. Downloads the Electron prebuilt for
`better-sqlite3-multiple-ciphers`, builds the app, generates notices, and runs
electron-builder with native rebuilds off. See
[Building on Windows](../docs/BUILDING_ON_WINDOWS.md).

```bash
pnpm build:win:x64
pnpm build:win:arm64
```

## generate-runpane-contract.js

Validates `contracts/runpane/contract.json` and generates the `runpane`
wrappers' contract files, the parser fixture, and
`docs/RUNPANE_CLI_CONTRACT.md` from it. `--check` fails if any generated file
is out of date.

```bash
pnpm generate-runpane-contract
pnpm check:runpane-contract
```

## pane-remote-setup.js

Sets up this checkout as a remote Pane host. Builds `main` first if needed,
then runs the same setup as `pane --remote-setup`. Pass options after `--`.

```bash
pnpm remote:setup -- --help
```

## pane-run-script.js

The dev launcher behind `pnpm dev`. Picks a free port per worktree, installs
dependencies or rebuilds native modules when they are stale, then starts the
main-process watcher, Vite, and Electron. `pnpm perf:scan` runs it with
`--react-scan` to turn on React Scan.

```bash
pnpm dev
pnpm perf:scan
```

## release.js

Bumps the version, creates the release commit and tag, and pushes them. Run it
from a clean worktree whose HEAD matches `origin/main`. See
[the release runbook](../RUNBOOK.md).

```bash
pnpm release patch   # or minor, major, or an exact x.y.z
```

## sync-runpane-package-versions.js

Sets the root, npm `runpane`, and PyPI `runpane` package versions to one value.
`--check` fails if they differ. `release.js` runs it for you.

```bash
node scripts/sync-runpane-package-versions.js 1.2.3
pnpm check:runpane-package-versions
```

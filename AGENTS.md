# Pane: agent guide

Electron desktop app for running coding agents in parallel git worktrees.
Canonical repo: `greenfield-inc/Pane` (`dcouple/Pane` redirects to it).

## Commands

- Run: `PANE_DIR=~/.pane_test pnpm dev`. Before a push: `pnpm check:fast`, plus
  any other tests your change touches.
- Main tests: `npm rebuild better-sqlite3-multiple-ciphers`, then
  `pnpm --filter main exec vitest run` (plain `test` is watch mode), then
  `pnpm electron:rebuild` before starting the app again.
- Playwright: `pnpm test:ci:minimal` serves the renderer from Vite alone;
  `pnpm test` also launches the app, so set `PANE_DIR`.

## Rules

- Never run `pnpm electron-dev` (its watcher overwrites the bundled preload).
  Never point a dev build, test run or script at your real `~/.pane`, or `rm` a
  `/tmp/pane-daemon-*` glob. Never release, publish, deploy or migrate real data
  unless asked.
- Any launch of Pane or Electron for a test, benchmark or script sets
  `PANE_TEST_NO_ACTIVATE=1`, so it never takes focus from the person's app.
- `PANE_DIR` does not isolate Electron's browser profile: see
  [Running a dev build safely](CONTRIBUTING.md#running-a-dev-build-safely).
- Start programs through `CommandRunner`/`CommandExecutor`, or name the program
  with `main/src/utils/windowsProgram.ts` (never a bare `git` or `cmd.exe`):
  Windows would run a file of that name from the repository.
- Dependencies changed: run `pnpm run generate-notices` and commit `NOTICES`.
  Don't change build targets without discussion.
- Keep the npm and Python `runpane`, `contracts/runpane/contract.json` and the
  Liveness Contract in `skillCacheManager.ts` aligned.
- The full terminal refresh on panel activation is load-bearing: read the
  comment above `TerminalPanel` (`frontend/src/components/panels/TerminalPanel.tsx`)
  first, and keep refits hidden behind its loading overlay (`isRefreshing`).
- UI: theme tokens only; swapping indicators share a fixed-size box; animations
  on one surface share a period.
- Errors: throw `PaneError` (main) or `RunpaneError` (CLI) with a `code` and
  `next`: see [How Pane reports errors](CONTRIBUTING.md#how-pane-reports-errors).
- Merge on `CI result` only; stacks merge bottom-up with merge commits and no
  rebase, and only when the person asks: see [Merging](CONTRIBUTING.md#merging).

## Docs

When a change makes a doc wrong, update or delete it in the same PR. Plans,
briefs and debug handoffs go in the PR description or the tracker, not the repo.
Pane writes the `pane-agent-context` block below
(`main/src/services/agentContextManager.ts`): change that code, never the block.

<!-- pane-agent-context:start -->
## Pane

This repository is used with [Pane](https://runpane.com). Drive it with the CLI or the `pane` MCP server.

Pane: one per feature (one worktree, one branch). Before creating one, find the feature's Pane (`runpane panes list --json`, match the branch) and create one only when none exists. Tab: reviews, review reruns, QA, fixes and follow-ups for a feature go in new tabs in its Pane (`runpane panels create --pane <id>`), never a new Pane or a plain `git worktree`. With the MCP tools, open a tab with `panels_create`, or `agents_start` with `pane`.

When you need the person (a choice, an approval, a short answer), call the `notify` MCP tool (or `runpane notify`) instead of asking in the terminal. If it returns `waiting`, call it again with `resume`; if it returns `unavailable`, ask in the terminal. Claude's own card (AskUserQuestion) is only for a quick question in the chat the person is typing in, about their latest message, that steers only this turn; everything else is an approval card, and Codex and other agents always use one. A worker in a Pane Session (`PANE_SESSION_DIR` set, `PANE_ORCHESTRATION_SESSION_ID` unset) doesn't call `notify`: it reports blocked to its orchestrator with `runpane report --state blocked --question "<question>"`. Its orchestrator relays that card with `runpane notify --relays <item> ...`, the answer goes straight to the worker's tab, and the orchestrator records it with `runpane inbox ack <item> --decision <D-n>`. For an API key, token or password, call `secrets_request` (or `runpane secrets request`), never `ask`; if that returns `unavailable`, ask the person to save it in Pane under Settings > Secrets. For a secret from 1Password, call `secrets_lease` (or `runpane secrets lease`) and wait; on `SECRET_LEASE_ENDED`, run the next step it names.

To free disk or memory, run `runpane machine health` and delete only with `runpane machine cleanup` (a dry run until `--yes`), never `rm`. Put QA roots and test instances in the Pane's scratch folder (`$PANE_SCRATCH_DIR`).

Loops: before `runpane loops create` or `loops update`, read its `--help`. A loop runs while the person is away, so it reaches them only through cards that wait, keeps a ledger so it never repeats itself, and keeps its prompt in a file.

CLI: `npm i -g runpane` (or `npx --yes runpane@latest`), then `runpane doctor --json`. Full command reference: `runpane agent-context --json`.

Devices: the `device_*` MCP tools (or `runpane devices`) open an iOS simulator or Android emulator as a tab in the calling Pane, then drive it. `runpane docs read --doc docs/DEVICES.md` has the rest.

Browser work in Pane: for any work in a web page (opening it, reading a signed-in page, clicking, typing, screenshots, checking your own change), use Pane's browser tools, browser_* or runpane browser. They drive Pane's browser, which is shared with the person and signed in as them. Use another browser tool (Claude in Chrome, Playwright MCP, a Playwright or Puppeteer script, curl on a page that needs sign-in) only when browser_* is unavailable, when it fails twice on the same step, or when the person names that tool. Public pages you only need to read may use web fetch.

MCP: packaged Pane registers a stdio server named `pane` with Claude Code, Codex, and Cursor. Check the connection with `claude mcp list`, `codex mcp list`, or `agent mcp list`. Cursor may ask you to enable `pane` with `agent mcp enable pane`. If tools are missing, add it in the agent's MCP settings: Claude Code `claude mcp add --scope user pane -- npx --yes runpane@latest mcp`; Codex (`~/.codex/config.toml`) table `[mcp_servers.pane]` with `command = "npx"` and `args = ["--yes", "runpane@latest", "mcp"]`; Cursor (`~/.cursor/mcp.json`) uses `mcpServers.pane` with the same `npx` command and args; any other stdio client uses them too.
<!-- pane-agent-context:end -->

# Which Pane tests earn their keep: the map

Branch: `theo/test-purge`. One row per test file in `.pane/prompts/test-map.json`.

## Totals

- Test files: **1270** (1115 unit/integration, 155 Playwright).
- Test cases counted: **16255**.
- Marks: **1242 keep**, **22 trim**, **6 delete**.
- Files marked trim/delete hold **722** test cases; the map does not delete anything yet.

## 40 surest deletions

Test-level cuts from the files marked `trim` or `delete`; a file appears more than once when several of its tests are junk. Whole-file deletions count once.

| # | Sure | File | Test to remove | Why |
|---|---:|---|---|---|
| 1 | 90 | `tests/profiles.spec.ts` | screens (light) | Screenshot-only; skipped unless PANE_PROFILES_SHOTS is set. |
| 2 | 90 | `tests/profiles.spec.ts` | screens (dark) | Screenshot-only; skipped unless PANE_PROFILES_SHOTS is set. |
| 3 | 90 | `tests/profiles.spec.ts` | file viewer screenshots, light | Screenshot-only; skipped unless PANE_PROFILES_SHOTS is set. |
| 4 | 90 | `tests/profiles.spec.ts` | file viewer screenshots, dark | Screenshot-only; skipped unless PANE_PROFILES_SHOTS is set. |
| 5 | 90 | `tests/profiles.spec.ts` | reading column screenshots, light | Screenshot-only; skipped unless PANE_PROFILES_SHOTS is set. |
| 6 | 90 | `tests/profiles.spec.ts` | reading column screenshots, dark | Screenshot-only; skipped unless PANE_PROFILES_SHOTS is set. |
| 7 | 86 | `tests/approval-switch-evidence.spec.ts` | whole file: approval switch: switch (deck) and approval switch: reduced (deck) | Manual PNG/log capture rig, not a CI check. |
| 8 | 86 | `tests/terminal-frames.perf.spec.ts` | terminal streaming holds 120 Hz | Skipped unless PANE_FRAME_HARNESS=1; only logs frame stats and never asserts a frame budget. |
| 9 | 85 | `tests/all-machines.spec.ts` | All machines has Approvals and no Autopilot row (light) | Only checks the removed Autopilot feature stays gone. |
| 10 | 85 | `tests/all-machines.spec.ts` | All machines has Approvals and no Autopilot row (dark) | Only checks the removed Autopilot feature stays gone. |
| 11 | 85 | `tests/anim-evidence-remote.spec.ts` | whole file (8 tests, pwa-key-press through pwa-panel-tab) | Manual video capture rig, not a CI check. |
| 12 | 85 | `tests/anim-evidence.spec.ts` | whole file (8 tests, command-palette-open through title-bar-pill) | Manual video capture rig, not a CI check. |
| 13 | 84 | `main/src/services/__tests__/gitStatusManager.test.ts` | startPolling does not throw | Backward-compatibility no-op that cannot meaningfully fail. |
| 14 | 82 | `main/src/daemon/client/remoteTerminalInput.test.ts` | owns completed malformed invokes as fixture failures without enqueueing them | Tests the HTTP fixture, not Pane behavior. |
| 15 | 82 | `main/src/daemon/client/remoteTerminalInput.test.ts` | rejects unexpected routes as fixture failures rather than invoke bodies | Tests the HTTP fixture, not Pane behavior. |
| 16 | 82 | `main/src/daemon/client/remoteTerminalInput.test.ts` | owns a canceled incomplete invoke without enqueueing it or reporting a parse failure | Tests the HTTP fixture, not Pane behavior. |
| 17 | 82 | `tests/chat-mentions.spec.ts` | screenshots light 900 | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 18 | 82 | `tests/chat-mentions.spec.ts` | screenshots light 360 | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 19 | 82 | `tests/chat-mentions.spec.ts` | screenshots dark 900 | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 20 | 82 | `tests/chat-mentions.spec.ts` | screenshots dark 360 | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 21 | 82 | `tests/chat-questions.spec.ts` | screenshots: the first of two questions (light) | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 22 | 82 | `tests/chat-questions.spec.ts` | screenshots: the first of two questions (dark) | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 23 | 82 | `tests/chat-queue.spec.ts` | screenshots: queue, Send now and the /clear divider (light) | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 24 | 82 | `tests/chat-queue.spec.ts` | screenshots: queue, Send now and the /clear divider (dark) | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 25 | 82 | `tests/chat-status-bar.spec.ts` | screenshots: the status bar and its menus (light) | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 26 | 82 | `tests/chat-status-bar.spec.ts` | screenshots: the status bar and its menus (dark) | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 27 | 82 | `tests/orchestration-sessions.spec.ts` | a Session shows no To-dos tab in its split or its sidebar, though the saved setting is on | Only checks the removed To-dos feature stays gone. |
| 28 | 80 | `main/src/services/usage/usageManager.coverage.test.ts` | whole file (3 tests) | Repeats 'indexes every layout...', 'discovers provider parents...' and 'retains the last successful scan...' in usageManager.test.ts. |
| 29 | 78 | `frontend/src/stores/todosFlag.test.ts` | is off whatever the settings say | Only checks the removed To-dos feature stays gone. |
| 30 | 78 | `frontend/src/stores/todosFlag.test.ts` | is in no Settings page, and searching Settings for it finds nothing | Only checks the removed To-dos feature stays gone. |
| 31 | 78 | `frontend/src/stores/todosFlag.test.ts` | reads no to-dos | Only checks the removed To-dos feature stays gone. |
| 32 | 78 | `frontend/src/stores/todosFlag.test.ts` | opens no To-dos view | Only checks the removed To-dos feature stays gone. |
| 33 | 78 | `frontend/src/stores/todosFlag.test.ts` | T-51: opens no to-do page and reads no to-do's page, and a computer switch reads nothing either | Only checks the removed To-dos feature stays gone. |
| 34 | 78 | `frontend/src/utils/sidebarDock.test.ts` | opens in about 0.22 s and closes faster, in 0.17 s | Restates DOCK_IN_MS and DOCK_OUT_MS, which the types and constants already prove. |
| 35 | 78 | `main/src/utils/commandExecutor.test.ts` | shows that Windows runs the planted programs when Node is asked for them by bare name | Tests Node/Windows process lookup, not Pane code. |
| 36 | 78 | `tests/chat-agents-working.spec.ts` | screenshots: "N working" and its list (light) | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 37 | 78 | `tests/chat-agents-working.spec.ts` | screenshots: "N working" and its list (dark) | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 38 | 76 | `tests/chat-bottom-spacing.spec.ts` | screenshots: the bottom of a chat, working (light) | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 39 | 76 | `tests/chat-bottom-spacing.spec.ts` | screenshots: the bottom of a chat, idle (light) | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |
| 40 | 76 | `tests/chat-bottom-spacing.spec.ts` | screenshots: the bottom of a chat, queue (light) | Screenshot-only; skipped unless PANE_VERIFY_DIR is set. |

## Slowest unit-test files

Each suite was run once with `vitest run --reporter=json`. File time is the JSON reporter wall time (`endTime - startTime`); suites run files in parallel, so the suite wall time is not the sum of file times.

| Suite | Files | Tests | Failed files | Failed tests | Suite wall (s) | Sum of file times (s) |
|---|---:|---:|---:|---:|---:|---:|
| main | 529 | 8524 | 29 | 58 | 387.1 | 4474.1 |
| frontend | 331 | 3547 | 3 | 3 | 20.9 | 60.0 |
| native | 227 | 2564 | 0 | 0 | 23.5 | 46.9 |
| glasses | 10 | 207 | 2 | 2 | 6.3 | 8.2 |

Main logged an Electron `hu.pak` extraction error before the run and had 29 failing files (58 tests); frontend had 3 failing files (3 tests), glasses 2 files (2 tests), native none. The timings include those runs and are a baseline, not a clean-CI claim.

| # | File | Suite | Tests | Status | Seconds |
|---:|---|---|---:|---|---:|
| 1 | `main/src/services/agentFarm/profileSync.test.ts` | main | 31 | passed | 377.89 |
| 2 | `main/src/services/agentFarm/bundledAgentFarm.test.ts` | main | 48 | passed | 249.37 |
| 3 | `main/src/ipc/runpane.test.ts` | main | 471 | failed | 237.71 |
| 4 | `main/src/services/git-operation-arguments.test.ts` | main | 21 | passed | 187.22 |
| 5 | `main/src/services/agentFarm/profileEditor.test.ts` | main | 25 | passed | 184.45 |
| 6 | `main/src/services/chatTabs/manager.test.ts` | main | 113 | failed | 179.86 |
| 7 | `main/src/services/__tests__/archiveCleanupManager.test.ts` | main | 38 | failed | 177.09 |
| 8 | `main/src/ipc/notify.chatTurns.test.ts` | main | 33 | failed | 172.87 |
| 9 | `main/src/services/listeningPorts.test.ts` | main | 21 | failed | 157.42 |
| 10 | `main/src/services/skillCacheManager.test.ts` | main | 25 | failed | 111.37 |
| 11 | `main/src/services/__tests__/gitDiffManager.test.ts` | main | 22 | passed | 109.75 |
| 12 | `main/src/services/__tests__/worktreeBaseRefresh.test.ts` | main | 10 | failed | 109.58 |
| 13 | `main/src/services/chatTabs/relaunch.test.ts` | main | 12 | failed | 107.89 |
| 14 | `main/src/services/sessionMove/gitSnapshot.test.ts` | main | 13 | failed | 97.91 |
| 15 | `main/src/services/taskQueue.creation.test.ts` | main | 32 | passed | 89.22 |
| 16 | `main/src/services/sessionMove/importer.test.ts` | main | 33 | passed | 73.72 |
| 17 | `main/src/services/orchestrationSessionManager.test.ts` | main | 258 | failed | 72.53 |
| 18 | `main/src/services/gitArguments.test.ts` | main | 11 | passed | 67.33 |
| 19 | `main/src/utils/commandExecutor.test.ts` | main | 78 | passed | 64.88 |
| 20 | `main/src/services/terminalCommandTab.test.ts` | main | 17 | failed | 60.90 |

## Sample check

I checked 30 rows myself against the tests and their source: all 7 deletes, 8 trims, and 15 keeps. **3 of the 30 were wrong.**

- `main/src/ipc/todos.test.ts` was marked delete. It tests the public runpane/app command surface and exact compatibility errors for older callers, so it is now keep.
- `main/src/services/workspaceJournalPersistence.test.ts` was marked trim. Its old-journal test also proves valid entries survive and unknown kinds throw, so it is now keep.
- `main/src/services/setupTransfer.test.ts` was marked trim. Its old-Chat and old-Profiles fixtures protect imports from released Panes, not just removed-feature absence, so it is now keep.

Pattern fix: I re-read every row the subagents marked `trim` or `delete` and restored tests with public-CLI, data-preservation, upgrade or other live assertions. Besides the three sample rows, this changed `main/src/services/sessionWorkspace.test.ts`, `main/src/services/skillCacheManager.test.ts` and `main/src/services/workspaceJournal.test.ts` to keep. The remaining trim/delete marks are duplicates, framework/fixture checks, literal-constant checks, capture/screenshot-only tests, or tests whose only point is that a removed feature is still gone.

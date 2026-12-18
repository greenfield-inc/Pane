# Oxlint

Oxlint is Pane's only linter. `pnpm lint:code` runs it with `.oxlintrc.json`
over the whole repository, then the boundary-decoder conformance check and the
agent-facts check. `pnpm lint` adds Knip.

`pnpm lint:ox` (`scripts/oxlint.mjs`) splits the files `git ls-files` lists
into up to four groups and runs one Oxlint process per group. Oxlint runs the
anti-slop rules on one JavaScript thread per process, so a single process
leaves the other cores idle. Arguments after it reach every process, and each
process prints its own report.

## Suppressions

A suppression is written
`// oxlint-disable-next-line <plugin>/<rule> -- <reason>` (or `-line`, or a
block `/* oxlint-disable ... */`). Three checks keep them honest:

- `pane/lint-disable-hygiene` fails on an `eslint-disable` comment, which
  Oxlint would obey, and on an `oxlint-disable` comment with no ` -- <reason>`.
  Use the rule's Oxlint name: `react/exhaustive-deps`,
  `typescript/no-require-imports`, `eslint/no-console`.
- `unicorn/no-abusive-eslint-disable` fails on a suppression that names no
  rule.
- `scripts/oxlint.mjs` passes
  `--report-unused-disable-directives-severity=error`, so a suppression that
  no longer suppresses anything fails the run. Delete it.

`scripts/lint-disable-hygiene.test.mjs` tests all three on fixtures.

## What is on

`.oxlintrc.json` turns on every Oxlint category except `nursery`
(`correctness`, `suspicious`, `perf`, `pedantic`, `restriction`, `style`) for
the `eslint`, `typescript`, `unicorn`, `oxc`, `react`, `jsx-a11y`, `promise`,
`node`, `vitest` and `react-perf` plugins, plus the 15 anti-slop
rules ([anti-slop.md](anti-slop.md)) and Pane's own rules (below). Every rule is an error except the two
renderer warnings below.

A rule is `off` in the `rules` block only when the code does not pass it yet.
To turn one on, fix its findings and delete its `off` line. An Oxlint upgrade
that adds a rule to one of these categories turns it on: fix the findings, or
add it to the `off` list with its reason below.

Rules with options or a narrower scope:

| Rule | Where | Setting |
| --- | --- | --- |
| `eslint/no-unused-vars` | everywhere | names starting with `_` and rest-sibling omissions are allowed |
| `eslint/prefer-const` | everywhere | a variable a closure reads before its one assignment may stay `let` |
| `jsx-a11y/no-static-element-interactions` | everywhere | checks `onClick` only |
| `typescript/no-require-imports` | `frontend/src`, `main/src`, `packages/runpane/src` | error |
| `eslint/no-console` | `frontend/src` | `console.warn` and `console.error` allowed |
| `react/exhaustive-deps` | `frontend/src` | warning |
| `react/only-export-components` | `frontend/src` | warning, constant exports allowed |
| `pane/no-discarded-ipc-result`, `pane/require-ime-safe-keydown` | `frontend/src`, tests excepted | error |
| `pane/no-bare-windows-spawn` | `main/src/**/*.ts`, tests and 20 listed files excepted | error |
| `pane/require-outbound-timeout` | `main/src`, `shared/remoteClient`, `packages/runpane/src`, `packages/pane-cloud-contract/src`, `glasses/src`, `frontend/src`, tests and 2 listed files excepted | error |
| `pane/require-pane-error` | nine folders of `main/src`, tests excepted | error |

Legacy octal literals (ESLint's `no-octal`) and `\8`/`\9` escapes are parse
errors in TypeScript and ES modules, so Oxlint reports them without a rule.
Plain CommonJS scripts are not checked for them. `eslint/no-irregular-whitespace`
does not look inside comments or regular expression literals.

## Pane's own rules

`tools/oxlint/pane` is a JS plugin, like anti-slop, for rules specific to this
codebase: `pane/lint-disable-hygiene` ([Suppressions](#suppressions)),
`pane/no-bare-todo-number`, which `scripts/todo-key-lint.test.mjs` tests on
fixtures, and six [rules from review comments](#rules-from-review-comments).

`pane/no-bare-todo-number` (T-51): every machine numbers its own to-dos T-1,
T-2 and so on, so two machines each have a T-28. The rule fails when a bare
to-do number (`x.todo.number`, `x["todo"]["number"]`, `x.todoNumber`,
`x.todo_id`, or `todo.number` for a `todo` destructured from a row, as in
`({ todo }) => todo.number`) is compared with `===`, `!==`, `==` or `!=`,
looked up with `includes` or `indexOf`, or used as a Map, Set or record key.
Compare and key by a `TodoKey` from `shared/todoKey.ts` instead, the one file
the rule skips. Showing a number (`` `T-${n}` ``, `todoRef(n)`), passing it
on, and checking it against `null` or `undefined` are allowed. The rule reads
names, not types: a plain `todo` variable (main's own to-do records) is not
checked.

The rule is on everywhere, tests included, and no override turns it off
(`scripts/todo-key-lint.test.mjs` checks the repository config). Where a
comparison is on one machine's to-dos by construction, the line carries
`// oxlint-disable-next-line pane/no-bare-todo-number -- <reason>`. Today
those are in main's to-do service (`main/src/services/todos`,
`main/src/ipc/todos.ts`), which reads only this machine's database, in its unit
tests, and in Playwright mocks and specs that serve or run one machine.

### Rules from review comments

Each of these rules fails on a mistake reviewers caught by hand in several of
the pull requests #1445 to #2021. `scripts/pane-lint-rules.test.mjs` runs each
one on the reviewed code and on its fix. Mistakes that need judgment instead of
syntax are written up as review checks in
[decision-lints.md](decision-lints.md).

| Rule | Fails on | Write instead | From |
| --- | --- | --- | --- |
| `pane/no-file-url-open-external` | `openExternal` given a `file:` URL, as a string, a template or a `const` holding one. Main opens only http, https and mailto links (`toExternalUrl`), so nothing opens. | `openLocalPage` for an `.html` page, `app:showItemInFolder` to show a file | #1911, #1806 |
| `pane/no-discarded-ipc-result` | `window.electronAPI.openExternal(...)` or `openLocalPage(...)` under `void` or as a statement of its own. Main answers `{ success: false, error }` or rejects, and both are dropped. | `void reportActionFailure('<what failed>', window.electronAPI.openExternal(url))` from `frontend/src/stores/errorStore.ts`, or `await`, `.then` or `.catch` | #1806, #1926, #1928 |
| `pane/no-symlink-following-guard` | `existsSync(p)` guarding `lstatSync(p)` in one `&&`, `\|\|` or `?:` expression, or as the test of the `if` that holds it. `existsSync` is false for a dangling link, so the guard is skipped and the next write creates the link's target. | `lstatSync` alone, with `ENOENT` read as absent | #1694, #1698, #1700, #1713, #1750, #1762, #1905 |
| `pane/require-ime-safe-keydown` | `event.isComposing` on a React key event, where it is always `undefined`, and `event.nativeEvent.isComposing` with no `keyCode === 229` check in the same handler. Safari sends the Enter that commits a composition with `isComposing` false and `keyCode` 229. | `isImeComposing(event)` from `frontend/src/utils/ime.ts` | #1761, #1786 |
| `pane/no-bare-windows-spawn` | `spawn`, `spawnSync`, `execFile` or `execFileSync` from `child_process`, also through `promisify`, given a program name with no folder (`'git'`, `'gh'`, `'powershell.exe'`). Windows runs a file of that name from the working folder first. | `CommandRunner` or `CommandExecutor`, or `windowsProgramToStart`, `windowsSystemProgram` or `windowsCommandShell` from `main/src/utils/windowsProgram.ts` | #1731, #1897, #1996 |
| `pane/require-pane-error` | `throw new Error(...)` | `throw new PaneError(code, message, next)` from `shared/paneError.ts` | #1987, #2002, #2003 |
| `pane/require-outbound-timeout` | `fetch`/`net.fetch` without `signal` (skipping local `data:`/`pane-preview:` URLs and forwarded init wrappers), zero-argument `request.destroy()` inside a `'timeout'` handler, or inline un-cleared `new Promise(..., () => setTimeout(...))` inside `Promise.race` | Pass `signal: AbortSignal.timeout(...)` (or linked `AbortController`), pass an `Error` to `request.destroy(new Error(...))`, and use `withTimeout`/`withTimeoutFallback` from `main/src/utils/withTimeout.ts` or clear timers in `finally` | Stability audit |

`pane/no-file-url-open-external` and `pane/no-symlink-following-guard` are on
everywhere. The other four are scoped:

- `pane/require-ime-safe-keydown` reads a handler as React's when it is
  written in a JSX `onKeyDown`, `onKeyUp` or `onKeyPress` attribute, or its
  parameter is typed `React.KeyboardEvent`, `KeyboardEvent<...>`, or a
  `KeyboardEvent` imported from `react`. A `KeyboardEvent` with no type
  argument and no such import is the browser's, where `isComposing` is real.
- `pane/no-bare-windows-spawn` is on in `main/src/**/*.ts`. It skips programs
  Windows does not have (`ps`, `open`, `osascript` and the rest of
  `NOT_ON_WINDOWS` in the rule), which Pane starts only on macOS and Linux. One
  override turns it off for the 20 files that started `wsl.exe`, `powershell`,
  `taskkill`, `ssh`, `git` or `gh` by bare name when the rule arrived. The list
  only shrinks: the fixture test fails when a listed file no longer has a
  finding, so fixing a file means deleting its line. `scripts`, `tests` and
  `packages/runpane` are not checked: they cannot import
  `windowsProgram.ts`, and the scripts run from a developer's own checkout.
- `pane/require-pane-error` is on in the folders of `main/src` where every
  throw is a `PaneError`: `ptyHost` and, under `services`, `agentChat`,
  `agentFarm`, `autopilot`, `browser`, `loops`, `machineHealth`,
  `restartToUpdate` and `sessionImport`. To add a folder, convert its bare
  throws and add its glob to the override.

Five calls carry
`// oxlint-disable-next-line pane/no-file-url-open-external -- <reason>`: the
"Open with the system app" and "Open its folder" buttons in
`frontend/src/components/autopilot` and the file case of
`openAttachmentOutside` in `TodoAttach.tsx`. Main refuses their `file:` URLs,
and no IPC opens a file with its own app yet. Each now shows the refusal
through `reportActionFailure`.

## Why a rule is off

The `import` plugin is off as a whole. With it on, Oxlint resolves every
import into a module graph before linting, which doubled lint time, and the
type check already rejects missing exports and unresolved paths.

`pedantic`, `restriction` and `style` rules are off where the code follows a
different convention (for example `sort-keys`, `no-magic-numbers`, `curly`,
`func-style`). Adopting one is a codebase-wide rewrite.

The `correctness`, `suspicious` and `perf` rules that are off:

| Rule | Reason |
| --- | --- |
| `react/react-in-jsx-scope` | The renderer uses the automatic JSX runtime. |
| `jsx-a11y/*` (12 rules) | Each fix changes markup or focus behaviour; needs its own UI change. |
| `react/exhaustive-deps`, `react/only-export-components` | Warnings in `frontend/src`, as before; fixing a dependency list changes when an effect runs. |
| `vitest/require-mock-type-parameters`, `no-conditional-expect`, `require-to-throw-message`, `valid-expect`, `expect-expect`, `no-standalone-expect` | Test style; `no-standalone-expect` also reports expectations in hooks and helpers. |
| `unicorn/no-useless-spread`, `no-array-sort`, `no-array-reverse`, `consistent-function-scoping`, `prefer-add-event-listener`, `no-instanceof-builtins`, `prefer-array-find`, `prefer-set-has` | Rewrites that keep behaviour but touch many files. |
| `unicorn/no-new-array` | Reports sized `new Array(n)` used to preallocate results. |
| `unicorn/no-array-fill-with-reference-type` | Reports canvas `context.fill` and read-only fixtures. |
| `unicorn/require-module-specifiers` | Reports `export {}`, which marks a file as a module. |
| `unicorn/require-post-message-target-origin` | Reports `postMessage` on workers and ports, which take no origin. |
| `eslint/no-new` | Reports `new URL(...)` used as a validity check. |
| `eslint/no-await-in-loop` | Most loops are deliberately sequential. |
| `eslint/no-shadow`, `no-underscore-dangle`, `no-unmodified-loop-condition`, `preserve-caught-error` | Naming and error-wrapping conventions the code does not follow yet. |
| `promise/always-return`, `no-callback-in-promise`, `no-multiple-resolved`, `no-promise-in-callback` | Callback-style code that a rewrite to `async` would fix. |
| `typescript/no-extraneous-class` | Static-only classes are part of existing APIs. |
| `react/no-unstable-nested-components`, `no-array-index-key`, `no-object-type-as-default-prop`, `jsx-no-constructed-context-values`, `iframe-missing-sandbox` | Each fix changes rendering; needs its own UI change. |
| `react-perf/*`, `oxc/no-map-spread` | Allocation advice the renderer does not follow; React Compiler territory. |

A Profiler-based render counter is deliberately deferred. Add one with the
first named React subscription/render regression and a component test renderer
that can mount the affected Pane surface; React Scan supplies exploratory
runtime evidence but is not a deterministic unit-test assertion.

# Decision lints

A decision lint is a review check a model runs on a diff. It covers a mistake
reviewers keep finding that no syntax rule can decide, because the answer
depends on what the code around the change does. Each spec below is one
check: the files that trigger it, a rubric that ends in PASS or FAIL, and one
failing and one passing example from a merged pull request.

The mistakes that syntax can decide are Oxlint rules:
[Rules from review comments](oxlint.md#rules-from-review-comments).

These specs are written to be handed to a reviewing agent as its
instructions. Nothing in CI runs them yet.

## How a check runs

1. Take the pull request's diff against its merge base. A spec applies when a
   changed file matches one of its globs.
2. Give the model the spec, the diff, and the whole of each changed file.
3. The model answers `PASS`, or `FAIL` with the file, the line, the rubric
   line that failed, and the scenario that goes wrong. A FAIL without a
   concrete scenario counts as PASS.
4. Unchanged code is out of scope. A check reads it only to judge the change.

The specs came from the review comments on pull requests #1445 to #2021. The
pull requests listed under each spec are the ones where a reviewer raised it.

## 1. Async races and stale results

Runs on: `frontend/src/**/*.{ts,tsx}`, `main/src/**/*.ts`,
`shared/remoteClient/**/*.ts`, `native/src/**/*.{ts,tsx}`

Raised in: #1693, #1698, #1713, #1756, #1777, #1781, #1809, #1886, #1889,
#1899, #1901, #1905, #1928, #1956, #1985, #1987, #2003, #2006

FAIL when the diff adds or changes code where any of these holds:

- State is read, then an `await` runs, then a value built from the earlier
  read is written back, and nothing stops a second caller doing the same in
  between.
- The result of an `await` is applied without checking that the request,
  stream, panel or generation it belongs to is still the current one.
- A stop, close or switch-off can return while an operation it should cancel
  is still awaiting, and that operation then writes.
- A shared timer, lock or pending-set entry is set by a path that may already
  be aborted or superseded.

Otherwise PASS.

FAIL, #1928, `TerminalTakenKeys.tsx`: two "Give back" clicks before the first
save finishes both build their update from the same saved
`config.keyboardShortcutOverrides`. The second map omits the first change, and
the save treats the omission as a deletion, so the first shortcut comes back.

PASS, #2006, `remoteDaemonClient.ts` after the fix: the code checks that the
stream is still current and not aborted after the awaited lookup, before it
arms the shared heartbeat timer.

## 2. Keyboard navigation and focus

Runs on: `frontend/src/components/**/*.tsx`, `frontend/src/services/regionFocus.ts`,
`frontend/src/utils/focusStops.ts`, `native/src/**/*.tsx`

Raised in: #1761, #1776, #1784, #1786, #1789, #1806, #1809, #1866, #1874,
#1879, #1881, #1882, #1889, #1904, #1928, #1930, #1953, #1984

FAIL when the diff adds or changes an interactive control, menu, popover or
dialog and any of these holds:

- A control that is hidden, disabled or not rendered is still a stop for
  arrow keys or Tab.
- Opening it puts focus on an element with no accessible name, or closing it
  does not return focus to the control that opened it.
- A global key listener acts while focus is in a field, a terminal or a
  dialog that owns that key.
- An action that a pointer can reach has no keyboard path.

Otherwise PASS. Composition checks in key handlers are the Oxlint rule
`pane/require-ime-safe-keydown`.

FAIL, #1984, `ArchivedList.tsx`: on a read-only host CSS hides "Delete all"
with `display: none`, but the dropdown still lists it as a control. ArrowDown
keeps trying to focus the hidden button, so the keyboard never reaches the
project rows.

PASS, #1984 after the fix: the dropdown leaves invisible controls out of its
navigation list.

## 3. Tests that pass without the fix

Runs on: `**/*.test.{ts,tsx}`, `**/*.spec.ts`, `scripts/**/*.test.mjs`,
`tests/**/*.ts`

Raised in: #1693, #1731, #1767, #1777, #1786, #1862, #1866, #1872, #1873,
#1878, #1882, #1883, #1980, #1982

FAIL when a test the diff adds or changes meets any of these:

- Reverting the diff's production change would leave the test green.
- Its expected value is computed the way the code computes it, or read back
  from the code under test.
- It asserts only that a mock was called, or that nothing threw, where the
  behaviour has an observable result.
- It finds its subject by a class name or structure the same diff changes,
  instead of by role, label or test id.

Otherwise PASS. A check that cannot tell says so and names the revert to try.

FAIL, #1878, `tests/motion.spec.ts`: two specs found the dialog panel by
`.rounded-modal`, a class the same pull request removed from `Modal`, so they
tested the markup and failed for a reason unrelated to motion.

PASS, #1777: the reviewer ran the new cursor test against the old code, where
it failed as expected: the cursor called `settle` once and the test expected
zero.

## 4. Feature flags that leak when off

Runs on: `main/src/**/*.ts`, `frontend/src/**/*.{ts,tsx}`,
`packages/runpane/src/**/*.ts`, `shared/**/*.ts`

Raised in: #1693, #1694, #1695, #1698, #1713, #1740, #1748, #1750, #1789

FAIL when the diff touches code behind a setting or flag and any of these
holds:

- With the flag off, a code path the diff adds still runs, writes a file,
  changes focus, or shows text that names the feature.
- A fallback or error path reads a cached or start-up value of the flag
  instead of its current value.
- With the flag off, behaviour differs from the base branch.
- No test runs the changed path with the flag off.

Otherwise PASS.

FAIL, #1789, `manager.ts` before the fix: with Profiles turned off, the
failed-load fallback still wrote a divider naming a profile.

PASS, #1695, `terminalActivationFocus.ts`: the modal check runs only with
Profiles on. Off, activation focus is as on `main`, and
`terminalActivationFocus.test.ts` covers the off case.

## 5. Docs, skills, comments and copy that no longer match

Runs on: `docs/**/*.md`, `AGENTS.md`, `CONTRIBUTING.md`,
`main/src/services/paneChatBundle/**`, `packages/runpane/src/**/*.ts`,
`frontend/src/**/*.tsx`

Raised in: #1693, #1868, #1872, #1873, #1878, #1883, #1893, #1901, #1984

FAIL when, after the diff, any of these holds:

- A doc, bundled skill, `--help` text or comment describes behaviour the diff
  changed or removed.
- UI text promises something the code does not do in every case the diff
  allows, such as "only", "always" or "never".
- A command, flag, path or setting named in text does not exist at the diff's
  head.
- The pull request description lists a fix that the diff does not contain.

Otherwise PASS.

FAIL, #1693: the Settings text said that with the switch on, telemetry
appears "only under `<PANE_DIR>/agent-farm/telemetry`". A trusted workspace
could set `telemetry.directory` to another folder, and a real launch wrote
there.

PASS, #1987 after the fix round: the autopilot text was updated in the same
pull request as the behaviour it describes.

## 6. Writes that are not atomic or cannot roll back

Runs on: `main/src/services/**/*.ts`, `main/src/database/**/*.ts`,
`main/src/ipc/**/*.ts`, `packages/runpane/src/**/*.ts`

Raised in: #1693, #1694, #1698, #1700, #1713, #1740, #1748, #1886

FAIL when the diff adds or changes a write and any of these holds:

- A failure between two writes leaves files, rows or records that disagree,
  and nothing restores the earlier state.
- A file a person or agent may have edited is overwritten or deleted without
  first checking that Pane wrote it.
- A destructive step runs before the step that can fail.
- A retry after a partial failure is refused or duplicates work because of
  what the failed attempt left behind.

Otherwise PASS.

FAIL, #1700, skill save before the fix: a failed write left some files of a
new skill on disk, and the retry was refused as a duplicate.

PASS, #1700 after the fix: `save` writes every file or none. On a failed
write, files already written get their old contents back and new files are
removed.

## 7. Remote hosts, read-only hosts and other machines

Runs on: `frontend/src/**/*.{ts,tsx}`, `frontend/src/remote/**`,
`shared/remoteClient/**/*.ts`, `main/src/daemon/**/*.ts`, `main/src/ipc/**/*.ts`,
`native/src/**/*.{ts,tsx}`

Raised in: #1756, #1781, #1907, #1931, #1984, #1987, #1999, #2003, #2009

FAIL when the diff changes state, an action or a view that also exists on a
remote desktop, a read-only host, the web app or the phone, and any of these
holds:

- It assumes a response and its event arrive in order, when they travel on
  separate connections.
- An action is offered where the host is read-only or the file is on another
  machine, or a control the read-only view needs is removed with the ones it
  must hide.
- A list updated in place from an event keeps an order, selection or entry
  that the host no longer has.
- The path that switches machines drops a pending request the diff relies on.

Otherwise PASS.

FAIL, #2003, `BrowserPanel.tsx`: on a remote desktop the save answer can
arrive before its `panel:updated` event, because answers and events use
separate connections. The cleanup forgot the pending save, so the late event
was read as a navigation and sent the tab back.

PASS, #1931 after the fix: the status menu stays reachable on a read-only
host connection, with only its writing actions removed.

## 8. Symbolic links and paths an agent can write

Runs on: `main/src/services/**/*.ts`, `main/src/ipc/**/*.ts`,
`main/src/utils/**/*.ts`, `packages/runpane/src/**/*.ts`

Raised in: #1694, #1698, #1700, #1713, #1750, #1762, #1905

FAIL when the diff reads, writes, creates or deletes at a path inside a
folder an agent can write to (a worktree, a Session folder, a skill folder)
and any of these holds:

- The path, or a folder above it inside that tree, could be a symbolic link,
  and the code follows it.
- Containment is checked on the path as written, without resolving links, or
  is checked and then the path is used after an `await`.
- A new folder is created without the private mode and link check that
  `ensurePrivateFolder` applies.
- A name from an agent or a file is joined into a path without rejecting
  `..` and absolute paths.

Otherwise PASS. An `existsSync` guard in front of `lstatSync` is the Oxlint
rule `pane/no-symlink-following-guard`.

FAIL, #1694, `sessionWorkspace.ts`: the existence check follows links, so a
dangling `PROFILE.md` link passed the regular-file guard and the write created
its target outside the Session folder.

PASS, #1762: the snapshot-first Session folder is created through
`ensurePrivateFolder`, which applies mode 0700 and the link check.

## 9. CLI and protocol compatibility

Runs on: `packages/runpane/src/**/*.ts`, `contracts/runpane/contract.json`,
`main/src/ipc/runpane.ts`, `main/src/daemon/**/*.ts`, `shared/types/**/*.ts`,
`main/src/services/skillCacheManager.ts`

Raised in: #1461, #1736, #1862, #1883, #1923, #1987

FAIL when the diff changes a command, flag, message field or event channel
and any of these holds:

- An older host, CLI or phone app that does not know the new field or flag
  acts as if the request succeeded, and nothing tells the caller.
- A flag or field the caller passed is ignored with no message.
- An update that leaves out an optional field erases the value stored
  before.
- The npm `runpane`, the Python `runpane`, `contract.json` and the Liveness
  Contract disagree after the diff.

Otherwise PASS.

FAIL, #1923: on an older host the new path started the tab without full
access and never said so, and on a current host the model the caller asked
for was ignored with no message.

PASS, #1862 after the fix: updating an approval's questions keeps each
choice's `short` word unless the update replaces it, as single-question
updates already did.

## 10. Shell quoting across platforms

Runs on: `main/src/services/**/*.ts`, `main/src/utils/**/*.ts`,
`main/src/ipc/**/*.ts`, `packages/runpane/src/**/*.ts`, `scripts/**/*.{mjs,js}`

Raised in: #1736, #1748, #1806, #1860, #1886

FAIL when the diff builds a command line, or text typed into a terminal, and
any of these holds:

- A value is quoted for one shell and can reach another: POSIX quotes in
  Command Prompt or PowerShell, or the reverse.
- A path, branch name or message is put into a command string without
  quoting for the shell that will read it.
- The code assumes an agent is listening where a plain shell may be, so text
  meant as a message runs as a command.
- The test builds its expected command with the helper under test instead of
  starting the real shell.

Otherwise PASS. A program started by bare name is the Oxlint rule
`pane/no-bare-windows-spawn`.

FAIL, #1886: `quoteToken` wrote POSIX single quotes around a Windows snapshot
path because it held backslashes. In a Command Prompt terminal those quotes
are literal and a space inside still splits the argument.

PASS, #1736 after the fix: a plain-shell receiver fails the agent-message
check and gets the normal submit path with no reply footer, and the service
test covers that direction.

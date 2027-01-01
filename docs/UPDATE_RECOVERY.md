# Update prerequisites, status and recovery

`runpane update` defaults to the running Pane app and the CLI that received the
command, on the machine where the command runs. A remote host selected in the UI
does not change that target. Use `--pane-only` or `--cli-only` for one component.
When Pane already is the latest release, or newer, it keeps running: an older CLI that
pip or Pane itself installed is updated on its own, and otherwise nothing changes and the
command prints `"phase": "current"`. An older npm `runpane` hands its commands to Pane's CLI, so
update it with `runpane doctor --fix`. A canary counts as equal to the stable release with the
same number; `--version <release>` gets you back to stable.
An update restarts Pane, so while agents work or wait for an
answer, chat tabs included, it fails with `ERR_UPDATE_STOPS_AGENTS`, says how many
there are and changes nothing. The agent that runs the command counts too. Ask the
person, then run it with `--yes`. Without it, agents are counted again right before
Pane stops: if one started meanwhile, the update ends as `failed` with the same message
in `error`, and Pane keeps running. A Pane from before this question cannot report its
chat tabs, so they are not counted there.
The Update button in Settings uses the app's built-in updater instead, and does
not need the prerequisites below; see [Built-in updater](#built-in-updater). When a prerequisite is missing, `runpane update`
hands off to that built-in updater: the running Pane downloads the latest release,
quits and installs it, and the command prints `"mode": "in-app"`. The handoff
skips the checkpoint, snapshot and panel restoration described here, and it
leaves an npm or pip CLI as it was (`cliUpdated: false`). It returns `"phase": "installing"` once the
install starts; with `--wait` it returns `"phase": "complete"` only after the relaunched Pane
reports the new version, and fails with `ERR_UPDATE_IN_APP_TIMEOUT` after 10 minutes. Pinned versions,
`--pane-path`, `--cli-only` and `--dry-run` still report the refusal.
A Pane older than `runpane update` itself (it has no `runpane:update:host`
command) cannot be updated in place or handed off to: the command fails with
`ERR_UPDATE_HOST_UNSUPPORTED`. Update that Pane once with its own updater in
Settings, or quit it and run `runpane install client`; `runpane update` works
from then on.
Run `runpane update --dry-run --json` first to see the executable, data directory,
CLI owner and supervisor capability without starting an update.
When Pane is not running on the machine, for example because a failed update
left it unable to start, `runpane update` installs the requested release
(latest by default) instead, like `runpane install`. On Linux, a missing desktop
socket can also mean a remote daemon is running in another data directory.
When runpane finds a system installation or a managed daemon, it stops before
installing a desktop AppImage.

For a Debian host, download the new `.deb` for the host's architecture, save it
as `Pane.deb`, and run `sudo apt install ./Pane.deb`. For a headless AppImage,
replace the existing AppImage and make it executable. If you use the systemd
user service, run `systemctl --user restart pane-remote-daemon.service`.
Otherwise restart the daemon with its original command and `--pane-dir`.

If even `runpane` fails, see
[Bundled runpane](RUNPANE_BUNDLED_CLI.md#how-it-works) for its fallback to `node`.

## Built-in updater

Packaged Pane on Windows, Linux and signed macOS installs checks for a new
release at launch and every 4 hours and downloads it in the background. When
the download finishes, a **Restart to update** button appears above the sidebar
footer (a blue refresh icon when the sidebar is collapsed). After 5 minutes with
no agent working or waiting for you, no run script running and no worktree being
removed, a toast offers **Tonight**, **Later** or **Restart now**:

- **Restart now** quits Pane the normal way, installs the update and relaunches.
  The next launch resumes every interrupted agent in every project on its saved
  conversation, reopens the Pane that was open and skips the Resume dialog. It
  relaunches each agent with its resume command and types nothing into it. A
  Pane whose agent cannot resume stays interrupted and the toast says so; the
  Resume dialog offers it when it belongs to the active project.
- **Later** hides the toast for 4 hours. The sidebar button stays.
- **Tonight** restarts between 2:00 and 5:00 local time, once nothing has run for
  an hour and the keyboard and mouse have been idle for 30 minutes. Before it
  restarts, Pane also checks every terminal: a dev server or another command still
  running puts the restart off for an hour at a time. To cancel, click the sidebar
  button (now **Restarts tonight**), then **Don't restart tonight**.

While Pane [runs in the background](KEEP_RUNNING.md), where no toast shows, a
downloaded update restarts Pane at night as **Tonight** does, once any **Later** has
run out, and Pane comes back without its window. The Linux AppImage is the exception:
its update waits for you to restart Pane. **Restart to update** in the menu bar or
tray menu does it now.

Clicking the sidebar button while something runs says what is running and offers
**Restart anyway**. A macOS install whose signature cannot be verified downloads
nothing in the background; its button reads **Update available** and opens the
Software Update dialog. Turning off **Settings → General → Check for updates
automatically** stops the checks and the downloads, hides the button and
cancels Tonight.

To test locally, serve a newer build from a generic feed and start a dev build
with `TEST_UPDATES=true UPDATE_SERVER_URL=<feed url>`. The dev build downloads
from that feed and **Restart now** relaunches in place instead of installing.
These test-only variables shorten the timers: `PANE_TEST_UPDATE_IDLE_SECONDS`,
`PANE_TEST_UPDATE_TONIGHT_IDLE_SECONDS`,
`PANE_TEST_UPDATE_TONIGHT_INPUT_IDLE_SECONDS` and
`PANE_TEST_UPDATE_TONIGHT_HOURS` (for example `0-24`).

## Prerequisites

Both the running app and the requested app release must support continuity
protocol 1. No existing 2.4.182 release has the required `continuity.json`
manifest. To bootstrap this feature, install a continuity-capable release with
its normal installer before using this path; installing the CLI alone does not
add support to an older running app. A requested older target without that manifest is refused before shutdown.

Use an account that owns the app and CLI directories, in an interactive login
with launchd (macOS), Task Scheduler (Windows), or user systemd (Linux). The app
must be a packaged macOS bundle, Windows installation, or owned Linux AppImage.
System package installations on Linux require their package manager. App updates
require platform signature verification on macOS and Windows. The official
Windows 2.4.182 installer is unsigned and is refused by this verifier.

Install standalone patched Node 22.23.4+ (22.x), 24.22.1+ (24.x), or 26.12.1+ (26.x) and make it available on PATH to the process
starting the update. The helper copies this runtime before shutdown; Electron
inside the app being replaced is insufficient. npm must also be available when
updating a JavaScript CLI. The supported CLI owners are:

- Pane's managed CLI, normally under `<pane-dir>/bin`; an explicit CLI-only
  update remains selected when an older Pane next starts.
- A writable global npm `runpane` installation in the prefix reported by its
  own npm. Local project packages and npx cache copies are refused.
- The invoking Python environment's writable `runpane` package, with its own
  `python -m pip` available. Virtual environments, including pipx environments,
  and user-site installs are identified by their actual package paths. A pip
  dry run must accept the staged wheel. The Python wrapper also requires the
  continuity engine installed by Pane under the same `--pane-dir`; pip alone
  does not install that engine or Node.

The helper checks directory permissions, data/profile readability and free
space on each affected volume. Windows can exclusively lock live browser-profile
files; their sizes are counted before shutdown, and the snapshot must successfully
read them after clean shutdown before installation is allowed. It stages downloads
before shutting down Pane.

The snapshot holds Pane's own state, not everything in the data folder: every
top-level file (config, databases, journals) and the folders Pane keeps state in
(`PANE_STATE_FOLDERS` in `packages/runpane/src/updateCapacity.ts`). Folders Pane
rebuilds or doesn't migrate (`bin`, `shell`, `projects`, the `agent-adapters`
folder older versions downloaded chat adapters into, and
others in `PANE_UNSNAPSHOTTED_FOLDERS`), git checkouts, and folders Pane does
not know are left out. Preflight lists the last two in `snapshotSkipped`, so a
dry run shows them; back them up yourself if they matter. A test fails when the
code writes a top-level folder that is on neither list.
The Electron profile is copied whole except Chromium's caches (`Cache`,
`Code Cache`, `GPUCache` and the shader caches, `PROFILE_CACHE_FOLDERS`), which
Chromium rebuilds on the next launch.

The CLI that requested an update may be answering a remote
`runpane workspace <machine> exec` through the Pane it is about to stop. The
helper waits up to 60 seconds for that CLI to exit, and 2 seconds more, before
stopping Pane, so the reply with the operation `id` arrives.
A successful dry run checks local prerequisites; it does not download or prove
that the requested release passes artifact verification.

## Status and exit codes

Keep the operation's `id` and use the same `--pane-dir`:

```sh
runpane update --json
runpane update --status <id> --pane-dir <path> --wait --json
```

The status command reads the local journal even while Pane is stopped, provided
the invoking CLI and its runtime can still launch. If the normal command fails
because the app or CLI was damaged, read `<pane-dir>/updates/<id>/status.json`
directly in a text editor. On macOS/Linux, use
`cat "<pane-dir>/updates/<id>/status.json"`; in PowerShell, use
`Get-Content -Raw '<pane-dir>\updates\<id>\status.json'`. Replace the placeholders
with the original data directory and operation ID. This read does not start or
resume an update. If the ID was lost, inspect the directories under `updates`
and match the journal's ID and host with `preflight.json`; do not guess ownership
from timestamps alone. A missing or unreadable journal requires maintainer help.

The command's JSON
object has these fields; this result is documented here and is not currently a
named schema in the agent contract's `jsonSchemas` collection.

| Field | Meaning |
| --- | --- |
| `id`, `host`, `scope`, `version` | Operation identity, local machine, `both`/`pane`/`cli`, and requested or resolved release |
| `phase` | Current stage or terminal outcome |
| `completed` | Stages durably recorded as finished |
| `appUpdated`, `cliUpdated` | Selected component installation finished; neither implies host or panel readiness |
| `hostReachable` | Relaunched host passed version, identity and endpoint/auth checks; false for CLI-only updates |
| `restored` | Per-panel `{panelId, outcome, reason}` records; `resumed`, `preserved`, or `needs-attention` |
| `error` | Failure explanation, when present |
| `updatedAt`, `helperPid` | Last recorded time and acknowledged helper PID; PID presence alone does not prove liveness |
| `statusFile`, `next` | Journal location and command to inspect it again |

Stages are `accepted`, `stage`, `checkpoint`, `stop`, `snapshot`, `install`,
`launch`, `health`, and `restore`. Terminal phases are `complete`, `failed`, and
`needs-attention`. `complete` means all selected components and applicable health
and restoration gates finished; preserved idle/blocked panels are intentional.
`needs-attention` can mean a partially updated installation or individual panels
requiring manual action. Inspect the booleans, completed stages, error and every
panel outcome together.

Exit 0 means the returned status is not a terminal failure. Without `--wait`, it
can still be in progress. `failed` and `needs-attention` return exit 1. Command or
preflight errors also return nonzero. `--wait` has no overall timeout. Ctrl+C stops
the waiting caller, not the independent operation; inspect status before retrying.
There is no supported operation cancellation command. A fresh update runs
preflight before checking locks. If preflight succeeds and another operation
holds the lock, it returns that operation's status instead of starting another
install.
During downtime, preflight may fail before reaching the lock. Use `--status`
(which bypasses preflight), or read the journal directly, to inspect recovery.

## What happens to agent work and drafts

Only a panel recorded as actively working, with an exact conversation ID and a
supported resume command, is eligible to reopen. Built-in launch resolution
covers Claude, Codex, Cursor, native OpenCode, Pi and Antigravity. Antigravity has
an id once it creates or opens a conversation: Pane gives each direct launch its own
`--log-file` and reads the open conversation id from it while `agy` runs, before
saving, and on the next launch. OpenCode requires a recorded
valid `ses_…` selector and an eligible direct launch command; incompatible Session
wrappers or custom-resume settings are refused. Custom commands use their
effective resume profile: an explicit template containing `{sessionId}`, or the
derived profile for a recognized Agent Farm launch. Eligibility and command
construction do not prove history exists or guarantee provider restoration:
`resumed` requires fresh conversation-identity and readiness evidence from the
running harness. An incompatible command or missing evidence yields
`needs-attention`.

Readiness requires an explicit adapter acknowledgment after the harness has
accepted the exact conversation and is usable. The relaunched process receives
a fresh `PANE_UPDATE_RESUME_NONCE`. An adapter may emit one complete line
`PANE_UPDATE_RESUME_READY=<nonce>:<actual-loaded-conversation-id>` only after that
acceptance. The nonce binds the acknowledgment to this launch; an old marker,
wrapper ID line, generic output, startup animation or CLI-ready timeout does not
confirm readiness. Login/trust blockers and command exit prevent success.
Do not print this marker merely because a wrapper started or received a resume ID.

The built-in Claude/Codex/Cursor/OpenCode launch commands do not currently provide
this acknowledgment themselves; Pane has no vendor acknowledgment adapter for
them. Without an instrumented harness adapter and verification of the fresh
challenge plus actual loaded conversation ID, reopening these conversations
reports `needs-attention`; inspect the live panel manually. Custom
reported/generated commands, including Agent Farm, can integrate the same
acknowledgment. A reported conversation ID alone is insufficient. The native QA
adapter proves this protocol with a harmless process, not a vendor login or
conversation acceptance.

Reopening the conversation does not submit the interrupted task again. The agent
may return to its prompt; review it and decide what to send. Idle, completed and
approval-blocked work stays stopped. The updater sends no `continue`, prompt,
queued mutation, or draft input.

A panel the update left stopped starts when you open it, like any stopped panel,
once the update has ended: it finished, its helper process exited, or the
computer restarted since the update last made progress. Its agent reopens on its
saved conversation and nothing is typed into it. While the update is still
running, opening the panel reports that it is waiting for the update; retry when
the update finishes.

Before shutdown, the checkpoint saves each panel's prior state, activity, launch
profile, conversation ID and launch/worktree/Session cwd. Unsubmitted composer
text detected in the terminal prevents automatic reopening. Inspect that panel's
`priorState.screenText`, `initialInput` and `initialInputFile` in `checkpoint.json`
for the saved evidence. Screen text can contain other terminal content and is not
a promise of a complete editable draft. Recover and verify the intended text
manually before submitting anything. Do not share checkpoint files publicly.

## Recovering an interrupted operation

All paths below use the same Pane data directory supplied with `--pane-dir`.
The operation directory is `<pane-dir>/updates/<id>/`:

| File or directory | Purpose |
| --- | --- |
| `status.json`, `preflight.json`, `staged.json` | Progress, original executable/data/profile and CLI paths, staged package/backup paths |
| `checkpoint.json`, `restoration.json` | Prior panel state and durable per-panel launch claims/outcomes |
| `quiesced.json` | Original host's clean-shutdown acknowledgment |
| `snapshot/data`, `snapshot/profile`, `snapshot/complete.json` | Pre-install copy; only the complete marker establishes a finished snapshot |

### Inspecting the supervisor and remaining processes

Use the operation ID from the journal. These commands inspect state; they do
not stop jobs or clear locks:

| Platform | Supervisor and logs |
| --- | --- |
| macOS | `launchctl print "gui/$(id -u)/com.pane.update.<id>"`; read `<operation-directory>/supervisor.log` and `supervisor.plist` for the executable and arguments. |
| Windows | `schtasks /Query /TN "com.pane.update.<id>" /V /FO LIST`; inspect `<operation-directory>/supervisor.xml`. Task Scheduler's History tab or the `Microsoft-Windows-TaskScheduler/Operational` event log may provide execution history if enabled. This adapter does not create a stdout/stderr log file. |
| Linux | `systemctl --user status "com.pane.update.<id>.service"` and `journalctl --user -u "com.pane.update.<id>.service"`; transient units may already have been collected. |

Windows relaunch can also create `com.pane.update.<id>-app`; inspect that task
when present. A completed or missing supervisor is not proof that a child
installer has exited. On macOS/Linux use `ps -axo pid,ppid,command`; on Windows
use `Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine`
in PowerShell. Compare full paths and arguments with this operation's staged
runtime/helper, `staged.json` installer path and `preflight.json` installation.
Check helper children and installer processes separately; a reused PID, generic
process name or stale Task Scheduler result is insufficient. If processes cannot
be attributed confidently, access is denied, or logs contradict the journal,
leave locks and snapshots intact and ask a maintainer to inspect them.

### Recovery steps

1. Read status before starting another installer. If it is progressing, let it
   finish. If it stops progressing, inspect the helper supervisor and logs. A
   missing caller or terminal is expected; a PID alone is insufficient to decide
   the helper is dead. Do not remove locks while any helper/installer is active.
2. For `failed` before shutdown, Pane remains available and the terminal operation
   releases its locks. Correct the reported preflight/staging problem and retry.
3. For `needs-attention` with `hostReachable: true`, open the same installed Pane
   and inspect each panel outcome. Do not replay input whose delivery is unknown.
   Use the panel's normal explicit resume/restart control after reviewing its saved
   conversation and draft evidence. Already resumed panels must not be restarted
   merely because another panel needs attention.
4. If Pane is stopped, use `preflight.json` to identify the exact executable,
   `paneDir` and `userData`. After establishing that no update helper/installer is
   still acting, launch that installation with `PANE_DIR` set to `paneDir` and
   `--user-data-dir=<userData>`. If the executable is missing or damaged, repair
   that same installation with the same or newer compatible official installer.
   Keep the operation directory and snapshot while diagnosing the failure.
5. Never replace a migrated database with the old snapshot while the newer app is
   running. A rollback needs a compatible application and a complete data/profile
   snapshot restored together while all relevant processes are stopped. This
   updater does not automate or validate such a rollback. Get maintainer help
   when compatibility or installer state is uncertain.

An operation releases its locks when it ends `complete` or `failed`, or ends
`needs-attention` after its `install` step completed (for example, a failed
health check or panel restoration). The next `runpane update` also reclaims a
lock left by such an operation. It runs in a new operation directory, so the
old journal, checkpoint and snapshot stay in place while it runs.

## Removing old snapshots

A snapshot is a full copy of Pane's state and Electron profile, and each
operation keeps its own. When an update completes, its helper removes the
operation directory and the previous app copy (for example
`/Applications/Pane.app.before-<id>`) of every earlier operation that has ended
and released its locks, whatever its outcome: once a newer update installed
and passed its health checks, an older snapshot can only restore older data
over a database the new release has migrated. The completed update keeps its
own snapshot and previous app copy, so the newest rollback copy always stays.
An earlier operation that may still have an installer running stays too.

Pane's storage scan removes the same copies. It also removes those of an ended
operation that the running Pane has moved past: Pane is newer than the release
the operation installed or, when it never installed, the release it started
from. That covers a failed `runpane update` followed by the built-in updater,
which keeps no journal. To see and remove them yourself:

```sh
runpane machine cleanup --kind update-snapshot --json
runpane machine cleanup --kind update-snapshot --yes --json
```

See [Machine health](MACHINE_HEALTH.md#what-pane-may-delete).

A `needs-attention` operation that stopped before or during `install` keeps
its locks, because an installer child may still be running. A lock owned by an
operation that has not ended is not reclaimed either. To recover, verify that no
operation-owned helper or installer is running, then move aside only locks whose
`owner.json` contains this exact operation ID. Lock directories are listed in
`preflight.json` as `lockDirectory` and `additionalLockDirectories`. Do not
infer ownership from a reused PID. If recovery of a crashed lock cleanup is
itself interrupted, its persistent cleanup claim also requires manual
inspection; another caller will not steal it or report a new update as
completed. Logout/reboot continuation is not guaranteed.

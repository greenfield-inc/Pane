# Machine health

Pane keeps the disk and memory of every machine it runs on healthy by itself,
the way a phone manages its storage. It watches free disk, memory pressure and
every process it started, removes its own leftovers, and asks before anything
else. Open **Resources** from the gauge icon in the sidebar's top bar, to the
right of the machine switcher.

## What Pane watches

Once a minute Pane samples:

- **Free disk** on each volume that holds Pane's data folder, a project's
  worktrees, or the temp folder.
- **Memory pressure**, from each OS's own signal (below).
- **Every process Pane started**, with its memory and CPU, credited to its Pane
  and tab. A process that left its tab (its parent exited) is still credited
  through the `PANE_SESSION_ID`, `PANE_PANEL_ID` and `PANE_INSTANCE` variables
  Pane gives it, so another Pane instance on the same machine never claims it.

Nothing is stored: sizes and samples live in memory and start again when Pane
restarts. A storage scan runs in the background ten minutes after Pane starts,
then daily, when disk reaches the warning level (at most once an hour), and
when you choose Measure now on the Resources page. Resources and the CLI show
the last scan right away and never wait for a new one.

| | Warning | Critical |
| --- | --- | --- |
| Free disk | under 20 GB | under 5 GB |
| Memory, macOS | kernel pressure level 2 (`kern.memorystatus_vm_pressure_level`) | level 4 |
| Memory, Linux | PSI `some avg60` of 10% (`/proc/pressure/memory`) | 30% |
| Memory, Linux without PSI, and Windows | under 10% or 2 GB of memory available, whichever is larger | under 5% or 1 GB, whichever is larger |

A memory level counts after two samples in a row, so a moment's spike raises
nothing. Change the disk figures in Settings › Machine health.

The critical disk figure also limits files sent to this computer (from the
phone, a terminal or a chat): Pane refuses one whose rest would leave less free
than that, before any more of it arrives, and says so with the numbers.

## What Pane may delete

Every item belongs to one tier, and the tier decides whether Pane acts alone,
asks, or only shows it.

| Tier | Items | Rule |
| --- | --- | --- |
| 1 · automatic | Rollback copies and staged app copies of an update that a newer completed update replaced (the newest completed one always stays; the completing update also removes them itself), or that ended before the running Pane's version (a newer release installed another way, such as the built-in updater); Pane's own database migration backups once 30 days old and the database has opened cleanly since; archive cleanup jobs that failed (retried once a day) | Pane made it and nothing can use it now. Runs after each storage scan. Each run is listed under Recent cleanups. |
| 2 · ask | Finished Panes (PR merged or closed, folder missing, or idle 14 days); folders at an archived Pane's path that git confirms were its worktree; folders a failed worktree removal left at an archived Pane's path (git no longer lists them, they hold no checkout, and nothing in them changed for a day); agent temp folders of Panes that are gone, and agent temp items nobody touched for 2 days; scratch of paused Panes; pausing idle Panes under memory pressure; processes that left a Pane's tab; stopping or restarting a leaking process | A card or Resources lists each item with its size and reason. Archiving finished Panes, clearing agent temp, clearing paused scratch, removing archived Panes' folders and pausing idle Panes each have a switch in Settings › Machine health to do it automatically; every switch ships off. No switch covers folders a failed removal left behind: Pane removes those only when you choose Clear or run `runpane machine cleanup --kind orphaned-worktree-folder --yes`. Pane never stops a process unless you choose to. |
| 3 · show only | Worktrees Pane did not create; files in Pane's data folder Pane did not write (such as database copies made by repair agents); other tools' data (`~/.claude`, `~/.codex`, npm cache, pnpm store, Xcode simulators); WSL disk images | Shown with size, owner and the command that frees it. Pane never deletes them, and `runpane machine cleanup` refuses them. |

Before it touches anything, Pane checks again, right then:

- It skips a Pane that is pinned, is the one you are looking at, has an agent
  working or waiting on you, has an open approval, or has uncommitted changes
  (agent setup folders such as `.claude/` don't count). A WSL Pane is checked
  inside its distro.
- It skips any folder a running process is working in.
- It skips an item it cannot check, such as when git or the process list fails,
  and says why.
- It checks again that the item still belongs to whom the scan said: an agent
  temp folder a newer Pane now uses, or a folder created at an archived Pane's
  path after it was archived, is skipped. A folder a failed removal left is
  skipped once git lists it again, it holds a `.git`, or something in it
  changed in the last day.
- It stops a process only if its pid and start time still match what Pane
  saw, so a reused pid is never hit.

Deleting first moves the item into a `.pane-trash` folder beside it, after
keeping any agent transcripts in it as archive does. The delete then finishes
in the background. If Pane stops mid-delete, the item is either still in place
or in the trash, never half-removed, and the next start empties every
`.pane-trash`. Freed space is measured from free disk before and after, so it
is what the disk really got back.

Archiving a finished Pane goes through the normal archive: its branch stays
and Restore brings it back. A deleted file is gone once the delete finishes.

## Cards

Cards are off by default: only a nearly full disk interrupts you
([Turning cards and notifications on](#turning-cards-and-notifications-on)).
Memory pressure never raises a card or a notification; it shows in Resources
and as a short busy toast (below).

Pane raises four cards in Approvals. The disk card only warns and opens
Resources. Each of the others lists every item its action covers; Review in
Resources lets you choose item by item.

Inside the Pane window, a waiting critical card (disk under the alert figure)
also shows as a red popup in the bottom-left corner, with **Open Resources**
and ✕. It never takes keyboard focus and stays until you dismiss it or the
condition clears. ✕ dismisses it as on Notify's strip: the card keeps waiting
in Approvals with every choice. Up to three popups stack.

Anything less shows as one small amber toast in the same corner for 5 seconds
instead: `<machine> is busy` when this computer's memory pressure leaves
normal (with cards on or off), or a warning card's title with its card's icon. Clicking it opens
Resources for that machine. Toasts show one at a time, never while Settings or onboarding covers the
window; on closing, only a warning that still applies shows. After a toast, that machine stays quiet for an
hour, even if it calms down and gets busy again; the hour resets when Pane
restarts. Warning cards still wait in Approvals and reach your phone as before.

- **Disk space is low** (under the warning figure) and **Disk is almost full**
  (under the alert figure), with the free space and Open Resources. Neither
  offers a cleanup.
- **A process keeps using more memory**, when one Pane process grew at least
  500 MB and 50% across the last 30 minutes and set a new high in every
  5-minute slice, named with its Pane and tab. Restart it (for a run script),
  Stop it, or Ignore for this process. On macOS Pane measures the memory footprint, as Activity Monitor
  does, because macOS compresses and swaps memory out of a process's resident
  size.
- **Archive finished Panes**, each with why it is finished, or why it is
  skipped.
- **Processes left behind**, when processes that left their tab belong to an
  archived or paused Pane: each with its name, command, Pane and memory. Stop
  them, or Keep them and Pane does not ask about those processes again.

  A program started with `&` in a Pane terminal stops when its Pane is paused
  or archived, as when you close a terminal. Programs that detach from the
  terminal (tmux, a database, an editor) keep running and reach this card. On
  macOS, Pane cannot read the variables of system programs such as `/bin/sleep`,
  so it does not credit those to a Pane.

A card shows once and again only after 6 hours or when it gets worse; Not now
holds it for 24 hours. A disk card that turns critical replaces its
warning card. A critical card whose level returns to normal leaves Approvals,
closed with the reason, and the next time the level turns critical raises a
new card. A warning card keeps waiting after the level recovers. When disk turns critical, a silent desktop
notification also fires, following your notification settings, unless the
card already floats over other apps; clicking it opens Resources. Ask an agent, on a card or on Resources, hands the items to the agent of
a Session named "Clean up <machine>", starting that Session when none is open,
and shows it. The agent runs on the machine the window is on when the items are
about that machine, and on this computer otherwise (the window switches back to
it).

### Turning cards and notifications on

Settings › Machine health › Cards and notifications turns the cards on. It is
off by default, and once you set it, it is shared with your other computers the
way the Approvals switch is ([Shared integration keys](SHARED_CREDENTIALS.md#the-approvals-switch)).
A value you saved before the default changed stays. Off, Pane still raises the
disk card and the desktop notification once per episode when free disk drops
below the alert figure (5 GB by default). The episode ends when
free space is back above the warning figure, or 2 GB above where it alerted. A
linked computer's nearly full disk notifies here too. A card you answered Not now stays held
for its 24 hours. The short busy toast still shows, at most once an hour per
machine. Resources keeps showing everything, and the switches under Do
it automatically keep working.

## Other apps

On Resources, the chevron beside **Other apps** under Memory opens the apps
running outside Pane, biggest memory first, each with its memory and CPU. On
macOS an app is its `.app` bundle with all its helpers, and each iOS simulator
runtime counts as one app. A program outside a bundle (`node`, `claude`), and
every program on Windows and Linux, is grouped by executable name: the group
takes in every process of that name outside Pane, including ones started in
other terminals. Everything another Pane instance runs counts with that Pane.
Pane reads this list when you open it and with each refresh after that; it is
not part of the per-minute sample. Locked processes under 1 MB are left out.

The stop button beside an app ends all of its processes after you confirm
once: Pane asks each to quit, then forces whatever still runs after 3 seconds
(Windows ends them at once). Unsaved work in that app may be lost; for a group
named by executable, the confirm says it reaches other terminals too. A lock
replaces the button, with the reason, for:

- system processes: another user's or the system's; macOS's own (an
  executable under `/System`, `/usr` but not `/usr/local`, `/bin`, `/sbin` or
  `/Library/Apple`, except the apps in `/System/Applications` and Safari);
  Windows' own (under `C:\Windows`, or another session's); and on Linux the
  desktop session (display servers, session managers, compositors and window
  managers such as `ksmserver`, `sway` or `gnome-shell`, and their services);
- on macOS, a process named without a path whose executable Pane can't read;
- the iOS simulator: some of its helpers run outside the runtime, so quit it
  from the Simulator app or with `xcrun simctl shutdown all`;
- Pane itself, including another Pane instance and everything it runs;
- any app Pane runs inside, such as the terminal that started it.

The machine checks these again when the stop arrives, so a linked machine
refuses them too. Pane never stops an app by itself.

## Other machines

The Resources header switches between this computer and every machine you
linked. Each machine samples itself; Resources reads it over the link, and a
cleanup you start runs on that machine, through its own checks, and its
buttons say "Runs on" that machine. A machine on an older Pane shows "Update
Pane on this machine to see its health" (or, for a Pane from before the app
list, "Update Pane on this machine to list its apps"), and an offline machine keeps its last
numbers with their age, with its buttons off. Each machine's cards also show
on every linked machine, titled with their machine's name.

## To-dos and machine load

While any [to-do](TODOS.md) is in progress or queued, its load gate reads
machine-wide CPU and the memory pressure level above every 10 seconds. While
the machine is busy it holds new to-do agents (they read Queued, and agent
starts from a to-do's Session are refused with `machine_busy`), and under heavy
load that lasts it pauses in-progress to-dos one at a time and resumes them
later in the same conversations. The thresholds and floors are in
[The load gate](TODOS.md#the-load-gate). Turn it off with **Hold to-do agents
when this machine is busy** in Settings › Machine health (on by default).

## For agents

```sh
runpane machine health --json                 # levels, volumes, Pane processes and the tiered inventory
runpane machine cleanup --kind agent-temp     # dry run: what would go, with sizes
runpane machine cleanup --kind update-snapshot --yes
```

Clean up only through `runpane machine cleanup`: it applies the same tiers and
checks as the app, and it refuses tier 3. `--yes` on a tier 1 kind needs no
one's OK. For a tier 2 kind, show the person the dry-run list and total first,
and run `--yes` only after they agree. The MCP tools are `machine_health`
and `machine_cleanup` (toolset `machine`). Put QA roots, test instances and
downloads in the Pane's scratch folder (`$PANE_SCRATCH_DIR`) so they go when
the Pane is archived.

## Per operating system

| | macOS | Windows | Linux | WSL projects |
| --- | --- | --- | --- | --- |
| Memory signal | kernel pressure level | available memory | PSI, else MemAvailable | the Windows host's |
| Process memory | footprint for leaks, resident size elsewhere | working set | resident size | resident size, read inside the distro |
| Deleting `node_modules` frees | only blocks that changed: Pane clones node_modules with APFS, so the listed size is an upper bound | its full size; far less in a pnpm project, where Pane leaves node_modules to the install and most files are links into pnpm's store | its full size (less on btrfs or XFS reflinks); far less in a pnpm project, as on Windows | space inside the WSL disk image |

The WSL disk image (`ext4.vhdx`) grows and does not shrink by itself. Resources
lists it in tier 3 with its size. To shrink it, run `wsl --shutdown`, then
compact the disk as Microsoft documents (`Optimize-VHD`, or `diskpart` with
`compact vdisk`). Pane never runs these steps.

## Testing

`PANE_AGENT_TEMP_DIRS` (a path list) replaces the agent temp folders Pane
reads, and `PANE_MEMORY_PRESSURE_TEST_LEVEL` (`ok`, `warning` or `critical`)
sets the memory level one Pane instance reads, without signalling every app on
the machine. `PANE_CPU_LOAD_TEST_PERCENT` (0 to 100) does the same for the
machine-wide CPU the to-do load gate reads, and `PANE_TODOS_TIME_SCALE` speeds
up the to-do clock in unpackaged builds ([To-dos](TODOS.md#testing)). Use them only with an isolated `PANE_DIR`.

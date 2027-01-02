# Pane architecture

This is an index of how Pane fits together. It names the owning files; the code
is the reference for details.

## Renderer preference boundary

Use `API.preferences.get(key)`, `getAll()`, and `set(key, value)` instead of generic IPC invokes. The preload's `preferences` methods validate host responses through `shared/types/preferences.ts` before returning values. A missing key returns `null`, an empty value remains `''`, and all preference values are strings. Failed or malformed responses reject; callers retain their existing loading/error handling. The frontend API forwards these typed values without parsing IPC envelopes again.

## Words

- **Repository (project):** a saved base git repo.
- **Pane (session):** one feature or PR workspace. It normally owns one
  Pane-managed git worktree and branch.
- **Panel:** a tab inside a pane. Types are `terminal`, `diff`, `explorer`,
  `editor`, `logs`, `dashboard`, `setup-tasks`, `browser` and `notes`
  (`shared/types/panels.ts`). Agent CLIs run in `terminal` panels.

## Processes

```
renderer (frontend/, React)  ──IPC via preload──▶  main process (main/src)
                                                     │  services, SQLite, git
remote PWA / mobile ──HTTP + SSE──▶ daemon ◀──socket── runpane CLI
                                                     │
                                                 ptyHost (optional utility process)
```

- **Main process** (`main/src/index.ts`) owns native integration, git
  worktrees, CLI processes and persistence. Business logic lives in
  `main/src/services/`; IPC handlers live in `main/src/ipc/`.
- **Preload** (`main/src/preload.ts`) is bundled with esbuild because the
  renderer is sandboxed (`scripts/verify-sandboxed-preload.js` checks it). It
  sends each invoke either to the main process or to the daemon, decided by
  `isDaemonOwnedChannel` in `shared/types/daemon.ts`. Keep ownership lists in
  that module (a command only other devices send to the daemon goes in
  `main/src/daemon/daemonChannels.ts`), and run `pnpm build:main` to check the bundle still loads.
- **Renderer** (`frontend/src`) is React with Zustand stores
  (`frontend/src/stores`). `frontend/index.html` is the desktop app;
  `frontend/remote.html` is the Remote PWA. The
  desktop window shows on its first frame, the launch outline that an inline
  script in `index.html` draws before any app code loads: the title bar,
  sidebar and, when launch reopens a chat, that chat's message box, which the
  chat takes over as it mounts (`frontend/src/utils/launchOutline.ts`). On
  the first launch after install, main makes the window the launch
  animation's dark instead, and the animation plays over the app while it
  loads, drawn in a worker so loading can't stall it
  (`frontend/src/launchIntro/`, `main/src/services/launchIntro.ts`).
- **Daemon** (`main/src/daemon`) serves the command registry over a local
  socket (a `pane-daemon-*` directory under the system temp directory, or a
  named pipe on Windows). The `runpane` CLI talks to it. If something deletes
  the socket or its directory while Pane runs, Pane re-creates both within
  5 s (`PANE_DAEMON_SOCKET_CHECK_INTERVAL_MS` in `server.ts`). For Remote Pane it also
  serves HTTP and SSE (`httpApiServer.ts`), and the same server, behind
  `tailscale serve` on port 8443, gives your other machines `runpane workspace`
  and codeless desktop remote mode (`workspaceHost.ts`,
  `services/tailnetMachines.ts`, [RUNPANE_WORKSPACES.md](RUNPANE_WORKSPACES.md)).
  Who it admits is the visibility and optional password in `auth.ts`.
  A desktop saves each computer it reaches once, with its routes in order
  (`shared/types/remoteComputers.ts`), and `daemon/client/remotePaneClient.ts`
  connects on the nearest route that answers ([Routes](QR_PAIRING.md#routes)).
  `pnpm daemon:headless` runs it
  without a window. Remote setup and lifecycle:
  [SELF_HOSTED_REMOTE_DAEMON.md](SELF_HOSTED_REMOTE_DAEMON.md) and
  [remote-daemon-lifecycle.md](remote-daemon-lifecycle.md).
- **ptyHost** (`main/src/ptyHost`) runs PTYs in an Electron utility process.
  It is on by default on Windows (`usePtyHost` in `configManager.ts`), and
  `PANE_USE_PTY_HOST=1` turns it on elsewhere. Otherwise PTYs run in the main
  process. See [troubleshooting/WINDOWS_APP_HANG.md](troubleshooting/WINDOWS_APP_HANG.md).

## Terminal output

PTY output goes through `terminalPanelManager.ts`, which batches it and applies
flow control. It feeds a headless xterm emulator (`terminalStateEmulator.ts`),
whose serialization restores a terminal when its panel is shown again, and
stores capped scrollback in the `panel_buffers` table. The renderer draws with
xterm.js in `frontend/src/components/panels/TerminalPanel.tsx`. The comment
above that component describes the activation lifecycle; read it before you
change how panels show, hide or refresh.

A terminal has one size, and several screens can show it: windows, the web app
and phones. The screen the person last used sets it (`terminalSizeOwners.ts`,
held in memory by the main process, so it works with no window open). Opening a
terminal, returning to it, clicking or typing in it claims the size. Any other
resize is only noted, and applies if that screen owns the size later. When the
owner closes the terminal, disconnects, or misses two 20-second announcements
(45 s of silence, found by a check every 5 s, so at most 50 s), the size goes
to the most recently used screen still showing it, else back to this computer's
own last size. A remote screen that leaves is forgotten, so coming back takes
the size only once the person uses the terminal there again. Every change goes
out as `terminal:size`, and the other screens redraw at that size. A client too
old to send a viewer id with `terminal:resize` is known by its connection, and
each of its resizes claims; it announces once a minute, so it holds the size
for up to 155 s after it goes silent (150 s, plus the check). Read-only clients
never change the size, and no screen can ask for more than 1,000 columns or 500
rows.

## Terminal keys

One function decides who gets a key pressed in a terminal:
`resolveTerminalKey` in `shared/terminal/terminalKeyPolicy.ts`. Its answer is
the program (xterm encodes the key), Pane (an enabled command is bound to it),
or the terminal itself (copy, paste, clear, new line). Those four actions are
rows in the command catalog (`shared/constants/keyboardShortcuts.ts`, scope
`terminal`), so their keys can be changed or unassigned in Settings ›
Shortcuts. Keys are matched as chords (`shared/utils/keyboardChords.ts`): by
the character the layout types, or by the key's US position when that
character is not ASCII.

Every terminal view builds xterm with `createPaneTerminal`
(`frontend/src/utils/paneTerminal.ts`): the terminal tab, a Mission Control
tile and the remote web terminal. It sets the shared keyboard options and
attaches the policy as xterm's key handler. Add a key rule to the policy and
its test table (`frontend/src/utils/terminalKeyPolicy.test.ts`), not to a
view. The paste key asks the main process to paste into the focused terminal
(`clipboard:paste-focused`), which raises the same browser paste event as the
menus' Paste; every paste event goes through
`frontend/src/utils/terminalPaste.ts`.

Agent status (working, idle, blocked) is derived in
`main/src/services/agentStatus/`, from each tab's screen or from the program's
own OSC 7501 reports ([PROGRAM_STATUS.md](PROGRAM_STATUS.md)). A program in a
plain terminal can report the command that resumes it after a restart
(OSC 7577, `main/src/services/programResume/`,
[PROGRAM_RESUME.md](PROGRAM_RESUME.md)).

## File search

In the right sidebar, open Files and click Search or press Cmd/Ctrl+F with
the tree focused. Type a name, a relative path with either slash, or parts
in order. For example, `api appset` finds `ProjectA.API/appsettings.json`
even when the folder is collapsed. Use the arrow keys and Enter to open a
result. Esc clears the search.

`FileEditor.tsx` asks `file:search` for the best 100 matches. The sidebar
uses the same worktree listing as chat mentions, including tracked and
untracked files that Git lists. The first query and Refresh all request a
fresh listing. `shared/filePathMatch.ts` ranks names and path segments
ahead of scattered letters and supplies the highlight positions.

## File previews

`FileEditorView.tsx` routes editor tabs from the Files inspector, terminal links,
and `runpane panels open --file` using `shared/utils/filePreview.ts`. Supported
formats open read-only; ordinary code and text, HTML included, retain the editor
and auto-save.
Images, PDFs, fonts, video and audio load through `pane-media`, registered in
`main/src/services/mediaPreview.ts`. A revocable URL grants access to one file;
each request rechecks the existing worktree/symlink boundary through
`file:getPath`. `mediaStream.ts` streams byte ranges from disk. Preview bodies stay out of text/base64 IPC. On a remote desktop, the URL is bound to the
connected host, and each request streams from the host's authenticated `/media`
route with the same boundary check and byte ranges. Archive and SQLite listings
(`file:preview-list`) run on the host. "Open with system app" on a remote desktop
copies the file to a temporary folder on that desktop and opens the copy;
"Reveal in folder" appears only on the host.

HTML is not a preview format. Clicking an `.html`/`.htm` file in the Explorer,
or its Eye button, opens it rendered in a browser tab: the tab already showing
that file, or else a new one (a tab showing anything else is never retargeted).
The "Open HTML files" setting (Settings → General) switches Explorer clicks to
editable source, and an HTML file's right-click menu offers both "Open preview
in browser" and "Open as file". A browser tab showing a worktree file offers
"View source", and an HTML editor tab offers "Preview", which works like a click. `panels open --file` always
opens the source; `--url file://...` renders.

Choose **Download** in the file toolbar to save the last version on disk to
the device you are viewing it on. The host serves worktree files and linked
approval files up to 8 MiB. File pages in browser tabs use the tab's existing
folder grant and 16 MiB limit. HTML downloads contain the original source.
Keep any linked assets beside the file when opening it elsewhere.

Markdown, CSV/TSV and structured text fetch at most 1 MiB. Markdown renders
with a source toggle.
Tables display at most 500 data rows and 100 columns. JSON/JSONL are formatted;
YAML/TOML retain source formatting in read-only Monaco with folding. Fonts use
a temporary FontFace specimen. Decode failures offer system open/reveal actions.

`filePreviewListing.ts` lists ZIP central directories (up to 4 MiB) and TAR
headers without extraction, with at most 1,000 entries. ZIP64/split ZIP and
compressed TAR are unsupported; extended TAR names are not expanded. SQLite
lists tables/views from a bounded temporary copy (32 MiB), opened read-only and
removed afterward. Nonempty WAL and rollback journals are refused before and
after copying beside the canonical target; hard-linked databases are refused
because their recovery-file owner path is ambiguous. No source sidecars are
created. Native schema inspection runs in
a child process with a 3-second deadline, a 1 MiB output cap and at most 1,000
displayed entries. No table data queries are executed.

`file:read` samples at most 8 KiB before decoding UTF-8. Binary files show a
read-only notice, and `file:write` refuses to overwrite binary content as text.
Preview components never enter the editable auto-save path, even on errors.

## Saving text files

Agents and scripts write the files that are open in Pane, so `file:write` never
overwrites without looking. The open editor
(`frontend/src/services/openTextFile.ts`, used by the editor tab and the phone's
text box) sends the text its edit started from. On the computer with the file,
`main/src/services/textFiles/` compares that with the file, merges the two when
they differ (`shared/utils/mergeText.ts`), and answers with the resulting text,
which the editor takes in around whatever was typed meanwhile.

- On macOS the new text is written beside the file (`.pane-save-*`) and renamed
  over it, so the file is always whole, old or new. `/bin/cp -p` makes the new
  file, which keeps the group, access list and attributes; Node's own copy drops
  them.
- Everywhere else the text is written into the file itself, because nothing copies
  those for certain on every Linux or on Windows. So is, on macOS, a file with
  several names, another owner, or a folder Pane can't write to or that gives new
  files an access list. If Pane dies in the middle of such a write, the file holds
  the start of the new text over the old one. The whole new text is in
  `file_versions`, and the editor offers it when the file opens again, also when the
  file was cut inside a character and no longer reads as text. Pane never writes over
  a file that isn't text (New File and putting a file back included), so such text
  is there to copy.
- A file that isn't there is always created whole, by the same rename.
- Links are followed, and where one leads is checked again at every read and
  write: never outside the worktree. Permissions, line endings and the byte mark
  stay.
- If Pane dies between writing the new file and the rename, a `.pane-save-*` file
  stays behind. Pane never deletes a file for its name alone, so it is yours to delete.
- On macOS the replaced file is read again after the rename, and 250 ms later, for a
  program that had it open and wrote late. A program that keeps the old file open
  longer writes where nobody looks.
- Where both changed the same words, the file gets the person's and the other
  version is kept. The same goes for typed text that another program saves an
  older copy over. A version is recorded before the file is replaced; when it can't
  be, the save is refused and the file left alone. Kept text is in the `file_versions` table (by Pane and path,
  up to 200 versions per file) and the editor offers it above the text.
- The text of a save is stored in that table before the file is touched, and held
  until it is in the file, so a failed save, or Pane quitting during one, loses
  nothing. When it can't be stored, the save fails and the file is left alone. Two
  writes are not stored first: an older Pane's save when nobody knows the text it
  started from (this Pane restarted, or 50 other files were opened since), and
  another program's late write that Pane merges in. A save that can't reach its
  computer is held in the window's own storage, under that computer. Each open
  editor holds its own text.
- Opening or refreshing a file never writes it. An editor that opens a file shows the
  newest text left for it that the file doesn't match exactly, under a "Not saved"
  notice, and the file stays as it is
  until the person saves, discards or types on. That save merges like any other. A
  broken-off save can't be told from another program's change, so when the result
  isn't exactly the text that was left, that text stays on offer ("Put mine back").
  The earlier copy is cleared once the save is in the file. If the editor
  discards that text instead, the copy of an editor this computer still remembers
  (the last 20 of a file, for the last 50 files, until Pane restarts) stays, and can be offered again.
  Text discarded while that computer can't be reached leaves a note in the browser,
  so it is cleared there when the file next opens instead of coming back.
- Like the plain write it replaced, a save does not wait for the disk to flush, so
  a power cut can lose the last one.

`session:files-changed` names the files that changed (`paths` is null when that
isn't known), and open editors read theirs again. It comes from the watcher of the
Pane this computer shows, and from the saver, which looks every 2 seconds at the
last 50 files an editor opened, for phones and linked computers. What Pane wrote
is remembered only while it runs, so an older copy saved while Pane is closed
isn't noticed. A
computer whose Pane predates this answers `file:read` without `savesSafely`; the
editor then reads the file just before it writes, and refuses when it changed. An
older Pane saving here names no base, so the last text any older Pane read is used.

## Data

- The data directory is `~/.pane` for an installed app. `--pane-dir` or
  `PANE_DIR` overrides it (`main/src/utils/appDirectory.ts`).
- `sessions.db` is SQLite in WAL mode. The base schema is
  `main/src/database/schema.sql`; later changes are inline migrations in
  `main/src/database/database.ts` that run at startup. These guarded upgrades inspect
  the existing schema (for example with `PRAGMA table_info` and `sqlite_master`);
  there is no migration-version table or numbered SQL-file runner. For schema
  changes, update the fresh-install schema and the guarded `runMigrations()`
  upgrade, preserving ordering across table rebuilds. Verify fresh and older
  databases in isolated tests; a standalone SQL file does not run an upgrade.
- `config.json` holds app settings (`main/src/services/configManager.ts`,
  types in `shared/types/config.ts`, main-only fields in
  `main/src/types/config.ts`). It can be edited outside Pane while
  Pane runs: every save re-reads the file and writes only the keys it changes,
  a watcher reloads outside edits and emits `config-updated`, and a file that
  does not parse is never written over. Until it parses, a bar says where the
  file is and what is wrong (`settingsFileProblem`). On macOS and Linux it is
  readable only by its owner (mode 0600): every save creates it that way, and
  startup tightens one left by an earlier version, along with
  `config.json.*.tmp` copies from unfinished saves and the `pane-mcp-*.json`
  and `pane-base-mcp-*.json` files Pane writes for Claude
  (`main/src/services/privateSettingsFiles.ts`).
- Worktrees go in `<repo>/worktrees/` unless the project sets another folder
  (`worktreeManager.ts`). A worktree on a remote-tracking base fetches that
  branch first (`worktreeBaseRefresh.ts`: capped at about 10 s, shared by
  concurrent creates, never fails the create). Every fetch (Fetch button,
  dashboard, branch list, new worktree, or an agent's `git fetch` or `git
  pull` in the active Pane, seen through its `FETCH_HEAD`) updates
  ahead/behind for the project's Panes, and the time under Fetch shows when
  the Pane's base branch was last fetched; `FETCH_HEAD` files seed that time
  at startup (`gitStatusManager.ts`).
  `worktreePoolManager.ts` keeps
  empty reserve worktrees on `_reserve/<hex>` branches so new panes open fast;
  a claim updates one that is over 30 minutes old or behind its base in place, and
  discards it when it might differ from a fresh worktree.
- Archive cleanup intents live in SQLite's `archive_cleanup_jobs`, atomically
  committed with the session archive flag. `ArchiveCleanupManager` resumes only
  those intents, validates physical directory/Git identity, and serializes work
  per repository with two global slots. Awaited, cooperative purge batches use
  Electron's `original-fs` and job-level busy retries. There are no detached
  deletion helpers or timed-out deletions left running. Jobs show behind the
  archive icon in the sidebar's bottom row (`ArchiveButton.tsx`): a count while
  archiving, a red dot on failure, and a popover with the jobs and the archived
  Sessions and Panes. It never opens by itself. Failed jobs stay until retried;
  interrupted scripts require explicit skip on retry. A finished job shows for
  a few seconds and then leaves the popover; its row stays in SQLite (the last
  10) for diagnosis. `archive:dismiss-completed`, which deletes only finished
  job rows, is kept for older clients. Create/remove and pool background mutations share FIFO repository
  admission with no waiter timeout; archive scripts and purge run outside it.
  Known process trees are captured before committing intent. Teardown preserves
  PTY retirement cleanup, escalates freshly matched process identities, and
  verifies exit before touching files. Survivors remain in the job across
  restart and Retry; missing captures and snapshot errors fail closed.
  Process-table reads are confined to archive preparation/teardown/retry, each
  subprocess bounded to five seconds. Archive never stops a program because of
  a path: `panes archive --dry-run` only lists the programs whose working
  directory is in the worktree or the Pane's scratch folder
  (`archiveStrayProcesses.ts`), in one read bounded to 30 seconds. Windows uses kernel start times and
  pinned process handles; POSIX revalidates start times before individual signals.
  On Linux a start time is the boot id and start ticks from `/proc/<pid>/stat`,
  since `ps` lstart moves when the clock is stepped; macOS compares lstart.
  Create/remove also check the cleanup path guard;
  Restore is blocked until cleanup completes. Quarantine lives under
  `<git-common-dir>/pane-archive-cleanup`, separate from legacy trash sweeps.
- Per-repo setup, run and archive scripts come from `pane.json` and friends:
  [CONFIG_FILES.md](CONFIG_FILES.md).
- Settings › Import & Export writes and reads an allowlisted setup file in main
  (`services/setupTransfer.ts`); the renderer applies it through Settings' own
  save calls: [SETUP_EXPORT_IMPORT.md](SETUP_EXPORT_IMPORT.md).
- Per-project environment variables (`main/src/services/projectEnvVars.ts`) are
  read at spawn time by the terminal, script and legacy CLI spawners; Pane secret
  and keychain values are read then and never stored with the project:
  [PROJECT_ENV_VARS.md](PROJECT_ENV_VARS.md).
- Pane secrets (`main/src/services/paneSecrets.ts`, `main/src/ipc/paneSecrets.ts`)
  keep an index in `config.json` and values in the keychain or a 0600 file
  (encrypted where the OS offers it), sync with the shared keys, and reach commands only through
  `runpane secrets exec`: [PANE_SECRETS.md](PANE_SECRETS.md).

## Notes

Notes is experimental and off by default: Settings → Advanced → Notes
(`notesEnabled`). While it is off, Pane hides the Notes tab type, the add-tab
entries and the terminal's Add to notes action, shows a one-line pointer to the
setting in a restored Notes tab, gives new terminals an empty `PANE_NOTES_FILE`,
leaves the scoped-notes instruction out of user agent files, and removes scoped
notes from repository `AGENTS.md` and `CLAUDE.md` exports. Saved notes stay on
disk. Turning it on restores the UI, the instruction and repository exports
right away; terminals opened while it was off need reopening to get
`PANE_NOTES_FILE`.

Local Notes panels use `main/src/services/notes.ts` through `main/src/ipc/notes.ts`.
Canonical documents live in `<PANE_DIR>/notes/notes.json`, outside disposable
worktrees. A revision check rejects stale edits; writes atomically replace the
store. Promotion changes the canonical scope and retains references to earlier
scopes. The Session view derives associated project notebooks from existing Pane
associations. Renderer recovery drafts retain edits when an autosave fails. The borderless
editor inserts text/drawing blocks through inline plus or slash menus; the
settings cog holds promotion and deletion actions. Agent visibility is automatic
within scope, with no sharing controls in the editor. Restoring an archived
Pane refreshes its derived context from current project notes.

Every marked section Pane keeps in an instruction file someone else can edit (the
Notify block, notes' Pane memories, the repository `AGENTS.md` section and Session
folder instructions) goes through `writeOwnedBlock` in `instructionsBlock.ts`: Pane
adds, updates or removes only its own marked lines and keeps every other byte.

`noteExports.ts` derives marked instruction sections and drawing assets from saved
documents. Excalidraw scenes remain editable JSON, with PNG previews and readable
labels in agent-facing Markdown. Global destinations are Claude's user
`CLAUDE.md`, Codex's user `AGENTS.md` (or existing override), and Cursor's local
`rules/pane-memories.mdc`. Cursor CLI also receives the generated memory through
a user `sessionStart` hook (`cursorNoteHook.ts`), preserving existing hooks.
Scoped content is exported outside repositories to
`<PANE_DIR>/notes/contexts/<pane-id>.md`. While Notes is on, each new native Pane terminal receives
its path through `PANE_NOTES_FILE`; the user-level integration tells agents to
read that file before each turn. Project contexts contain only that project's
notes plus the current feature; Session contexts contain only Session notes.
Ordinary saves leave repositories clean. The existing `managedAgentsMd` opt-in
additionally exports scoped notes into repository `AGENTS.md` and `CLAUDE.md`;
turning it off removes those memory sections.

Exports preserve symlinks and permissions and replace files atomically. A store
ownership marker prevents a second Pane data directory from overwriting the
first directory's user memory. Malformed marker pairs produce a visible error.
Changing notebooks only reads data. Terminals predating this update need reopening
to gain the context environment variable. After the first scoped note, start a
new agent conversation to load the scoped-reading instruction. Global-file changes refresh on Codex's next
turn, Claude resume, or a new Cursor conversation in the tested CLI versions;
updating a file alone cannot erase context already read. Notes support native
macOS, Windows, and Linux installations; WSL agent exports report an unsupported
destination instead of claiming delivery. There is no cross-machine sync: the
`notes:` commands are daemon-owned, so a desktop connected to another machine
reads and writes that machine's notes. The notes reach a machine's agents only
while Notes is on for that machine: its new terminals then read them through
`PANE_NOTES_FILE`. While it is off, the Notes tab says "Turn on Notes on
<machine> so its agents read these". Only the machine's owner may use its
notes; a teammate on a tailnet-shared workspace is refused. The glasses cannot
reach them. A machine on a Pane
without these commands gets "Update Pane on <machine> to use its notes" in its
Notes tab.

## Subsystems

| Area | Owner | Doc |
| --- | --- | --- |
| Adding an agent CLI | `main/src/services/agents/` | [ADDING_NEW_CLI_TOOLS.md](ADDING_NEW_CLI_TOOLS.md) |
| Panels | `panelManager.ts`, `shared/types/panels.ts` | [TOOL_PANEL_SYSTEM.md](TOOL_PANEL_SYSTEM.md) |
| Chat tabs (ACP agents without a terminal) | `main/src/services/chatTabs/`, `main/src/ipc/chatTabs.ts`, `frontend/src/components/chatTab/` | [CHAT_TABS.md](CHAT_TABS.md) |
| Machine health (disk, memory, cleanup, Resources) | `main/src/services/machineHealth/`, `main/src/ipc/resourceMonitor.ts`, `frontend/src/components/machineHealth/` | [MACHINE_HEALTH.md](MACHINE_HEALTH.md) |
| Quitting, and running without the window | `main/src/services/quit/`, the quit handling in `main/src/index.ts` | [KEEP_RUNNING.md](KEEP_RUNNING.md) |
| Game controllers | `shared/controller/` (profiles, interpreter, bindings, geometry), `frontend/src/controller/` (Gamepad API adapter, focus ring, overlays, dictation), `native/modules/pane-controller` and `native/src/features/controller/` (phone input, dispatcher, focus ring) | [CONTROLLERS.md](CONTROLLERS.md) |
| Renderer updates | IPC events in `main/src/events.ts` | [STATE_MANAGEMENT.md](STATE_MANAGEMENT.md) |
| Timestamps | `shared/utils/timestampUtils.ts` | [TIMESTAMP_HANDLING.md](TIMESTAMP_HANDLING.md) |
| Pane Chat and orchestration sessions | `paneChatManager.ts`, `skillCacheManager.ts`, `paneChatBundle/` | [SESSIONS.md](SESSIONS.md) |
| To-dos (removed: nothing starts or shows it; the code goes next) | `main/src/services/todos/` (store, status, supervisor rules, load gate, the lines Pane types), `main/src/database/todosSchema.ts`, `main/src/ipc/todos.ts` (app channels and `runpane todos`), `shared/types/todos.ts`, `frontend/src/components/todos/` | [TODOS.md](TODOS.md) |
| Agent-to-agent messages (M-n ids, `runpane reply`, `--await-reply` as a read-only watch) | `main/src/services/agentMessages/` (store, service, host, the lines Pane adds), `main/src/database/agentMessagesSchema.ts`, `main/src/ipc/agentMessages.ts`, the hook in `runpane:panels:submit` (`main/src/ipc/runpane.ts`), `shared/types/agentMessages.ts` | [AGENT_MESSAGES.md](AGENT_MESSAGES.md) |
| Loops' one-time move to Session triggers | `main/src/services/loops/loopMove.ts` | [LOOPS.md](LOOPS.md) |
| Approvals / Pane Notify (agent questions) | One saved list per machine, the `approvals` table in `sessions.db` (each item filed under its Session, Session-inbox items included), the round window over other apps, tray icon in `main/src/services/notify/`; the in-Pane Approvals screen in `frontend/src/components/approvals/`; `main/src/ipc/notify.ts`, `shared/types/notify.ts`; the round loads `frontend/notify.html`. Desktops (one slot per saved machine, fed by `main/src/services/machineConnections.ts`) and phones read each host's queue over `notify:remote-snapshot`, `notify:remote-command` and the `notify:shared-changed` event; phone alerts go through `main/src/daemon/mobilePushSender.ts` | [PANE_NOTIFY.md](PANE_NOTIFY.md) |
| Machine connections | `main/src/services/machineConnections.ts` holds the desktop's one connection to each saved machine; key and Pane secret sharing and the shared Approvals switch (`sharedCredentialSync.ts`) and the renderer use it; the sidebar's All machines view (`frontend/src/stores/allMachinesStore.ts`, `frontend/src/components/machines/AllMachinesSidebar.tsx`) reads every machine through it and re-reads one machine when its events arrive; its arrangement (row order and open rows) is a preference on the viewing computer (`sidebar_all_machines_layout`), never written to a machine it shows. Each host adds a `repository` identity (origin remote, normalised; `main/src/services/repositoryIdentity.ts`, read from git once per project path) to the projects in `sessions:get-all-with-projects`, and the view merges projects by it. A host's Pane order is the `sessions.display_order` column read highest first (`shared/utils/paneOrder.ts`), so Panes created before any arranging list newest first; `sessions:get-all-with-projects` serves Panes in that order. `main/src/ipc/machineConnections.ts` and `shared/types/machineConnections.ts` give the renderer `machines:list`, `machines:read` (list reads), `machines:run` (a short command list) and `machines:retry`, and push `machines:event` (events tagged with their machine, never terminal output) to windows that subscribe. This computer is the machine `local` | |
| Host snapshots | `main/src/services/sessionSnapshots.ts` keeps a revision for each unarchived chat Session. It is one of the event sinks, so it hears changes to the Session's record, tabs, layout and chat, and it sends `session-snapshot:changed` at most once a second per Session. It answers `orchestration-sessions:snapshots` for the owner's other machines with the summary record and tabs cut to the Read only projection (`readableCopy` in `daemon/accessLevel.ts`), the layout and the newest 30 messages, built when read (`sessionSnapshotSources.ts`) without creating a tab or starting an agent (docs/SESSIONS.md). | |
| Desktop mirror | `main/src/services/machineMirror.ts` keeps this computer's copy of each of the owner's other machines' snapshots, fed through `MachineConnections` (a read on connect and resync, and after notices batched for 250 ms). Each machine's copy is saved in `<PANE_DIR>/machine-mirror/<machine id>/`: an `index.json` and one file per Session (0600), capped at 25 MB. Main holds the indexes and the 30 Sessions read most recently; the rest load from their files. Only machines marked the person's own are copied: a Tailscale owner that is this computer's login, or **This is my computer** in Settings. The renderer reads it through `main/src/ipc/machineMirror.ts` (`machine-mirror:list`, `machine-mirror:session`, and `machine-mirror:changed` pushed to subscribed windows); `frontend/src/stores/machineMirrorStore.ts` and `frontend/src/stores/remoteSessionView.ts` show another machine's Session under the sidebar cursor, read-only, keyed by machine and Session, and `machine-chat:follow` passes on only the shown chat's events from `MachineConnections` (`followChat`), never on `machines:event` | [SESSIONS.md](SESSIONS.md) |
| SSH hosts view | `sshConfigHosts.ts`, `ipc/sshHosts.ts`, `SshView.tsx` | [SSH_HOSTS.md](SSH_HOSTS.md) |
| `runpane` CLI contract | `contracts/runpane/` | [RUNPANE_CLI_CONTRACT.md](RUNPANE_CLI_CONTRACT.md) |
| Analytics | `analyticsManager.ts`, `frontend/src/services/posthog.ts` | [ANALYTICS_INVARIANTS.md](ANALYTICS_INVARIANTS.md) |
| Themes | `frontend/src/styles/tokens/colors.css` (authored); `shared/theme/themeCatalog.ts` (the list, labels, families, corners); `shared/theme/generatedThemePalettes.ts` (resolved colours, generated) | [APPEARANCE.md](APPEARANCE.md), [scripts/README.md](../scripts/README.md) |
| Background checks (pause while nobody looks) | `main/src/services/backgroundActivity.ts` decides when Pane is away: nobody looking (no phone, remote desktop or glasses stream open, which a saved machine's Notify stream does not count as, and the screen locked or the window off screen) while the Settings › General › Power profile's condition holds (Balanced: locked, asleep or Low Power Mode; Battery saver: also on battery; Performance: never). While away, port reads (`listeningPorts.ts`) and usage indexing (`main/src/services/usage/`) pause and catch up on return; nothing an agent, Approvals or a phone push needs depends on it | |
| Ports list (listening ports and what they serve) | `main/src/services/listeningPorts.ts` reads the socket table (`ss`, `lsof`, `netstat`) and sends `HEAD /` to each new listener that Pane or its terminals started to label it `web` or `tcp`, skipping one-shot relays such as `nc`. Ports of programs Pane did not start are `tcp` with `unasked` until a Ports list is on screen (`ports:list` with `all`) or a phone opens the port. The port a sign-in link in that terminal comes back to stays `unasked` in an open list too, until a phone opens it. Settings › General › Ports turns that probe off (`portProbesEnabled`) or keeps it off ports and ranges such as `5173, 9000-9100` (`portProbeExcludedPorts`, parsed by `shared/types/portProbes.ts`); an unprobed listener is still listed, as `tcp` with `unprobed`, and nothing connects to it. A list in config.json that does not parse turns every probe off and logs why | |
| Usage and cost | `main/src/services/usage/` | [usage/README.md](../main/src/services/usage/README.md) |
| Mobile companion | `native/` | [NATIVE_MOBILE.md](NATIVE_MOBILE.md) |

## Rules that follow from this design

- Run project commands through the asynchronous `CommandRunner` and
  `CommandExecutor` (`main/src/utils/`). Await results through IPC and the
  lifecycle callers, drop results from stopped or replaced watchers, and
  serialize Spotlight checkouts with restoration.
- On Windows, a file in a repository must never run because of its name.
  Windows looks for a program named without a folder (`git`, `pnpm`,
  `cmd.exe`) in the working folder before the PATH, and Pane's working
  folders are repositories. `CommandExecutor` therefore finds every program on
  the PATH (never in the working folder or its repository) and starts it by
  full path, and runs command lines under `%SystemRoot%\System32\cmd.exe`.
  Code that starts a program itself, with `spawn`, `execFile` or a PTY, names
  it with `main/src/utils/windowsProgram.ts`: `windowsProgramToStart` for a
  program and its arguments (it returns the name unchanged on macOS and
  Linux), and `windowsCommandShell` or `windowsShellCommand` for a `cmd`
  line. Those two always answer for Windows, so call them only inside a
  `process.platform === 'win32'` branch. A line the person wrote (a run
  script) is passed with `localPrograms`, so a script of the project's own
  still runs. `NoDefaultCurrentDirectoryInExePath` is only the fallback:
  everything a command starts inherits it, and an install's own scripts must
  see an ordinary environment.
- For git status in WSL, watch from inside the distro: prefer `inotifywait`.
  Without it, Pane polls `git status` in the distro every five seconds while
  focused. Don't add Windows-side recursive watchers over `\\wsl.localhost` or
  `\\wsl$`.
- Production builds must never include React Scan (`pnpm perf:scan` is dev
  only).

### Chat tabs

[Chat tabs](CHAT_TABS.md) are a panel kind (`chat`) whose agent runs through its
ACP adapter in a host-owned process (`main/src/services/chatTabs/`). The host
saves a secret-free launch and the ACP session ID, reloads the conversation on
restart, keeps a bounded transcript window with older messages paged from disk,
and publishes `chat-tab:state` and `chat-tab:event` to every client. Clients
send `chat-tab:*` commands through the shared registry; none of them owns the
process.


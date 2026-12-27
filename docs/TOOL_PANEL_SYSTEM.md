# Tool Panel System Implementation Guidelines

⚠️ **IMPORTANT**: The tool panel system implements a flexible, extensible architecture for managing multiple tool instances per session.

## Architecture Overview

The tool panel system consists of several key components:

1. **Panel Manager** (`main/src/services/panelManager.ts`): Central coordinator for panel lifecycle management
2. **Terminal Panel Manager** (`main/src/services/terminalPanelManager.ts`): Specialized handler for terminal panel processes
3. **Panel Event Bus** (`main/src/services/panelEventBus.ts`): Event communication system between panels
4. **Panel Store** (`frontend/src/stores/panelStore.ts`): Frontend state management with Zustand
5. **Panel Components**: React components for rendering different panel types

## Key Implementation Principles

- Each feature has one Pane, and its reviews, audits, fixes and QA are tabs in it (`runpane doctor` has Pane's working rules). A Pane owns one worktree and branch; panels (tabs) share it. Agents add review, QA and fix agents for existing work as new panels with `runpane panels create --pane <id> --agent <agent> --yes`, never as new Panes. See [Sessions](SESSIONS.md#one-pane-per-feature).

1. **Lazy Initialization**: Panels are created in the database immediately but background processes (like terminal PTY) only start when the panel is first viewed
2. **State Persistence**: All panel state including terminal scrollback, working directories, and configurations persist across application restarts
3. **Memory Efficiency**: Inactive panels suspend rendering but maintain background processes
4. **Event-Driven Updates**: Uses IPC events to synchronize state between main and renderer processes
5. **Extensible Design**: Architecture supports future panel types beyond terminals

## Panel Lifecycle

1. **Creation**: User clicks "Add Tool" → Panel entry created in database → Added to UI
2. **First View**: User clicks panel tab → Background process initializes → XTerm.js mounts
3. **Switching**: User switches panels → Previous panel unmounts XTerm → New panel mounts
4. **Background Operation**: Processes continue running even when panel is not visible
5. **Deletion**: Panel closed → Process terminated → Database entry removed → UI updated

## Terminal Panel Specifics

- Each terminal panel spawns an independent PTY process using node-pty
- Terminal metadata (cwd, dimensions, agent session) persists in `tool_panels.state` as JSON, ceilinged at 256 KB per panel and merged key by key inside SQLite
- Terminal bytes (scrollback, serialized snapshot, alternate-screen frame) persist in `panel_buffers`, capped at 4 MB per panel with the oldest scrollback trimmed first
- XTerm.js instances mount/unmount based on panel visibility to save memory
- Working directories are maintained independently per panel
- Command history and environment variables can be preserved across restarts
- Each shell gets `PANE_PANEL_KIND`, set when it starts so shell startup files can branch on it: `dock` (the first
  plain shell, pinned to the bottom terminal dock), `shell` (another plain shell tab), `agent` (an agent CLI such as
  Claude Code or Codex) or `command` (any other launch command)
- Cmd-click on macOS or Ctrl-click on Windows/Linux opens `pane://open?pane=<pane-id>&panel=<panel-id>` links in terminal output inside Pane. The panel parameter is optional. A `pane://new?…` start link in terminal output shows the same confirmation as one opened from outside Pane.

### Closing a terminal tab

The close button and the **Close active tab** shortcut ask before stopping a running program, including
a background job or an agent waiting for input. Pane also asks when it can’t check what’s running.
Cancel has focus when the dialog opens. When Pane can verify the shell is idle, the tab closes immediately.

To skip the question, turn off **Settings > Terminal > Confirm before closing a busy terminal**.
This preference applies only to interactive tab closes. Automation and archiving keep their own rules.

### Run a command and get its result

`runpane run [--wait] -- <command>` opens a terminal tab whose program is the command itself, and records how it
ended. The [CLI contract](RUNPANE_CLI_CONTRACT.md) has the options and exit codes.

- **Where it lives.** The tab's saved state holds `command`: the line, when it started and finished, and its
  `outcome` (`exited`, `stopped`, `failed-to-start` or `unknown`) with the exit code or signal.
  `panelManager.updateCommand` is the only writer. Read it with `commandOf` (`shared/types/panels.ts`).
- **It never runs again by itself.** `terminalPanelManager.startCommand` is the only start, and only
  `runpane run` and the tab's **Run again** button call it. Every other path that starts terminals (showing the tab,
  restarting Pane, resuming a Pane or Session, recovering the terminal host) goes through `initializeTerminal`,
  which starts nothing on a command tab and marks a command Pane lost as `unknown`.
- **Each run is told apart by its `startedAt`.** Run again names the run it was pressed for, and the host starts
  nothing when that is no longer the last one, so a request that arrives twice runs the command once. A remote client
  sends it once (`REMOTE_SEND_ONCE_CHANNELS`). A wait is also for one run, and gets that run's output in its answer.
- **Stopping ends everything it started.** Pause and quit record the command's processes before they press Ctrl+C
  (`interruptTerminals`), and closing records them before it hangs up; whatever is left is then killed. In WSL, Pane
  closes the command's terminal, which ends its programs, also those started with `&`. A Linux program that ignores
  the hangup or detached from the terminal (`nohup`, `setsid`) keeps running.
- **What the person sees.** A running command is an ordinary terminal. A finished one shows its saved output under
  a bar with how it ended, the command, its duration, when it finished and **Run again**.
- **The shell.** The command runs in the shell Pane uses for terminals on that machine, with that tab's folder and
  environment (`ShellDetector.getTabCommand`, and `getWSLShellSpawn` for a WSL project). PowerShell exits with the
  program's status when the line's last statement runs one, else with 1 when that statement failed.

## Database Schema

- `tool_panels` table stores panel configuration and state
- `sessions.active_panel_id` is the last-used tab per session: the one any client picked most recently. A client with no memory of a Pane opens it there, and `runpane panels list` reports it as active
- Foreign key constraints ensure panels are cleaned up when sessions are deleted

## Event System

- A client's tab click (`panels:set-active`), `runpane panes focus` and opening a Session view update `active_panel_id` and move no other client. A host- or agent-initiated activation (`runpane panels open`, `panels create`/`panes create` with focus, Pane Chat, new-Pane setup, run scripts) sends `panel:activeChanged` (`PanelActivationRequest`), which clients already showing that Pane follow at once; a tab asked for in the split also gets `metadata.shownAt`, which the others follow when they next show the Pane
- The remote web and mobile app remembers its own Pane, Session and tab per host in browser storage. Each desktop remembers its own split and tabs per Pane in its local `ui_state` (`paneLayout.<pane id>[@<host profile id>]`) and its own Session in navigation memory; it opens a Pane on `active_panel_id` and the stored `panel_layout` only when it has no memory of it. Tabs missing from its memory join the primary group, except agent-opened ones (`metadata.openPlacement: 'split'`), which go to the side group, inactive
- Terminal panels emit `terminal:command_executed`, `terminal:exit`, and `files:changed` events
- Event bus routes events to subscribed panels (planned for future panel types)
- Events support future inter-panel communication (e.g., diff panels reacting to file changes)

## Implemented Panel Types

The tool panel system supports 11 panel types (`ToolPanelType` in `shared/types/panels.ts`):

1. **Terminal** (`terminal`): PTY shells, several per pane. Agent CLIs such as
   Claude Code, Codex and Cursor Agent run in terminal panels
   (`TerminalPanelState.agentType` records which one).
   **Chat** (`chat`): any agent whose config has a `chat` section, over ACP,
   with no terminal; its state is
   `ChatPanelState` (`shared/types/chatTab.ts`) and only the host's chat runtime
   writes it. See [CHAT_TABS.md](CHAT_TABS.md).
2. **Diff** (`diff`): git diff viewer. Singleton, permanent, worktrees only.
3. **Explorer** (`explorer`): file tree.
4. **Editor** (`editor`): Monaco editor, one tab per open file.
5. **Logs** (`logs`): script execution output. Singleton.
6. **Dashboard** (`dashboard`): project overview. Singleton, permanent,
   projects only.
7. **Setup Tasks** (`setup-tasks`): project setup checklist. Singleton,
   permanent, projects only.
8. **Browser** (`browser`): embedded browser. Worktrees only. Agents drive its tabs with the `browser_*` tools; see [BROWSER_AGENTS.md](BROWSER_AGENTS.md).
9. **Notes** (`notes`): the Pane's notes. Singleton. Experimental: hidden
   until Settings → Advanced → Notes is on.
10. **Device** (`device`): an iOS simulator or Android emulator's live screen,
   opened by `device_open`, not the + menu. See [DEVICES.md](DEVICES.md).

## Panel Capabilities

Each panel type has specific capabilities defined in `PANEL_CAPABILITIES`:

- **requiresProcess**: Whether panel needs background process (terminal, logs)
- **singleton**: Only one instance per session (diff, logs, dashboard, setup-tasks)
- **permanent**: Cannot be closed by user (diff, dashboard, setup-tasks)
- **canAppearInProjects**: Available in project view (all except diff and browser)
- **canAppearInWorktrees**: Available in worktree sessions (all except dashboard, setup-tasks)
- **canEmit**: Events this panel can produce
- **canConsume**: Events this panel listens to

Example: Diff panels are singleton + permanent + worktree-only, consuming `files:changed` and `terminal:command_executed` events to auto-refresh.

### Claude Code terminal tabs

In **Add Tool (+)**, choose **Claude Code in Terminal** (or **Claude Code**
when chat tabs are off). The tab shows **Claude Code** until Claude sends
a conversation title through the terminal (OSC 0 or 2).
The tab and `runpane panels list` then follow that title.

To keep a name, right-click the tab and choose **Rename tab…**. A saved
command name or a title supplied with `runpane panels create --title` also
stays in place.

### Named custom commands

In a worktree's **Add Tool (+)** menu, choose **Add custom command…** and enter
an optional **Name** alongside the command. **Save & launch** saves the command
and opens a terminal tab with that name. Leaving the name blank uses the first
three words of the command. Saved commands are shared through app configuration.
Use the pencil beside a saved command (**Rename command**) to rename it; the menu and future tabs use
the new name. Existing tabs keep their titles. Hover a command to see its full
name and command.

Resume commands retain the original shell quoting and environment assignments when removing a launch prompt. Custom Claude launchers may choose a separate configuration directory; Pane trusts their recorded conversation IDs instead of checking the app configuration for their transcripts.

# Keep agents running after you quit

Quit Pane and your agents keep working. Answer them from your phone, and open
Pane to pick up where they are.

## Quitting with agents running

The first time you quit while something runs, Pane asks:

- **Keep running** hides Pane's window and leaves everything else going: agents,
  terminals, dev servers, triggers, approvals and phone access. Pane saves this
  choice and won't ask again.
- **Quit and stop agents** ends Pane and everything it started, this one time.
  Supported agents can resume their conversations when you open Pane again.
- **Cancel** goes back to Pane.

On Windows and Linux, closing the window asks the same question. On macOS,
closing the window hides it and leaves Pane in the Dock, as it always did.

Three things count as running: an open agent, even an idle one; a run script or
dev server; and a command still going in a terminal, one started with `&`
included. An empty shell doesn't count, nor do helpers a shell prompt starts for
itself, such as powerlevel10k's gitstatusd. When nothing is running, **Ask** quits
without asking.

Pane can't see inside a WSL terminal. There, an agent counts, and so does a tab Pane
opened with a command, even after that command ends. A command you typed yourself
doesn't. On Windows, a typed command that is only the shell's own, such as
`Start-Sleep`, doesn't count either. A command started with `runpane run` always
counts until it ends.

If **While plugged in** is off, the question also offers to turn it on. It keeps a
plugged-in computer awake while agents work. You can change it later in
**Settings → General → Keep awake while sessions are active**.

## While Pane is in the background

Pane's icon sits in the menu bar on macOS and in the system tray on Windows and
Linux. Its menu shows how many agents are running and has **Open Pane** and
**Quit and stop agents**. Opening Pane again, from Spotlight, the Start menu or your
launcher, brings back the same window.

Some Linux desktops, GNOME among them, show no tray icons unless you add an
extension. There, a notification says Pane is still running, and you open Pane
again to come back.

A downloaded update waits for a quiet moment between 2:00 and 5:00 at night, then
restarts Pane without opening its window. It never does so while an agent works or
waits for you, or while Pane sees a dev server or another command running, since
those don't come back after a restart. If you chose **Later**, it waits for those 4
hours first. To install it sooner, choose **Restart to update** in the menu bar or
tray menu. An update still stops agents and resumes their conversations: see
[Built-in updater](UPDATE_RECOVERY.md#built-in-updater).

The Linux AppImage never restarts itself at night. Its update waits until you choose
**Restart to update**, or until Pane next quits. If Pane doesn't come back by itself
after that restart, open it again.

## Change what quitting does

**Settings → General → When I quit Pane** has three choices:

| Choice | What quitting does |
| --- | --- |
| **Ask** (the default) | Asks when something is running. Quits when nothing is. |
| **Keep running** | Always leaves Pane in the background, so triggers and your phone keep working too. |
| **Stop agents** | Always ends Pane and everything it started. |

To end Pane regardless of this setting, choose **Quit and stop agents**. It is
in the menu bar or tray menu, in the Pane menu on macOS, and in the **More**
menu at the bottom of the sidebar on Windows and Linux.

## Logging out and shutting down

Pane never asks when you log out, restart or shut down the computer, and it
doesn't stay in the background. It stops its agents and marks them so they can
resume next time. The same goes for an update and for a `kill` of Pane's process.

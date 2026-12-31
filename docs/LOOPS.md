# Loops are now Session triggers

Pane no longer has Loops. A Session's repeating trigger does the same job: it
sends a message to the Session's agent on a schedule (see
[Triggers](SESSIONS.md#triggers)).

## What happened to your loops

The first time a Pane without Loops starts, it moves every loop once, on its
own:

| Loop | Becomes |
| --- | --- |
| Session loop | A repeating trigger on the same Session, with the same schedule and prompt. |
| Project loop | A new Session named after the loop, with the loop's agent (`name 2` when an active Session has the name; a name only an archived Session has is taken over, as when you create a Session) and a repeating trigger on the same schedule. Each run tells the agent to start that run's worker Pane, in a worktree of its own, with `runpane panes create --repo <repo> --name <template>-<YYYYMMDD-HHMM> --agent <agent> --prompt-file <file> --yes` (the loop's worktree name, `loop-<name>` by default, and its prompt when it has one). |
| Project loop with a custom command | The same, but the run's Pane runs the command (`--tool-command`), and the agent reports what it printed. The agent never runs it in your checkout. |
| Session loop whose Session is gone or archived | A new Session named after the loop, whose trigger sends the loop's prompt. |
| Paused loop | A paused trigger. |

A project loop's command and prompt are saved in its Session's folder
(`loop-files/`), and the message passes them from there, so quotes, backticks
and several lines reach Pane exactly. A repository whose name another one
shares is named by its path. After reporting, the agent archives the loop's
own finished Panes past the 10 newest, as loops did (`runpane panes archive
--pane <id> --yes`, never `--force`). A Session made from a loop says so in its
context. Making it doesn't change the Session you have open.

Pane then says where they went, once, to anyone who had loops: a dialog lists
each loop, when it runs and its Session, and a card in Approvals says the same.
Closing the dialog (**Got it**, **Show me** or Esc) also clears the card, and
answering the card closes the dialog. Until one of them happens, both come back
at each start. The dialog shows with Approvals off too, waits for any other
dialog to close, and is only on the computer itself, not on the phone or in a
window showing another computer. With no loops, nothing is shown.

The loops' rows stay in Pane's database, each marked with the Session and
trigger it moved to and turned off, so the move never runs twice, nothing is
deleted, and an older Pane wouldn't run a loop beside its trigger. A loop that
could not move (its project was deleted, say) is named with the reason, once,
and is tried again at each start. The loops' run history is no
longer shown; its rows stay in the database too.

## Doing what a loop did

- **Add one:** `runpane sessions add-trigger --session <id|name> --name <name>
  --cron "<expr>" --message <text>`, or Triggers… on a Session's menu.
- **See, pause, edit or run one now:** the bolt after a Session's name, or
  `runpane sessions get --session <id|name>`.
- **A run in a fresh worktree:** a project loop's run was a new Pane on its own
  branch. Now the Session's agent starts that Pane each run
  (`runpane panes create`), so the message decides the repository, branch and
  agent.

## What is different

- A command loop now goes through an agent, so each run uses some of your
  plan.
- A late run, after the computer slept or Pane was closed, can still start up
  to half its interval late, as triggers do. A loop skipped a run more than 15
  minutes late.
- A run that was due while Pane was updating is dropped, once.
- On Windows the message needs a POSIX shell such as Git Bash: in PowerShell a
  command with several lines or double quotes may be changed, and cmd refuses
  it.

`runpane loops …` now refuses with `ERR_RUNPANE_LOOPS_REMOVED` and points at
`sessions add-trigger`.

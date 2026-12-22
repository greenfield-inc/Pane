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
| Project loop | A new Session named after the loop, with the loop's agent (`name 2` when an active Session has the name; a name only an archived Session has is taken over, as when you create a Session) and a repeating trigger on the same schedule. Each run tells the agent to start a worker Pane in the loop's repository to do the loop's prompt. |
| Project loop with a custom command | The same, but each run tells the agent to run the command in the repository and report what it printed. |
| Session loop whose Session is gone or archived | A new Session named after the loop, whose trigger sends the loop's prompt. |
| Paused loop | A paused trigger. |

A Session made from a loop says so in its context. Pane then puts one card in
Approvals, "Your N Loops are now Sessions with triggers", listing each loop and
linking its Session; it waits there until you click **Got it**. With no loops,
nothing is shown.

The loops' rows stay in Pane's database, each marked with the Session it
moved to, so the move never runs twice and nothing is deleted. A loop that
could not move (its project was deleted, say) stays unmarked, is named on the
card, and is tried again at the next start. The loops' run history is no
longer shown; its rows stay in the database too.

## Doing what a loop did

- **Add one:** `runpane sessions add-trigger --session <id|name> --name <name>
  --cron "<expr>" --message <text>`, or New Trigger… on a Session's menu.
- **See, pause, edit or run one now:** the bolt after a Session's name, or
  `runpane sessions get --session <id|name>`.
- **A run in a fresh worktree:** a project loop's run was a new Pane on its own
  branch. Now the Session's agent starts that worker each run
  (`runpane panes create`), so the message decides the repository, branch and
  agent.

`runpane loops …` now refuses with `ERR_RUNPANE_LOOPS_REMOVED` and points at
`sessions add-trigger`.

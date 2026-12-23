# To-dos (removed)

To-dos was an experimental work list. Pane no longer has it: no screen, tab, setting,
search entry or web app page opens it, whatever a saved setting says.

- **Its Sessions are ordinary Sessions.** Each one that isn't archived is in your Sessions
  list, in All machines and in Search, with its chat and Panes, and can move to another
  computer.
- **Nothing saved was deleted.** To-dos, their attachments and their activity stay in Pane's
  database (the `todos`, `todo_attachments` and `todo_activity` tables), and Pane no longer
  shows, changes or cleans them up. The saved `todosEnabled` setting stays as it was and
  turns nothing on.
- **Nothing runs.** Pane sends agents no `[From Pane, To-dos]` messages, holds no agents for
  machine load and raises no review cards. Cards To-dos raised earlier stay saved and hidden.
- **Agents are told so.** `runpane todos` and the `todos_*` MCP tools refuse with
  `TODOS_DISABLED` and change nothing. `--todo` on `report`, `notify` and `agents start` is
  accepted and ignored, so an agent that started earlier still gets its report, card or agent
  through. So is the `todo` input on the matching MCP tools. The first start after the update takes the To-dos text out of Session folders, the
  managed `AGENTS.md` section and Pane's skills.

**`agents start --todo` from an older `runpane`.** The agent starts and gets its task, and the
flag doesn't change the result or the exit code. That version also prints "Warning: the agent
started, but T-n was not assigned to its tab" and suggests a `runpane todos assign` command;
ignore it, since `todos` commands are refused. Don't run `agents start` again because of the
warning, or because it exits 1: exit 1 with a `panelId` in the JSON output means the tab opened
but the agent wasn't ready or may not have its task. Check that tab with
`runpane agents status --panel <panelId>`.

Start work in its own [Session](SESSIONS.md), and answer questions in
[Approvals](PANE_NOTIFY.md).

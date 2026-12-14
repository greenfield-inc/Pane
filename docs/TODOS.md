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
  through. The first start after the update takes the To-dos text out of Session folders, the
  managed `AGENTS.md` section and Pane's skills.

Start work in its own [Session](SESSIONS.md), and answer questions in
[Approvals](PANE_NOTIFY.md).

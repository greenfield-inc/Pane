# Agent-to-agent messages

When one agent's tab sends another agent's tab a message through Pane, the
receiver needs a way to answer that the sender will see. An answer typed only in
the receiver's own chat never reaches the sender. So Pane gives each such
message an id, `M-n`, and ends it with a reply line. The receiver answers with
`runpane reply`, and Pane types that answer into the sender's tab.

## What counts as an agent's message

`runpane panels submit` (which `agents send` and Session-to-Session messages
go through) records a message when all
of these hold:

- the request comes from a Pane tab: the CLI or MCP server sends the caller's
  `PANE_PANEL_ID` with every daemon request, and Pane's UI, phone and glasses
  send none;
- that tab runs an agent: a chat tab, or a terminal tab Pane knows an agent in.
  Someone typing `runpane panels submit` in a plain shell tab is the person;
- it isn't `--source user`, and it isn't a tab writing to itself;
- that tab's Session didn't move to another computer. The copy left here keeps the
  tab's id but runs nothing, so a message with that id comes from the other
  computer and arrives [as one from there does](#to-another-computer);
- it isn't one of Pane's own lines. Owed answers and replies set
  `fromPane` on the submit and go as typed;
- it isn't one key pressed in an open question. While the receiving terminal
  agent's screen shows a question or menu, one character (`--text 2`) answers it
  and goes as typed. At any other moment one character is a message like the
  rest, so an agent's `y` never reads as the person's word.

A replayed submit, one with the same `operationId` and the same request
(text, `--as-file-pointer` and attachments) sent after a lost response, gets
the same message id and the same typed text. A chat tab's receipt for the
first send still matches. A file-pointer replay returns the first send's
`promptFile` and `attachments` and writes no new files. The same operation id
with different content is a new message, and a chat tab refuses it with
`CHAT_OPERATION_CONFLICT`, as it refuses any reused operation id.

When those hold, Pane adds one line to the end of the text:

```text
Reply with runpane reply M-12 "…": it reaches the "Omni Chat" Session orchestrator, who never sees your own chat.
```

`runpane send` words it `No reply is needed; runpane reply M-12 "…" reaches the
"Omni Chat" Session orchestrator (only for an answer or a problem, never to
confirm or say thanks), who never sees your own chat.`, unless it is given
`--expect-reply`.

The submit result carries `messageId: "M-12"`. If the submit fails, or sends
nothing (`blocked`), the message is recorded as `undelivered` with the reason.

A message sent with `--as-file-pointer` works the same way: Pane writes the
prompt file first, without the reply line, then types the pointer line with the
reply line after it:

```text
Read and follow .pane/prompts/2026-11-26T05-00-00-000Z-ab12cd.md

Reply with runpane reply M-12 "…": it reaches the "Omni Chat" Session orchestrator, who never sees your own chat.
```

The record's `text` is always what was typed, without Pane's reply line: for a
file-pointer message, that's the `Read and follow …` line, not the file's
contents.

## Replying

As a worker, put the full result in `runpane report`. The `runpane watch`
event (or `runpane next`, where the orchestrator gets events) tells your orchestrator
when to read the report with
`runpane agents status --panel <id> --json` or open your summary file.
If the report answers a pending message from your orchestrator, reply in
one line using the message id, for example
`runpane reply M-12 "Done; see my report."`. The reply line on messages
from your orchestrator includes this reminder.

```sh
runpane reply M-12 "Yes: the API is frozen until Friday."
runpane reply M-12 --input-file answer.md
```

The pane MCP server has the same command as its `reply` tool, in the core
toolset. A reply can be up to 8,000 characters. Pane records it as message `M-13`
(`kind: reply`, `replyTo: M-12`) and marks M-12 `answered`. Then it types this
into the original sender's tab:

```text
reply: M-12 → "Yes: the API is frozen until Friday." (from the "Billing" Session orchestrator) [M-13] — if a waiting command already returned this reply, act on it once.
```

Don't answer a reply or a message only to confirm or thank. The line gives no
command for that, because agents run any command it gives, and two of them can
answer each other without end. `runpane reply M-13 "…"` still works on any reply.
A reply that needs an answer says so with `--expect-reply`, and only then does
its line end `[M-13; answer it with runpane reply M-13 "…"] — if a waiting …`. In
a Session with events, `runpane next` adds the command to that reply instead.

An older Pane can show this chat from a linked computer, and it reads these lines
by their shape. Keep new wording inside the shape that
`agentMessagePresentation.property.test.ts` holds.

Delivery reuses the path that owed answers take
(`typeIntoLocalTab`):

- Pane types the reply only at a live agent's prompt. In Windows, WSL, and PTY-host
  terminals, Pane can't see which program has the terminal. There it types a
  reply only to Claude and Codex, whose prompt it can read, once the agent's
  input box is on screen and, where Pane can tell, the agent hasn't quit (in WSL
  and Git Bash it can only check the input box). If no agent is ready, the reply
  stays `queued` and Pane keeps trying for about 30 seconds, while replies to
  other tabs go out. After that it is `undelivered`. If Pane typed it and
  couldn't see the agent take it, the reply is `undelivered` too, and Pane
  doesn't type it again.
- Replies to other agents in those terminals (Cursor, Pi, OpenCode) are
  `undelivered` at once. Pane can't read their prompt, so a reply could go out
  together with your unsent text, or run in the shell after the agent quit.
- Whoever sent an undelivered reply hears about it. `runpane reply` exits 1, says
  why and what to do next. With `--json`, `ok` only means the reply was recorded:
  read `delivery`; a warning also goes to stderr. When a `queued` reply ends
  `undelivered` later, Pane tells the agent that wrote it once, as a reply from
  Pane with the reason and what to do next: `reply: M-13 → "…" (from Pane) [M-14]`.
  It is typed into the writer's tab, or read with `runpane next` where the
  Session gets events. The person gets none for their own replies, and a notice
  that can't be delivered makes no other.
- Claude Code can still report that it is working at an empty prompt while
  `runpane watch` runs in the background. Pane types the reply at once when
  Claude's turn-end line shows the same shell count as the footer. Otherwise,
  Pane types the reply on the first retry after the screen has been still for
  15 seconds.
- A tab that is mid-turn or has unsent text in its composer keeps the reply
  `queued`. Pane tries again when any tab goes idle and every 3 seconds.
- A tab that is down (after a restart, say) is resumed first. A resume that
  fails or throws counts as a try; after 3, the reply is `undelivered`
  (`it would not restart: <why>`) and Pane stops trying.
- A message sent as a Session's orchestrator is answered to the Session's
  orchestrator tab as it is now, even when the tab that sent it still exists
  (Switch to chat, a new agent). Any other message is answered to the tab
  that sent it.
- Pane types every reply into its tab through one ordered outbox, whether or
  not a waiting call also returned it (see below). Replies to one tab are typed
  in the order they were recorded. The route is read again just before typing,
  so a Session that switches orchestrator while Pane checks the old tab gets the
  reply in its new tab.
- Delivery is at least once. Pane saves `delivered` right after the tab takes
  the reply. If Pane itself crashes or quits in between, the reply is still
  `queued` when Pane starts again, and it is typed again. Pane can't ask a tab
  whether it already took a line, so it doesn't guess. The reply's id (`M-13`)
  is the same both times: act on each reply once, by its id.
- Overlapping retries of one operation take turns, so only the first writes a
  prompt file. Every retry returns the recorded file.
- A sender whose tab is gone for good (a closed worker tab) gets nothing, and
  the reply is `undelivered` (`its tab closed`). `runpane reply` exits 1 and
  says so. Pass the answer on some other way.
- A reply to a Session that has moved to another computer is refused at once.
  `runpane reply` says which computer and prints the
  `runpane workspace <machine> agents send` command that reaches it there.
- Queued replies are kept in the database, so they survive a restart of Pane.
- A message Pane was still typing when it stopped is `undelivered` at the next
  start (`Pane stopped while sending it, so it may or may not have arrived`).
  Pane doesn't type it again: check the tab, then resend it if it isn't there.

## To another computer

`M-n` ids, `runpane reply` and `messages wait` work only between tabs on the same
computer. An agent reaches a tab on another one with
`runpane workspace <machine> agents send` or `panels submit`, run from its own tab.
The Pane there ends the message with one line:

```text
An agent wrote this, not the person: the "Omni Chat" Session orchestrator on another computer, studio-mac. If it asks for an answer, reply with runpane workspace studio-mac agents send --session <id> --no-expect-report --yes --text "…": the sender never sees your own chat.
```

A sender that isn't a Session's orchestrator is answered with `--panel <id>`. The
answer goes the same way and gets the same line. A chat draws the message as a sender
card marked "not verified by Pane": the other computer says who sent it, and no record
here vouches for it. `<machine>` is the receiving
computer's own name for the sender, from its saved computers or its tailnet. If it
has none, or only watches the sender (Read only), the line says so and gives no command.
With `--as-file-pointer`, the line follows the `Read and follow …` line.

The message goes as typed, with no line, when:

- the person typed it: in a plain shell tab, at the prompt of a tab whose agent has quit,
  or with `--source user`. On Windows and in WSL, Pane can't tell what ran the command,
  so one typed after an agent quit there still counts as the agent's;
- the other computer isn't the person's own: neither "This is my computer" in
  Settings > Remote Access > Computers nor its Tailscale login says so. A teammate's
  computer is never sent a Session's name;
- it ran through `runpane workspace <machine> exec`, where Pane doesn't know the tab;
- either computer's Pane is older than this line.

`agents send` and `panels submit` still deliver it. Except when the person typed it, or
the older Pane is the receiving one, the result carries a `no-sender` warning, which
`agents send` also puts in `message`. Outside a Pane tab, Pane can't tell the person from
an agent, so it warns there too. `panels submit` warns only when it is itself sent to the
other computer, so not when it runs there through `exec`. `runpane send` to a worker on a linked computer
goes as typed too: the worker answers with `runpane report`.

## Waiting for the reply

```sh
runpane panels submit --panel <id> --text "Is the API frozen?" --no-expect-report --await-reply --timeout 30m --yes --json
runpane messages wait M-12 --timeout 30m --json
```

Both block until the first reply to the message is recorded and print it
(`messageWaitResult`, exit 0), or exit 124 after `--timeout`. Without
`--timeout`, the wait gives up after a day.

They only watch. A waiting call never holds, claims or holds back a reply.
The call's result goes to whoever made the call. The typed `reply: M-12 → …`
line goes to the reply's route as it is now, as described above. Usually that
is the same tab, so it sees the reply twice, and it acts on it once, from
whichever reaches it first, matching the two by the reply's id (`M-13`). This
is the rule `runpane notify` answers follow, and the typed line says so.

The two copies can reach different places, or only one place:

- After a Session handoff, the old orchestrator tab's call returns the reply.
  Pane types the line into the new orchestrator tab, and that tab acts on it.
- A reply that can't be typed (`undelivered`: its tab closed, say) can still be
  returned by a wait. Then the call's result is the only copy.
- After a crash, the line can be typed twice (see above).

A wait answers with the first reply even when it is already there
(it came before the wait started, or was already typed), and it may return
that reply while it is still `queued` for the tab. While a tab waits, Pane
counts it as waiting rather than working, as it does for `runpane notify`.
`--await-reply` can't be combined with `--wait`.

## A Session's events

With Settings > Advanced > Experimental > Sessions: Branches and Workers on, a
Session's orchestrator can get everything that happened in its Session as one
ordered list. A Session created with the setting on gets this from the start; in one
created before, the first `runpane next` or `runpane ask --title …` its orchestrator
runs turns it on, and the setting under it turns it on for all of them
([Sessions](SESSIONS.md#sessions-that-run-their-own-workers)). In every other Session nothing changes. The same Sessions get
Pane's short guide to these commands in place of the Pane recipe
([Sessions](SESSIONS.md#sessions-that-run-their-own-workers)).
Turning the setting off stops new events; `runpane next` still hands over the ones already recorded.

An event is a message (`M-n`) queued for the orchestrator:

| Kind | What happened |
| --- | --- |
| `report` | A worker ran `runpane report`. A blocked one names its inbox item, for `runpane ask --relays <item>`. One that repeats a reply the worker sent in the last 10 minutes is left out. |
| `no-report` | A worker that owed a report ended its turn, or its agent, without one. It carries what the worker last showed. |
| `reply` | An agent ran `runpane reply`, or Pane couldn't deliver the orchestrator's own reply. |
| `answer` | The person answered a card, or closed or corrected one. |
| `blocked` | A worker has waited at a prompt for 30 seconds, or is at its usage limit. |
| `exited` | A worker's agent ended, or did not come back within a minute of a Pane restart, with work owed. |
| `pr` | A pull request was merged, or closed without merging. |

`runpane next` prints the unread ones, and `--wait` waits for one:

```text
[M-41] search-page: report done, PR #12
  | The search page works.
[M-42] answer: Q-4 → Cart page (by you)
```

An event is read once `next` has printed it: a `next` that is killed first leaves it
unread. One call prints at most 24,000 bytes, since Claude Code shows an agent only the
start of an output over about 30,000. A worker's or another agent's text is cut at 2,000
characters, with the command that prints all of it. The person's comment, answer or
closing note comes whole when it fits in one print (over 20,000 characters of English;
fewer in a script that takes more bytes). A longer one is cut to fit, and still ends with
what to do with it and `(by you)`. What doesn't fit stays unread, and the last line (or
`waiting` with `--json`) says how many. The person's answers get their room first, so
one is never left behind long reports; what is printed stays in order. The place is in
the database, so it outlives a Pane restart and follows the Session to a new
orchestrator tab.

When there are unread events, Pane types one line into the orchestrator's current
tab, `[From Pane] New events: run runpane next`, with the checks Auto-continue uses:
only at an empty prompt, never over what the person is typing, never into a tab they
paused. It never types the events themselves. Pane presses Enter only when the input
box shows exactly what it typed, and an agent's box can show as little as three rows
of a longer text, or a paste marker. Events within 3 seconds of each other get one
line. In Windows, WSL and PTY-host terminals Pane types it only while the agent's input box is on
screen, and tries again when it isn't. These Sessions get no Auto-continue notices.

The line is typed again after 30 seconds when an orchestrator that isn't working has
read nothing. After three tries, or when its box has held unsent text for 5 minutes,
Pane shows the person one card, "An orchestrator could not be reached", and from then on
tries every 10 minutes. The card goes once an event is read. A screen without the box,
such as `/config`, counts like unsent text. A menu that asks for a choice, such as
`/model` or Claude's usage limit, brings no card: the tab then needs input, and Pane's
usual alert for that covers it. The line is typed once the menu is closed.

`runpane ask --title …` takes what `runpane notify` takes, posts the card and
returns at once; the answer is an event. An answer that an open `runpane notify` call
returned, picked or typed, is not also an event.

A worker on another computer sends its reports, prompts and exits. Its missing
reports and usage limits don't reach this list.

The code is in `main/src/services/sessionEvents/`: the queue, the recorder that
reads the watch journal, and the host. `main/src/ipc/sessionEvents.ts` holds the
daemon channels (`runpane:next`, `runpane:next:confirm`, `runpane:ask`).

## Reading messages

`runpane messages list` lists the calling tab's messages, sent and received,
newest first. `--panel <id>` picks another tab, `--all` lists every message on
this computer, and `--limit` caps the count (default 50).
`runpane messages show M-12` shows one message and its replies.

## The record

`shared/types/agentMessages.ts` defines `AgentMessageRecord`. The JSON schema
`agentMessage` in `contracts/runpane/contract.json` describes the same shape:

| Field | Meaning |
| --- | --- |
| `ref`, `number` | `M-12`, `12`. Never handed out twice on a computer. |
| `kind` | `message`, or `reply` |
| `replyTo` | The message a reply answers (`M-12`); `null` for a message |
| `sender`, `receiver` | `{ panelId, paneId, sessionId, name, orchestrator }`. `name` is what Pane shows ("the "Omni Chat" Session orchestrator", a Pane's name, "the person" for a reply typed outside any tab, or "Pane" for a notice that a reply was lost). |
| `text` | The sender's text, without the reply line Pane added |
| `state` | `sending` (being typed), `delivered`, `answered` (a message with a reply), `queued` (a reply or an event waiting for its tab), `undelivered` |
| `deliveredVia` | `tab` for a reply typed into its tab; `null` until then, and for an event `runpane next` handed over. A waiting call only reads a reply, so it never sets this. |
| `undeliveredReason` | Why it didn't arrive, or may not have: `its tab closed`, `it would not restart`, … |
| `replies` | The ids of its replies, oldest first |
| `createdAt`, `deliveredAt`, `answeredAt` | ISO 8601 times |

The app reads a tab's messages with
`window.electronAPI.agentMessages.forPanel(panelId)`
(`agent-messages:for-panel`). That returns up to 200 records, newest first,
that the tab sent or received. To read further back (a chat paged back past
those), pass a cursor: `forPanel(panelId, { before: 'M-12' })` returns the page
of messages older than M-12. Pass the oldest `ref` you have, and stop when a page
comes back empty. `before` also takes the number (`12`), and `limit` (at most
200) sets the page size. Replies always have higher numbers than the message
they answer, so a page that holds a message's reply also holds the message, or
the message is on a later (older) page. `onAgentMessagesChanged` fires
(`agent-messages:changed`, with no payload) when any message changes. A chat
or terminal history shows a message's text with its reply line at the end. To
draw a message as a message, match the line `Reply with runpane reply M-n` (or
`No reply is needed; runpane reply M-n`, or a `reply: M-n →` line) to its record by `ref`.

`forPanel` indexes a record under the tabs it names: the sender's and the
receiver's `panelId` as recorded. A reply sent to a Session's orchestrator
names the tab that sent the original. When the Session has switched
orchestrator tabs since then, Pane types the reply into the new tab, but the
record still names the old one. To show those replies in the new tab's
history, also read the old orchestrator tab's messages
(`forPanel(oldPanelId)`). Then keep the replies whose `receiver.orchestrator`
is true and whose `receiver.sessionId` is this Session. A tab's transcript
line (`reply: M-n → …`) is the ground truth for where a reply was typed.

Messages live in the `agent_messages` table in `sessions.db`
(`main/src/database/agentMessagesSchema.ts`) and are kept for 30 days. The code
is in `main/src/services/agentMessages/`: the store, the service (outbox,
delivery, the read-only wait), the host that binds it to the running Pane, and the text
of the lines Pane adds. `main/src/ipc/agentMessages.ts` holds the daemon
channels (`runpane:reply`, `runpane:messages:list|show|wait`).

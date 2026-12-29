# Approvals (Pane Notify)

Agents ask you questions through Pane instead of waiting in their terminal.
An agent calls the `notify` MCP tool (or `runpane notify`), Pane tells
you (inside Pane, or by a system notification while Pane is in the
background), and the agent gets your
answer as the tool's result. Inside Pane, everything that waits on you is in
**Approvals**, filed under the Session it belongs to. `notify` is the agents'
side of it, and keeps its name in the CLI, the MCP server and the code.

## What an agent can send

`notify` takes one `ui` value, which picks the card:

| `ui` | Card | Result |
| --- | --- | --- |
| `options` | The question and 1 to 9 `choices` (`{label, detail?, recommended?, image?}`; `image` is a picture of the option, [below](#pages-and-pictures); `needsText` is deprecated: accepted, and such a choice is picked and sent like any other; omit it), or 2 to 4 `questions` (`{title, choices}`, one pick each) instead. Approvals inside Pane shows four, then **More**. | `{answer, note?}` (`answers[]` too for several questions: one per question, a pick or the person's own words), or `{reply, picks?, id, next}` when the person typed something ([Replies](#replies-and-new-versions)) |
| `approve` | Deny and Approve, plus a disclosure with the preformatted `detail`. `detailLabel` names the disclosure (up to 40 characters; default **Show details**). The phone app has no disclosure: it shows `detail` open, in full. | `{approved, note?}`. A lease card (an approve card with a lease section, posted by `runpane secrets lease`) returns `{status: "leased", project, names, leaseId, expiresAt, machines}` or `{status: "declined"}` instead. |
| `ask` | A text field, with optional `suggestions` as chips above it. | `{answer}` |
| `secret` | A masked field with **Save securely** and **Decline**. Created only by `runpane secrets request` (MCP `secrets_request`), never with `notify --ui`. The host saves the value as a [Pane secret](PANE_SECRETS.md) and drops it; it never reaches the agent, history or other screens. No Undo. | `{status: "saved", project, name}` or `{status: "declined"}` |
| `info` | One line, with at most one `action` button (`{label, url}`). It returns at once and hides after a few seconds. | `{delivered: "screen" \| "inbox"}` |

Every card takes a `title` (one line, wrapping to three) and an
optional `context` shown under **Details** and in the round. A `context` that
is a status file or a `needs_you` block, as JSON, never shows raw: Pane shows
its question and `why`, adds its `files` as links, and turns an `ask` with no
`suggestions` into an `options` card with the question's `options` as choices;
other JSON shows one `summary`, `step` or `title` line, or none. On `--update`
the new context is read the same way, but the card keeps its `ui`, and its
choices and links unless the update passes them (`--choices`, `--questions`, `--links`), and its Explainer page
unless the context names one in `summary`. A context with a `summary` page and no words for
the person keeps the card's text. Prose stays as written, even
when it starts with `[` or `{`. A card shows up to 6 links; when a status file's `files` add more, the context's
last line names the rest (`More links: …`). Any card also
takes up to 6 `links` (`--links`), related files and pages shown as chips:
`{label, path}` for a file on the asking machine (relative to its working
directory, `~/` for the home folder), `{label, url}` for an http or https
page, or `{label, approval}` for another approval (its id or Q-n). A `url`
that is `file:///abs/path` (or `file://localhost/…`), an absolute path or a
Windows drive path is taken as the file's `path`. A `file:` URL naming another
host (never a network share), a relative or badly escaped one, and any other
non-http(s) `url` is refused with the `path` form in the error. Older Panes
ignore links.
In Approvals, clicking a chip opens it as a tab beside the card: a file in an
editor tab, a page in a browser tab, another approval in place, with **Back**.
A Q-n names an approval from the same Session (or, outside one, the same Pane)
on the same machine as the card, a waiting one first; when there
is none the tab says so rather than open another Session's Q-n of that name. A
card asked from outside Pane has no such place, so only a link by id opens
another approval from it.

Agents make sure the person has at least one HTML page that explains the
decision. A card approving a plan, design or other HTML page that already
explains it links that page. Otherwise it carries its own `.html` **Explainer**
page written for the person: a worker's `--summary-file`, or `summary` in a
`needs_you` (a status file's, or one passed as `context`). They copy
[`docs/approval-page.html`](approval-page.html), which
`runpane docs read --doc docs/approval-page.html` prints: one scroll, one box
per decision with its number, why it came up, the screen it changes and the
recommended pick in green, light or dark with the app. It may use inline
scripts (a lightbox, tabs) but nothing from the network (see
[Pages and pictures](#pages-and-pictures)).
Without one, Pane builds the Explainer from these fields in the same look (D-225): the two share
one style sheet (`main/src/services/notify/approvalPageStyle.ts`). Either page
follows the light or dark theme Pane shows it in, not the system's: the machine
that holds the approval settles the page's `prefers-color-scheme` rules for the
screen that asks. When the machine that holds the approval sends a
linked `.html` page or the Explainer page to a screen (another machine, the web
app, the phone, or the Explainer on the same Mac), it puts the page's relative
images, `srcset`, stylesheets (`<link>`, `@import` with its conditions), CSS
`url()` and fonts inline as `data:` URIs (`main/src/services/pageAssets/`), so
eligible files beside the page are sent with it. It reads only files in the
page's own folder, or, when the page is inside the worktree of the Pane that
asked or that approval's Session folder, anywhere in that folder. The scope is
the approval's own: a screen asks for a linked file by its approval
(`autopilot:read-doc` with `approval`), and only that approval's links are
served; a read that names no
approval gets its folder only. The post-time check uses the scope of the item
that will be served (the card an `--update` changes keeps its own). Links are
followed, and the file read is the one that was checked: opened without
following a final link and bound to the checked file (same identity, size and
modification time) before a byte is read, a regular file, read no further than
its size. A stylesheet is read only from a `.css` file: a `<link>` or
`@import` that lands on any other file is left out unread. A `srcset` is parsed
only up to the page's reference limit, and the rest stays as written. `http(s)`,
`data:` and `#` references and `<script src>` are left alone. A page that would
pass 16 MiB first leaves out a stylesheet too large for it alone, then
downscales images wider than 1600 px to at most 1600 px (macOS's thumbnailer,
which keeps the work off the main thread, may give 1024 px), within pixel
limits, largest first, marking each such `<img>` with `data-pane-original`
(the reference as written, so the image viewer can fetch the original), then
replaces the largest that still don't fit with a placeholder naming the file,
why, and the machine; a page whose own HTML is over 16 MiB still opens only on
that machine. Waiting for a turn and downscaling share a budget of about 7
seconds per request, inside the 10 a viewer waits: an image not downscaled by
then is a placeholder saying so, a page that never got its turn goes as
written, and neither result is cached. At post time Pane warns about each reference that won't show, with
its reason: outside those folders, missing, not a regular file, too large, a
stylesheet, font or media file left out, remote in an Explainer, a placeholder, or
a page sent without its files because even placeholders don't fit. Agents write a card to decide on
its own, for a reader who never saw the Session: each item named by what it
is, not only its id; the current state, what each option does and the risk of
waiting; the system or document it changes, linked. It has a
one-line title of about 80 to 100 characters, `context` of one or two sentences
on why it matters (up to 240 characters), 2 to 4 choices each with what it does
(`detail`) and exactly one `recommended` (for a choice that needs the person's
words, such as "Change something", say so in its `detail`; the person types
them in the reply box), and links to every reference: files,
PRs and other approvals. Its links are what the person reviews (PRs, HTML
pages, mock-ups, screenshots), not files written for agents (Markdown briefs,
status JSON, logs, handoff notes, review findings) unless the decision needs
one.

A link can also be a Pane tab the person must act in, such as a browser tab
stopped on a sign-in page or a terminal waiting at a prompt:
`{"label":"Sign-in tab","panel":"<panel-id>"}`, with `pane` only for a tab that
is not on this computer. Opening it in Approvals shows that tab itself, live,
beside the card; "Open in Pane" goes to it in its own Pane, or in its Session
when it is one of the Session's own tabs. While the card shows a tab, the tab's
own place says so instead of drawing it twice. On a card from another machine it
offers "View it live on <machine>", which opens that machine's Pane or Session on
that tab the way View live does. A tab that can't show says why: it was closed, its
Pane or Session is archived, its computer is offline or not connected, or no Pane
or Session there has it. On the phone it picks the
tab beside the approval, or opens its Pane. A worker names the tab with
`runpane report --state blocked --act-in <panel-id>` (a tab of its own Pane):
the card then shows "Open <tab title>" as its main action under the title, and
keeps it when the orchestrator relays the card or updates its links. In a
status file's `needs_you.files`, a tab is written as the link
`runpane links create --pane <id> --panel <id>` prints
(`pane://open?pane=…&panel=…`). A `url` that is a pane:// link is refused,
naming the `panel` form. Pane stores a tab link with that pane:// address too
(`shared/types/notify.ts`, `tabLink`), so a Pane or phone app from before tab
links reads it as a page link it will not load, and the rest of the machine's
cards still arrive.

Every way of asking goes through one check
(`main/src/services/notify/cardCheck.ts`): Pane refuses a title over 160
characters or with a line break, two recommended options in one question, and a
title or question asking the person to sign in when the card has no web page,
tab link or `--act-in` tab to do it in (`ERR_NOTIFY_SIGNIN_LINK`). It returns a
warning for each softer miss (among them a subtitle asking for a sign-in with
no such link, no Explainer page and no linked `.html` page, and links that are
mostly `.md`, `.json`, `.log` or `.txt` files), which `runpane notify` and
`runpane report` print. A file the title, context, a question or an option
names by absolute, `~/` or drive path (whole when it is in backticks or
quotes, so spaces are fine) but no link opens is attached as a link, with a
warning; when the card's 6 links are full it is refused instead
(`ERR_NOTIFY_LINKS_FULL`). A path with a file extension that isn't on the disk
is refused (`ERR_NOTIFY_UNLINKED_PATH`) when its top folder is, and warned
about when it isn't. Folders, routes and other paths without an extension stay
plain text (`cardAdmit.ts`). An `--update` or a relay is checked as the card
it leaves, and only for paths it adds; files it names join the card's links,
and without `--links` it keeps the card's own. Because a card's
call waits on the person, often in the background, `runpane notify` first
runs the same check without posting (`runpane:notify:check`) and prints its
warnings on stderr before it waits; `runpane notify --check` prints the
checked card and posts nothing. An old paragraph card (the whole question in its title,
with no buttons) is first split by fixed rules into a title, options and
links (`cardTidy.ts`); the card reads "Tidied by Pane" and **Show as sent**
shows what the agent sent.

**Phone text.** On a card that waits (not `ui info`), small surfaces (the
phone alert, widgets, the Watch and the Live Activity) show three short pieces in place of the title, `context` and
choice labels: a headline (`--headline`, up to 40 characters: what is needed,
starting with the verb), a subhead (`--subhead`, up to 80: why) and a button
word on each choice (`short`, up to 12). A worker's status file gives them as
`needs_you.compact` (`{"headline": "…", "subhead": "…"}`) and an option written
as `{"label": "…", "short": "…"}`; `runpane report --state blocked` takes the
same flags, and an orchestrator adds them to a relayed question with
`--relays <item> --headline … --subhead …` when the worker's card has none.
They show on a locked phone, so agents are told never to put a Q-number,
`#123`, a commit hash, a file path or a secret in them. Pane refuses one past
its limit, empty or with a line break, and a word that is another choice's
word or label (`ERR_NOTIFY_COMPACT`, in `compactCheck.ts`); it warns on a
missing headline, ids in the headline or subhead, a headline that is only the
title's first words, and, on a card with 1 to 3 choices, a long label with no
word. A card without them gets
text cut down from its title, `context` and labels by one shared function
(`shared/approvalCompact.ts`), and `runpane notify --check` prints the small
text marked as the agent's or as cut down. A button word answers for its
choice, so a phone that sends "Fix first" records "Fix focus, then merge". The
approvals rules ("Phone text") and the `notify` tool's notes carry this, with
a good and a bad headline.

**Which card.** Pane's approvals text (`main/src/services/approvalsRules.ts`,
"Asking the person in Pane") is the one rule every Pane text carries: Claude's
own card (AskUserQuestion) only for a quick question that answers the person's
latest message in the chat they are typing in and only steers that turn;
everything else, including any worker's question in a Session, is an approval
card. Codex and other agents without a built-in card always use an approval.
`main/src/services/approvalsRules.test.ts` fails when a copy drifts.

When Approvals is off or Pane isn't running, the result is
`{unavailable, next}` ("Approvals are off in Pane.") and the agent asks in its
terminal as it does today.
For an API key, token or password, agents call `secrets_request` (or
`runpane secrets request`), never `ask`. When that returns `unavailable`, the
agent asks you to save the secret in Pane under Settings > Secrets.

```sh
runpane notify --ui options --title "Which session store should the refactor use?" \
  --choices '[{"label":"Postgres table","recommended":true},{"label":"Keep Redis"}]' \
  --links '[{"label":"Plan","path":"docs/plan.html"},{"label":"PR #12","url":"https://github.com/acme/app/pull/12"},{"label":"Q-12","approval":"Q-12"}]'

# Several questions in one card
runpane notify --ui options --title "Q-20: How should the release train start?" \
  --questions '[{"title":"Turn it on now?","choices":[{"label":"Yes, turn it on","recommended":true},{"label":"Not yet"}]},{"title":"How many trains?","choices":[{"label":"One train","recommended":true},{"label":"Two trains"}]}]'
```

## Who asks: Sessions

Pane files each item under the Session its Pane belongs to (a Session's own
orchestrator tab is marked as the orchestrator). Items from a Pane in no
Session go under "Not in a Session". Items Autopilot asked before it was
removed still go under "Autopilot", marked "written by Autopilot".

- **Workers in a Session don't call `notify`.** Approvals come from the
  Session's orchestrator, not from the agents in its Panes. A worker reports
  blocked to its orchestrator (`runpane report --state blocked --question
  "<question>"`, with its options as `--choices` or `--questions` in the JSON
  `runpane notify` takes, or with `--summary-file <status file>` whose
  `needs_you` lists them). A question that ends with its options in brackets
  ("(A / B)") and gives no buttons either way is refused
  (`ERR_REPORT_PACKED_OPTIONS`) and nothing is shown; a question with no
  options is an open question, answered in words. A unit in brackets with a
  spaced slash, "(requests / second)", reads as options too: when you ask for
  a value, word it as prose ("in requests per second") or drop the spaces
  ("(requests/second)"); the refusal says so. That question is a card at once, with an answer box, and it
  rings once the orchestrator relays it or after 10 minutes, so the orchestrator
  first settles what the plan already answers. Your answer goes straight to the
  worker's tab (`answer: Q-n → <answer> (by you)`), even with the orchestrator
  down. A typed reply goes there too (`reply: Q-n → …`), and to the
  orchestrator that relayed it when the worker can't read it
  ([Replies](#replies-and-new-versions)). A worker's `notify` call isn't shown: it returns `unavailable`, "Not shown to the
  person: in a Pane Session, only the orchestrator asks the person.", with a
  `next` that says to report blocked. Claude's own permission and plan
  prompts and a chat tab's prompts on a worker tab are the tool asking, so
  they still reach you, filed under the Session.
- **A Session orchestrator** keeps every item that waits on you posted to
  Approvals exactly once, titled with its Q-n and with the worker's files as
  links. It relays a worker's question into that card (`runpane notify --relays
  <item> ...`), which gains choices, context and links, then records the decision
  (`runpane inbox ack <item> --decision <D-n>`), and the card reads "Recorded as
  D-n". It posts its own items with `runpane notify ... --json`. Both run as
  background commands, so it stays free to talk: you can ask it about an item in
  its own tab while the card waits. The
  full rule is in the orchestrator guide
  (`runpane docs read --doc skills/pane-orchestration/SKILL.md`, "What waits
  on the person"). A second card from an orchestrator on the older rules keeps
  working for one release.
- **Any other agent** calls `notify` as before.

Claude and Codex terminal permission prompts and chat tab prompts come
straight from the asking tab, filed under its Session.

Each row also names the machine that wrote it twice: `machine`, its
hostname-style name, which macOS changes with the network (`Mac`,
`Tylers-MacBook-Pro`, `tylers-mbp`), and `install_id`, the stable install id
made on first start (`machineId` in `config.json`). Nothing keys on
`machine`. Rows written before `install_id` was added keep it empty.

## Codex terminal MCP prompts

With **Settings > AI agents > Answer prompts from Pane** on, a Codex terminal
request to run an MCP tool also appears in Approvals. For a standard prompt,
Pane reads the outstanding call from the tab's Codex transcript and shows
the arguments with sensitive fields redacted. **Allow once** and **Cancel**
apply to that call only. Pane checks the call and the terminal again after
the Undo period.

Use **Open** to decide in the terminal when the prompt has custom wording,
the call is ambiguous or unavailable, the details exceed 32,000 characters,
or Enter would select a different option.

Permission prompts require a person in Approvals or the tab. Pane refuses
automated input, including single keys and composer submission, until the
prompt closes. Ordinary questions and folder trust menus still take keys.
For a remote decision, use a paired phone with a verified device ID or
paired glasses. Other remote clients can open the prompt for review and
leave the decision to someone at the host computer.

## Claude's own prompts

Claude tabs Pane starts also ask their permission and plan prompts in Approvals,
without the agent calling `notify`. The terminal shows the prompt as usual;
the first answer from the terminal, Approvals or the phone wins.

- **Desktop Approvals** shows Claude's choices: Yes, each "Yes, and don't ask
  again for …" or "Yes, and allow access to …" that Claude suggests, and No.
  A note on No tells Claude what to do instead; without one, Claude stops and
  waits, as No does in the terminal. A plan shows its text with "Yes, and
  auto-accept edits", "Yes, and manually approve edits" and "No, keep
  planning".
- **The phone** lists the prompt under home's **Needs you** with **Yes** and
  **No**, and its alert carries the same two buttons. The approval's page
  has every choice.
- **Answered in the terminal**: Pane closes the question and lists it in
  Done today as "Answered in the terminal".
- **The whole command, plan or tool input** is on the card, so Yes never
  approves something you couldn't read. One over 32,000 characters is too long
  to show: its question offers no choices and says to answer in the terminal.
- **After 10 minutes** Claude stops waiting on Pane. The question stays, says
  "Claude is asking in the terminal now" with **Open**, and loses its choices;
  answering in the terminal clears it. An answer still in its 3-second Undo
  hold then never reaches Claude, so it is dropped the same way.
- **The first prompt** after an update adds a one-time note to Approvals.

How it works: each Claude launch gets an http `PermissionRequest` hook aimed
at a loopback endpoint on the machine running it, with a token for that tab.
Claude reads only the last `--settings` flag, so Pane writes one settings file
per tab (owner-only, in `claude-prompts` under Pane's data folder) that merges
its hooks with any `--settings` the command already passes, and launches with
that file instead. The file is written with this setting off too, for the
`SessionStart` hook that tells Pane which conversation the tab is on
([CHAT_TABS.md](CHAT_TABS.md#switching-a-terminal-tab-to-chat)). A command whose `--settings` Pane can't read, or a tab
whose settings file Pane can't write, launches unchanged. Wrapped launches, commands that don't start with `claude`, SSH tabs
and WSL tabs keep their command, and their prompts stay in the terminal.

Turn it off in **Settings → AI & Agents → Answer prompts from Pane**. Off
takes effect at once; a tab started while it was off picks it up when it
restarts.

## Chat tab prompts

[Chat tabs](CHAT_TABS.md) send their ACP approvals to Approvals too, with exactly
the choices the adapter sent (the phone's Yes and No are its allow and reject
choices). A question (ACP form) is asked one field at a time, titled "(1 of 3)"
with the field's title when it has more than one: single choice and yes/no as
options, multiple choice as free text naming the choices (comma-separated, with
each choice as a chip), text and numbers as free text. A typed answer to a
choice fills the form's matching free-text field (AskUserQuestion's
`question_0_custom`). The last field sends the whole form as one answer; "Skip
question" declines it. The first answer wins: an answer from Approvals reaches
the agent, and a card the chat tab answered first closes as "Answered in the
chat", along with the rest of its form. In Approvals the card shows beside the
chat tab, which docks the same prompt above its composer.
**Settings → AI & Agents → Answer prompts from Pane** turns this off too. A chat tab waiting on a prompt reports
`blocked`, so phone alerts follow it like a terminal agent's.

## Long waits

A question waits until you answer it. How the call stays open depends on the
client:

- **Claude Code and Codex** wait in one call. Claude Code moves a call that
  runs past about 2 minutes into a background task and ends its turn; your
  answer still reaches the agent when you send it. Pane's MCP server sends a
  progress notification every minute, and Pane registers the server with
  Codex using a 24-hour tool timeout.
- **Cursor's CLI** ends every tool call after 60 seconds. About every 50
  seconds `notify` returns `{waiting: true, id, next}`, and the agent calls
  `notify` again with `resume: <id>`. The card doesn't change. Asked from
  outside Pane, the loop ends after 15 minutes without an answer and the call
  returns `unavailable`; asked from a Pane tab, it keeps going. Cursor asks
  "Run this MCP tool?" before every call, resumes included; pick **Allowlist
  MCP Tool** once so a waiting agent doesn't stop at that prompt.

A question asked from a Pane tab doesn't depend on the call waiting on it. If
that call ends (you interrupt the agent, a background command hits its time
limit or is stopped, the agent restarts, or it doesn't resume within 30
seconds), the card stays open. Whenever no call is waiting at the moment it is
answered (that call ended, or the agent is between `--resume` rounds), the
answer is typed into the asking tab as
`answer: Q-n → <answer> (by you)`, the way a worker's answer reaches it; a typed
reply arrives as a `reply:` line, and a close as `closed: Q-n (by you)`. A later
`runpane notify --resume <id>` still gets the answer; if that resume comes
while the line is still waiting for a busy tab, the line isn't typed. The card
closes only when you answer or close it, its asker withdraws it with
`runpane notify --close <id|Q-n>` ("closed: its asker withdrew it"), or its
tab, Pane or Session is gone (see
[When an approval goes away](#when-an-approval-goes-away)). Codex 0.164 doesn't
tell Pane when you press Esc, so Pane lets go of the call when a Codex panel
sits idle at its prompt for 10 seconds; the card waits on the same way.

`--close` withdraws only a card that is still waiting. A reply still waiting
for the asking tab to be free is dropped with the card. While your reply is
being typed into that tab, `--close` is refused (`ERR_NOTIFY_ANSWERED`): the
reply becomes the answer once it lands. Only the tab that asked a card can
withdraw it, and Pane decides which tab that is from the tab identity the
caller sends (`PANE_SESSION_ID` and `PANE_PANEL_ID`), as it does for every
`runpane` call. This stops ordinary tabs closing each other's cards. It isn't
a security boundary: a program that can already call Pane's daemon can name
any tab.

A question asked from outside Pane has no tab to take a late answer, so it
closes when its call ends and isn't resumed within 30 seconds ("closed: the
asker stopped waiting").

## Where questions show

- **Inside Pane: Approvals.** An **Approvals** row in the sidebar's top list
  shows an amber count of the items waiting (none at zero);
  clicking it, or pressing ⌃⇧Space while Pane is in front, opens the Approvals
  screen in the main area, and clicking the row again returns you to the view
  you left. The sidebar keeps the Sessions list,
  and each Session and Pane row shows an amber count of the approvals waiting
  from it. The row's count is the sum of every Session's count plus items not in a
  Session, across saved machines; in the one-machine sidebar its tooltip says
  how many of them wait on other machines. Beside
  it, the queue has **Waiting** and **Done today** tabs and a **Group by** menu,
  remembered per device: **By Session** (the default) and **By project** group
  items, each group placed by its newest item; **Most recent** lists them flat,
  newest first, each row naming its Session and machine; **Sidebar order**
  groups by Session in the order the sidebar shows them (the All machines
  arrangement when that's on), following a drag there, with Sessions the
  sidebar doesn't show last, newest first. Each group sits under a
  one-row header: its computer's mark (point at it for the computer's name),
  its full name and its waiting count. Under a Session's header a row shows only
  its question, on up to two lines; elsewhere it also names who asked and where. Waiting sorts by when it was asked and Done today by when it was
  answered. A new item never moves the selection or the selected row. The
  list stays compact rows, each with a chip for "Claude replied" or "Updated · ready again", and a line
  when an agent couldn't answer the person's comment. The ones an agent has sit
  on a shelf under the list instead ([While an agent has it](#while-an-agent-has-it)). The selected item opens
  in **the approval column** beside the list (see below); its pager follows
  the list as grouped. **Go to Session** in the column's header opens the
  Session an orchestrator's item came from; **Go to Pane** opens a worker's or
  a standalone item's Pane, on the tab that asked. Another machine's opens on
  that machine. Below about 1,100px wide,
  the list stacks above the column. After a pick, the column shows "Sent:
  …" with **Undo** for 3 seconds; the item then moves to **Done today**,
  which lists the last 24 hours, updates (`ui info`) included. **Archive**
  closes a waiting item without opening it: hover a row (or move the key
  focus to it) and click the archive button where its age sits, press ⌫ on
  the focused row, or choose **Archive all** in a group header's **⋯** menu, shown in
  the count's place while you point at the header. Nothing
  asks first: the items leave the list and every count at once, a toast
  offers **Undo** for 5 seconds (it brings the items and the selection back),
  and when it ends each asker is told the person closed it, as by the
  column's **Close…** with no reason. Archiving again while the toast shows
  joins it and starts it over, so one Undo brings back every one. The
  selection moves to the next row. On the phone, swipe a Needs you row left
  to **Archive**, or tap the trash on an opened approval or a Session's
  approval card and pick **Close now**, with the same Undo; **Close with a
  message** sends the close at once with the typed or dictated message as
  its reason. A close the computer refuses shows why
  under its row until dismissed. Permission prompts, relayed questions
  and items on an unreachable machine have no archive. Inside Pane there is no
  Notify row in the sidebar.
- **The approval column**: one tabbed column for an approval, the same on
  every surface. Its one header row pages through what's waiting (‹ n of N ›, ←
  and → while it has focus), holds the tabs, and ✕ closes it. On the Approvals screen ✕ is
  **Dismiss**: the column closes without answering, the item stays in the list
  and no other item opens until you pick a
  row; keyboard focus goes to that row. Its tabs are **Decide** (the
  subtitle, each question with its why and options, recommended ones
  marked but none selected until you pick, what was said and changed since it was asked, and one reply box that grows up to half the
  column; see [Picking, typing and sending](#picking-typing-and-sending)), **Explainer** (one HTML page: the asker's own, an `.html` passed as a
  worker's `--summary-file` or `summary` in `needs_you`, else one Pane writes
  from the card and the worker's status file; it renders walled off with no
  network, the same on the Mac and from another machine, and with scripts off
  in the web app and on the phone; see [Pages and pictures](#pages-and-pictures)),
  the linked files (in the document viewer), URLs (in the
  in-app browser) and other approvals (in place, with Back). Beside them,
  **Go to Session** or **Go to Pane** opens where it was asked, left out when
  you're already in it. Two or more links share a **Files** tab with their
  count, which lists them in a row over the open one. In a **Session**, the
  column lays over the Session's right split view without resizing it, and ✕
  ("Back to <tab>") shows the split again as it was; with the split closed it
  opens it, and ✕ ("Close split") closes it again. The divider stays, and drags,
  under an open approval. A new
  approval asked while the Session is shown opens there on its own, once,
  unless the column already shows one; it never moves keyboard focus. A
  worker's question waits while its orchestrator may answer it and opens when
  relayed, and the chat's own prompts stay in the chat. There it is a
  focus stop of its own: Focus Right (⌘⌥→) and F6 move into it from the chat,
  the tab keys (⌘⇧[ ⌘⇧], ⌘⇧1-9) walk its tabs while it has focus, Focus Left
  or Esc go back to the chat's message box, and its active tab carries the
  accent only while it has focus, as a split's does. By keyboard, each
  question is one Tab stop: ↑ ↓ move and pick, 1–9, Space or ↩ pick in the
  focused question (never clearing a pick), Tab goes to the next question and
  then the reply box, and ⌘↩ sends from anywhere in the approval. That is the
  whole hint: "1–9 picks", then what ⌘↩ sends once there is something to send (D-653). Nothing is picked for the
  person, recommended or not. ⌥⌘A (Ctrl+K Ctrl+A on Windows and Linux)
  opens it from the chat and goes back again; ⇧⌘A opens or closes Approvals
  while Pane is in front. ⌘F finds text in Decide, the Explainer and each
  reference, a linked page or web page included, wherever focus is: the sidebar just after opening Approvals,
  the reply box, or inside a page. A card opened from a chat takes ⌘F in its
  column. ⌘/ lists every key. The right
  sidebar (Files, Changes) is never covered. The Session's title
  bar shows **Approvals n · n ready**, and a Session row's count in the
  sidebar opens the newest ready-again approval, or the first waiting one. A
  Session's orchestrator chat docks one compact card above its composer, for
  the cards of the machine the Session is on (none from a machine gone
  offline):
  who asks, the title and subtitle across the card, and a bottom row with ‹ n
  of m ›, the reference count, Explainer and **Open**; its pager stays in step
  with the column's. Its ✕ (**Dismiss**) takes the card out of that chat
  without answering it (and closes the column if it was open there): it
  keeps waiting in Approvals, and comes back to the chat only when it changes
  (a new version, a comment, a reply or ready again). Focus moves to the next card (the
  one before when it was last), or to the message box when none is left. The chat's own AskUserQuestion isn't docked: the chat
  already shows Claude's card, and Approvals and the phone keep the copy.
  A line above the card says which approvals wait on their agent
  ([While an agent has it](#while-an-agent-has-it)), then how the last reply was taken, with **Reopen**. "Taken as your answer" shows only on that
  approval, its row and that line. The card open in the column has a darker
  grey outline and an **open** label. In a Session, the chat tab is live too: an orchestrator's item shows its
  Session, and a worker's or a Pane's item shows the tab that asked.
- **The round**: press ⌃⇧Space (Ctrl+Shift+Space
  on Windows and Linux) from any other app for a centered panel that works through the queue by
  keyboard: nothing starts chosen; number keys or arrows choose, ⌘↩ sends
  (↩ in the note sends too), → skips, Tab adds a note (a note with no pick
  goes as a reply on its own), Esc closes.
- **The menu bar or tray icon** shows an amber dot while questions wait. Its
  menu lists them and holds Pause for 1 hour, a way into
  Approvals, and its settings. It also shows how many agents run, with Open Pane
  and Quit and stop agents ([Keep agents running](KEEP_RUNNING.md)).

### Picking, typing and sending

The same on every card inside Pane: the column, the round, the browser and
the phone app.

- **A pick never sends.** A click or tap picks an option (again takes it back),
  and **Send** sends it, on Approve and Deny too. Nothing starts picked. Only
  the buttons on a phone alert, the Watch and widgets answer in one tap. Cards
  for a secret, a secret lease and the Mac's health keep their own buttons.
- **Your own words go in the reply box.** For an option that needs your
  words, such as "Change something", the agent says so in its detail, and you
  type them in the reply box at the bottom of the card. Picks and typed words
  go together as one reply, and a pick always sends, with words or without.
  An older agent may still mark such an option `needsText` (deprecated): Pane
  treats it like any other option, on every screen and button.
- **The mic** sits just left of Send in every box. While it records, ✕ throws
  the words away, ✓ puts them in the box, and Send stops, adds the words and
  sends the reply as one message. If the words can't be read, nothing is sent
  and the box keeps what it had. Leaving the card stops the recording and
  keeps the words on that card. A box for a secret has no mic.
- **An unsent reply is kept** on the device it was typed on, through a reload
  and through an update to the card, for 30 days. A pick stays only if its
  option still reads the same; when the question itself is reworded, a pick
  stays only on a card with one question and words in the reply box. Sending it clears it.
- **Files**: attach them with **+**, a paste or a drop in the desktop app, and
  with **+** in the phone app. They are copied to the asking Pane's computer
  and go with the reply.

**Keys on a card.** With the pointer over a card in Approvals, its keys work:
a choice's number picks it, Y picks Approve, N picks Deny, ⌘↩ sends (D-653), and typing
starts an ask's answer. Keys typed into a field (a terminal, a chat composer, a search
box) stay there, even with the pointer over a card. Keys work whatever Pane's keyboard-shortcuts setting says. On
Approvals, **More** (or **Details**, when choices have notes) opens the card in
place with every choice, its note and **Send**; ↵ or ⌘↩ there does what **Send**
does, sending the pick with its note, or the note alone as a reply.

✕ (**Dismiss**) on a card inside Pane hides a question without answering it; it keeps waiting in Approvals.
Keyboard focus moves to the next card.
A dismissed question no longer counts as open for its Session: the Session's
count and badge leave it out, and it doesn't hold back a move to another
machine. It counts again when it changes (a new version, Undo or a reopen).
Right-click ✕ to bring it back in 10 minutes, in 1 hour, or when you next
switch to Pane. The clock at the bottom right of a card snoozes it for 3, 5
or 15 minutes: it leaves the queue, then comes back in its place in it, and Approvals shows it with its return time. The agent keeps
waiting through a snooze or reminder.

### Pages and pictures

An option can carry a picture: `image`, an image file on the asking machine, in
full or relative to the folder it was asked in. It shows with the option and
opens full screen, on the desktop in the image viewer below. Only its own
approval can read it, and only as a PNG, JPEG, GIF, WebP or SVG of at most 8 MiB
(`main/src/ipc/linkedFiles.ts`; the phone draws no SVG). When it can't be read,
or the phone or computer runs a Pane from before pictures, the option shows as it
does without one. A worker's card on another machine leaves its pictures out.

In the desktop app a card's web link (`url`) shows its page under a bar with Back,
Forward and the page's title and host (a pull request's shows without the bar). The
page stays open while the person is elsewhere, so a sign-in that lives in the open
page lasts: one app-level layer holds it (`CardWebPageLayer`, on the pattern of
`BrowserLayer`) and every place the card is open shows that same page. At most five
are kept. One left hidden goes after 15 minutes, or once its card is answered, gone
or links another address (`frontend/src/components/approvals/cardWebPages.ts`).

An approval's HTML pages (its Explainer and each linked `.html`) are pages the
asker wrote, so Pane runs them like a browser tab with walls (D-680). In the
desktop app each page is served from memory at its own `pane-page://` address
(`main/src/services/approvalPageRules.ts` and `approvalPageSession.ts`), inside a `<webview>` whose in-memory
session keeps no storage, refuses every permission and download, and loads
nothing but the page itself and `data:` URIs; the page's header policy
(`APPROVAL_PAGE_CSP` in `shared/types/approvalPage.ts`) allows inline scripts and
styles and nothing from the network. The page can't reach Pane's window, its
storage or its API, can't open a window or navigate away, and a page that
hangs runs in its own process. One thing does leave the machine: DNS lookups.
A page's script can name a TURN server by hostname in WebRTC, and Chromium
looks that name up before anything else, so a page can put its own text in a
DNS query and learn when it was opened (accepted, D-683). Nothing else leaves:
WebRTC's UDP goes only through the session's proxy, which goes nowhere, and so
do its TCP connections, except that Chromium may still open TURN over TCP to
this machine's own loopback ports (fixed STUN bytes, which the page can't
choose). `alert()`, `confirm()` and `print()` do nothing. Only the person's own clicks count: a click the page's script
makes opens no link and no viewer. Its own scripts run: a lightbox, tabs or a
slider work as they would in a browser, and `#` links scroll within the page.
A link to another page opens in the same place, with Back and Forward in the bar
above it: the pages left stay loaded, so Back finds each where it was
(`frontend/src/components/approvals/pageTrail.ts`). A web link opens there in the
in-app browser's own session, and its own pages are part of the same Back;
Cmd-click (Ctrl-click) and `mailto` links open as Settings › Links says. A link to
another local page (relative or `file:`) is read by the machine that holds the
approval (`notify:linked-page`, `main/src/services/pageAssets/linkedPage.ts`)
and walled off like the first. It opens only an `.html` or `.htm` file, by its
real path, inside the approval's folders (the asking Pane's worktree, its Session's folder) or the
folder of the approval's page the person started from; a page reached by a link
adds no folder. Any other link says in one line why it didn't open, in place of
the page: the page clicked in goes behind it either way, so its script can't tell
a file that opened from one that didn't. A machine with an older Pane can't serve
a second page, and the line says to update it. The web app, whose own policy allows no inline
scripts, shows the page with scripts off in a sandboxed frame; there too a
`#` link scrolls within the page (it used to blank it), web links
open in a new browser tab, and a link to another local page says it opens only in
the desktop app. The phone also shows pages with scripts off. A tap
on a picture there (except an icon, an SVG or a picture that links to the web)
opens it over the whole screen, in place of any lightbox of the page's own:
pinch to zoom, swipe between that page's pictures, and a tap, a swipe down or ✕
closes it with the page where it was. Pane adds the tap itself, as an image map
over each picture (`native/src/features/pages/pagePictures.ts`).

A click on a plain picture in a page (not inside a link, button or control,
at least 48 px), or on a linked image file, opens Pane's **image viewer** over
the approval's own split (over the expanded page when one is expanded). It walks every picture in the approval, the
options' own first, then the Explainer's, then each linked page and image file in tab order: ← →
(and the on-screen arrows) step and wrap, Home and End jump, F or Space
switch between Fit and Full size (a long screenshot opens at Full size), and
Esc or ✕ close it and give focus back. Each picture is captioned with its
`alt` text, its `<figcaption>` or "<tab>, image n", and the tab it is in. A
picture the sending machine shrank to fit 16 MiB (marked
`data-pane-original`) is fetched at full size from the machine that holds the
approval (`notify:page-image`, the same files and scope as the page); a
machine running an older Pane can't send it, and the viewer says "Reduced to
send".

A file sent with a comment or an answer travels as a path on a line of its own,
which is what the agent reads. Every screen shows it as a chip under the words instead
(`shared/attachedFiles.ts`), in the talk, on the finished approval and in the
Session's chat; a one-line quote of an answer gives only its words, or the file's
name. A picture's chip opens that comment's pictures in the same viewers; other
files' chips don't open. The pictures come from `notify:comment-image`, which
serves only a path in the person's own comments or answer on that approval, inside the folders Pane keeps sent files in,
PNG, JPEG, GIF or WebP, up to 16 MiB.

## Where approvals are kept

Each machine keeps one saved list: the `approvals` table in its `sessions.db`,
one row per item from any origin (`main/src/services/approvals/approvalStore.ts`).
Orchestrators, workers (through a blocked report), Claude prompts and
Pane itself all post to it. An approval lives on the machine where its creator
runs; devices read and answer it over the connection they already use, and
nothing is copied (D-145, D-165). Open calls, the 3-second Undo hold and the
alert timers stay in memory beside the table.

An item survives a restart, and so does a `closed:` or `correction:` line still
waiting for its tab, for up to 7 days. Reopening a card takes back a `closed:`
line its tab hasn't got yet. An answer reaches its asker whether or not its
call is still open: an open call returns it, and otherwise Pane types `answer:
Q-n → <answer> (by you)` into the asking tab once, when its agent is idle at
its prompt. Pane checks that the agent belongs to the terminal's foreground
process group. A wrapper and the agent it started share that group, so an
agent-farm worker qualifies. A shell, `ssh` or a REPL in the foreground keeps
the answer owed. Where the foreground is unavailable (Windows, WSL and the
PTY host), Pane looks for the identified agent's input box and checks again
before writing. For Codex, Pane also needs a recognizable model or context
footer. While the agent is busy or starting, the card reads
"not delivered to <tab> yet". If the tab closed or shows a shell prompt
instead of an agent, the card reads
"not delivered to <tab>: <why>" with Copy answer, and `runpane inbox` lists it
as `undelivered`. A `closed:` or `correction:` line for such a tab is dropped,
and nothing says so: tell the agent yourself. The orchestrator passes on an
answer Pane couldn't see to type; one whose tab closed has no one left to tell.
`runpane inbox ack` and `runpane inbox ack --all` also list undelivered answers
for the items they clear. If a relayed answer is waiting for a busy or offline
worker and Pane has yet to type it, acknowledging the item stops retries and
returns the answer and reason in `undelivered`. Otherwise Pane keeps trying.
For a relayed answer or typed reply, the first unsuccessful check after 30
seconds ends retries and records the reason in `runpane inbox`. A comment or
submission its worker hasn't taken by then goes to the relay when that can read
it, and otherwise keeps waiting for the worker. An orchestrator that gets
events (`runpane next`) never reads the inbox, so for its cards Pane keeps
trying the worker's tab instead.

If Pane is typing or the text is still in the input box, wait for delivery
or check the inbox again. When the agent takes the text and the input box
clears, Pane records delivery without typing it again. If the receipt says
Pane lost confirmation, check the worker tab before sending another copy.

A chat tab counts as closing from the moment you close it or
archive its Pane: nothing is typed into it and no agent starts in it. An answer
or a typed reply given in that time also skips a call the tab's agent still has
open, and ends as "its tab closed". If the close fails, the tab takes messages
again and the answer is typed into it. An
asker that posts the same question again from the same tab (same Q-n or title)
joins the waiting card instead of adding one.

On a machine's first start with this table, a one-time import moves
`session-inbox.json` into it (`main/src/database/jsonStoreImport.ts`). It takes a
backup first (`session-inbox.json.before-import`), runs in one transaction with a
marker, and is safe to interrupt. The original file stays in place. If the import
fails, Approvals says why, nothing is deleted, new approvals still work, and it
retries on the next start.

## Replies and new versions

An approval has one reply box. Picks alone are an answer, as before: the call
returns `{answer}`, or Pane types `answer: Q-20 → Yes, turn it on · One train
(by you)`. Anything typed in the reply box is a **reply**, and a pick is never
required: words alone send on any card an agent asked, with one question or
several, and a question left unpicked goes as `''` in its `picks`. Pane records it as the answer once
its reader gets it, and the approval closes with the typed text, like a pick.
When the reply asks a question instead, the reader reopens the approval with
`--update` (D-245, D-258). An answered card takes no more replies: correct a
misread reply in the agent's tab (D-653).

**Words for one question.** Every screen sends typed words as the one reply,
with any picks beside it (D-653). A phone from before then could send a pick or
typed words for each question (`{answers: [{pick?, words?}]}`, naming the
card's version). For one release a machine still takes that shape and turns it
into the same reply, naming each question it has words for:
`Who tells customers? → Sam, by email`. Picks alone in it are an answer, as
usual.

**The lines.** The reader's open call returns `{reply, picks?, id, replyId,
next}`. Only that call is given `replyId`: it is private to the call, kept
apart from the reply's own id, and in no snapshot, history or other screen. So
passing it to `--update` proves the caller is the reader, from a
Pane tab or a terminal outside Pane alike (D-294). With no open call, Pane types into the reader's
tab, once, by the same rule as an answer:

```text
reply: Q-20 → "Turn it on only if it can be undone" (picked: Yes, turn it on · One train) (by you)
```

`(picked: …)` is there only when something was picked. Picks keep their
question's place: one left unpicked reads `—` (`picked: — · One train`), and
the result's `picks` holds `''` there. Without a Q-n the line names the title
in quotes, and adds `[id <item id>]` before `(by you)`. Each reply has an id
and is delivered once.

Replies go any time, like chat messages (D-653): a second reply sent while the
first is still being typed into its reader's tab is typed after it, and is the
answer. A reply still waiting for a busy tab is replaced by a newer one, and
only the newer line is typed. The same rule holds on every
surface: the round sends anything typed as a reply too,
except on a permission prompt, whose note stays a note. On a card that takes
comments, words are never the answer by themselves: see below.

**Comment, or submit and move on.** On a card its agent can answer in words, the
column has **Add a comment** under the last options, which opens a box with
**Comment** (or ↩), and **Submit** (or ⌘↩) in the bar at the bottom. Submit
always takes what is typed along, so Comment is never needed first; with words
in the box it reads **Submit with comment**:

- A comment is typed as `comment: Q-20 → "…" [not an answer; reply: runpane
  notify --update Q-20 --what-changed "…" (keep it short; Markdown bold and
  bullets work)] (by you)`, or returned by the open
  call with `comment: true`. The card stays open and is with the agent until it answers
  ([While an agent has it](#while-an-agent-has-it)).
- Submit with picks alone is an answer, as above. With words, or with a comment
  still unanswered, the `reply:` line carries
  `[when done: … --took Q-20 answer; to reply: … --update …]`. `--took` finishes
  the card; `--update` gives it back to the person. `--update` with only
  `--what-changed` replies in words and makes no new version. An agent that stopped, is at its
  limit or asks something in its own tab can't act on the words, so picks alone are then the answer,
  except on a card that is hard to undo.
- An answer takes along, as its note, everything the person said that no agent has read:
  `answer: Q-20 → Grid — "Why not the list?" (by you)`. Words already in the tab's input box, or
  recorded as an event, arrive as their own line instead.
- The card draws the agent's words as Markdown, each plain line a paragraph of its own;
  no picture loads from the network, and only web links open (mail ones too on the desktop). The person's words stay as typed.
- On a card that is hard to undo (`--hard-to-undo`, or a merge, release, publish,
  deploy, migration, payment, refund, purchase or deletion named in its title or an option), the
  line says not to act on the pick, and `--took` is refused
  (`ERR_NOTIFY_REPLY_FIRST`) until the words are answered. The person then
  submits again.
- A pick waits until the card shows the comment sent before it. A submission
  without words whose comment is no longer open when it arrives is refused as
  changed (`ERR_NOTIFY_CHANGED`), and the card stays waiting.
- `--took` finishes the card only when the submission was the last thing the
  person said. With more said since, the card stays open for that.
- When the agent's turn ends (at rest for 20 seconds after it read the words)
  with neither command, a safe pick with nothing said after it goes to Done with "didn't confirm", and
  anything else goes back to the person, as "Claude read this. No reply." At its
  usage limit even a safe pick goes back. Where Pane can't see the agent, 15
  minutes after delivery stands for the end of its turn. A late `--took` or
  `--update` still works, once.
- When the agent stops (it exited or crashed) before it answered a comment, the
  comment is sent again once its tab is back.
- Words no agent has read when the card's Session or tab goes are kept on it as
  an answer that wasn't delivered.

### While an agent has it

After a comment, or Submit with words, the approval is the agent's to answer. It is one
rule, `approvalHolder` in `shared/approvalStatus.ts`, worked out from the card's `talk` and
what its agent is doing (`talkStatus`), which every count, list and alert reads:

| The agent | The approval |
| --- | --- |
| Has the words, or is working | With the agent: out of Approvals' count, the Session row and title bar, the app badge and the phone. It stays open and can be answered |
| Hasn't answered after 15 minutes | "No answer yet", in amber. Still not counted |
| Replied or updated the card | Back and counted, and it alerts |
| Stopped, reached its usage limit, or asks something in its own tab | Back and counted, in amber, and it alerts once for what the person said |
| Read it and ended its turn without a reply | Back and counted, in grey: "Claude read this. No reply." No alert |
| Can't be seen by Pane | With the agent for 15 minutes from the comment, then back and counted |

- **Approvals** keeps them on a shelf under the list, "Waiting on Claude", in every sort, two
  rows high before it scrolls. The phone has them under **With agents**, with an amber clock on
  the tab once one has waited 15 minutes.
- **The open approval** stays open after a comment and says who has it and for how long. With
  nothing picked or typed its button is **Next approval**; a pick makes it **Submit** again. When a
  reply or trouble arrives on another card, one line offers to open it. The card being read, the
  focus and the caret stay where they are.
- **In a Session** its compact card gives its place to the next one that needs the person, and one
  line above the message box says what waits: "Waiting on Claude · Q-20 · 4m", several folded
  into one with the longest wait. On the phone its card in the chat shrinks to one row.

The phone has the same **Add a comment** and **Submit**. The pop-up card and the
round keep one Send, which submits. What it sends is one rule for all of them
(`submitCommand` in `shared/approvalTalk.ts`). A phone alert's own buttons
answer with their pick, whatever was said before.

The words live in the card's saved `talk`. Claude's own questions, permission
prompts and secrets keep their one Send, which means what it always has, and so
does every card of a computer too old to take comments (`takesComments`).

**Who reads a reply**, in order:

1. The asker: its open call, else its tab (a busy tab gets it when it's next
   idle, unless a call starts to wait on the card first: that call gets it).
2. For a worker's question an orchestrator relayed, that orchestrator: its open
   relay call, else its tab.
3. None: the approval reads "No agent can read replies right now. You can
   still pick an option." The reply stays unread, and picks still answer. It
   goes out once a reader is back.

Comments and submissions go the same way. A reader that turns out gone, or on a
computer that is offline, passes the words to the next one. While a pick with
words is on its way, the card stays the version the person picked on:
`--update` with a new version is refused (`ERR_NOTIFY_ANSWERED`), and a relay
changes nothing.

| The asker | Answer (picks alone) | Comment, or Submit with words |
| --- | --- | --- |
| Has a call waiting | The call returns it | The call returns it; the card stays open |
| Tab at its prompt | Typed once | Typed once; the card stays open |
| Tab busy, or its agent stopped | Typed when it's next at its prompt | The same; for a relayed worker question, the relay after 30 seconds, unless it gets events |
| Tab closed | "Its tab closed", on the answered card | The relaying orchestrator, else unread |
| On a computer that is offline | Typed when it's back | The relaying orchestrator, else unread and typed when it's back |
| On a computer that never confirmed it | Never sent again; the card says to check the tab | The same; the card goes back to the person |
| Typed, but still in the agent's input box after 30 seconds | Never typed again; the card says to check the tab until the line goes out | The same; the card is back with the person until then |

For a relayed worker question that the worker reads, the orchestrator's relay
call gets the reply as its answer. When the worker updates the card for it, Pane
types `reopened: Q-n → … (by <worker>)` into the orchestrator's tab, the
orchestrator's `inbox ack` leaves the card open, and the answer to the new
version reaches the orchestrator as `correction: Q-n → <answer> (by you)`.

**What the reader runs.** Only the reader may; anyone else gets
`ERR_NOTIFY_NOT_READER` with a `next`. A worker in a Session may run both:
they aren't new asks.

```sh
runpane notify --update Q-20 --asked "Can it be undone?" \
  --what-changed "Added the undo path to the context" \
  --context "<new context>" --choices '[{"label":"Yes, with undo","was":"Yes, turn it on","recommended":true},{"label":"Not yet"}]'
```

`--update` takes an item id or Q-n and no `--ui`, and reopens an answered
approval as its new version. `--took <id|Q-n> answer` finishes a card the person
submitted with words; on any other it changes nothing. A Q-n that names cards from two askers, or
about two Sessions, that the caller reads is
refused with `ERR_NOTIFY_AMBIGUOUS` and both ids, unless only one of their
replies came to the caller; run it again with the id. It needs `--what-changed` (one line per
change), and `--asked` (the person's question) when it answers a question they
typed (Pane keeps their own words beside it and shows those); an update of your own, such as a trigger's next run refreshing its card,
leaves `--asked` out. A reply the caller never read
(one the person typed after the run that asked had exited, so it waited unread,
or one another reader took) isn't lost that way: Pane saves its words as the
new version's `--asked` and adds a warning to the result quoting them. The
reader of a reply still has to pass `--asked`, and the refusal quotes the reply
so nothing is hidden. It replaces whichever of
`--title`, `--context`, `--choices`, `--questions`
and `--links` it passes. To add or replace the Explainer page, pass
`--context '{"needs_you":{"summary":"/abs/page.html"}}'`, with `why` to change the text
too; after editing the page's file, pass the same path again and open screens read it again.
When the title changes, Pane derives the phone headline from the new title unless you pass
`--headline` again. Check any commit or version in the buttons. To change a label, pass the
full list with `--choices` and give the reworded choice its old label in `"was"`.
`--update` then waits for the answer like any notify call (`waiting` and
`unavailable` work the same). It never adds a second approval.

**Versions.** Each `--update` saves a new version on the same item: the
question asked, What changed, who changed it and when. "See what changed" lists the Explainer as added or
replaced when its path changed. For the same path it lists nothing, since Pane keeps no copy to compare:
name the change in `--what-changed`. An earlier version's page isn't kept. An item keeps at most 10
versions; older ones fold into the oldest. They live in the item's saved JSON,
so older items simply have none.

**An answer names the version it was given to.** Every screen that answers (the
desktop's cards, the phone, its alert buttons, the Apple Watch, the glasses) sends the item's `version` as it showed it (`notifyAnswerCommand` in
`shared/types/notify.ts`; 1 until the first `--update`). The machine that holds
the item refuses an answer for any other version with `ERR_NOTIFY_CHANGED`:
"This question changed: <who> updated it after the version you answered (you
saw version 1, it is now version 2). Nothing was sent. Review the new version,
then answer again." So a card that was still showing the old words can't
approve the new ones. The item keeps waiting, and the screen reads it again. An
answer with no version is taken as before: that is a phone or computer from
before versions were sent.

**What the approval shows:**

| State | Shows |
| --- | --- |
| Waiting, no reply | Waiting |
| A comment, or a submission with words | "Waiting on <agent>": see [While an agent has it](#while-an-agent-has-it) |
| Reply waiting for a busy reader | "<reader> is reading your reply…", naming the reader for every kind ("okta-sso-account", "The Doozy orchestrator") |
| Reply delivered | "Taken as your answer" |
| Updated | A short conversation under the options (`shared/approvalConversation.ts`): what you typed, the asker's What changed lines, and "Changed 2 options and 1 file · See what changed", which lists the differences. When there are no words of yours to read above an answer, the asker's `--asked` shows as the asker's, never as a quote. One line runs from the options through each comment and change to "Add a comment", and a talk longer than six messages folds the older ones behind "Show N earlier comments". A message of more than eight lines shows its first six and "Show all"; the agent's newest reply never folds. Only the list row says "Claude replied", or "Updated · ready again" with no comment before it. A new version clears what was picked and keeps what was typed (D-653); on a card that takes comments a pick stays unless its own option changed |
| No reader | "No agent can read replies right now. You can still pick an option." |
| A chat tab's built-in question | "Sent to <agent>": the typed reply is its answer |
| A chat tab's built-in question that takes only its choices | "Sent to <agent>": words that name no choice skip the question and go to the chat as your message; beside a pick, the pick answers and the words follow as a message |
| Answered | Answered |

There is no fix button: when the reader got it wrong, correct it in the agent's
tab. The pager
skips items whose reply is being read. Permission prompts stay options only,
with no reply box.

## When an approval goes away

An approval exists only while you can act on it and someone can take the answer
(D-147). The machine that owns it decides.

| Situation | What happens |
| --- | --- |
| Its Session is closed or archived | Closes within 5 s: "closed: Session closed", "closed: Session archived". |
| Its asker is gone: its Pane archived or deleted, its tab closed, the worker sent a newer report, or a `notify` caller from outside Pane stopped waiting | Closes within 5 s of Pane learning it, with the reason: "closed: the asking tab was closed", "closed: the worker moved on", "closed: the asker stopped waiting". A sweep every 60 seconds catches anything missed. When the worker reports again, or its orchestrator acknowledges the question, a button picked less than 3 seconds ago or a typed reply nobody has read yet is still the answer: it is typed at the worker's next prompt, and waits for its own D-n. An answer that goes out after its question ended, also one that was waiting for a busy tab, names its question in full (`answer: earlier question "Q-n: <title>" → <answer> (by you)`), since the worker may have used the Q-n again. Undo closes the card instead. Another exception: when only its tab closed and the orchestrator that relayed it can still read a reply for it, it stays open. |
| The call waiting on a question asked from a Pane tab ends (killed, timed out, stopped, the agent restarted) | Nothing: it stays open while its tab lives, and its answer is typed into that tab. |
| Its asker withdraws it (`runpane notify --close <id\|Q-n>`, from the tab that asked) | Closes at once: "closed: its asker withdrew it". Nothing is sent to anyone. |
| Pane restarts | Items whose asking tab still exists stay waiting. |
| Unanswered for 3 days | Stale: moved to a collapsed **Stale** group at the bottom of Waiting. It never rings or pushes again. |
| You close one | One action on any card, with an optional reason. Its asker's open call returns "The person closed this question.", or `closed: Q-n (by you)` is typed into its tab; several closes waiting for the same tab go as one line, `closed: Q-1, Q-2, Q-3 (by you)`. **Reopen** puts it back. |
| You answered | Done today lists it for 24 hours. |

The store keeps answered and closed items 7 days for the record and for
orchestrators catching up on decisions (`runpane inbox`), then drops them. Their
linked files can be listed (`orchestration-sessions:files`) and read
(`autopilot:read-doc`) for the same 7 days. On the
first start of a build with this table, a one-time cleanup closes every item
whose asker is gone ("closed on upgrade: <reason>"), and one summary card lists
what's left, oldest first, with **Close all** and **Keep**.

## Who asked, who acted

Every card names where it came from: "workos-sso in Sales Skill · Mac mini". This
machine's own items use its name from the machine picker, or no machine at all.
Every item is connected to its Session; outside one, to its Pane. Opening it
shows that, with its related files and documents.

What happened to an item stays on it, on every device: "Closed: Session
archived", "Recorded as D-147". Items Autopilot answered, closed or rewrote
before it was removed keep their receipts ("Answered by Autopilot · because
D-22"), and **Override** on such an answer sends your answer to the asker as a
correction (`correction: Q-n → <answer> (by you)`), recorded on the item.
**Reopen** undoes a close.

## Alerts

Alerts interrupt you on the device you're using (D-144):

- **A computer rings** (the system notification and the chime) only if it was used in the last
  2 minutes with its screen unlocked, for its own items and other machines'. If
  two computers are both in use, both ring. In-Pane cards still show while Pane
  is in front.
- **In the background**, an approval that starts ringing
  while Pane is in the background sends one system notification, titled
  "<Pane> needs your answer" and silent (the chime follows Sound). Clicking it opens that approval. Several that came
  in while you were away or paused make one notification. It follows Settings ›
  Notifications, and the same in-use and Show cards on rules. A snooze
  that ends sends one again. A Claude prompt or chat-tab question sends this one,
  never its tab's "needs your input" too. While Dictate runs, it shows a tab's prompt as that tab
  needing input, so Pane sends nothing more for it; every other approval still
  notifies from Pane.
- **The app badge** counts what needs you now, as Approvals does (not one its agent has), on the Dock (macOS) or the launcher
  (Linux desktops that support it). On Windows it is a dot on the taskbar button.
- **The phone** gets a push only when you're away: 30 seconds after the last key or
  mouse input on every computer Pane hears from, or as soon as they lock or sleep
  ([When an alert waits](NATIVE_MOBILE.md#when-an-alert-waits)). When you're away
  already, an approval pushes as it arrives. Answering it, closing it or turning
  Approvals off first cancels the push.
- A worker's question rings once its orchestrator relays it or after 10 minutes.
- **An updated approval is quiet** (D-244): "Updated · ready again" shows as a
  notice on the computer in use (a silent system notification while Pane is in the
  background), with no chime, plus its badges and counts. The
  phone's push waits until you're away, like any other. You started the follow-up,
  so it doesn't ring like a new approval. One whose agent stopped, reached its limit or
  asks something in its own tab after your comment alerts the same way.
- A computer can ring only for machines it has saved; the phone push still
  arrives.
- **Show cards on** (Settings → Approvals) moves the system notification
  and the chime to one computer, for every machine it has saved.
  That computer still rings only while it's in use; when it's idle or locked
  the phone push is the backstop. Every other computer stays quiet while the
  picked one reads it, and keeps its Approvals list, counts, tray dot and
  answer-all shortcut. A computer the picked one can't read (it's off, asleep
  or disconnected, or it hasn't saved this computer) rings as if nothing were
  picked, and its Settings row says why. "Reading" means the picked computer
  holds a live connection to this one, as its owner or a device with full
  access, naming
  itself by its install id (`machineId` in `config.json`; a `config.json`
  copied to another computer carries the same id, so delete the key there).
  A computer that has saved the picked one also checks its own connection:
  once that drops (about 20 seconds after the picked one sleeps or leaves the
  network), it alerts again. A computer closes its connections before it
  sleeps. The Settings row reads one of:
  - "Cards pop up on <name>. They're still listed here.": the picked computer
    reads this one, so this one stays quiet.
  - "<name> hasn't added this computer, so this computer's cards still pop up
    here.": this computer has saved the picked one and has seen it online for
    over a minute, but it doesn't read this one.
  - "<name> isn't connected, so cards pop up here for now.": anything else,
    such as off, asleep, just restarted, or not saved here.

## Other screens and your phone

The machine running the agent keeps the one queue. Every screen connected to
it shows its questions, and the first answer from any of them goes back to
the agent:

- **A Pane desktop with saved machines** (Remote Access pairing or
  Workspaces) shows every saved machine's questions beside its own, whichever
  machine it is on: the system notification, the round, the tray dot, the
  chime, Approvals, its sidebar count and the Waiting dots, within the
  [Alerts](#alerts) rules. Each card names its machine, and Approvals shows the
  machine's mark in its Session's group; beside it are that machine's Session
  name and linked documents, read from that machine, and **Open on <machine>**,
  which switches to that host instead of mounting a live Session view. A document
  that can't load is one line ("<doc> isn't on the Mac mini anymore", "Couldn't
  reach the Mac mini"), and the card stays answerable. An answer, Undo, ✕, snooze or → goes to the card's own
  machine and clears there; nothing switches. Open in Pane shows on this
  computer's cards and on the machine the desktop is on, where it opens the
  host's Pane in this window and leaves the host's own window where it is.
- **Several screens at once**: the screen you answer on says "Sent to
  <agent>", every other one says "Answered on <device>", and all of them offer
  **Undo** for the 3 seconds before the agent gets the answer. ✕, snooze, the
  reminders and → in the round apply on every screen, except "When I switch to
  Pane", which waits for the Pane you used it on.
- **Connection loss**: a machine that can't be reached collapses to one row,
  "Mac mini offline · 4 waiting · they come back when the Mac mini is online",
  since its cards can't be answered; the agents keep waiting. After reconnecting
  the screen shows what is waiting there now.
- **Your phone**: the Pane app lists approvals on home's **Needs you** tile, in
  the same three sorts (chosen on its sort sheet), and an item opens as the
  first tab, before its references and its Session's tabs and chat. A question still waiting when
  you're away from your computer sends one alert to every phone signed
  in to the host in the Pane app with notifications allowed and **Needs
  Input** on. The alert reads the card's headline, who asked (the Pane's
  name, or the folder name for a call from outside Pane; on iPhone the line
  under the title), then its subhead, with up to three buttons carrying the
  choices' button words; a card with more choices or several questions has no
  buttons and its text ends with "Open · 4 choices" or "Open · 4 questions".
  The headline, subhead and words are the agent's (`--headline`, `--subhead`,
  `short`) or cut down from the card, and a button word answers for its
  choice. Every card's headline is sent, a secret's included; updates
  (`info`) send none. When the question is answered elsewhere or its agent
  stops waiting, the host sends a silent update so the phone can remove the
  alert, and an Undo makes it alert again. The host needs its usual phone
  credentials (`PANE_APNS_*` or the shared ones for iPhone, FCM for Android;
  see [NATIVE_MOBILE.md](NATIVE_MOBILE.md)); without them nothing is sent and
  the question still waits on every screen.
- **A gallery profile's update that can do more**
  ([the profile gallery](CHAT_TABS.md#the-profile-gallery)) is accepted only in a Pane
  window. Accept from anywhere else is refused with `ERR_NOTIFY_NEEDS_WINDOW`. It
  counts as hard to undo and takes no comments, since Pane asks it itself: an Accept with a
  note installs nothing until the note is cleared and Accept is chosen again.
- **A headless host** (`runpane install daemon`, remote setup, workspace
  hosts) has no screen of its own: it creates no round window, tray icon or
  shortcut, and its questions show on every desktop that has it saved and on
  the phone. With none of them running, a question waits until one connects
  or answers.
  An update from it returns `delivered: "inbox"`; connected screens still show
  it.

Each screen keeps its own Sound, Show details, answer-all
shortcut and Pause. The Approvals switch decides whether agents can ask, and it
is one switch across your machines: turning it off returns `unavailable` to every
waiting agent on each machine and clears its questions from every screen. Show
cards on is shared the same way.

## Settings

**Settings → Approvals** (the setting is still saved as `notify.enabled`):

| Setting | Default |
| --- | --- |
| Approvals | On. Off hides the sidebar's Approvals row, expires open cards, returns `unavailable` ("Approvals are off in Pane.") to every waiting agent. Agents, Session orchestrators included, then ask in their own tab. Applies to all your machines ([how the switch travels](SHARED_CREDENTIALS.md#the-approvals-switch)). |
| Show cards on | Whichever computer is in use. Or this computer, or a saved machine that has connected since Pane started: only that computer pops up cards and chimes ([Alerts](#alerts)). Applies to all your machines, saved as `notify.cardsOn`. |
| Answer-all shortcut | ⌃⇧Space. Over another app it opens the next approval in the round. With Pane in front it opens Approvals. Settings says so when another app already holds it. |
| Updates hide after | 6 seconds |
| Sound | On, for questions only |
| Show details | Off. Cards open with details shown when on. Showing or hiding details on a card changes it. |

Only the Approvals switch and Show cards on are shared; the other settings here stay on each machine.

Pause for 1 hour (tray menu) holds system notifications and mutes sound while questions keep
queueing.

## What Pane tells agents

While Approvals is on, Pane keeps a short block in each agent's user-level
instruction file, so every agent knows Pane is there and asks through `notify`:

- Claude Code: `~/.claude/CLAUDE.md` (or `$CLAUDE_CONFIG_DIR/CLAUDE.md`)
- Codex: `~/.codex/AGENTS.md` (or `$CODEX_HOME/AGENTS.md`). Agent Farm's
  Codex launches use a generated `CODEX_HOME` that links this file, so they
  read it too.
- On Windows, the same two files in the home of each WSL distro a project
  runs in (`CLAUDE_CONFIG_DIR` and `CODEX_HOME` as that distro's login shell
  sets them). Pane writes them at launch and when you change the settings
  below; a distro that doesn't answer is shown as skipped and tried again at
  the next launch.

The block sits between `<!-- pane-notify:begin ... -->` and
`<!-- pane-notify:end -->`. Pane writes it at first launch, since Approvals is
on by default. It has two parts:

- **Pane:** when `PANE_SESSION_ID` is set, the agent is in a Pane terminal
  and should load the `pane` skill before using Pane. With the skill turned
  off (Settings → AI & Agents → Install Pane skill for agents), it points at
  `runpane agent-context --json` instead. If `runpane` isn't on `PATH`, the agent runs `$PANE_RUNPANE_BIN`
  (PowerShell: `& $env:PANE_RUNPANE_BIN`), or else the installed Pane's shim:
  `~/.pane/bin/runpane` on macOS and Linux,
  `C:/Users/<you>/.pane/bin/runpane.cmd` on Windows (forward slashes, so
  PowerShell, cmd and Git Bash all run it), and
  `/mnt/c/Users/<you>/.pane/bin/runpane` in WSL. The path is always the
  default data folder's, so a dev build with its own `PANE_DIR` never points
  your agents at its copy. Then comes Pane's model, the "For agents" part of
  the intro `runpane doctor` prints (Session, Pane, tab, `$PANE_SCRATCH_DIR`),
  and the rule to put scratch files in `$PANE_SCRATCH_DIR` rather than `/tmp`
  or the agent's own scratchpad. Both come from `agentContext.intro` and
  `agentContext.workspaceRules` in `contracts/runpane/contract.json`.
- **Pane Notify:** call the `pane` MCP's `notify`, or `runpane notify` when
  that tool isn't loaded (for example under Agent Farm's strict MCP mode). It
  says which card to use (Claude's own card only for a quick question in the
  chat the person is typing in), who asks (in a Session, a worker reports
  blocked instead of calling `notify` and gets the answer in its tab), and to
  ask for a secret with `secrets_request`.

How to write a card (only what the agent can't find out itself, related
questions in one card, `info` rarely, written for someone who has lost the
thread, with good and bad examples) and how to read a typed reply live in the
`notify` command's notes. Pane prints them in the `notify` tool's description
and in `runpane notify --help`, so agents read them when they ask, not in every
request.

Pane writes only those lines, plus a line
break before them when the file didn't end with one; the rest of the file keeps
every byte. It creates the file only when the agent's config folder exists and
never deletes it. It leaves alone a file that is a symlink or not a regular
file, isn't UTF-8, or has a stray marker, one that another program emptied in
the last two seconds (it may be partway through saving it), and
one that another program keeps saving while Pane writes; it tries again at the
next launch. Settings → Approvals → Agent instructions shows each
file's state.

To remove the block, turn Approvals off in Settings → Approvals. Pane writes it
again when you turn Approvals back on, or at the next launch with Approvals on.

The `pane` MCP server's instructions say only to call `notify` instead of asking
in the terminal. Claude Code gets that line, the agents intro and the scratch
rule from its CLAUDE.md block, so while the block is there the server leaves
all three out of its instructions to Claude Code. Cursor, which gets no user-level block, learns the rest from
the `notify` tool's description and the repository's managed `AGENTS.md` block,
which also carries the secrets rule.

## Linking a call to its Pane

Pane sets `PANE_SESSION_ID` and `PANE_PANEL_ID` in every terminal it opens.
Claude Code passes them to MCP servers; Pane's registration forwards them for
Codex (`env_vars`) and Cursor (`${env:NAME}`). A call from an agent outside
Pane still works: its card shows the folder name and hides Open in Pane.

## Platforms

macOS, Windows and Linux on X11 show the round over other apps. In a Wayland
session Pane runs as a native Wayland app and can't place a window over other
apps. Questions show in Approvals inside Pane, with its sidebar counts,
the chime and, in the background, the system notification. The tray icon and its dot work; GNOME needs the AppIndicator
extension, which Ubuntu turns on by default. On GNOME 46 (Ubuntu 24.04), which
has no global-shortcut portal, ⌃⇧Space doesn't reach Pane from other apps;
inside Pane it opens Approvals.

The code: `main/src/services/notify/` (queue, windows, tray),
`main/src/services/approvals/approvalStore.ts` (the store),
`main/src/ipc/notify.ts` (including the `notify:remote-snapshot` and
`notify:remote-command` commands and the `notify:shared-changed` event other
screens use), `main/src/daemon/mobilePushSender.ts` (the phone alert),
`shared/types/notify.ts`, the renderer's Approvals screen
(`frontend/src/components/approvals/`) and Notify card components, and the
`frontend/notify.html` entry for the floating windows.

/**
 * How an agent asks the person inside Pane: the one source (D-342.1, D-347). Pane's generated
 * pane-orchestrator skill, the bundled pane-orchestration skill, each Session's AGENTS.md, the
 * `pane` home skill and the bundled orchestrate-sessions skill all carry this text or point to it,
 * and approvalsRules.test.ts fails when one of them drifts. Agent Farm points to the pane skill.
 */

/** Which card to use: Claude's own card for a quick question in the chat the person is in, an approval for everything else. */
const WHICH_CARD_RULE = [
  '### Which card',
  '',
  "- **Claude's own card (AskUserQuestion)** only outside a Session (you are neither a worker in one nor its orchestrator), and only when all of these hold: you are answering the person's latest message in the chat they are typing in; the answer only steers this turn (nothing recorded as a decision, nothing for another agent, nothing irreversible or outward-facing); and the question stands on its own, without context, links or an Explainer. Examples: \"Update the snapshot too, or leave it?\", \"Which of these two files did you mean?\"",
  "- **In a Session, never AskUserQuestion**, even for a quick question the person typed in your tab: a worker reports blocked, and the orchestrator posts or relays the card with `runpane notify`. Only when `runpane notify` returns `unavailable` because Approvals is off does the orchestrator ask in its own tab, as a plain message.",
  '- **An approval card** when any one of these holds: you are a worker in a Session; the person isn\'t in your chat right now; it blocks other work or waits; it needs context, references or an Explainer; the answer is recorded as a decision (D-n); it approves an ask-first action. Examples: a plan approval, a sign-in the person must do, a migration.',
  '- Unsure? Use an approval card. Codex and other agents without a built-in card always use an approval.',
  '- How to post one: a worker runs `runpane report --state blocked --question \'<title>\'` with its options as `--choices` or `--questions` (the JSON `runpane notify` takes), or with `--summary-file <its status file>` whose `needs_you` gives the questions, options and files; Pane refuses a question that ends with options in brackets, such as "(A / B)", and has neither; a Session orchestrator runs `runpane notify` (or `--relays <item>` for a worker\'s question), never AskUserQuestion; any other agent calls the `notify` MCP tool or `runpane notify`.',
].join('\n');

/** What a good approval card holds. Pane refuses the two clear mistakes and warns on the rest. */
const CARD_CONTRACT = [
  '### The card',
  '',
  '- **Decidable on its own**: the person reads it in Approvals and may never have seen your Session. Name each item by what it is, not only its id or number ("staging\'s access to production Spanner", not "item 141"). Give the current state, what each option does and the risk of waiting. Name the system or document it changes, and link the source.',
  '- **Title**: what you need, about 80 to 100 characters on one line. Pane refuses a title over 160 characters or with a line break.',
  '- **Subtitle** (`--context`, or `why` in `needs_you`): one or two sentences on why it matters, up to 240 characters. It shows under the title everywhere and opens the Explainer.',
  '- **Options**: 2 to 4, each with a consequence (`detail`), and exactly one recommended. Several questions go in `--questions` (in `needs_you`, one entry each); each gets its own buttons. Pane refuses two recommended options in one question. An option can carry a picture of it, `"image": "<path to an image file>"`, shown beside it and opened full screen: use one when the choice is about how something looks.',
  '- **An option that needs the person\'s words**, such as "Change something": name it by what it does, and say in its `detail` that it needs their words and what happens to the work meanwhile ("Nothing goes out. Say what to change in the reply."). The person types the words in the card\'s reply box, and they come back as the reply\'s text with the pick. The pick can also come back alone: then ask what to change.',
  '- **Phone text**: on a card that waits (not `ui info`), phones, widgets, the Watch and the Live Activity show a headline, a subhead and a word per button in place of the title, subtitle and labels. Give a headline (`--headline`, up to 40 characters: what you need, starting with the verb), a subhead (`--subhead`, up to 80: why, in plain words) and a button word on each choice whose label is longer (`short`, up to 12). In `needs_you` they are `"compact": {"headline": "…", "subhead": "…"}` and an option written as `{"label": "…", "short": "…"}`. Never put a Q-number, #123, a commit hash, a file path or a secret in them: they show on a locked phone. Pane refuses one that is empty, past its limit or with a line break, and a word that is another choice\'s word or label; without them it cuts the text down from the title and warns.',
  '- **References**: files, PRs, pages and other approvals (`{"label":"Q-12","approval":"<id|Q-n>"}`) in `--links` (`files` in `needs_you`), never bare paths in the text. A Pane tab the person must act in (a sign-in page, a prompt in a terminal) is linked as `{"label":"Sign-in tab","panel":"<panel-id>"}` and opens beside the card, so they never hunt for it; a worker names it with `runpane report --state blocked --act-in <panel-id>`, which shows it as the main action on the card (in `needs_you.files`, write the tab as its `pane://open?pane=…&panel=…` link). Use `path` for local files and `url` only for http(s) pages: `--links \'[{"label":"Mock-ups","path":"/abs/path/index.html"},{"label":"PR #1611","url":"https://github.com/org/repo/pull/1611"}]\'`. A file the title, subtitle or an option names but no link opens is attached for you, and a card naming a file that isn\'t there is refused. Attach what the person reviews: PRs, HTML pages, mock-ups and screenshots. Leave agent-facing files (Markdown briefs, status JSON, logs, handoff notes, review findings) off unless the person needs one for this decision.',
  '- **An HTML page that explains it**: make sure the person has at least one. When the card approves a plan, design or other HTML page that already explains the decision, link that page. Otherwise write one and pass it as the card\'s Explainer, not in its links: an `.html` file passed as a worker\'s `--summary-file`, or a `summary` path in `needs_you` (a status file\'s, or one passed as `runpane notify --context`). Start from Pane\'s example: `runpane docs read --doc docs/approval-page.html > page.html`, then replace the words and pictures and keep its style sheet as it is. Without either, Pane writes a plainer Explainer from the card.',
  '  - The person decides in one scroll, without opening anything else. The opening line says what is done, what is not and what waits; background, such as a plan, comes after the decisions. Reading only the numbers and the picks is enough to decide.',
  '  - One box per decision: its number, the question, a sentence or two on how it works today and why it came up, the screen it changes, your pick and why, then the other options. A yes or no, such as "merge this?", stays one short box: what changed, its screen, then the pick, which may be an action. Say what happens if they wait.',
  '  - Crop screenshots on every side to the part that changes, so their text reads at phone width.',
  '  - Plain and quiet: one narrow column for a phone, a foldable and a computer, the device\'s own font, and one accent color, used for the pick.',
  '  - What the page says to tap matches the card\'s choices. Pane has no "Take all" button: name one only when the card has a choice with that label. A card takes up to 4 questions. To ask more, or let the person decide all in one tap, give it one choice that takes every pick, and they reply with the ones to change.',
  '  - Scripts and network are off. Pane puts images, stylesheets and fonts inline from the page\'s folder (or anywhere in your Pane\'s worktree or Session folder, when the page is inside it), so the page shows the same on every machine. It warns about references that won\'t show.',
  '- Pane prints a warning for each softer miss (a long title, no subtitle, no recommendation, more than 4 options, options without a consequence, unlinked paths, bare ids such as "items 141, 142" or "F-8" with nothing saying what they are, no HTML page explaining the decision (no Explainer page and no linked .html), links that are mostly .md, .json or .log files) on stderr before the card waits, so a backgrounded call still shows them at once. Fix them on the next card. `runpane notify --check` prints the card as Pane would post it, with its warnings, and posts nothing.',
].join('\n');

/** After the person replies: reopen and update the card when the reply was a question. */
const REPLY_RULE = [
  '### Replies',
  '',
  '- Pane records a typed reply as the answer once its reader gets it, unless the line carries a command in brackets (below). The answered card takes no more replies: when you misread a reply, the person corrects it in your tab.',
  '- When the reply asks a question instead: find out, then `runpane notify --update <id|Q-n> --asked "<their question>" --what-changed "<one line per change>"` with any changed `--title`, `--context`, `--choices`, `--questions` or `--links`. That reopens the card, which shows "Updated · ready again" and waits for the answer. Don\'t post a second card.',
  '- A `comment:` line (or a result with `comment: true`) is not an answer. The card stays open and the person is waiting for your reply: run `runpane notify --update <id|Q-n> --what-changed "<your answer>"`, adding `--choices`, `--context` or `--links` only if they change.',
  '- A `reply:` line with a command in brackets was submitted with words, and the person moved on. Act on it, then run its `--took`; or reply with its `--update`, and the card goes back to them. When it says not to act on the pick (a merge, a release, a payment, a card posted with `--hard-to-undo`), reply first: they submit again.',
].join('\n');

/** The whole section, as every Pane text that teaches asking carries it. */
export const APPROVALS_RULES = ['## Asking the person in Pane', '', WHICH_CARD_RULE, '', CARD_CONTRACT, '', REPLY_RULE].join('\n');

/** The one-line pointer a shorter text carries instead of the whole section. */
export const APPROVALS_RULES_POINTER = 'Ask the person the way the `pane` skill\'s "Asking the person in Pane" section says: Claude\'s own card (AskUserQuestion) only outside a Session, for a quick question in the chat they are typing in, and an approval card for everything else.';

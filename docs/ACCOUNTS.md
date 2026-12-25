# Accounts

Settings → Accounts lists your Claude and ChatGPT accounts on this computer. Each account signs in
through the vendor's own tool, in its own folder. Pane keeps only the name you gave it: it never reads,
stores, copies, syncs or forwards a login, and never sends a request with one.

The login you already had (`~/.claude`, `~/.codex`) is the first account of each vendor and the default.
Until you add another, agents start exactly as before.

## Add an account

**Add a Claude account** asks for a name, then signs in in a dialog, with no tab: Pane runs
`claude auth login` (`codex login` for ChatGPT) for that account's folder, and the tool opens its own page
in your browser. The dialog says when the tool reports you're signed in, with the email and plan. The same
dialog opens from **Sign in** on an account, and from a Session or chat that won't start because its account
is signed out; that one then starts by itself. On a phone the chat says to sign in on the computer instead.

Closing the dialog or quitting Pane ends the sign-in, and so do 10 minutes without an answer. If the browser
signed in to an account you already have, the dialog says which. The tool has saved that login by then, so
**Try again** replaces it and **Keep it anyway** uses it. Closing the dialog leaves it saved too, but only **Keep
it anyway** starts a Session that was stopped; otherwise press **Retry** there.

**Paste a code instead** shows the tool's own prompt. Pane has no field for a code: what you type goes to that
prompt, and what the prompt prints, its link included, is held in memory until the dialog closes and is never
logged, saved or sent as an event. On another computer the browser can't come back by itself, so the prompt is
open from the start: Claude's page shows a code to paste into it, and Codex shows a code to type on its page
(`codex login --device-auth`).

**Do it in a terminal tab** runs the same command in a tab, which closes once you're signed in. If it fails,
the tab stays with the tool's own words and **Run again**.

The folder is `<PANE_DIR>/accounts/<vendor>/<name>`, readable only by you. Your own setup is linked into
it, so an agent works the same on every account: for Claude your settings, instructions, skills, plugins
and conversations; for Codex your config, instructions, prompts, skills and conversations. The files that
hold logins are never linked.

Claude also asks some things once per account: its first-run questions, "Trust this folder?" and imported
instructions. So that a worker nobody is watching doesn't stop there, Pane adds the yes answers you already
gave Claude on the login you had, only for the repository the agent starts in, to the account's own
`.claude.json`: `hasCompletedOnboarding`, `hasTrustDialogAccepted` and `hasClaudeMdExternalIncludesApproved`.
It writes only a flag that is missing, under Claude's own lock, and never writes to `~/.claude.json`. A
repository you haven't trusted still asks. Claude documents only the trust flag; if a later version ignores
the others, it asks. Codex keeps its trusted folders in `config.toml`, which is linked, so it needs nothing.

## Which account an agent uses

1. The Session's account, chosen in New Session or from **Account** in its menu, for its orchestrator, every other tab in the
   Session and every agent in its Panes.
   With two or more accounts for the Session's agent, the title bar always shows the one in use. (Linux has
   no title bar; the Session's menu names it.)
2. Otherwise this computer's default for that vendor: the ticked one in Settings → Accounts. Click another
   to change it; a notice says so, with **Undo**.

A change takes effect as each agent starts. Running agents keep the account they started on. Right after a
switch, a notice says how many do, if any.

An agent whose account was removed, isn't signed in here, or wouldn't be used isn't started, and the tab
says why. Pane never picks another account by itself. "Wouldn't be used" means the tool says something
comes before the account's login: an API key in your shell or in Claude's settings, the repository's own
included (`ANTHROPIC_API_KEY`, `apiKeyHelper`), or a shell file that sets `CLAUDE_CONFIG_DIR` or `CODEX_HOME`. Pane names it, never its
value.

## What is left

Beside an account's name Pane shows one thing (`shared/accountLimits.ts`):

- **62% left**: what is left of its week, in amber under 10%.
- **Blocked until 3 PM**: its 5 hours or its week are used up. With both used up, it is the later reset. It
  names the day when that isn't today, and the date from a week on.
- **Checking…** while the tool is being asked, which takes a few seconds.
- **Not known** when the tool gave no number, the limit has reset since, or the answer is over ten minutes old.

The title bar and New Session's button show only the account's name instead of these two.

Only the plan's own limits count. A limit on a single model doesn't block the account, so Pane doesn't show it,
here or when a chat stops at one.

While the account in use is low or blocked, the lists mark the one that **has the most**: signed in, of the
same vendor, not blocked, with the most of its week left. You choose: Pane never switches or retries on
another account by itself.

The numbers come from the tools (`claude auth status`, `claude -p /usage`, `codex login status` and Codex's
own usage answer), asked when New Session, the Account menu or the Settings page opens, and at most every five
minutes for usage; an answer without a number is kept for a minute at most, and one from before a chat stopped
at that account's limit not at all. An account needn't have been used first. With one account, the title bar shows it only while it is low or blocked. It asks
again only about the accounts it already shows, while the window is visible.

With one account, New Session shows only what is left, with nothing to choose.

New Session on a linked computer uses that computer's accounts and limits. An older Pane there offers
no choice, and starts on its default until it is updated (`accountChoice` in
`orchestration-sessions:runtimes` says it takes a choice).

## When an account runs out

A chat stops when its account's usage is used up. Pane then shows one notice (`UsedUpNotice.tsx`), however many
Sessions stopped: which account, until when (where the agent says), and which Sessions. One button goes on with
the first choice; the arrow beside it lists the others. With no account added and nothing to go on with, there is
no notice: the chat already says it.

- **The other vendor's agent**, on the account the Session uses there: its own choice, else the default. That is a switch of
  profile ([Sessions](SESSIONS.md)), so it needs Settings → Advanced → Profiles, starts a new chat given the
  earlier one to read, and leaves a profile of your own behind. After a ChatGPT limit your other Claude accounts
  are listed after that one; the one you pick becomes the Session's.
- **Another Claude account of yours**, the one with the most of its week left first. The Session's account
  changes, its chat restarts there, and Claude is asked to go on from where it stopped. The chat says "Moved to
  another Claude account"; the Account menu says which. Recent versions of
  Claude don't continue a conversation that another account started; then a new one starts, given the earlier
  one to read. A server that is only busy changes nothing: the conversation stays, for you to send again.
  The Session's other chats that wait at that account's limit, such as its workers', go along the same way. One
  whose limit has reset since or gave no reset time, whose Pane is archived, or that runs on another computer
  stays as it is.

The notice never moves a Session to another ChatGPT account, neither after a ChatGPT limit nor on its way back from
Claude, whether or not Pane can read what is left there. Choosing one yourself, for the Session or as the default,
works as always, and the lists still mark the one that has the most.
[OpenAI's terms](https://openai.com/policies/terms-of-use/) forbid getting around a rate limit. [Anthropic's policy](https://www.anthropic.com/legal/aup) doesn't mention usage
limits and its docs describe using several accounts, but neither says anything about switching at a limit.
`anotherAtLimit` in `shared/types/agentAccounts.ts` holds this for each vendor, and the host refuses what it rules out.

Only accounts that are signed in and not known to be used up are offered. Without a number from its tool, an account
counts as used up while a Session stands stopped there at a limit that hasn't reset. Pane checks both again before it
moves anything: the sign-in then, the usage from a few minutes before at most. Nothing moves without the click, which only Pane on this computer or on another of the owner's takes,
as for Switch profile. What was said in the Session goes to the account you choose, so choose one that may have
it. The accounts have to be your own.

**Not now** keeps the notice away from that account until a message you type yourself in a Session's lead chat stops at
the limit again, or you go on with that account from another notice. It lasts while the window is open and shows the
same computer.
The notice also goes once the limit has reset, and once the Session goes on. Where the agent didn't say when the limit
resets, it goes a day after the stop.

The notice is about a Session's lead chat. A lead or a worker in a terminal, a chat outside a Session, and a
worker's chat while its lead goes on or moves to the other agent stop as before, with the vendor's own words.

## Your other computers

The names follow you, on the same syncs as [the Approvals switch](SHARED_CREDENTIALS.md#the-approvals-switch)
(`accounts:names:get`, `accounts:names:apply`); the newest change to each name wins. Sign-ins, folders, the
default and the name of the first account stay on each computer, so each one signs in for itself.

## Remove an account

**Remove from Pane** takes the name off every computer. Nothing is deleted or signed out: the dialog shows
the folder, and deleting it is up to you. A Session that used the account starts no agents of that vendor
until you choose another.

## Limits

- Agents in WSL and on SSH hosts use the login they have there. Pane refuses to start a WSL agent on an
  added account.
- On an added Claude account your own MCP servers from `~/.claude.json` still load, but the ones you saved
  for a single project there don't. An Agent Farm profile gets them as on any account: only when its MCP
  mode is `inherit`.
- A Pane that a Session has on another computer uses that computer's default.
- In the All machines sidebar, only Sessions on the computer the window is on have **Account**. Switch to
  the other computer to choose for one of its Sessions.
- Agent Farm needs a [patch](../patches/README.md#greenfieldcoagent-farm) for added accounts.

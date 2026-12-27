# Accounts

Settings → Accounts lists your Claude and ChatGPT accounts on each of your computers, this one first, with the
email each is signed in as. The page is the same whichever computer the window shows. Each account signs in
through the vendor's own tool, in its own folder, on each computer. Pane keeps only the name you gave it: it never reads,
stores, copies, syncs or forwards a login, and never sends a request with one.

The login you already had (`~/.claude`, `~/.codex`) is the first account of each vendor and the default.
Until you add another, agents start exactly as before.

## Add an account

**Add account** asks for Claude or ChatGPT, a name, and which of your computers to sign in on, then signs in on
each in turn. **Skip** goes on to the next one and **Finish later** stops; a **Sign in** button stays on the page
where the account isn't signed in. If a computer signs in with another email than the others have for that
account, the dialog says so before it goes on.

A sign-in happens in a dialog, with no tab: Pane runs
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

With one computer, and from a Session or chat, **Do it in a terminal tab** runs the same command in a tab, which closes once you're signed in. If it fails,
the tab stays with the tool's own words and **Run again**.

The folder is `<PANE_DIR>/accounts/<vendor>/<name>`, readable only by you. Your own setup is linked into
it, so an agent works the same on every account: for Claude your settings, instructions, skills, plugins
and conversations; for Codex your config, instructions, prompts, skills and conversations. The files that
hold logins are never linked.

Claude also asks some things once per account: its first-run questions, "Trust this folder?" and imported
instructions. So that a worker nobody is watching doesn't stop there, Pane adds the yes answers you already
gave Claude on the login you had, only for the repository the agent starts in, to the account's own
`.claude.json`: `hasCompletedOnboarding`, `hasTrustDialogAccepted` and `hasClaudeMdExternalIncludesApproved`.
It does so for `claude` and for a command it can't name an agent for, such as `agent-farm run`; if it can't,
Pane's log says why. It writes only a flag that is missing, under Claude's own lock, and never writes to `~/.claude.json`. A
repository you haven't trusted still asks. Claude documents only the trust flag; if a later version ignores
the others, it asks. Codex keeps its trusted folders in `config.toml`, which is linked, so it needs nothing.

## Which account an agent uses

1. The Session's account, chosen in New Session or from **Account** in its menu, for its orchestrator, every other tab in the
   Session and every agent in its Panes.
   With two or more accounts for the Session's agent, the title bar always shows the one in use. (Linux has
   no title bar; the Session's menu names it.)
2. Otherwise the account its [Session Group](SESSIONS.md#a-groups-accounts-and-projects) names, chosen under
   **Permissions** on the group's page. The Session follows its group until you choose another account for it.
3. Otherwise this computer's default for that vendor: the ticked one in Settings → Accounts. Click another
   to change it; a notice says so, with **Undo**.

A change takes effect as each agent starts. Running agents keep the account they started on. Right after a
switch, a notice says how many do, if any.

An agent whose account was removed, isn't on this computer, isn't signed in here, or wouldn't be used isn't started, and the tab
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

Only the plan's own limits count. A limit on a single model doesn't block the account, so Pane doesn't show it.

While the account in use is low or blocked, the lists mark the one that **has the most**: signed in, of the
same vendor, not blocked, with the most of its week left. You choose: Pane never switches or retries on
another account by itself.

The numbers come from the tools (`claude auth status`, `claude -p /usage`, `codex login status` and Codex's
own usage answer), asked when New Session, the Account menu or the Settings page opens, and at most every five
minutes for usage; an answer without a number isn't kept, so the next look asks again. An account needn't have
been used first. With one account, the title bar shows it only while it is low or blocked. It asks
again only about the accounts it already shows, while the window is visible.

With one account, New Session shows only what is left, with nothing to choose.

New Session on a linked computer uses that computer's accounts and limits. An older Pane there offers
no choice, and starts on its default until it is updated (`accountChoice` in
`orchestration-sessions:runtimes` says it takes a choice).

## Your other computers

The names follow you, on the same syncs as [the Approvals switch](SHARED_CREDENTIALS.md#the-approvals-switch)
(`accounts:names:get`, `accounts:names:apply`); the newest change to each name wins. Sign-ins, folders, the
default and the name of the first account stay on each computer, so each one signs in for itself.

From Settings → Accounts you can add, rename, remove, sign in and choose the default on any computer that is
yours, over the connection All machines already has (`machines:read`, `machines:run`). The computer that is asked
decides: it answers `accounts:own:*` only for its own window and for a computer it can prove is its owner's, by
the owner's Tailscale login or by a link marked **This is my computer** there (Settings → Remote Access →
Computers). It refuses teammates, view-only connections, phones and web clients.

- **Offline**: its accounts show when it's back.
- **An older Pane**: its accounts show, without emails, and can't be changed from here until it is updated.
- **View only, or not marked as yours**: its accounts don't show.

An email travels only in the answers of `accounts:own:status` and `accounts:own:sign-in-*`. The page holds it in
memory while it is open; it is never saved or logged. What you type into another computer's sign-in goes to that
tool's prompt there and nowhere else.

A Session's **Account** menu names the computer it is on, and its **Manage accounts…** opens the page there.

## Remove an account

**Remove from Pane** takes the name off every computer. Nothing is deleted or signed out: the dialog shows
the folder on that computer, and deleting it is up to you. A Session that used the account starts no agents of that vendor
until you choose another.

## Limits

- Agents in WSL and on SSH hosts use the login they have there. Pane refuses to start a WSL agent on an
  added account.
- On an added Claude account your own MCP servers from `~/.claude.json` still load, but the ones you saved
  for a single project there don't. An Agent Farm profile gets them as on any account: only when its MCP
  mode is `inherit`.
- A Pane that a Session has on another computer uses that computer's default, also when the Session's group
  names an account.
- In the All machines sidebar, only Sessions on the computer the window is on have **Account**. Switch to
  the other computer to choose for one of its Sessions.
- Agent Farm needs a [patch](../patches/README.md#greenfieldcoagent-farm) for added accounts.

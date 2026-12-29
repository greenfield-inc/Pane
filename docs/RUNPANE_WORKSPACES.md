# Workspaces: reach all your machines with runpane

`runpane workspace` lets your Macs, Windows PCs, and Linux machines read files, write files, run commands, and drive each other's Pane over the Tailscale network you already use, or over any route of a computer saved in Pane, such as one linked with a [one-time link](QR_PAIRING.md#link-another-computer). On Tailscale each request is trusted because Tailscale says which login it comes from, and a linked computer is trusted by the token it got when the two were linked, at the access that link gave. Your own login is always let in; a teammate's machine lets you in when its owner shares it with everyone on the tailnet.

The same listener powers codeless desktop remote mode: the sidebar's machine menu and Settings › Remote Access › **Computers** list the machines on your tailnet, including ones you have never connected to (a teammate's machine that accepts only its owner shows as "Owner only" and can't be picked), and picking one switches the desktop app to that machine with no `pane-remote://` code. A computer that is both on your tailnet and saved in Pane shows once, with a pill for each route. `runpane workspace` reaches the same machines. Who may connect is set under Settings › Remote Access › **Tailscale** › **Who can connect** (see [Who is trusted](#who-is-trusted)).

**All machines**, the first item in the machine menu, fills the sidebar with the Sessions and Panes of this computer and every saved machine, live, each row with a faint bar of its machine's colour on its left edge, at a tenth of the colour's strength, and no wash: rows hover and select as in the Sessions sidebar, with the same corners on every row. The row's actions button shows over its right end on hover, without changing the row's width; the row's label and the button's tooltip name the machine. Each machine gets its own colour: your own machines (this computer and the ones you saved) are coloured first, so up to three of them never get neighbouring colours on the colour wheel, whatever else Tailscale lists; other listed machines take the colours left, and up to six machines never share one. In the machine menu's mark editor, a colour another machine already shows is ringed and says whose it is ("Used by PM"). A colour picked there stays unless another machine's pick already has it (one of your own machines keeps it over a machine only listed, then the name that sorts first), and then it moves to a free one and is saved there. A pick moves no other machine's colour unless the two would be the same, so the rest keep the colours the phone shows. A repository on several machines shows as one project row, with a mark for each machine it is on: each host reads its projects' origin remote (`host/owner/repo`, so SSH and HTTPS clones match, whatever the folder is called), and a fork with a different origin is its own row. A project with no origin, or from a machine on an older Pane, joins a row by name. Opening a row on another machine switches the app to that machine and keeps the sidebar in All machines; pin, pause, resume, archive, rename and permission answers from a row's menu run on its machine without switching, and **Allow** first shows the request in the permission dialog. The archive popover and the collapsed sidebar show the machine you're on. Search covers every machine's rows. A machine that stops answering keeps its rows, and Pane keeps retrying it in the background. For the first 5 minutes its rows look as they did and the bar on their edge pulses in the machine's full colour ("reconnecting"). After that its rows turn gray, with a line through the machine's mark and "build-box is offline since 3:10 PM" in their tooltip, and a banner says when it went offline, with **Retry**. **×** hides the banner until that machine comes back and drops again; a gray row's right-click menu has **Retry** too. After 15 minutes its Sessions fold into one line at the foot of the list, such as "build-box · offline since 3:10 PM · 12 Sessions", in place of the banner; click the line to see them. Its Panes fold the same way under each project they are in, into a line at the foot of that project such as "build-box · offline since 3:10 PM · 3 Panes". The Session or Pane you have open and any with a question waiting stay in the list. When the machine answers again the lines go and its Sessions and Panes are back where they were. A machine with Panes but no Sessions to fold keeps its banner. The time is counted from when the machine was last heard from. Time this computer spent asleep is not counted: a machine that does not answer after a wake is offline from the wake. A machine that is already offline when Pane starts shows no rows until it answers. A paused Session or Pane looks like any other; its tooltip says so, and opening it starts it, unless its machine has that off in Settings > Pause. Rows keep the order you give them: drag a Session (across machines) or a Pane (within its project), or move a focused row with Alt+Up/Down, and the arrangement is saved on this computer only, never on the machines it shows. The first time a machine answers, its rows join in that machine's own order, placed by the machine menu however late it answers; Sessions and Panes that appear after that go first, and agent status never moves a row. Projects and Sessions start closed; what you open and close is remembered on this computer. Picking one machine returns to its own sidebar, and the choice is kept across relaunch.

```
runpane workspace list
runpane workspace <machine> read  <path>
runpane workspace <machine> write <path>          # content from stdin, or --content <text>
runpane workspace <machine> exec -- <command>     # runs in that machine's shell
runpane workspace <machine> <runpane command>     # e.g. sessions list --json
```

`<machine>` is the Tailscale machine name (`parsa-devbox`), the MagicDNS name, or a Tailscale IP, always in full: runpane never guesses from the start of a name. A computer saved in Pane also answers to its name in lower case with dashes (`travel-laptop`), its Pane id, its install id, its relay id (the `<id>` in its `<id>.runpane.net` address) and the host name of any of its routes, except an address on this computer such as an SSH tunnel's. `runpane workspace list --json` shows them under `ids`. When a name fits no computer, or more than one, nothing is sent and the error lists the choices. Computers that share a name are listed by an id only each of them has (`relay-<id> (called studio-mac, macOS, online)`), and follow-up commands use that id. The last line of `exec` and `write` names the computer with that id (`[parsa-devbox (parsa-devbox.<tailnet>.ts.net): Windows, bash, exit 0]`), and `--json` has it as `machineId`.

Each computer is one entry. A computer saved in Pane is matched with its tailnet entry by its Tailscale route, unless the machine there answers with another install id, or with none because its Pane is too old: then another computer has that Tailscale name now, and the saved one keeps only its other routes. Without a Tailscale route, runpane asks your tailnet machine of the same name for its install id: the same id makes them one entry, reached over Tailscale too, and anything else leaves two entries, so Pane in WSL and the Windows computer it runs on are never mixed up. When that Windows computer is also saved in the Pane inside WSL, use its full Tailscale name there. A tailnet machine that doesn't answer can't be told from the saved one either, so their name is refused until you use an id. runpane tries the routes in the order Pane saved them. A route that doesn't connect within 2.5 seconds (1.5 seconds on the same network, and a same-network address is tried only when it is on one of this computer's subnets), whose Pane isn't running, or that refuses the credential gives way to the next. A request that reached a Pane never goes to a second route, so nothing runs twice. When the tailnet says the computer is offline (Tailscale signed out there), Tailscale is tried last. A saved computer works with Tailscale off. With Pane closed here, runpane reads the saved computers from Pane's config file, and one reached over SSH needs Pane open, since Pane keeps its tunnel. If it can't learn which computers are saved (Pane can't read its settings file, for example), a bare name and a path without a machine are refused (`ERR_WORKSPACE_SAVED_UNREAD`), and a MagicDNS name, an IP or an id still works. The same holds when Tailscale doesn't answer within 3 seconds or its status can't be read: a saved computer then works by its id.

`runpane workspace list` shows your own machines first, then other people's machines on the tailnet labeled with their owner's login (`tylers-mac-mini (macOS, online, owner tbrownio@github)`). A saved computer lists its routes and the one that answered (`parsa-devbox (Windows, online) [Tailscale, Pane relay]: joined through Pane relay, shell bash`), or why none did (`studio-mac (OS unknown, offline) [Pane relay]: not reachable: Could not reach Pane on studio-mac (…): …`). The first line says how others reach this machine: through Pane relay once phone access is ready (or, while both certificate services, Let's Encrypt and Google Trust Services, turn away new computers, that it accepts no new phone pairings there until a given time), and through Tailscale workspaces (`parsas-macbook-air (this machine, macOS): reachable through Pane relay (https://<id>.runpane.net). Tailscale: off (…)`). A Mac whose host name is a network-assigned one such as `Mac.localdomain` goes by its LocalHostName, as on Tailscale, so a computer that links with it lists its relay and tailnet entries as one. A computer linked before keeps the name it saved until they link again. Each machine decides who it lets in. A machine set to "Only me" refuses other logins, and the error says how its owner can change that. A path shaped like another OS's (`C:\...` on a Mac) routes only to your own machines; reach someone else's machine by name.

Agents can call them as MCP tools too: `workspace_list`, `workspace_read`, `workspace_write`, and `workspace_exec` are in the [Pane MCP server](PANE_MCP.md#toolsets)'s default toolset. `workspace_write` requires `content`, since a tool call has no stdin, and file contents and command output come back exactly as the CLI's `--json` prints them.

## Link a computer from the command line

`runpane link '<link>'` links this computer with the one that made a [one-time link](QR_PAIRING.md#link-another-computer), for a computer with no screen. Copy the link on the other computer (**Add a device › Computer**). Pane must be running here with phone access on. It asks first, naming the computers on both sides. For a [read-only link](QR_PAIRING.md#full-access-or-read-only) it says **Read only** and what that means, before and after linking. It links at the level it showed, or fails with `ERR_LINK_LEVEL_CHANGED` and links nothing. In a script or with `--json`, pass `--yes`, or it exits with `ERR_LINK_NEEDS_CONFIRM` and leaves the link unused. Then `runpane workspace list` shows the new computer.

These commands ship in the npm CLI (`npm i -g runpane`, or `npx --yes runpane@latest workspace list`). The Python package prints the workspaces status block but does not run them.

`workspace <machine> <runpane command>` runs any command that talks to Pane, such as `sessions list`, `panes list`, or `workspace state`, against that machine's Pane. Commands that only make sense on the machine you type them on (`doctor`, `agent-context`, `mcp`, `docs`, `install`) are refused with the alternative: run them there with `runpane workspace <machine> exec -- 'runpane doctor'`.

The MCP tools that look (`workspace_state`, `sessions_list`, `sessions_get`, `sessions_overview`, `panes_list`, `panels_list`, `panels_screen`, `panels_output`, `panels_last_message`, `agents_status`, `repos_list`) take a `machine` input that does the same.

## A read-only computer

`runpane workspace list` marks a computer that shared itself [Read only](QR_PAIRING.md#full-access-or-read-only): `tylers-mac-mini (macOS, online, read only) [Pane relay]: joined through Pane relay`. In `--json`, its `access` is `"read"`, and so is each read-only route's. The level is part of the token each route holds. A computer is read only when every route saved for it is. A route your Tailscale login signs in to (see [Who is trusted](#who-is-trusted)) has full access: runpane tries full-access routes first, and the mark goes away when one answers.

| It answers | Commands |
|---|---|
| What its agents are doing | `sessions list`, `sessions get`, `sessions overview`, `agents status`, `workspace state` |
| Panes, tabs and what they print | `repos list`, `panes list`, `panels list`, `panels screen`, `panels output`, `panels last-message` |

Every other command, such as `exec`, `read`, `write`, `panes create`, `panels submit` and `ask --machine`, exits 1 with `ERR_READ_ONLY_ACCESS`, says nothing was run or changed, and gives the next step: ask its owner for full access. Their Pane refuses it, so the MCP tools get the same error. `watch` prints it as a `WATCH ERROR` line, with no next step, and exits 2: to follow a read-only computer, poll `workspace state` or `agents status`.

Answers leave out launch commands and the settings of repositories and Sessions; see [Full access or Read only](QR_PAIRING.md#full-access-or-read-only). Follow-up commands in an answer (`nextCommand`, `next`) name the computer you asked.

## Turning it on

Workspaces are on by default. When Tailscale is installed and signed in, the desktop Pane that owns `~/.pane` joins your tailnet as it starts:

- It listens on `127.0.0.1` on a free port.
- It runs `tailscale serve --bg --https=8443 http://127.0.0.1:<port>`, next to the remote daemon's port 443 handler if you have one.
- Nothing is opened to the public internet, and no firewall rule is added. Serve is reachable only inside your tailnet.

Every `runpane --help`, `runpane doctor`, and `runpane agent-context` prints the current state:

```
Workspaces: on (parsas-macbook-pro)
Other machines: parsa-devbox (Windows, online), parsas-macbook-air (macOS, offline)
Reach them: runpane workspace <machine> read|write|exec|<command>
```

When workspaces are off, the first line says why and gives the one step that fixes it:

| Reason | Fix |
|---|---|
| Tailscale is not installed | Install Tailscale from https://tailscale.com/download and sign in. |
| Tailscale is signed out | Open Tailscale and sign in. |
| This tailnet has HTTPS certificates turned off | Turn on HTTPS Certificates at https://login.tailscale.com/admin/dns. |
| Pane is not running | Open Pane. |
| Turned off with `runpane workspace disable` | `runpane workspace enable` |

While the tailnet has HTTPS Certificates turned off, the desktop app shows a notice with a link to that setting. Turning it on writes machine names (`<machine>.<tailnet>.ts.net`) to the public Certificate Transparency log. The notice clears within a minute of the change, and `runpane workspace list` names the setting as the reason other machines are not reachable.

`runpane workspace disable` removes the 8443 handler and keeps this machine off until `runpane workspace enable`. This machine can still reach your other machines while it is off. A Pane started with a different data directory (`PANE_DIR` or `--pane-dir`) stays off unless you run `runpane workspace enable` against it.

Pane must be running on a machine for others to reach it. Pane checks Tailscale again every minute, so signing in to Tailscale after Pane starts is enough. Serve handlers belong to one tailnet, so after you switch this machine to another tailnet Pane puts the 8443 handler back on the new one and reports the new URL within a minute.

## Who is trusted

Two settings decide, in the **Access** group of Settings › Remote Access › **Tailscale**. Every request must pass both: its login is allowed by **visibility**, and, when **password protection** is on, it carries the password.

| Visibility | Who can connect | |
|---|---|---|
| Off | Nobody without a pairing code. Same as `runpane workspace disable`. | |
| Only me | Devices signed into this machine's own Tailscale login. | Default |
| Everyone on tailnet | Anyone with an untagged device in the current tailnet. Pane warns before turning it on. | |

Pane learns the owner from the `Self` entry in `tailscale status --json`, and Serve adds a `Tailscale-User-Login` header to every request after removing any copy the caller sent. Under "Everyone on tailnet", the people on the tailnet are the owners of its untagged devices, re-read every minute; people a device was shared with from another tailnet (Tailscale's sharee nodes) are not among them, even though Serve signs their requests too.

Password protection is off by default. When it is on, every client must send the password, your own machines included; the desktop app asks for it once and saves it with that machine's connection. Pane stores only a scrypt hash of it, and only someone at the machine itself can change visibility or the password: remote clients are refused. `runpane workspace` sends the password the desktop app saved for that computer. To reach a password-protected machine from the CLI, connect to it once from Settings › Remote Access › Computers and enter the password.

- Under "Only me", a device signed in as another Tailscale user, including a teammate's Mac shared into your tailnet, is refused.
- A tagged device is refused: Serve sends no identity for it.
- Pane answers only requests that arrive through Serve: Serve's target path carries a secret that changes every launch, and requests straight to the loopback port are refused. Another OS user on the same machine who can read `tailscale serve status` could learn it, so give other accounts on a joined machine only the trust you would give the owner.
- Browsers are refused. A web page open on one of your devices could otherwise send requests that Serve signs with your login. Pane refuses any request that carries a browser `Origin`; the phone app's WebSockets, which always carry one, send a fixed value no browser can. The one exception is the Pane glasses app for Even G2: it needs your Tailscale login, a per-device glasses token, and the Even app's origin (built in) or one you allowed, and it reaches only the commands the glasses use. See [Even G2 glasses](EVEN_G2_GLASSES.md#security).
- Integration keys are shared only with the owner's login, even under "Everyone on tailnet". See [Shared integration keys](SHARED_CREDENTIALS.md).
- A teammate's `exec` commands and terminals run as you and can reach every Pane secret, and each synced host keeps a copy, so "Everyone on tailnet" on any one host exposes them all. Pane refuses only their direct secret requests (secret cards, secret variables, shared key sync). See [Who can read a secret](PANE_SECRETS.md#who-can-read-a-secret).
- Any device signed in as you, your phone included, is trusted. `runpane workspace list` shows only Macs, Windows PCs, and Linux machines, but that is a listing choice, not a block.
- Removing a device from Tailscale revokes it everywhere.
- For a host on an older Pane, the same setting decides who opens its dev servers and HTML pages in the Remote Pane app's browser tabs, at their `https://<host>.ts.net:<n>` addresses; a current host's tabs stream over the app's own connection instead. A page in a frame cannot send the password, so those pages are off while password protection is on. See [Browser tabs on the phone](SELF_HOSTED_REMOTE_DAEMON.md#browser-tabs-on-the-phone).

## What `write` and `exec` can do

Every admitted login can also reach any port listening on the machine from desktop Pane, as [forwarded ports](SELF_HOSTED_REMOTE_DAEMON.md#forwarded-ports).

`write` and `exec` give your agents SSH-level control of every joined machine, and so does anyone the machine's visibility lets in: under "Everyone on tailnet" that includes the other people on the tailnet. A local agent's permission prompts and sandbox see only `runpane workspace ... exec`, not what runs on the other machine. Turn workspaces off on any machine that should not accept this.

## Workers on another machine join your Session

In **All machines**, expand a Session in the sidebar to see its local and remote Panes together. Each Pane shows its own machine's colour. Select a remote Pane to open it on that machine. When you filter the sidebar to one machine, it shows only that machine's Panes.

A Session orchestrator on this computer can run workers on your other machines. `runpane workspace parsa-devbox panes create --repo "Pane (win)" --name <name> --tool-command "codex -m gpt-5.5" --prompt "..." --yes --json`, run from inside a Session, creates the Pane on that machine and adds it to this computer's Session; `association.machine` names the machine. Pick a saved WSL repository there to run the worker in WSL. Its `runpane report` states, blocked questions and tab exits reach this computer's `runpane watch --session`, Approvals and phone, and an answer you give goes back to its tab. `sessions overview` and the Session's Overview list it with its machine; a machine that doesn't answer shows its workers as unreachable.

The machine must be saved on this computer (the machine switcher > **Add a device…**): only saved machines send their workers' reports here, over the connection All machines already uses. Creating a Pane on an unsaved machine still works and returns `association.ok: false` with `ERR_MACHINE_NOT_SAVED`. Both machines need a Pane release with remote Session members; a machine on an older one returns `association.code: ERR_MACHINE_OLDER_PANE`, and its row says to update it. Reports sent while either computer was asleep or offline arrive when they reconnect, once each and in order.

## Ask another model a question

`runpane ask` asks any agent and model one read-only question and prints the answer. Nothing is left open: the agent's own headless mode runs once and exits.

```bash
runpane ask --agent claude --model sonnet --prompt "Is this migration safe to run twice?" --repo Pane --json
runpane ask --agent claude --pane <pane-id> --prompt 'Does the change match $PANE_SESSION_DIR/plan.md?'
runpane ask --agent codex --machine parsa-devbox --repo "Pane (win)" --prompt "Why does this test fail on Windows?"
runpane ask --agent opencode --model openrouter/deepseek/deepseek-chat --machine parsa-devbox --repo "experiments (wsl)" --prompt-file question.md
```

`--machine` runs it on another machine in your workspace, `--repo` in a saved repository there (a WSL repository runs in WSL) and `--pane` in a Pane's worktree. The agent can read files but not edit them, run shell commands or call MCP tools: Claude runs with only Read, Grep and Glob, Codex in its read-only sandbox without your Codex config, MCP servers or apps, Cursor in ask mode, and OpenCode's plan agent with edit, bash and every MCP tool denied. Pi has no such mode, so ask refuses it. `--json` prints the answer, agent, model, machine, environment, duration and cost when the agent reports one. A missing agent, a sign-in problem, an unknown model and a timeout (`--timeout`, 10 minutes by default) each fail with the agent's own words and what to do next. The MCP tool is `agents_ask`.

`runpane models` lists the models each installed agent offers, from the agent's own list, with its sign-in in the agent's words. `--all` covers this computer, every saved machine and the WSL of each machine with a saved WSL repository; `--agent` and `--search` narrow it. Claude has no list command and takes `fable`, `opus`, `sonnet`, `haiku` or a full model name. To give a terminal worker a model, put the agent's model flag in `--tool-command`.

With `--pane`, name a Session text file in the question as `$PANE_SESSION_DIR/plan.md`.
Keep the dollar sign literal with single quotes around the question. Inside the
question, put double quotes around paths with spaces. Pane reads the named files
on the machine that owns the Pane and includes their contents in the agent's
prompt. Each file must resolve inside that Pane's current Session folder.

## Hand a task to another machine

`runpane handoff` uses workspaces to move a task to an agent on this or another of your machines. The sending agent writes a handoff note; the CLI checks it, makes sure the branch is pushed, and starts the agent there (in a new Pane on another machine, or a new tab in your Pane on this one). When the sender is a Pane tab running Claude, Codex, Cursor or OpenCode and the receiver is the same agent, the agent's own session moves too:

```
runpane handoff --template > ~/handoff.md                      # fill in every section
runpane handoff "claude opus on parsas-macbook-pro" --note-file ~/handoff.md --push
```

A computer linked in Pane that Tailscale doesn't reach is found by its name there and reached over its saved routes. The destination machine needs Pane running, the repository saved in Pane with a remote for the same GitHub repository, and its own `runpane` on PATH (otherwise it uses `npx runpane@latest`). The note lands in that machine's `~/.pane/handoffs/`, the agent starts in a new Pane branched from your branch, and it reports back to your panel with `runpane workspace <your machine> panels submit`. For a same-agent handoff a Claude, Codex or Cursor session's files are copied into that machine's agent store (`~/.claude`, `~/.codex` or `~/.cursor`, at their default locations), while an OpenCode session is exported on this machine and imported on the destination with `opencode import`; the receiver resumes that session with no prompt, and the CLI checks it continued before telling it where the session moved. The result is `continued`, `inconclusive` (ask the receiver what it was last working on), or `not-continued` (exit 1; the receiver is kept, and `--note-only` starts a fresh agent with the note if you choose). `--note-only`, a different agent, or no session to carry starts a fresh agent with the note (OpenCode receives a handoff only to continue an OpenCode session). Carrying a Cursor chat to another machine is best effort; on the same machine it is not carried, since a copied Cursor chat still writes to the original. A copy already on the destination is replaced only when yours holds all of it and no agent there runs it; otherwise nothing is copied and the result is `not-continued`. A destination Pane too old to resume a carried session is refused before anything is sent. The note's sections are in the `handoff` skill's [note template](../main/src/services/paneChatBundle/skills/handoff/references/note-template.md).

Run from a Session's terminal, whose folder is outside git, handoff hands the Session off instead (the Move dialog's **Hand off with a note…** asks the Session's agent to do this). It skips the git steps and pushes nothing, writes the note to the other machine's `~/.pane/handoffs/` the same way, and creates a Session there with the same name, goal and agent, whose next action is to read the note. With the same agent, the Session's agent session is copied there too and the new Session starts on that conversation; the CLI reports `inconclusive` and says what to check. The destination needs only Pane running with workspaces; no repository has to be saved there. The original stays where it is, and its Panes and folder don't move. A Session can't be handed off to the machine it is on. To move the whole Session, with its Panes, tabs, uncommitted work and folder, use **Move to machine…** instead: Pane runs that move itself, over the same connection. See [Move a Session to another machine](SESSIONS.md#move-a-session-to-another-machine).

## Paths across Windows, WSL, and macOS

`read`, `write`, and `exec --cwd` take any path form and translate it on the machine that runs the request, so agents do not need `cat` on one machine and `Get-Content` on another:

- `C:\Users\me\notes.md` and `/mnt/c/Users/me/notes.md` reach the same Windows file.
- On Windows, WSL paths such as `/home/me/repo/README.md` are read through `\\wsl.localhost\<distro>\...` using the default distribution (the one `wsl -l -v` marks with `*`). Name another distribution with `\\wsl.localhost\<distro>\...`.
- Inside WSL, `C:\...` becomes `/mnt/c/...`, and runpane reads the tailnet from Windows' `tailscale.exe`.
- `~` is the home directory of the machine that runs the request.

`read` prints the file to stdout (`--json` returns `content` with `encoding` `utf8` or `base64`) and lists a directory's entries. `write` writes `--content <text>` or else stdin, creates missing parent folders, and replaces the file. `exec` runs in the shell Pane uses for terminals there (Git Bash or PowerShell on Windows, your default shell elsewhere), prints its stdout and stderr, ends with a line naming the machine, OS, shell, and exit code, and exits with the command's exit code. `--json` returns all of these fields. Pass the command as one quoted string (`exec -- 'grep "a b" notes.md'`): several words after `--` are joined with spaces. Without `--` (PowerShell drops it before npm's `runpane.ps1` sees it), the command starts at the first word that is not an exec option. That machine's own `runpane` comes first on `PATH`, so `exec -- 'runpane version'` works even where its user `PATH` lacks `~/.pane/bin`. A command that starts a background job returns when the shell exits, and `--timeout-ms` stops the whole process tree. If that tree cannot be stopped, the result says so (`stillRunning` in `--json`, "may still be running" in text).

## Without a machine name

With no `<machine>`, `read`, `write`, and `exec --cwd` route a path that cannot exist on this machine to the one joined machine it fits. `C:\...` on a Mac goes to your Windows machine; if several fit, runpane lists them and asks for a name. Any other path is this machine's: `read` and `write` hand it to this machine's Pane, so it follows the same rules as a named machine (`~`, directories, new parent folders), and Pane must be running here.

Other commands help in the same way. When a file such as a `--from-json` or `--prompt-file` path is missing and looks like another machine's path, the error names the likely machine and the exact `runpane workspace <machine> read` command. When a Session is not found here, runpane checks your other online machines and names the one that has it.

## Workspaces and pairing codes

Workspaces and the [self-hosted remote daemon](SELF_HOSTED_REMOTE_DAEMON.md) both use Tailscale Serve, for different jobs:

| | Workspaces | Pairing codes (remote daemon) |
|---|---|---|
| For | Your own machines (runpane CLI and desktop remote mode), or your tailnet when you choose | Browsers, phones, and devices on another Tailscale account |
| Trust | Tailscale login, by visibility, plus an optional password | A `pane-remote://` code per device |
| Serves | The desktop Pane's `~/.pane` | The remote daemon's data directory, usually `~/.pane_remote` |
| Port | 8443 | 443 |
| Setup | None | `runpane setup` on the host, then paste the code |

On the workspace listener (port 8443), machine commands (`read`, `write`, `exec`) run for every request Pane admits there. On the other listeners they, and the calls of a [Session move](SESSIONS.md#move-a-session-to-another-machine), run only for the token of a computer linked with full access, never for a phone's or a `pane-remote://` code's token. A read-only device's token runs none of them, on any listener. On Pane relay and same-network routes, `runpane workspace` checks the computer's key before it sends the token.

## Troubleshooting

- When **Connect** fails, the desktop app shows a checklist naming the stage that failed and its fix; see [When a connection fails](SELF_HOSTED_REMOTE_DAEMON.md#when-a-connection-fails).
- `runpane workspace list` shows each machine's state. "Pane is not answering there" means Pane is not running on that machine, its workspaces are off, or it runs a Pane version without workspaces.
- `tailscale serve status` should list `https://<machine>.<tailnet>.ts.net:8443` proxying to `http://127.0.0.1:<port>`.
- A Pane older than workspaces reports `Workspaces: off ... (this Pane is older than workspaces)`; update Pane.

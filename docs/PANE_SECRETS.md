# Pane secrets

Pane secrets are named values, such as API keys and passwords, that any agent on your
machines can use, in a command or on a website, without the value showing up in chat. You can
keep one to some [Session Groups](#kept-to-some-session-groups). A secret is addressed as
`<project>/<NAME>`: the agent picks the project (`stripe`, `qa`, a repo's name) and
the name follows environment-variable rules, so it can be injected as-is.

A secret is one of two kinds:

| Kind | Where the value lives | Who sets it |
| --- | --- | --- |
| Typed | Saved in Pane on every host it syncs to, until you replace or delete it. | You in Settings → Secrets, an agent with `runpane secrets set`, or you on a `secrets request` card. |
| From 1Password | 1Password. Pane keeps only the reference, `op://vault/item/field`, and holds the value only during a [lease](#leases) you approve. | Only you, in Settings → Secrets. |

Either kind can have a [website](#websites), the page agents open first to use it. You
can also keep a secret to its website, and then it works there and nowhere else.

Values stay in the OS store, never in `config.json`, the database, logs, chat or MCP
output.

## Use a secret

In a command, agents and scripts use secrets through `runpane secrets exec`, which
starts the command with the values in its environment:

```sh
runpane secrets exec --project stripe -- npm test            # every stripe/* secret, under its own name
runpane secrets exec --project stripe --only STRIPE_KEY -- npm test
runpane secrets exec --project stripe --env API_KEY=STRIPE_KEY -- ./deploy.sh
runpane secrets exec --project gcp --file SERVICE_ACCOUNT -- ./upload.sh   # env var holds a path to a 0600 temp file
```

The values are read at call time, so a secret set a moment ago works in a running
agent without a restart. Injected names override the caller's environment. `PATH`,
`WORKTREE_PATH` and `PANE_*` are refused. A `--file` secret is written to a private
temp file that is deleted when the command exits. A secret
[kept to its website](#only-on-this-website) is left out.

On a website, agents put a secret in a field of a Pane browser tab with
`runpane browser fill` (MCP: `browser_fill`), and never see it: see
[Filling secrets](BROWSER_AGENTS.md#filling-secrets).

A secret from 1Password works the same way while it has a live lease on that
machine. Without one, `exec` runs nothing and fails with `SECRET_LEASE_ENDED`; its
next step is the command to ask for a lease.

No command prints a raw value: there is no `secrets get`. A value reaches a
transcript only if the command you run prints it.

## Ask the person for a secret

`runpane secrets request` (MCP: `secrets_request`) shows a masked card wherever the
person is, through [Notify](PANE_NOTIFY.md):

```sh
runpane secrets request --project stripe --name STRIPE_SECRET_KEY \
  --title "Stripe test secret key" --reason "Run the webhook tests against Stripe's test mode."
```

The person types the value and presses **Save securely**, or **Decline**. The card
says when saving replaces a value that already exists. The agent gets back
`{"status":"saved","project":"stripe","name":"STRIPE_SECRET_KEY"}` or
`{"status":"declined"}`, never the value, and then uses it with `secrets exec`.

The value is saved on the host the agent runs on, the moment it is answered. It
travels once, from the screen that answered to that host, over the same connection
as any Notify answer. That host's own Notify history shows "Saved as
stripe/STRIPE_SECRET_KEY"; other screens drop the card once it is answered. Secret
cards have no Undo.

The card can be answered on the desktop, on another desktop
showing that host, and in the phone app, which uses a secure text field. A
lock-screen alert only opens the app: it has no Reply field, because the system's
reply input is not a secure field. Glasses show "Answer on your phone or computer".

## Secrets from 1Password

### Add a reference

In Settings → Secrets, choose **Add from 1Password**, then give the project, the
name and the reference. To get the reference, open the item in 1Password and choose
**Copy Secret Reference** on the field. It looks like `op://Dev/Stripe/secret key`.

Pane refuses a reference that contains `$`, braces or a line break.

Agents can't add or change a reference. `runpane secrets set` on a name that comes
from 1Password fails with `SECRET_IS_REFERENCE` when it carries a value. With `--site`
and no value it saves the [website](#websites), as for any secret.

### Move a typed secret to 1Password

**Move to 1Password** on a typed secret writes its value into 1Password, turns the
secret into a reference to that new item, and deletes the typed copies on every
host. The first move asks which vault to use; later moves use the same vault. If the
move fails after 1Password saved the item, the secret stays as it was and the error names
the item.

## Websites

Every secret works on websites. Saving one with a secret tells agents where to start:
**Save a website** in Settings → Secrets, or `--site` on `runpane secrets set`, which
agents can use too. The secret still works on other websites and in commands.

When an agent fills a secret on a site it isn't saved for, or on a page that is not
encrypted, Pane fills nothing and shows the agent both addresses. The agent runs the
fill again with `--confirm-site` if the page is the right one.

A website is an exact origin: `https://bank.example` covers that host on its usual
port (443), and no subdomain. Write a port to save it (`https://bank.example:8443`). `http`
works only for this computer (`http://localhost:3000`). Separate several with spaces.

If a secret's website changes on another machine while you edit it in Settings → Secrets,
Pane saves nothing and shows the new one. Typing only a new value never changes the website.

Agents type a username or email with `browser_type`, not `browser_fill`. Sites often put
those in a page address, and Pane stops a filled secret from going into one.

Settings → Secrets lists recent fills under each secret. It reads the newest 50 on this
desktop and the newest 50 on each machine that answers. Every machine keeps all of its own in
`login-uses.log`, without values. Pane records a fill before it starts, so a page that
then refused or left is listed too; a fill that can't be recorded doesn't happen.

### Only on this website

Turn on **Only on this website** for a password or PIN agents should use in one place.

- **Agents fill it there and nowhere else.** Confirming doesn't help on another site.
  `secrets exec`, `set` and `delete`, project environment variables and **Move to
  1Password** refuse it (`SECRET_IS_LOGIN`).
- **Only you change it**, in Settings → Secrets on a desktop. When an agent asks for a
  secret of that name with `secrets request`, what you type replaces the value and the
  websites stay. One gap: an agent on a machine that hasn't synced yet can still
  [delete a 1Password secret's entry](#manage-secrets).
- **Turning it on** deletes the copies commands used, on every machine. **Turning it
  off** keeps the value and the website, and the secret works everywhere again.
- **From 1Password**, the lease card names the websites, and the lease fixes them: one
  you add works from the next lease, one you remove stops at once, and a secret you let
  go again stays kept to its website until the next lease. If the reference or websites
  change after the card showed them, nothing is leased (`SECRET_LEASE_CHANGED`).
- **The websites are stored with the value**, in the OS store, so editing `config.json`
  adds none. For 1Password they are in `config.json` until the lease stores them with the
  value, so check them on the card.
- **Machines from before this setting** hold no such secret and take none in a lease. One
  that had the normal secret deletes it when it syncs; one that had a normal 1Password
  reference keeps that until you update it.

## Kept to some Session Groups

With [Session Groups](SESSIONS.md#session-groups) on, a secret of either kind works **in every
group** or **only in the groups you tick**. Every secret starts as every group, except one you add
from a group's page, which starts with that group alone. Set it in Settings → Secrets, or on the
group's page under **Secrets**.

A Session, its workers and its helpers can use their group's secrets and the shared ones. A Session
in no group, a tab in no Session, and a tab whose group Pane can't tell get only the shared ones.
Pane looks the group up at each use, so moving a Session counts at once.

This prevents mix-ups, such as a Session picking up another group's live key. It isn't a wall: agents
run as you ([Who can read a secret](#who-can-read-a-secret)).

- **Outside its groups** nothing runs. The command fails with `SECRET_NOT_IN_GROUP`, which names the
  groups the secret works in and the next step. `secrets list` leaves the secret out. A new terminal
  starts without a project variable that points at it, and says why.
- **To ask you**, the agent runs `runpane secrets request` for that secret. Instead of a field for a
  value, you get an approval that names the Session, its group and the secret. Yes lets the whole
  group use it from now on; no changes nothing. A teammate can't answer it. Like other secret cards
  it has no Undo: take a group out again in Settings → Secrets.
- **Only you** change where a secret works. An agent in one of its groups can save a new value, and
  the secret keeps its groups. No agent can delete it (`SECRET_IS_LIMITED`).
- **Deleting a group** leaves its secrets kept to it. One that worked nowhere else then says "Works in
  no group" in Settings, until you pick other groups. Renaming a group changes nothing.
- **Turning Session Groups off** doesn't share anything: Settings still shows where a limited secret
  works, and you can let it out there.
- **On another computer**, Pane there can't tell which group a worker's Session is in, so the worker
  gets only the shared secrets.

The groups and the value sync together. A computer whose Pane is from before this deletes its copy
of the secret when it syncs, so the secret stops working there rather than working everywhere. Until
it syncs, it keeps the copy it had. A value typed there again under the same name stays usable on
it, and doesn't replace the limited secret. An older phone that carries secrets between computers
doesn't carry limited ones; a newer device does. A [lease](#leases) on a limited secret isn't sent
to such a computer, and one it holds is ended.

## Leases

A secret from 1Password has no value on any machine until you approve a lease.

### Asking for one

An agent asks with `runpane secrets lease` (MCP: `secrets_lease`):

```sh
runpane secrets lease --project stripe STRIPE_LIVE_KEY WEBHOOK_KEY --reason "Run the webhook tests."
```

One card shows:

- the names and their 1Password references
- the machines that will hold the values: by default your desktop and the machine
  the agent runs on
- the length and the time the lease ends

Your desktop decides the length. A card on another machine shows the length that
desktop will grant; a card from a headless host shows no length until a desktop
shows it.

Press **Start lease** on your computer. Pane reads 1Password once, which asks for
Touch ID or Windows Hello, and sends the values to each machine on the card. The
agent gets back the lease id, end time and machines, never a value:

```text
Leased stripe/STRIPE_LIVE_KEY, WEBHOOK_KEY until 2026-11-05T12:00:00.000Z on studio, devbox. Lease 3f9a2c1b7d4e8f06. Use them with `runpane secrets exec --project stripe -- <command>`.
```

**Decline** ends the card and the agent reads "The person declined the lease."

Only you approve a lease, and only on a computer, since only a computer can show
1Password's prompt. Agents can ask for a lease and end one, never grant or extend
one. Teammates can't answer a lease card. The phone shows the card,
says to approve it on your computer, and can Decline.

You can also start a lease yourself in Settings → Secrets.

### Machines

A machine shared with "Everyone on tailnet" can't receive a lease: its teammates'
commands run as you there and could use it. Switching a machine to that setting ends
its leases at once, and it refuses to read leased values while the setting is on.
Settings → Secrets shows why a machine can't take one (that sharing, an offline
machine, or a Pane too old for leases).

A machine refuses a lease longer than 7 days.

Removing a saved computer ends the leases pushed to it if it is online; otherwise
they last until they expire there. Removing a desktop's link on a host ends the
leases that desktop pushed to it.

### Length and renewal

A lease lasts 24 hours by default. Change the length per project in Settings →
Secrets, from 1 hour to 7 days.

About an hour before a lease ends (a quarter of its length for leases shorter than
4 hours), Pane shows an **Extend** card. Extending reads 1Password again; ignored,
the lease ends on time and the card closes.

### Ending a lease

Settings → Secrets lists the live leases on each machine, with **End now** for one
and **End all**. An agent can end a lease it no longer needs:

```sh
runpane secrets lease end --id 3f9a2c1b7d4e8f06 --yes
```

When a lease ends, on time or early, each machine deletes its copy of the values.
After that, `secrets exec` and project variables can't read them. A command that is
already running keeps the environment it started with, and Pane can't take a value
back from a process, a file it wrote, or a transcript it printed to.

If Pane was closed when a lease expired, it deletes the values the next time it
starts.

### Machines without an OS keyring

A Linux machine with no keyring can't encrypt at rest, so it holds a lease in memory
only. The lease ends there if Pane restarts. The card and Settings → Secrets say when
a machine holds a lease in memory.

When the desktop reconnects to a machine, it sends a lease again only if that
machine held it in memory and lost it, or missed a renewal (including one it already
deleted at the old end while it slept). A lease an agent ended
on a machine stays ended.

### Lease log

Every lease event (granted, renewed, ended, expired, swept) adds one JSON line to
`secret-leases.log` in the Pane data directory. A line names the lease, project,
secrets and machine, never a value. The live lease records are in
`secret-leases.json` in the same directory, also without values.

Leases never travel with [shared key sync](SHARED_CREDENTIALS.md). A lease reaches a
machine only when you start it.

## Manage secrets

| Where | What |
| --- | --- |
| Settings → Secrets | Typed secrets and references by project, with when and where each was set, where each works, and its latest fills; Add, Add from 1Password, Edit (the value, the website and the groups), Move to 1Password and Delete; live leases per machine with End now and End all; lease length per project. Values are never shown again. |
| `runpane secrets list [--project P] [--json]` | Typed secrets with their updated time, machine and website (`starts at …`, or `only on …`), then references with when their lease ends, such as `stripe/STRIPE_LIVE_KEY  from 1Password (op://Dev/Stripe/live key)  leased until <time>` or `no lease`. MCP: `secrets_list` in the `secrets` toolset. |
| `runpane secrets set --project P --name N --yes` | Reads the value from stdin only, so it never lands in your shell history or a process list. There is no MCP tool for it. |
| `runpane secrets set --project P --name N --site URL --yes < /dev/null` | Saves the website agents start at, and keeps the value. Pipe a value in to save both; `--site ''` (or `'*'`) means any website. |
| `runpane secrets delete --project P --name N --yes` | MCP: `secrets_delete` in the `secrets` toolset. |
| `runpane secrets lease --project P NAME...` | Asks for a lease on a card. MCP: `secrets_lease`, in the default toolset. |
| `runpane secrets lease end --id ID --yes` | Ends a lease on this machine. MCP: `secrets_lease_end` in the `secrets` toolset. |

Secrets are managed on the machine itself: `runpane workspace <machine> secrets …`
is refused. From your own devices, run `runpane workspace <machine> exec -- runpane secrets …`
instead.

Deleting a secret in Settings → Secrets deletes it on every machine, also on one that was
offline and had kept it to its website, let it go or moved it to 1Password before the delete.
A change made after the delete wins, and the secret stays.
`runpane secrets delete` deletes the secret as that machine lists it. A typed secret you have
since kept to its website on another machine stays. A 1Password secret doesn't: until the
machine syncs, an agent there can still delete its entry in Pane. The 1Password item stays, so
add it again with **Add from 1Password**. A delete made on a machine with an older Pane covers
only the kinds that Pane knows.

A project's environment variables can point at a Pane secret instead of holding
their own copy: see [Project environment variables](PROJECT_ENV_VARS.md).

## Errors

The other `ERR_BROWSER_*` codes of a fill are in [Filling secrets](BROWSER_AGENTS.md#filling-secrets).

| Code | What happened | Next step |
| --- | --- | --- |
| `SECRET_NOT_FOUND` | No secret by that name on this machine. | Request it, or open Pane on a desktop connected to that machine so it syncs. |
| `SECRET_IS_LOGIN` | The person keeps the secret to its website, and the command would have put it in an environment, changed it or deleted it. Nothing was run or changed. | Fill it with `runpane browser fill`. Only the person changes it, in Settings → Secrets. |
| `SECRET_NOT_IN_GROUP` | The secret works only in some Session Groups, and this tab isn't in one of them. Nothing was run or changed. | Ask for it with `runpane secrets request`, or run with `--only` and the names the message gives. |
| `SECRET_IS_LIMITED` | An agent tried to delete a secret kept to some Session Groups. Nothing was changed. | Ask the person to delete it in Settings → Secrets. |
| `ERR_BROWSER_CONFIRM_SITE` | `browser fill` was about to put a secret on a site it isn't saved for, or on a page that is not encrypted. Nothing was filled. | Check the two addresses in the message. If the page is the right one, run it again with `--confirm-site`. |
| `SECRET_UNREADABLE` | Pane could not read a stored value (a typed secret or a leased one), for example because the keychain is locked. | Unlock the login keychain (macOS). Otherwise set a typed secret again with `runpane secrets set`, or end the lease in Settings → Secrets and run `runpane secrets lease --project <p> <NAME>`. |
| `CONFIG_INVALID` | Pane can't read its settings file, `config.json`, so it can't save a change to a secret. Nothing was changed. | Fix the file so it is valid JSON, then try again. |
| `SECRET_LEASE_ENDED` | The secret comes from 1Password and has no live lease on this machine. Nothing was run. | Run `runpane secrets lease --project <p> <NAME...>`, and the person approves it on the card, or run with `--only` and the typed names you need. |
| `SECRET_IS_REFERENCE` | `secrets set` had a value for a secret that comes from 1Password. Nothing was changed. | Run `runpane secrets lease --project <p> <NAME>` to use it, or remove the reference in Settings → Secrets first. |
| `SECRET_NOT_REFERENCE` | A lease named a secret that is not a 1Password reference on this computer. Nothing was leased. | Add it in Settings → Secrets with **Add from 1Password**, then start the lease again. |
| `SECRET_LEASE_NEEDS_DESKTOP` | A lease was started somewhere other than Pane on a computer, such as the phone or a headless host. Nothing was leased. | Press **Start lease** on the card in Pane on your Mac or PC. |
| `SECRET_LEASE_REFUSED` | A machine on the lease refused it or could not be reached, for example because it is shared with "Everyone on tailnet". Nothing was stored there, and a lease the asking machine could not take ends everywhere. | Set that machine to "Only me" in Settings → Workspaces, or lease without it. |
| `SECRET_LEASE_CHANGED` | A 1Password reference, or the sites a secret is kept to, changed after the lease card or form showed them. Nothing was read or leased. | Check the sites in Settings → Secrets, decline a card that shows the old ones, and start a new lease. |
| `SECRET_LEASE_STARTING` | **Start lease** was pressed again while 1Password was still asking. Nothing else was sent. | Approve or dismiss the 1Password prompt. |
| `SECRET_REMOTE_ONLY` | A program on the machine itself called a channel only a paired desktop may use (pushing leases, key sharing). Nothing was changed. | Start or end leases from Settings → Secrets on your desktop, or run `runpane secrets lease`. |
| `ONEPASSWORD_CLI_MISSING` | Pane could not find the 1Password CLI (`op`), or it has no account to use. Nothing was read. | Install the 1Password CLI, and in the 1Password app turn on Settings › Developer › Integrate with 1Password CLI. |
| `ONEPASSWORD_NOT_APPROVED` | 1Password did not allow the read, for example because the prompt was dismissed. Nothing was read. | Unlock 1Password and approve its prompt (Touch ID or Windows Hello), then try again. |
| `ONEPASSWORD_FAILED` | The 1Password CLI failed, timed out waiting for approval, or answered in a form Pane does not recognize. | Unlock 1Password, check the reference (Copy Secret Reference), and check that the CLI is installed and up to date. |
| `SECRET_LEASE_UNSUPPORTED` | `secrets lease end` reached a Pane from before leases. | Update Pane. |
| `SECRET_OWNER_REQUIRED` | A teammate's command asked for a secret. | The owner does it on their own devices. |

## Where values are stored

| Host | Typed secrets | Lease values |
| --- | --- | --- |
| macOS | The login keychain: service `Pane` (or `Pane (<data directory>)` for a dev build's `PANE_DIR`), account `secret:<project>/<NAME>`. A value over 1 KB is kept in part items `secret:<project>/<NAME>#<id>.<n>`, which that account lists. | The same keychain service, one item per leased name, deleted when the lease ends. |
| Windows, desktop Linux | `secrets.json` in the Pane data directory, mode 0600, each value encrypted with the OS (DPAPI, or the desktop keyring) through Electron's async safeStorage API | The same file, encrypted the same way, deleted when the lease ends. |
| Linux without a keyring (a headless server) | The same 0600 file, as plain text. `runpane secrets list` on that host says so. | Memory only, never on disk. |

The index of names, times and machines lives in `config.json` under `paneSecrets`,
references under `paneSecretReferences`, websites under `paneSecretSites` typed
secrets kept to their website under `paneLogins`, and those kept to some Session Groups under
`paneLimitedSecrets`. A delete removes the stored value first. If the keychain refuses, the
secret stays saved and listed, and the delete can be run again once the keychain is
unlocked.

## How secrets sync

Typed secrets and references travel with [shared integration keys](SHARED_CREDENTIALS.md),
under the same rules: a desktop or the phone that has more than one host saved
carries them between hosts, in memory. The copy set most recently wins, and a
deletion is recorded so an older copy cannot bring the secret back. Sync runs when a
secret changes and when a saved host reconnects. A host that was offline keeps its
copy until a device that carries keys reaches it. Hosts from before secrets ignore
them.

A secret [kept to some Session Groups](#kept-to-some-session-groups) travels with its groups.

A secret's website travels the same way. A host from before websites ignores it and
keeps the secret.

A reference syncs, but its value never does: only a lease you start sends values,
and only to the machines on its card. An older host or phone ignores references and
never receives a lease value.

## Who can read a secret

Any agent, and any program running as you, on any of your hosts, can use every typed
Pane secret, except those [kept to their website](#only-on-this-website) or
[to other Session Groups](#kept-to-some-session-groups), and every secret from 1Password while its lease is live on that host.
That is the point: agents keep and share their own secrets across projects. The
safeguards stop accidental exposure; they don't sandbox anything. Setting "Everyone
on tailnet" on any host gives everyone on the tailnet the same access to typed
secrets.

| Who or where | Can read values? | Why |
| --- | --- | --- |
| Any agent or process running as you on a host | Yes | runpane's local socket is mode 0600 with no token. On macOS, items trust `/usr/bin/security`. |
| Every host Pane syncs to | Typed secrets: yes, holds a copy. From 1Password: only during a lease that names that host. | Each saved host keeps a copy of typed secrets for offline use. |
| Your paired phone, with full access | Relays, never stores | The same rule as shared keys: a paired device can already open terminals on the host. It never receives a lease value. |
| A device or computer paired [Read only](QR_PAIRING.md#full-access-or-read-only) | Only what appears on screen | The host refuses it every secret request, shared key sync, file and command. It sees your agents' transcripts and terminal output, so a value an agent or terminal prints reaches it. Launch commands, repository scripts and prompts, Session settings, waiting approvals and unsent prompts are left out of what it sees. |
| A secret kept to its website | Agents fill it there, and no `runpane` command returns it. A program running as you can still read the OS store directly, and on macOS so can a Keychain project variable pointed at Pane's own item. | The rows above describe the store, not `runpane`. |
| A secret kept to some Session Groups | Agents in other groups get it from no `runpane` command. A program running as you can still read the OS store directly. | The groups prevent mix-ups between agents that all run as you. |
| Teammates (other Tailscale logins on your tailnet), when any one of your hosts is set to "Everyone on tailnet" | Typed secrets: yes. From 1Password: no, since that host can't receive a lease. | Their `workspace exec` commands and the terminals they open there run as you, so they can read the keychain or `secrets.json`, run `runpane`, and reach every typed secret. Each synced host keeps a copy of your typed secrets, so that setting on any one host exposes them all. Pane refuses only their direct secret requests: secret and lease cards, secret variables, chat tab keys, chat tab sign-in and [shared key sync](SHARED_CREDENTIALS.md), and their terminals and chat tabs start without secret variables or chat tab keys, including after the owner switches one of their terminals to chat. Keep "Only me" on every host unless you trust everyone on the tailnet with all your typed secrets. |
| A Linux host without a keyring | Typed secrets at rest in a 0600 file, unencrypted. Lease values in memory only. | `runpane secrets list` on that host says so. |
| Chat, MCP output, Notify history and broadcasts, push payloads, Pane logs (including the lease log), analytics, `sessions.db`, `config.json` | No | Pane never writes or returns a value to any of them. |
| An agent's transcript and Pane's saved terminal scrollback | Only if the agent prints it | `exec` puts the value in a child's environment; if that command echoes it, the output goes wherever its output goes. |
| Running processes | Yes, through the environment | `ps eww` shows a process's environment to the same user, and a process keeps it after a lease ends. |

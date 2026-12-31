# Self-Hosted Remote Daemon

This guide covers running Pane on your own workstation, Mac mini, Linux box, or VM and connecting to it from the local Pane desktop app or the Remote Pane browser app with a connection code.

To pair a phone or another computer without Tailscale or a code, use a QR code or a one-time link instead: see [Add a device](QR_PAIRING.md). To reach a server you already reach over SSH, see [SSH route](#ssh-route).

The intended flow is:

1. Run one setup command on the remote machine.
2. Copy the generated `pane-remote://...` connection code.
3. Paste it into desktop Pane under `Settings > Remote Access > Tailscale > Paste a connection code`, or open `https://runpane.com/app/` and paste it there.

Pane saves the connection and attempts to connect immediately. Local desktop mode is unchanged until a saved connection is imported and activated.

## Which computer does Settings change?

After you connect, open **Settings** and look for the computer name under a setting. For example, **Shortcuts > Terminal snippets** changes the snippets available in terminals on that host. Application key bindings, appearance and saved connections stay on your desktop.

The host also stores Git attribution, the commit footer, worktree file sync, agent and Session defaults, and keep-awake settings. To edit these on the desktop, switch to **This computer** first.

Use a full-access pairing or the workspace owner's login to manage host settings. If the host is offline or runs a version without these controls, reconnect or update Pane on the host, then select **Retry**. Desktop settings remain available.

## Workspaces or pairing codes?

To let machines on your tailnet reach each other from the runpane CLI, you do not need this guide or a code. [Workspaces](RUNPANE_WORKSPACES.md) put each desktop Pane on your tailnet automatically (port 8443) and trust your Tailscale login, plus everyone on the tailnet when a machine's owner allows it, so `runpane workspace <machine> read|write|exec|<command>` works between your Macs, Windows PCs, and Linux machines, and the desktop app's remote mode connects to them from the sidebar's machine menu or Settings › Remote Access › Computers. Use the remote daemon and pairing codes in this guide for browsers and phones, and for devices outside your tailnet. The remote daemon keeps port 443, and the two run side by side.

## Guided quick start

On the host machine, run `npx --yes runpane@latest` in an interactive terminal.
Choose **Set up a remote host**, enter a name (or press Enter),
and follow the Tailscale installation/login prompts. The wizard picks an available
port and prints a connection code. Sign your other device into the same Tailscale
network, then paste the code into Pane or [runpane.com/app](https://runpane.com/app/).

If the host later switches to another tailnet, Pane notices while it runs: within
a minute it re-creates the `:443` Serve forward on the new tailnet, and new codes
use the new address. Codes created before the switch still point at the old
tailnet, so create a new one. If Pane cannot confirm the forward, it shows the
error and the `tailscale serve` command to run instead of creating a code.

SSH and manual URL setups use the explicit commands below,
and desktop Pane sets up an SSH host for you (see [SSH route](#ssh-route)).
The no-argument and `setup` commands print help in non-interactive shells; they
do not start a login prompt.

## Creating a code in desktop Settings

Desktop setup uses an installed, signed-in Tailscale client. If Tailscale is
missing, Pane shows installation instructions; use the setup terminal to install
it. Tailscale discovery, Serve configuration and requested daemon service setup
run asynchronously so the desktop stays responsive while they finish.

## One-Command Setup

To skip the wizard menu, run interactive remote setup directly:

```bash
npx --yes runpane@latest install daemon --interactive-tailscale-setup --auto-listen-port --label "VM"
pnpm dlx runpane@latest install daemon --interactive-tailscale-setup --auto-listen-port --label "VM"
pipx run runpane install daemon --interactive-tailscale-setup --auto-listen-port --label "VM"
uvx runpane@latest install daemon --interactive-tailscale-setup --auto-listen-port --label "VM"
```

SSH tunnel mode:

```bash
npx --yes runpane@latest install daemon --label "VM" --prefer-tunnel ssh
```

Persistent installs are also supported:

```bash
npm i -g runpane
runpane install daemon --interactive-tailscale-setup --auto-listen-port --label "VM"

python -m pip install runpane
runpane install daemon --interactive-tailscale-setup --auto-listen-port --label "VM"
```

From a source checkout:

```bash
pnpm remote:setup -- --label "VM"
```

SSH tunnel mode:

```bash
pnpm remote:setup -- --label "VM" --prefer-tunnel ssh
```

For validation against a separate data directory:

```bash
PANE_DIR=/tmp/pane-remote-vm pnpm remote:setup -- --label "VM" --prefer-tunnel ssh --print-only
```

Packaged Pane builds can run the same setup path without opening a window:

```bash
pane --remote-setup --label "VM"
```

On displayless Linux hosts, prefer `runpane install daemon`; the npm and PyPI
wrappers pass Electron's required headless flags automatically. For a direct
packaged launch, pass them explicitly:

```bash
pane --ozone-platform=headless --disable-gpu --remote-setup --label "VM"
```

These must be command-line arguments: Electron picks its Ozone platform before
the app starts, so the environment variable `ELECTRON_OZONE_PLATFORM_HINT` no
longer works (removed in Electron 38, ignored from 39 on).

The wrappers are lightweight installers and configurators. They currently
download the packaged Pane runtime because the daemon is not distributed as a
separate binary. AppImage installs therefore require FUSE; on Debian-based
hosts, `--format deb` avoids the AppImage/FUSE requirement.

If Pane is already installed on the host, this is the most direct command:

```bash
pane --remote-setup --label "VM" --prefer-tunnel tailscale
```

The setup command:

- detects Linux, macOS, or Windows host behavior
- writes remote daemon config into one `PANE_DIR` (default `~/.pane_remote`)
- enables the loopback listener on `127.0.0.1:42137`
- creates a paired client record with a hashed token on the host
- emits the raw token only inside the one-time `pane-remote://...` import code
- attempts to install and start a user-level daemon service (on Linux, it also
  enables lingering so the service keeps running after you log out)
- prints the manual daemon command if service setup is unavailable
- detects Tailscale Serve where possible and otherwise prints an SSH local-forward command

Useful options:

```bash
pnpm remote:setup -- --help
pnpm remote:setup -- --channel nightly
pnpm remote:setup -- --pane-dir "$HOME/.pane_remote"
pnpm remote:setup -- --prefer-tunnel ssh
pnpm remote:setup -- --no-install-service
pnpm remote:setup -- --no-tailscale-serve
```

## Run Pane on a Cloud VM

Pane does not create or manage cloud machines. Create the VM yourself, then set
it up as a Remote Pane host:

1. Create an Ubuntu 24.04 VM with any provider. Size it for the agents and
   builds you plan to run. It only needs inbound SSH. The daemon listens on
   loopback, and you reach it through Tailscale or an SSH tunnel.
2. SSH in as a regular user with `sudo`, not as `root`.
3. Install what your agents need on the VM: `git`, patched Node.js 22.23.4+ (22.x), 24.22.1+ (24.x), or 26.12.1+ (26.x) (for
   `npx`), and the agent CLIs you use, such as Claude Code or Codex. Sign in
   to each CLI on the VM. Agents run there, not on your laptop.
4. Install Tailscale and join your tailnet:

   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```

5. Install Pane and create a connection code. `--format deb` installs the
   Debian package, so the host does not need FUSE:

   ```bash
   npx --yes runpane@latest install daemon --label "Cloud VM" --format deb
   ```

6. Check that the daemon keeps running after you log out. It runs as a systemd
   user service, and setup turns on lingering (through passwordless `sudo` if
   needed) so the service outlives your SSH session. If the setup output says
   it could not, enable lingering yourself:

   ```bash
   sudo loginctl enable-linger "$USER"
   systemctl --user status pane-remote-daemon.service
   ```

7. Paste the printed `pane-remote://...` code into desktop Pane (see
   [Import Locally](#import-locally)) or into `https://runpane.com/app/`.

To start, stop, or delete the VM, use your provider's console or CLI. If
something fails, run `npx --yes runpane@latest doctor --json` on the VM and
check [Troubleshooting](#troubleshooting).

## Import Locally

On your local desktop machine:

1. Open Pane.
2. Go to `Settings > Remote Access > Tailscale` and click `Paste a connection code`.
3. Paste the full `pane-remote://...` code into `Connection Code`.
4. Click `Connect`.

If the tunnel is not reachable yet, Pane still saves the host and shows the connection error. Start the printed SSH/Tailscale tunnel and pick the saved host again from `Settings > Remote Access > Computers` or the sidebar's machine menu.

## SSH route

Desktop Pane can reach a computer through your own SSH config, start Pane's headless host there, and keep the tunnel up.

1. Open `Settings > Remote Access > Add a device` (or `Add a device…` in the sidebar's machine menu) and pick the `SSH` tab.
2. Pick a host from `~/.ssh/config`, or type one under `Another host` (`user@host` works).
3. Click `Connect`.

Pane then:

- connects with the system `ssh`, your config and your agent, and fails instead of asking for a password or host key. Your keys and passwords never leave this computer;
- checks for Node.js 22 or later there;
- runs `npx --yes runpane@latest install daemon --label "<this computer>" --prefer-tunnel ssh`, which installs Pane when it is missing and starts its headless host as a service;
- forwards a local port to the host with `ssh -N -L` and saves the computer with an SSH route.

The computer appears in `Settings > Remote Access > Computers` with an SSH pill. When the SSH connection drops, Pane reconnects it with backoff for up to 5 minutes, and again the next time it uses the route. Each step that fails says why and what to run: `ssh <host>` must connect in a terminal without prompts, and a host without Node.js needs it installed first.

## Public URL

A computer behind your own HTTPS reverse proxy can name that address as a route.

1. On that computer, open `Settings > Remote Access > Computers` and expand its own row (marked `This computer`).
2. Enter the address in `Public URL`, such as `https://pane.example.com`, and click `Save`. It must be HTTPS.

The computer reports the address to every computer that connects to it, and they add a Public URL route ("found automatically"). Pane runs no tunnel service: the proxy and its certificate are yours. Point the proxy at Pane's host listener on loopback (port `42137` unless you changed it under `Settings > Remote Access > Tailscale > Advanced`), as in [Security Model](#security-model). Phone access turns that listener on.

## Use the Mobile / Browser App

The same connection code works in the Remote Pane PWA:

```text
https://runpane.com/app/
```

Use the PWA for phone or tablet access to remote terminals, chats, browser tabs, files and diffs:

1. Set up the remote host with Tailscale or a trusted HTTPS tunnel.
2. Copy the full `pane-remote://...` code printed by setup.
3. Open `https://runpane.com/app/` on the client device.
4. Paste the code and connect.

For iPhone or iPad, open the URL in Safari, tap Share, then tap `Add to Home Screen`.
For Android, open the URL in Chrome, open the browser menu, then tap `Add to Home screen` or `Install app`.

A terminal fits the screen you last used it on. Opening or typing in one on the phone fits it to the phone, and the computer shows it at that size with a line saying so. Click or type in it there to fit it to that window again; it also goes back by itself when the phone closes the tab or locks, and within 50 seconds when the phone loses its connection (up to 155 seconds for an older phone app or web client). A phone that reconnects takes the size again only once you use the terminal there. Lines an agent already wrapped at the old width stay wrapped.

SSH tunnel mode is mainly useful from desktop clients. For mobile browser access, prefer Tailscale or Manual HTTPS so the phone can reach the daemon URL directly.

### Browser tabs on the phone

A browser tab's page runs on the host. The phone shows its own copy of the page until an agent acts on it, then a live stream of the host's page with the line **Live from &lt;host&gt;** and **Back to my copy**, and its own copy again 30 seconds after the last input by the agent or you, except on a page the agent typed into, which streams until **Back to my copy**. **View live** next to the address shows the host's page on any tab an agent has used ([On another screen](BROWSER_AGENTS.md#on-another-screen)). Host files and dev servers always load as a copy. While it streams, the PWA and the Pane phone app show the same parts: the address on top (tap to edit; Go loads it on the host), the live line, the tab's driver chip ("Claude Code is driving · Take over"), the page, and Back, Forward, Reload and a keyboard button (at the bottom on a phone-sized screen).

- **Watch.** While an agent drives, the page streams live with the agent's cursor and outline. Take over in the chip makes you the driver until Hand to.
- **Drive.** Your first tap only takes control: the page resizes to the phone and gets its phone layout. After that a tap clicks, a drag scrolls and a long press is a right click.
- **Type.** Tapping a text field opens the phone's keyboard; letters, autocorrect, dictation, Backspace and Enter reach the page. A password field uses the keyboard's secure mode, and nothing typed shows outside the page.
- **Dialogs, files, downloads.** A page's alert, confirm or prompt opens as a sheet on the phone. A file picker opens the phone's own picker and sends the file to the host. A download saves on the host: "Downloaded report.pdf on &lt;host&gt;".
- **When it stops.** The last frame stays, dimmed, with the reason: the host can't be reached (it resumes when back), the tab is asleep (tap to wake it, which reloads it from its URL), or the tab closed.

Streaming uses the PWA's or app's own connection to the host, so it works over every connection they support: the relay, Tailscale or the same network.

The phone's own copy loads through phone addresses (a host on an older Pane streams nothing, so the phone keeps its copy with the line "&lt;host&gt; is on an older Pane. Showing your own copy."): when a phone first opens a `web` port, Pane gives that port its own HTTPS address on the host's tailnet name, `https://<host>.ts.net:<n>` (from 44300 up), with a `tailscale serve` handler and a loopback preview proxy that checks the visitor's Tailscale login. HTML files open in a browser tab load from one more Serve address, with the files beside them. A handler goes when its port stops listening, when Pane quits, and at the next launch after a crash, and Pane changes only handlers it created. These pages need **Who can connect** (see [Who is trusted](RUNPANE_WORKSPACES.md#who-is-trusted)) on, Tailscale on the host and the phone on the same tailnet, and are off while password protection is on.

### Files on the phone

Each pane's Explorer tab shows its worktree as a tree. Tap a text file to read and edit it; Save writes it to the host, which merges what an agent or script changed there meanwhile. The Diff tab lists the branch's changes with their counts and opens each file to its patch, read-only; a chat's **View diff** brings it forward. Text files over 1 MB, and binary files that are not images, PDFs, video or audio, stay on the desktop. Images, PDFs, video and audio of any size preview on the phone, and video seeks without downloading the whole file. Open in Safari opens a preview outside the app.

In the Pane phone app, Explorer lists the branch's changed files first, then opens one folder at a time with a path bar and search, and files are read-only: code with syntax colours, Markdown rendered or as source, and images up to 5 MB. Text over 1 MB and other binaries stay on the computer, with Copy path. Everything, images included, comes through the app's own connection, so it works over every connection the app supports. Editor tabs open their file in the same viewer. The Diff tab lists the branch's changes with their counts and shows each file's patch, and Run script tabs show the script's output live; both are read-only, so commit, revert and start or stop the script on the computer.

Browsing and editing go through the PWA's own connection, so they work over every connection the PWA supports. Previews load from the same Serve address as HTML files in an older host's browser tabs, so they need what those phone pages need ([browser tabs on the phone](#browser-tabs-on-the-phone)): Tailscale on the host, password protection off, and a phone signed in to a login that **Who can connect** admits. Without that, a preview explains why it cannot load. Files outside the worktree are refused.

### Remote PWA Implementation Notes

The Remote Pane PWA is a browser runtime. It does not have `window.electronAPI`, so client-side PWA preferences must use browser-safe storage such as `localStorage` or explicit daemon adapter calls. Do not reuse desktop renderer preference stores that persist through Electron IPC unless the call path is guarded for browser mode.

## Forwarded ports

A desktop connected to a remote host reaches every port listening on the host as if it were local: terminal links, live reload and its own copy of each browser tab use it. The desktop opens a matching listener on its own `127.0.0.1` and `::1` for each port the host lists. Only the desktop app sets up these listeners; the browser app and phones don't yet.

While an agent acts on a browser tab, the desktop streams the host's own page instead, unless the tab shows a host file or dev server (see [On another screen](BROWSER_AGENTS.md#on-another-screen)). The stream's bar has back, forward, refresh, the address, full size and, under **…**, **Copy address** (the host's address) and zoom, and none of the Ports list, Find, Developer tools or **Open in your browser**. The rest of this section describes the desktop's own copy.

- A tab's own copy loads through these forwarded ports. Its address reads `localhost:5173` with **on &lt;host name&gt;** at the right end.
- When something on the desktop already answers on 5173, the desktop uses the next free port, or any free port when the next 19 are taken too. The tab still reads `localhost:5173`, and the Ports list shows the local number as **here :5174**.
- A tab never loads the desktop's own service in the host's place. While the host's Ports list is loading it waits, and when a port stops listening on the host it says the port isn't reachable, then loads once the port is back.
- **Copy address** (under **…**) copies the address that works on the desktop, for its system browser.
- Clicking a `localhost` link in a terminal opens the host's server in a browser tab beside it, or in your system browser when Settings › Links says so, using the local port number if it moved. A link to a port that isn't forwarded right now doesn't open, so it never reaches the desktop's own service on that port.
- When a port closes on the host, the desktop closes its listener. Disconnecting closes all of them.

Each connection the desktop accepts travels over the Pane connection as a WebSocket to `/ports/<port>` on the host, which connects to `localhost:<port>` there. The host accepts it only with the same sign-in as every other request, and only for a port in its current list. Listeners stay on loopback on both machines.

Every client with full access to the host can reach these ports through that route: anyone holding a pairing code, and any Tailscale login that the Workspaces "Who can connect" setting allows. They reach every listening service, including databases that trust `localhost` and debugging ports such as a Node `--inspect` port, which runs code as you. Pane's own ports are forwarded too, and its remote API keeps its own sign-in. Forwarding can't be limited to some ports. If that is more access than you want, turn off the remote daemon listener in `Settings > Remote Access > Tailscale > Advanced` and set "Who can connect" to Off.

## Security Model

- The daemon listener only supports loopback hosts: `127.0.0.1`, `::1`, or `localhost`.
- Direct public or LAN binding is intentionally rejected.
- Use SSH local forwarding, Tailscale Serve, or a trusted HTTPS reverse proxy that forwards to loopback.
- Treat the generated `pane-remote://...` code like a secret. It contains the bearer token needed by the local client.
- Any client with full access can open a TCP connection to any port listening on the host. A device paired [Read only](QR_PAIRING.md#full-access-or-read-only) can't; its level is part of its token, and an unknown or changed token is refused. See [Forwarded ports](#forwarded-ports).

Tailscale Serve example generated by setup:

```bash
tailscale serve --bg --tls-terminated-tcp=443 42137
```

SSH fallback generated by setup:

```bash
ssh -N -L 42137:127.0.0.1:42137 user@your-host
```

## Manual Advanced Flow

The old manual flow still works and is useful for debugging.

### 1. Choose the Host Data Directory

```bash
export PANE_DIR="$HOME/.pane_remote"
mkdir -p "$PANE_DIR"
```

Pane stores config and database files under that directory. The setup command, desktop app, and headless daemon must use the same `PANE_DIR`.

### 2. Configure the Remote Listener

Launch Pane on the host against that directory:

```bash
PANE_DIR="$HOME/.pane_remote" pnpm dev
```

In `Settings > Remote Access > Tailscale > Advanced` (the `Advanced Remote Host` page):

1. Enable `Enable remote daemon listener`.
2. Keep `Listen Host` on `127.0.0.1`.
3. Keep or change `Listen Port`, default `42137`.
4. Leave `Require pairing / saved bearer tokens` enabled. Turned off, the
   listener answers only callers that address it as `127.0.0.1`, `localhost`
   or `[::1]` with no web page from another site behind them, and it still
   requires a token while phone access through the relay is on.
5. Leave `Allow direct HTTP on loopback` enabled.
6. Click `Apply Host Settings`.

### 3. Create a Paired Connection

From `Pairing tools` on the same page:

1. Enter a label such as `Office Mac mini`.
2. Enter the base URL the client will use after tunneling, for example `http://127.0.0.1:42137`.
3. Click `Pair a device`.

Pane adds a host-side allowed client record, adds a matching saved connection, and shows the generated bearer token once.

### 4. Start the Headless Daemon

```bash
PANE_DIR="$HOME/.pane_remote" pnpm daemon:headless
```

On success:

```text
[Pane daemon] Headless host ready on unix:<socket path>
```

On Windows the endpoint is `pipe:<pipe name>`. This is the local control endpoint, not the remote listener port.

### 5. Connect the Desktop Client

Use `Paste a connection code` under `Settings > Remote Access > Tailscale` for a generated code, or use `Save existing connection` under `Tailscale > Advanced > Pairing tools` with:

- connection name
- base URL
- bearer token

Click `Save connection`, then pick the saved computer from `Settings > Remote Access > Computers` or the sidebar's machine menu.

## Validation

Recommended checks after connecting:

1. Verify projects and sessions load in the client.
2. Open a terminal-backed session and confirm output streaming works.
3. Send terminal input and verify the remote runtime receives it.
4. Click in a terminal, then resize the window and confirm the remote terminal resizes.
5. Open a file and confirm read/write works.
6. Check git status and commit/diff flows.
7. Run an approve-mode command and confirm the permission dialog appears on the client.

## When a connection fails

When you connect to a host (a computer's row in Settings › Remote Access ›
Computers, Paste a connection code, the sidebar's machine menu, or Retry), the
main area shows a checklist of
the connection's stages. The first stage that fails shows what went wrong and a
fix. A computer this desktop heard from in the last 30 seconds (its dot is
green) connects without the checklist. If its last address stops answering,
Pane looks the computer up and tries once more; only when that also fails does
the checklist show. Once the workspace loads the checklist closes by itself:
nothing on it waits for a click. Pressing another computer while a connection is still being checked
stops that check and leaves the window where it was. The same checklist appears when Pane gives up reconnecting after five
minutes, and from **Retry now** on the "Reconnecting to <machine>…" banner. That
banner appears once the connection has been down for 10 seconds; until then
the workspace dims and the host dot pulses while Pane reconnects. A computer
with more than one route moves to the next route before the banner, so the
banner means every route failed. See [Routes](QR_PAIRING.md#routes).

Press **Esc** or choose **Close** to leave a failed checklist. **Cancel**
stops a pending switch. Once Pane switches computers, **Close** hides the
checklist while the workspace loads. Opening a Pane or Session in the
sidebar also closes the checklist. **Retry** starts a fresh check.
If the current computer is offline, choose **Use this computer** on the
checklist or the connection banner to work locally.

The host's 5-second heartbeat decides whether a connection is alive: 12 seconds
without one reconnects. One failed request fails only itself; three requests in
a row that get no answer reconnect. Reconnects wait 250 ms, 750 ms and 2 s, then
double up to 30 s between tries. A computer linked through Pane's relay is
retried at least every 5 seconds and never given up on while Pane is open.
After an hour without an answer a relay computer is retried about once a
minute. A saved relay computer that is not on screen and has not answered once
since Pane opened slows down after two minutes. Either reconnects at once when
it comes back and reaches this computer, when you switch to it, or on Retry.

| Stage | Fails when | Fix |
|---|---|---|
| Tailscale on this computer (Tailscale machines only) | Tailscale is signed out or not installed here | Open Tailscale Setup, or Download Tailscale |
| Host reachable | The host times out or its name does not resolve; a Tailscale machine is offline | Check that both computers are on the same network or tailnet |
| Pane daemon running / Pane open | The host refuses the connection, or a proxy such as Tailscale Serve answers 502-504 | Start it, or Copy command |
| Signed in | The host rejects this computer's token or password | Paste new code, or Enter password |
| Versions match | Never: a host on another Pane version connects all the same. The row names the older side, and the computer's row in the machine menu and in Settings says "Update available" | Update Pane on the older side when convenient |
| Workspace loaded | The host answered but the workspace did not restore | Retry |

**Start it** runs one fixed command on the host over your own
SSH config. It appears only when exactly one `Host` alias in `~/.ssh/config`
matches the host: its Tailscale machine name, or the first label of the host
name in its address (`devbox` for `devbox.tail1234.ts.net`). Pane runs:

```bash
ssh -o BatchMode=yes -o ConnectTimeout=10 <alias> "$SHELL" -lc '<command>'
```

`BatchMode` makes ssh fail instead of asking for a password, and the login
shell puts `npx` on the `PATH`. With no single matching alias, or when ssh
fails, the row offers **Copy command** so you can run the same command on the
host yourself:

| Fix | Code host (daemon) | Tailscale machine (Pane app) |
|---|---|---|
| Start it | `npx --yes runpane@latest daemon repair --yes` | `open -a Pane` (macOS hosts only; otherwise open Pane there) |

To update a host, run `npx --yes runpane@latest update` on it (then
`npx --yes runpane@latest daemon repair --yes` for a code host's daemon).

`daemon repair` uses the default daemon data directory, `~/.pane_remote`. For a
host set up with another `--pane-dir`, run `runpane daemon repair --pane-dir
<dir> --yes` there instead.

## Troubleshooting

Start with machine-readable environment diagnostics:

```bash
runpane doctor --json
```

The `remoteSetup` section reports stable diagnostic codes and recovery commands
for missing AppImage/FUSE support, Electron sandbox restrictions, and missing
user service management. `runpane install daemon` automatically supplies the
Linux headless launch environment. Pane never disables the Electron sandbox
automatically; use `--no-sandbox` only when the host requires it and you accept
the security tradeoff.

### Remote setup exits because X11 or `$DISPLAY` is missing

Use `runpane install daemon`, or add `--ozone-platform=headless --disable-gpu`
to a direct packaged launch. This failure occurs before Tailscale setup and does
not mean the daemon requires a graphical session. If you previously relied on
`ELECTRON_OZONE_PLATFORM_HINT=headless`, switch to the flags: Electron removed
that variable in 38 and ignores it from 39 on.

### The headless daemon starts but remote connect fails

Check:

- the daemon uses the same `PANE_DIR` that setup wrote
- the tunnel/proxy forwards to the same loopback port as the host config
- the saved connection's base URL matches the client-side tunnel endpoint
- the `pane-remote://...` code was not truncated

### A remote action could not be confirmed

Pane's remote clients (desktop, browser, phone and glasses) retry a reviewed set
of read-only requests and dictation cleanup after transient network or server
failures, on the reconnect schedule for up to five minutes. Authentication
failures stop immediately.

A host on a current Pane runs each action once per request ID and says so when a
client connects (`deduplicatesRequestIds` in the `ready` event). It remembers
each client's recent IDs and answers for ten minutes, in memory, up to 10,000
per client; while a client is at that limit, the host refuses its new actions
before running them and the client sends them again. Against such a
host, every action a client sends (terminal input, prompts, new panes and tabs,
Notify answers) carries an ID. An action issued while the connection is
reconnecting waits for it; one whose answer is lost is resent with the same ID
until the host answers or five minutes pass since it was issued. Terminal
input keeps its order per terminal. Typing into a dimmed terminal is not queued.
Keys, answers and words spoken to a terminal or a card on the glasses carry no ID: they are sent once, and refused while the connection is away.
A new Session started from the glasses waits for the connection like other writes.

Delivery is unknown only when no answer arrives in that time: inspect the
current panes or terminal before submitting it again. An action that was never
sent says so. Against an older host, actions other than chat sends (which the
host de-duplicates by operation ID) are sent once, as before.

The browser normally uses native EventSource for output. Its fetch fallback and
the desktop transport share one SSE text parser, accepting LF, CRLF, and CR line
endings across chunks. Each transport decodes UTF-8 incrementally before parsing;
reconnecting discards the previous stream's incomplete event. Terminal output
responses are applied only to the terminal instance that requested them, so a
late response cannot clear or write to a terminal disposed during a tab switch.

### I changed host settings but nothing happened

The headless daemon watches config and starts or stops the remote transport based on saved host config. If behavior looks stale, restart the daemon once and verify the correct `PANE_DIR`.

### Why can’t I bind to `0.0.0.0` or a LAN IP?

That is intentionally blocked. The current security model is loopback plus a secure exposure layer.

### Why are some actions disabled in remote mode?

Some actions operate on the local desktop client machine rather than the remote workspace. Pane currently disables or keeps local-only behavior for:

- opening a local IDE from the client
- revealing files in the client OS file manager
- the native clipboard-image fallback path

### Where does copied terminal text go?

To the clipboard of the machine you are sitting at. In remote mode, dragging to select text in a terminal copies it right away, with no Copy popover. Programs that copy with OSC 52, such as Claude Code, tmux, and vim, also copy to your machine. Programs in the terminal cannot read your clipboard through OSC 52.

## Current Limitations

- No account-based multi-tenant auth. For a hosted relay that needs no Tailscale, see [Add a device](QR_PAIRING.md)
- No direct non-loopback listener support
- No full live remote end-to-end CI harness yet
# Mobile push notifications

The native companion registers an APNs/FCM token with every computer it has full access to. With a paired bearer token, the registration is scoped to that paired client and revalidated before every send. Over Tailscale Serve with no code, only the computer's owner login can register; the registration is filed under `tailnet:<login>` and the phone's install id, checked when it registers, and lasts until the phone revokes it or the provider reports the token dead. One owner login keeps at most 10 live registrations per computer, dropping the oldest. The daemon sends attention alerts for `blocked` transitions and for settled `working → idle` transitions of turns a person started; controls can disable either category per device. See [Native mobile](NATIVE_MOBILE.md) for the operator-only credentials and signing setup.

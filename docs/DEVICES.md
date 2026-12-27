# Devices

Any agent in a Pane can boot an iOS Simulator or an Android emulator, see it, drive it and
build an app to it. The live screen opens in a device tab beside the agent, selected so it
comes to the front, and chat tabs show a card at the step that opened it. Opening the device
again updates that tab without selecting it, so a terminal the person is typing in stays in
front; `--focus` selects it anyway and `--no-focus` opens without selecting it, as with
`runpane panels open`. On Windows and Linux, iOS runs on a Mac you linked, with no SSH setup.

## The tools

Every agent gets eight device tools through Pane's MCP server, and every terminal has the same
commands as `runpane devices`. Pane fills in the Pane, the device and the machine: after
`device_open`, an agent never names them again.

| Tool | Command | What it does |
| --- | --- | --- |
| `device_list` | `runpane devices list` | Devices this Pane can open: platform, name, OS, machine, state, and which Pane holds each |
| `device_open` | `runpane devices open --platform ios` | Leases a device to this Pane, boots it and opens the device tab |
| `device_screenshot` | `runpane devices screenshot` | The screen as an image (MCP) or a PNG path (CLI) |
| `device_act` | `runpane devices act -- snapshot -i` | Runs an [agent-device](https://github.com/callstack/agent-device) command on the device |
| `device_run` | `runpane devices run -- npx expo run:ios` | Runs a command where the device runs, such as a build, or Metro with `--background` |
| `device_close` | `runpane devices close` | Ends the lease and stops the commands `device_run` started |
| `device_usage` | `runpane devices usage` | Every simulator and emulator on this machine, with the memory and disk they use (see below) |
| `device_free` | `runpane devices free --idle --yes` | Shuts down unused devices; `--all` also deletes Pane's unused devices and build checkouts |

A Pane can hold an iPhone and an Android emulator at once. `device_screenshot`, `device_act`,
`device_run` and `device_close` act on the device it opened last; pass `--platform ios` or
`--platform android` (the `platform` argument over MCP) to pick the other. `device_close`
without a platform closes both.

A typical session:

```sh
runpane devices open --platform ios --json
runpane devices run --json -- npx expo run:ios
runpane devices act --json -- open com.example.app
runpane devices act --json -- snapshot -i          # the screen's elements as @refs
runpane devices act --json -- press @e3 --settle
runpane devices screenshot --json
runpane devices close --json
```

`device_act` passes any agent-device command through (`help workflow` lists them), pinned to
the device this Pane holds. Flags that would pick another device, session or daemon
(`--session`, `--device`, `--udid`, `--serial`, `--platform`) are refused, and so are the
commands that act on agent-device's shared daemon, sessions or connections (`daemon`,
`session`, `connect`, `disconnect`, `proxy`, `batch`). Run batch steps as separate calls.

## Setup

Nothing to install up front. On the first device call, Pane installs two pinned open-source
helpers with npm into its data folder (about a minute): Callstack's agent-device, which drives
devices for agents, and Expo's device hub, which boots devices and streams their screen. They
run on Pane's own Node, so your Node version doesn't matter, but npm must be on the PATH once.

| Platform | Needs |
| --- | --- |
| iOS | A Mac with Xcode and an iOS runtime (Xcode > Settings > Components) |
| Android | The Android SDK with its emulator, platform-tools and "Android SDK Command-line Tools (latest)" (Android Studio > SDK Manager > SDK Tools), and a system image |
| Android on Linux | KVM (`/dev/kvm`) |

Pane never installs Xcode, the Android SDK, runtimes or system images; when one is missing,
the tool's error says what and where to get it. **Settings → Devices** shows what this
computer has.

Android emulators register with adb on port 5037. If something else holds that port, such as
a port forwarded from another machine, emulators boot but never come online. Free the port, or
start Pane with `ANDROID_ADB_SERVER_PORT` set to another port.

## iOS from Windows and Linux

A computer without Xcode runs iOS on a linked Mac. Link one once: on the Mac, open
**Add a device → Computer** and choose **Copy link**; on this computer, open
**Add a device → Computer** and paste it under **Or finish here** (or run
`runpane link '<link>'`).

`device_open` then uses the Mac pinned in **Settings → Devices → iOS devices run on**, or
else the first online Mac with Xcode, and its result says which Mac and why. A pinned Mac is
always used: when it is offline the call fails with `ERR_DEVICE_MAC_OFFLINE` and doesn't
fall back. Every call goes over the routes saved computers already use (same network,
Tailscale or the Pane relay); the Mac accepts device calls only from computers linked
with full access.

`device_run` builds on the Mac without a clone or credentials there: it snapshots the
worktree (uncommitted and untracked files included, ignored files left out), sends what
changed since the last run as a git bundle to a Pane checkout on the Mac, and runs the
command in that checkout. Ignored build products such as `node_modules` and `Pods` stay
there between runs. Metro started with `--background` keeps running on the Mac until
`device_close`, and serves the simulator on the Mac's own localhost. Archiving the Pane stops
its jobs on the Mac and removes its checkout there.

| Error | Means |
| --- | --- |
| `ERR_DEVICE_NO_MAC` | No Mac is linked. Link one, as above. Android works on this computer meanwhile |
| `ERR_DEVICE_MAC_OFFLINE` | The Mac is asleep or Pane isn't running there. Wake it, or pick another Mac in Settings |
| `ERR_DEVICE_MAC_OUTDATED` | The Mac's Pane predates devices. Update it |
| `ERR_DEVICE_NEEDS_DESKTOP` | This computer runs headless Pane, which has no connections to saved computers. Use the desktop app here |
| `ERR_DEVICE_MAC_NO_XCODE` | The Mac answers but has no Xcode with an iOS runtime. Install it there, or pick another Mac |
| `ERR_DEVICE_MAC_TIMEOUT` | The Mac was still working when the call's time ran out (10 minutes for an open). Pass `--background` for long builds |

## Sharing and resources

Booted simulators are heavy, so Pane keeps few of them:

- **A small pool per machine.** Pane makes its own devices (`Pane iPhone` on the newest iOS
  runtime you installed, `Pane_Android`) and reuses them; it makes another only when none
  fits. It uses one of your own devices only when an agent names it with `--device`.
- **One booted device per platform** by default, shared between Panes by lease.
  **Settings → Devices → Simulators at once** raises it to four.
- **Leases.** A Pane holds its device until `device_close`, archive, or 10 minutes with no
  device call and its tab on screen nowhere. When every device is held, `device_open` waits up
  to 60 seconds, then fails with `ERR_DEVICE_BUSY` naming the holder; **Take over** in the
  device tab moves the lease. When a device passes to another Pane, Pane uninstalls the apps
  the last Pane installed, without a reboot.
- **Shutdown.** Pane shuts down only the devices it booted (for an agent's `device_open` or the
  tab's **Boot**); a device you booted yourself, in Simulator, Android Studio or before Pane
  opened it, keeps running. A device Pane booted shuts down when its lease idles out, 10
  minutes after `device_close` (it stays warm for the next open until then), at once when its
  Pane is archived, and when Pane quits, on this machine and on a linked Mac. After a crash or
  force quit, Pane shuts down what it had booted a few seconds after it next starts. A running
  `device_run` command counts as use. The helpers stop when nothing Pane booted or holds runs.
- **Erase and delete.** Archiving the last Pane that used one of Pane's devices erases it;
  Pane's devices unused for 7 days are deleted. Pane never deletes your devices or runtimes.
- **SimSlim.** With [simslim](https://github.com/MobAI-App/simslim) installed
  (`brew install mobai-app/tap/simslim`), Pane slims each of its iOS devices once, which cuts a
  booted simulator from about 4 GB to under 1 GB.

`runpane devices usage --json` lists every simulator and emulator on the machine (including
ones made outside Pane, `paneMade: false`) with its OS, disk and, when booted, memory, plus the
installed iOS runtimes and Android system images, the helpers' memory, and the build checkouts
linked computers sync here. `runpane devices free --idle --yes` shuts down unused Pane
devices; `--all` also deletes them and the checkouts no Pane holds a device for, and reports
the disk freed.

## The device tab

The phone fills the tab at the screen's real shape, so a turned phone, an iPad or a folded
device shows whole, and taps land where you click. On the desktop an iOS screen streams live,
sized to the tab, with its frame rate under the phone; Android shows frames. The rail beside it holds:

| Control | Shortcut | What it does |
| --- | --- | --- |
| Home | ⇧⌘H | Presses Home |
| Rotate | ⌘→ | Turns the device a quarter turn |
| Closed, Half open, Open | | Folds a foldable; shown only when the device has a hinge |
| Screenshot to chat | ⌘S | Takes a full-resolution PNG and puts it in front of this Pane's agent, unsent: in a chat tab's message box, or as the file's path at a terminal agent's prompt. The card that follows offers Copy, Save and Mark up |
| Record | ⌘R | Starts and stops a screen recording (MP4, saved with Pane's device files). It keeps going while you look at another tab and stops on its own after 10 minutes. The note under the phone says what ended it (you, the limit, an agent's `record stop`, or the device stopping) and where the video is. A terminal agent gets its path at the prompt; a chat tab does not get recordings |
| Mark up | | Freezes the screen so you can draw on it, then sends or copies the result |
| Logs | | Shows the log live, with a filter: on iOS the apps you installed, on Android the whole logcat. **To chat** sends the selected or matching lines |
| More | | Copy screenshot, Save screenshot, Restart, Shut down |

With the tab focused, typing goes to the device and the scroll wheel scrolls it. Taps and keys
reach the device in the order you made them, also over a slow link to another computer.

A device that stops says why over its screen: **You shut it down**, **Shut down after 10
minutes idle**, **Shut down when Pane quit**, **The agent closed it** (its `device_close`), or
that it shut down outside Pane (from Simulator, or a crash).

While an agent's `device_act` runs, the phone is outlined and the line under it says the agent
is driving. **Take over** makes you the driver: the agent's `device_act`, `device_run` and
`device_close` calls wait until you press **Hand to** and the agent's name. A call that waits 4
minutes fails with `ERR_DEVICE_PERSON_DRIVING`, before runpane's own 5-minute timeout, and one
whose caller gives up never runs. Screenshots and recordings are deleted when the Pane is archived.

## Phones and the browser app

The device tab shows on the phone apps, in the browser app and on a desktop switched to another
computer as frames, about two a second and right after each tap, each sized to the tab.
The browser app has the same rail; the native app has tap and Home. The live stream stays on
the desktop. Chat tabs on the desktop and in the browser app show the device card; the native
app shows an **Open** row.

## Security

The device hub listens on loopback only and requires a token, which stays in Pane's main
process: it never reaches a tab, a log, a tool result or an agent. The hub also records its
token in a state file, which Pane keeps in its own data folder (`devices/hub-state`) and
deletes when the hub stops; the token guards the hub against other users of the computer.
The device tab's own channels refuse calls from agents. Device tools act only on
the calling tab's Pane, and refuse calls from outside a Pane tab. **Settings → Devices →
Agent device tools** turns the tools off.

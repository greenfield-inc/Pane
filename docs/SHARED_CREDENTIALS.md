# Shared integration keys

Set an integration key once and every Pane host you use gets it. A key set on your Mac reaches your Windows PC, and a key you type in the iPhone app reaches every host the phone has saved.

## Which keys

| Key | Where you set it |
| --- | --- |
| Deepgram, fal, OpenRouter (voice dictation) | Settings → Integrations on a desktop, or the phone's voice setup |
| APNs key for iPhone notifications | Settings → Integrations → iPhone notifications |
| Anthropic, OpenAI | `anthropicApiKey`, `openaiApiKey` in the host's `config.json` |

A key that exists only in a host's environment (for example `FAL_KEY` or the `PANE_APNS_*` variables) stays on that host and is never shared. On that host the environment value wins over a shared one. To get phone alerts from every computer, load the APNs key once in Settings → Integrations rather than only in one host's environment. The APNs endpoint follows the phone's build, not the key's environment ([Native mobile](NATIVE_MOBILE.md#push-delivery-operator-setup)).

[Pane secrets](PANE_SECRETS.md) travel the same way, with the same rules, but their
values stay in each host's keychain or secret file rather than `config.json`.

## How keys travel

Hosts never contact each other on their own. A device that has more than one host saved, whether found over Tailscale, paired with a code, or paired by a [QR code or one-time link](QR_PAIRING.md), carries the keys between them:

- **The iPhone app** syncs whenever it opens or returns to the foreground, after you save a key from the phone, and when a host reports that its settings changed. It relays the keys and keeps no copy.
- **A desktop with another host saved** syncs when it starts, when a key changes on it, and when a saved host reports a change. Computers on your Tailscale login are saved the first time you switch to them, from the sidebar's machine menu or Settings › Remote Access › Computers. To link another computer, use Settings › Remote Access › Add a device › Computer. To pair with a code instead, create a connection code on the other host (Settings › Remote Access › Tailscale › Set Up Host) and paste it under Settings › Remote Access › Tailscale › Paste a connection code.

Sharing chains: if your Mac is paired with your Windows PC and the Windows PC with a Linux server, a key set on the Mac reaches the Linux server once both syncs have run.

When two hosts disagree, the copy that was set most recently wins. Removing a key records when you removed it, so an older copy on another host does not bring it back. Settings → Integrations shows which host each key was set on and when.

A host that is offline keeps its own copy and catches up on the next sync. Hosts running a Pane version from before key sharing are skipped.

## The Approvals switch

Settings → Approvals' on/off switch (`notify.enabled`) travels the same way, on the same syncs: read every reachable host, write the newest to those behind. A change here also tells hosts that saved this one, so they sync within seconds. It has its own commands (`notify:switch:get`, `notify:switch:apply`), only desktops carry it (not the iPhone app), and only on/off and Show cards on are shared (plus Machine health's switch, below): sound, shortcut and the rest stay on each machine.

The most recent change wins, by `notifyEnabledChangedAt` in `config.json`. A host applying another host's value keeps that host's time, so two hosts never trade values. A value with no time counts as time 0 and a missing value means on; at equal times off wins, so a machine turned off before sharing existed turns the others off when they first sync. A change made by hand in `config.json` while Pane runs counts as a change; one made while it's quit doesn't get a new time.

Hosts running a Pane version from before this are skipped without error; their keys still sync. The same people can reach it as the keys: the owner's login or a device paired with full access.

Settings → Approvals' Show cards on (`notify.cardsOn`: the picked machine's install id and name, or null for whichever computer is in use) rides the same commands with its own time, `notifyCardsOnChangedAt`. Each part merges on its own time, so changing one never overwrites the other; at equal times "whichever computer is in use" wins. A host from before Show cards on still syncs on/off: its answers carry no Show cards on, which never clears a pick, and it isn't written for Show cards on alone.

Settings → Machine health's Cards and notifications switch (`machineHealth.notifications`) rides the same commands with its own time, `machineHealthNotificationsChangedAt`, and the same rules: the later change wins, and at equal times off wins. A missing value means off and is never sent as a choice, so a host nobody changed leaves the others alone. The thresholds and the other machine health settings stay on each machine. A host from before it is skipped for this switch and still syncs the rest.

## Who can read the keys

Only your own devices, with full access. Over Tailscale, a host answers a request for its keys only from its owner's Tailscale login, even when its workspace lets other people on the tailnet in, so a teammate's computer neither receives nor replaces your keys. With a connection code, the caller must present the pairing token of a device with full access (a read-only device's token says so itself, and is refused), and the host refuses the request when it does not require pairing. Either device can already open terminals on that host, so sharing keys with it exposes nothing new.

Keys are never written to logs or events. They are stored in each host's `config.json` in the Pane data directory, as before.

## Keep one computer separate

Someone with a work computer and a personal one can use one phone app with both, and keep the two computers from sharing keys. Turn on **Keep this computer separate** on the computer that should stay apart: Settings › Remote Access › Computers › Keeping separate. On a computer with no screen, set `"keepSeparate": true` in that computer's `config.json` in its Pane data directory and restart Pane there. It is off by default, and only an explicit `true` turns it on.

While it is on, that computer neither gives nor takes keys, Pane secrets, 1Password references or secret leases:

- It answers a request for its shared keys with none, and refuses to apply keys another computer sends. Other computers, and your phone, skip it when they sync.
- It gets no keys from your other computers, the shared APNs push key included. Set what it needs on that computer itself. Until it has an APNs key (Settings → Integrations, or its environment), it reports "No Apple push key" to the phone, as any computer without one does.
- It takes no voice key typed on a phone or another computer.
- It links with no other computer ([Add a device](QR_PAIRING.md#keep-a-computer-separate)). Pairing a phone with it still works.

You can change it only on the computer itself. A remote caller, a linked computer or your phone cannot turn it on or off there, and an agent's tab there can turn it on but not off.

What it does not do:

- Keys and secrets already copied to another computer stay there, and a secret already leased to one stays until the lease expires. This computer can no longer end that lease: end it, or remove the copy, before turning the switch on, or change the key.
- Links made before you turned it on are refused, not deleted. Remove them, and any device you do not recognise: a device added by connection code with a program other than the Pane desktop app looks like a phone to this computer.
- It does not stop agents or other programs on this computer: they can edit `config.json`, use SSH or Tailscale themselves, or run a second Pane with its own data directory.
- A device with full access can still run commands on that computer, so it can still read what the computer has.
- A phone app from before this change is refused by the separate computer. It still tells the other computer the separate computer's name and address when it tries to link them.

## Stop sharing

Remove the host from the device, or unpair it. On a host, revoke it under Settings › Remote Access › Tailscale › Set Up Host (the Set Up This Machine page) › Host status. On a desktop, expand the computer's row in Settings › Remote Access › Computers and choose Unlink from all your computers, or Forget. On the phone, remove the host. The keys already copied to each host stay there until you remove them, and removing a key on one host removes it from the others on the next sync.

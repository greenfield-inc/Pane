# Use Pane from Even G2 glasses

The Pane glasses app runs on [Even Realities G2](https://www.evenrealities.com) glasses, inside the
Even Realities phone app. It shows every Pane Notify card from all your computers, lets you answer
with the R1 ring or your voice, and opens any Pane's live terminal so you can read it and dictate
into it.

It talks straight to each of your computers over Tailscale, or through each computer's own address when your phone paired with it by [QR code](QR_PAIRING.md).

## What you need

- G2 glasses (the R1 ring is optional; the temple touchpads do the same gestures).
- The Even Realities app on your phone, and the Pane iPhone app ([on the App Store](https://apps.apple.com/app/id6808839038)).
- Each computer reachable from the Pane phone app in one of two ways:
  - paired with the phone by [QR code](QR_PAIRING.md); or
  - over Tailscale: Tailscale on the phone and the computer, signed in with the same login, and
    Pane's **Settings › Remote Access › Tailscale › Who can connect** set to **Only me** or **Everyone on
    tailnet** (on by default for the Pane that owns `~/.pane`).
- Pane open on each computer.
- For dictation and voice answers, a Deepgram key (live) or a fal key (recorded) on the computer
  you talk to: **Settings › Integrations › Voice transcription** on the computer, or **Settings › Voice** in the
  Pane phone app.

The Even app lets the glasses reach only the addresses in their network permission: Tailscale
(`https://*.ts.net:8443`) and Pane's relay (`https://*.runpane.net`), each with its `wss://` twin for
voice. A computer paired through [your own relay](QR_PAIRING.md#use-your-own-relay) is on another
domain, so pair the glasses with it over Tailscale.

## Install and pair

1. In the Even Realities app, open **Even Hub** and install **Pane**.
2. In the Pane phone app, open **Settings › Glasses** and tap **Pair glasses**. (To get there from a
   computer, scan the code in Pane's **Add a device › Wearables** with your phone.) The phone asks each
   of your computers (the ones on your Tailscale login and the ones it paired by QR code) for a
   one-time pairing secret and copies them as one code. The code works for 10 minutes and only once
   per computer. A computer the phone reaches both ways is paired once, over Tailscale, when its
   Tailscale name matches its name in Pane.
3. Tap **Open Even app**, open Pane there, and tap **Paste**, then **Connect**.
4. The glasses show **Pane · N computers**. Each computer now lists the glasses under
   **Settings › Remote Access › Phones and glasses**, named after your phone, with when they were last used.

Pair once; your other computers join on their own on launch and every 10 minutes. The glasses ask
a paired computer to get pairing secrets from your other Pane computers on Tailscale (yours, with
Workspaces on), then pair with them as with a pasted code. If that computer doesn't answer, or
couldn't reach a computer or has no password saved for it, the glasses ask the next paired
computer. Only a computer the glasses were paired with from a phone paired with that computer
itself, or over your own Tailscale login, answers: glasses added by another computer, paired by a
linked computer or by a phone a linked computer passed on, or paired before Pane recorded what
paired them, don't ask for others. Pair those on each computer from the Pane phone app. Each
computer is asked at most once every 5 minutes. A computer that still can't join
gets a dim row at the end of the home list with the reason; press it for what to do:

| Row reads | Fix |
|---|---|
| update Pane there | Update Pane on that computer. It joins within 10 minutes. |
| revoked here · pair from phone | The glasses were revoked there. Pair again from the Pane phone app: Settings › Glasses › Add computers. |
| needs its password | Connect to that computer once from Pane on a paired computer, so it saves the password. |
| Funnel is on | Turn Funnel off for port 8443 on that computer. |
| not answering | Check that Pane is open there and Tailscale is on. |

Computers reached only by QR code don't join on their own: tap **Add computers** in Settings ›
Glasses after you pair the phone with a new one.

A paired computer on an older Pane can't ask for the others; the glasses skip it until the next
10-minute round, so once you update Pane there it asks within 10 minutes. You can still add
a computer by hand: tap **Add computers** in Settings › Glasses and paste the new code the same way.
Computers that are offline are skipped and named on the screen.

### The Even app's origin

The Even app serves the glasses app from `http://127.0.0.1`, on a port it picks each time it starts.
Pane accepts that origin on any port, so there is nothing to allow. A computer running an older
Pane refuses it and the glasses show **Allow this app on the computer**: update Pane on that
computer. Allowing the origin on an older Pane lasts only until the Even app restarts on a new port.

## Use it

| Gesture | What it does |
|---|---|
| Swipe up / down | Move through a list or scroll a terminal half a page |
| Press | Open or pick; in a terminal, open keys mode |
| Double press | Back; on the home page, exit the app |
| Hold, then release | Talk, then send at once: an answer on a card, input in a terminal, a new Session on home's first row |

In **keys mode** the gestures go to the terminal, one key at a time in the order you made them:
swipe sends ↑ or ↓, press sends Enter and goes back to the output, double press leaves without sending anything, and hold opens a short list with
Esc and Tab. You can't dictate in keys mode; leave it first.

- **Home** is one list across every paired computer: questions first, newest first, then info
  cards, then every Session and Pane, newest activity first. Each row starts with its computer's OS logo (Apple,
  Windows or Linux; a plain monitor for a computer whose Pane is too old to say) and the first five
  letters of its name. The selected row starts with ">" at full brightness. The header counts the
  questions waiting ("All computers · 2 need you") and confirms an answer you just sent. The list
  updates while it is open: a new Pane shows within about a second. Press a question to open its
  card (hold to answer it by voice), an info card to read its message, or a Session or Pane to open
  its terminal on its own computer. An info card you read and leave with double press drops off
  the list on these glasses; it stays on your phone and computers.
- **A new Session**: home's first row reads "+ New Session on studio-mac · hold to say it". Hold
  it and say what the Session is for; the words appear as you speak. Release starts a Session on
  that computer with its default agent, your words as its purpose and its first words as its name,
  and opens it. Double press while listening cancels and starts nothing. The Session starts on the
  computer you last started one on from the glasses, else the computer of the last Pane you opened,
  else your first paired computer. If that computer is offline, or its Pane is too old to take a
  Session from the glasses, the glasses say so and start nothing.
- **A computer that stops answering** keeps its rows, dimmed with its logo, reading "offline since
  9:14". Pressing one says when it went away and offers Retry. A computer that has never answered
  gets one dim row of its own, and so does each computer that couldn't join (see Install and
  pair). When no computer answers and none has rows yet, home is one page
  that says so.
- **A card** shows the asking Pane's last output lines (dimmed), the question, and the choices.
  A long question is cut at three lines; the **Read the whole question** row shows all of it.
  Hold to answer by voice: your words are a reply the agent reads, as words typed on the phone are,
  so on an approval they neither approve nor decline. They go to the question as it read when you
  started to speak; if it changed or ended meanwhile, or its computer is away, nothing is sent and
  the glasses say so. The card is off the list while an agent reads your reply, and comes back if
  none can or it asks again. A question that takes only its own choices has no spoken answer, and a card
  with several of those is answered on your phone or computer.
- **A terminal** shows the Pane's live screen, refreshed about once a second. Opening it marks the
  Pane viewed on that computer, as opening it there does. A stopped Pane starts its saved agent or command. The terminal hides an
  agent's input box and the status rows under it, so you read its output. Each swipe moves half a
  page: the half you just read stays on screen, dimmed. Swiping down to the end follows live again.
  Press opens keys mode, which shows the whole screen, input box included. The bottom line names
  the newest card from another Pane; double press goes home with its row selected.
- **Menus**: when a terminal shows a menu Pane is certain of (a list numbered from 1 at the bottom
  of the screen with exactly one cursor mark, such as `❯`, `>` or `›`, under a prompt whose top is
  on screen), its choices appear as a list, under the last two lines above it: the question and
  what it asks about, such as the command to run. Swipe to a choice and press: Pane waits for any
  keys you pressed before, reads the screen again, and presses the choice's number, which Claude
  Code and Codex take as that answer wherever the cursor is. If anything in the prompt changed
  between the list showing and that read (the question, any row of the command, or any choice),
  it sends nothing, says "The menu changed, so nothing was sent", and opens keys mode. A menu that
  changes after the read, while the number is on its way, can still receive it. A menu still on
  screen a second after its number ignores numbers: keys mode opens so you answer it with arrows
  and Enter. Double press dismisses the list. Any other prompt,
  including one taller than the screen, is answered from keys mode.
- **Going back** from a terminal or a card selects the row you opened. If it is gone, the row now
  in its place is selected.
- **Dictation** types what you said into the Pane and presses Enter right away. A misheard line
  typed into a shell runs, so check the Pane before you talk into a plain shell. After you send,
  the view holds at your line while the reply grows below it, and the top line counts the lines
  still below ("↓ 18 more"). Swipe down to read on; the last swipe follows live again. If your line
  leaves the screen (the agent cleared it) or a menu appears, the view goes back to live.
- **Keys, answers and words you speak to a terminal or a card are sent now or not at all.** While a
  computer is away none of them is kept to send later, since by then the terminal may ask something
  else: the glasses say that nothing was sent. The words for a new Session answer nothing, so they
  do wait: if the connection drops as you release, the Session starts once it is back, for up to
  five minutes. Each goes out once. A key gives up after 10 s; words give up if they take more than 30 s to
  become text, or if the computer takes more than 30 s to type them. When one went out and
  no answer came back, the glasses say to check the terminal, or the card. A failure that comes back
  while you speak or answer something else is shown right after, and a hold the computer was not ready
  to hear says so. Enter, Esc and dictated
  words read the screen again first, and send nothing if the question you were looking at changed:
  the menu, or, while the agent needs you at a prompt Pane finds no menu in, any row on its screen. A
  press on a list (a card's choices, a menu, Esc / Tab) counts only once its question has been on the
  lenses for half a second: press again if nothing happens. Output that moves on above the list does
  not start that wait again, and a picture the glasses did not take is sent again until it lands. An
  open card that its agent changes says "This question was updated" and shows its new context. Enter
  in keys mode is not held back like that, so if the question changes just before you press, it
  answers the new one. A prompt whose own text keeps changing, such as a countdown, has to be answered on the computer. In
  a plain shell, or while Pane doesn't know that the agent needs you, a prompt without a menu can't
  be told from other output, so look before you press.
- **Keys need Pane on the computer to be up to date.** A computer on an older Pane refuses the
  first key, and the glasses say so: "<computer>'s Pane can't take keys from the glasses yet."
  Update Pane there. Dictation still works.

### Ambient mode

After 30 s without a touch, the glasses go quiet over whatever screen is open. One dim line at the
top left names the computers with a card waiting, newest first (each computer's OS logo and the
first five letters of its name, as in the list, at most three, then "+N"), and how many: "studi build · 2 need you", "· 1 update", or both.
With nothing waiting the display is dark. With no computer reachable it reads "Can't reach your
computers · Pane keeps trying". While quiet, an open terminal stops reading its screen.

A card that arrives while quiet shows as a banner for 15 s: its computer's OS logo, computer and Pane, up to two lines of
it, and what you can do. Several cards that arrive close together share one banner on the newest
("· 3 new"), up for 15 s after the last. Untouched, the banner goes away and the quiet line counts
the card. A card answered elsewhere leaves the banner at once. While you use the glasses, new
cards never pop up; they join the list as before.

Any touch on the ring or a temple wakes the glasses to the screen you left, with a terminal read
again at once, and does nothing else: no row opens, no exit, no voice, and the release of a hold
sends nothing. On a banner, the touch acts on its card:

| Gesture on a banner | What it does |
|---|---|
| Press | Opens the card: a question its choices, an update its message |
| Hold, then release | Answers a question by voice, or says that it takes only its choices; on an update it only wakes |
| Swipe or double press | Opens the list with the newest card selected |

The glasses never go quiet while you hold to talk or while a menu choice is being sent. Coming back to the app from the glasses menu opens it awake.

Ambient mode is on by default. To turn it off, open Pane in the Even app on the phone and switch off
**Ambient mode**; it applies at once and stays off after the app restarts. Off, the glasses behave as
before: they stay on the screen you left and show no banners.

With the app closed, Pane's phone alerts still reach the glasses through the Even app's
notification mirroring, as the title only: the question's headline, such as "Merge the desktop
launch animation?".

## Revoke

- On the phone: **Settings › Glasses › Revoke Glasses** revokes them on every computer it can reach,
  and finishes the rest when they next answer.
- On a computer: **Settings › Remote Access › Phones and glasses**, then **Revoke** next to the glasses for
  that computer only, or **Revoke on all my computers** for this computer and every computer of
  yours it can reach. It names the computers it could not reach, such as "Not reached: laptop
  (offline)", and offers **Retry on my other computers** while that page stays open.

Revoking closes the glasses' connection to that computer within 5 seconds. A revoke sticks: your
other computers can't add the glasses back to it, and the glasses list it as a dim row reading
**revoked here · pair from phone**. Pairing the glasses again from the phone lifts the revoke on
each computer it pairs.

Glasses also go when the phone or computer whose access paired them is removed: removing the
phone, **Unlink from all your computers** on a linked computer that passed the phone its access,
and **Forget Code** under Remote Access, which removes the phones and computers it lets in. Their
connection closes and the revoke sticks, as above. Glasses paired over your own Tailscale login go
with the phone that paired them when that phone is paired with the computer itself; otherwise they
are yours and stay until you revoke them.

Removing a phone from all your computers removes its glasses everywhere too, also where another of
your computers added them. Removing a phone or unlinking a computer on one computer only, or
**Forget Code**, revokes the glasses on that computer. Glasses another of your computers added stay
there: revoke them on a computer that still lists them, with **Revoke on all my computers**, or use
**Settings › Glasses › Revoke Glasses** on the phone. A computer that runs an older Pane keeps them
until you revoke them there.

Glasses paired before this update keep working on every computer they were paired with, and stay
until you revoke them. They don't add themselves to a new computer until you pair them again once
from the phone: **Settings › Glasses › Pair glasses**.

Revoke on every computer, from the phone or from **Revoke on all my computers**, when the glasses
are lost. Two gaps remain:

- A computer that was offline during the revoke still holds the glasses, and can add them to
  another of your computers until a revoke reaches it. That covers a computer you set up later,
  and one that answered the revoke without holding the glasses (for example, because Funnel was on
  there): a revoke marks only the computers that held them, and only those are listed under
  "Revoked on".
- Pairing secrets that a computer already handed the glasses for your other computers stay usable
  there for up to 10 minutes after you revoke the glasses on it.

## Security

The glasses app is a web page inside the Even app. Each computer lets it in only when all of these
hold:

- Over Tailscale, the request comes through Tailscale Serve on your tailnet with **your**
  Tailscale login. Other people on your tailnet are refused even with a valid glasses token.
  Funnel is never used: while Funnel is on for the computer's workspace port, glasses are refused
  there.
- Through the computer's own address (QR pairing), only a phone paired with that computer, or a
  linked computer, can ask it for a pairing secret, so a glasses token there was issued through a
  device you paired. The glasses go when that device is removed, and only glasses a phone paired
  with that computer itself can ask it to add them to your other computers.
- It carries this computer's **glasses token**: 256 random bits, one per pair of glasses, stored on
  the computer only as a hash. Tokens travel only in the `Authorization` header (and the voice
  WebSocket's subprotocol), never in a URL.
- It comes from an **allowed origin**: the Even app's `http://127.0.0.1` on any port, or one the
  owner allowed in **Settings › Remote Access › Phones and glasses**, matched exactly except that a loopback
  origin matches on any port. Null, missing and wildcard origins are never accepted. A page served
  from `127.0.0.1` on your phone still needs a glasses token, which only the paired glasses hold.
- Over Tailscale, the source is not **locked out**: 5 refused attempts in 10 minutes lock it out
  for a minute, doubling on each repeat up to an hour. Through the computer's own address every
  connection arrives from the computer's TLS listener, so refusals there are not counted, and no
  stranger can lock your glasses out. Each refusal is logged with the source and reason, never
  the token.

A glasses token reaches only what the glasses use: listing Sessions and Panes, starting a Session
(with only a one-line name and a purpose, at most one every 30 seconds; it runs the computer's
default agent), reading and typing
into terminals, pressing one key at a time, dictation, and Notify. The keys are ↑, ↓, Enter, Esc,
Tab and the digits 1 to 9, one per request, and nothing else: text, two keys at once, Ctrl-C,
Ctrl-D, ← → and 0 are refused before they reach the terminal (`ERR_GLASSES_KEY_REFUSED`), logged
without the input, and not counted toward the lockout. Dictation sends only the Pane and the
text: attachments and other submit options are dropped, and a request without text is refused
(`ERR_GLASSES_SUBMIT_REFUSED`). These keys are enough to answer an agent's permission menu, so the
glasses can approve what an agent asks to do. Opening a stopped Pane restarts its saved agent or command,
in its own folder.

The token can also ask the computer to add these same glasses to your other computers, when a
phone paired with that computer itself, or your own Tailscale login, paired them there. The
computer finds them with its own Tailscale discovery (your login only, never other people's or
tagged machines), skips any that already have the glasses, revoked them or have Funnel on, and
asks each of the others, as you, for a pairing secret for the glasses' own name and phone id (the id of
the phone that paired them). Each computer makes its own secret and issues its own token, so no
computer hands its tokens to another. Nothing in the request can pick the computers, the name or
the phone id, and the glasses may ask once
every 5 minutes. A password-protected computer is asked only when this computer has its password
saved; one whose Pane is too old to remember revokes is skipped.

A glasses token cannot create a Pane, pair any device other than these same glasses on your other
computers, reach anyone else's computer, change settings, write files, commit, run machine
commands, or choose what a terminal runs, and its event stream never carries terminal output.

Typing into a terminal can run commands, so treat the glasses like your phone: whoever holds a
working token can type into your shells, from your tailnet or, for a computer paired by QR code,
from anywhere. Through a computer's own address the glasses trust its public certificate; unlike
the Pane app, they don't check the computer's key. The Even app serves the glasses
app's code, so a compromised Even build could read the token on your phone; revoke the glasses if
you lose the phone, and check **Last used** on each computer.

The pairing code on your clipboard holds one-time pairing secrets, not tokens, and expires after
10 minutes.

## Troubleshooting

| On the glasses | Fix |
|---|---|
| Can't reach any computer | Turn Tailscale on in the phone's Tailscale app; for computers paired by QR code, check the phone's internet connection. The glasses reconnect on their own. |
| Allow this app on the computer | Update Pane on that computer (see above). |
| Not paired, or revoked | Pair again from Settings › Glasses in the Pane phone app. |
| Locked out for N s | Wait. If you did not cause the refusals, revoke the glasses on that computer. |
| Funnel is on | On the computer, run `tailscale funnel reset`, or turn Funnel off for port 8443. |
| revoked here · pair from phone | That computer revoked the glasses. To use them there again, pair from Settings › Glasses in the Pane phone app. |
| needs its password | The computer has a Workspaces password. Save it on one of your other computers by connecting to it once in **Settings › Remote Access**; that computer then adds the glasses. |
| update Pane there | Update Pane on that computer. |
| not answering | Start Pane on that computer and check that Tailscale is on there. The glasses try again within 10 minutes. |
| Can't turn speech into text | Add a Deepgram or fal key on that computer. |
| Deepgram rejected X's key, or X's Deepgram key isn't a valid key | On that computer, paste a current key from the Deepgram console in **Settings › Integrations › Voice transcription**. Pane checks it with Deepgram when you save. |
| Lost the connection to X while listening | Hold to talk again. If it keeps happening, check the phone's connection, and Tailscale on it if you use it. |

## For developers

The app lives in [`glasses/`](../glasses). Run the Even simulator against it and point a dev build of
Pane at it with `PANE_GLASSES_ORIGINS=http://localhost:5173` (an exact origin, comma separated for
several; a loopback one covers every port). `glasses/dev/gallery.html` shows the screens the demo
can't reach, and `glasses/dev/ambient.html?at=35:q,60:answer` runs the demo with ambient mode on and
raises or answers cards on a schedule (see the top of `glasses/dev/ambient.ts`). The host side is `main/src/daemon/glassesAccess.ts`; the shared pairing-code format is
`shared/types/glasses.ts`.

A new kind of computer address needs an entry in the `network` whitelist in `glasses/app.json`:
`glasses/test/appJson.test.ts` checks that every address form a pairing code accepts is on it. To
publish, raise `version` in `glasses/app.json`, run `pnpm --filter @pane/glasses run pack`, and upload
`glasses/pane.ehpk` in the Even Hub developer portal.

Joining other computers is `glasses/src/autoJoin.ts`; the host side is the `runpane:glasses:vouch`
command. The home list is `glasses/src/homeList.ts`. The firmware list can't show images, so the app draws its
own: six text rows beside two 28 × 120 px logo strips. A swipe rewrites the two rows that change; a
page turn rewrites the rows and resends the strips. `LIST_MARKS = 'outline'` switches to the
fallback: the firmware list with an outline shape per computer (○ □ △ ◇) and each away computer
folded into one row. Each swipe logs `[Pane glasses] swipe down → display ack 12 ms (2 text, 0 image)`
to the WebView console, so swipe speed can be measured on real G2. `dev/gallery.html` shows the list
with every mark, an offline computer, computers that couldn't join, and the outline fallback.

# A Mac's screen on the phone, or in Pane on another Mac

A phone linked with Full access can show its Mac's whole screen, edge to edge, and use it with
touch, like a touchscreen: a tap clicks exactly where the thumb is; one finger sliding pans the
picture while zoomed in and scrolls what is under it at the whole screen; hold then slide drags
(select text, move a window); pinch zooms (never smaller than the whole screen); and a quick
two-finger tap right-clicks. There is no pointer to steer (`screenGestures.ts`).

The keyboard button beside the faint button brings the phone's own keyboard up or puts it away;
it stays above the keyboard while it is up.
Text goes to the Mac as typed characters, so the phone's keyboard switcher picks any installed
keyboard, emoji and other languages included. A row above the keyboard has esc, tab, ⌘ ⌥ ⌃
(each held for the next key, so ⌘ then a is ⌘A) and the arrows (`screenKeys.ts`). A paired
keyboard, Speak and Paste work too.

It is experimental and off on every Mac until turned on in Settings › Advanced, which has a switch for
each kind of device: Use this Mac from your phone (`remoteScreenEnabled`) and Use this Mac from your
other computers (`remoteScreenComputersEnabled`). The Mac advertises the phone's to phones in
`remote:pwa-affordances` (`remoteScreen`), so a computer with it off, or on older Pane, shows no
screen button. With its switch off, a device's `remote-screen:open` is refused with
`ERR_REMOTE_SCREEN_OFF` and nothing starts; turning one off ends that kind's screen in use and voids
its unused tickets.

## The way in

The screen button sits beside the computer's name at the top of the unfolded iPhone Duo's sidebar
(`native/src/features/remoteScreen/ScreenButton.tsx`). The faint button at the bottom left opens
Minimize, Speak, Paste, and Right-click (Whole screen while zoomed in; Full sharpness while it is
lowered). Minimized, the screen keeps playing in a small picture over the chat; tap it to go back,
or × to disconnect. Holding the faint button speaks; the words land in the Mac's field and Return
is never pressed for you.

When it can't open, a card under the button says why: asleep or offline (from the relay's
`/v1/status`), lid closed (the last screen ended because the lid closed), Read only, or the two
macOS switches still to turn on. With nobody at the Mac, Pane shows its setup the next time
someone uses it, and the screen opens on the phone once both switches are on.

## In a tab on another Mac

The plus menu in a Session lists the person's own other computers (`ComputerMenu.tsx`). One opens
as a tab beside the chat (panel type `computer`, `ComputerPanel.tsx`): it splits, drags, expands and
closes like a browser tab. Minimize turns it into a small live picture over every Session
(`SmallScreens.tsx`); clicked, the tab goes back where it was.

- **One live picture per computer.** `frontend/src/stores/computerScreens.ts` keeps one connection
  and one canvas for each. The tab shown or clicked last has the canvas; other tabs of that computer
  say Paused over their last picture. Closing the last tab ends the connection at once. A tab that is
  only out of view keeps it for 15 seconds, so switching Sessions doesn't drop it.
- **Stopped there.** After Stop on the other Mac the tab stays stopped, over a restart too, until the
  person presses Open again or picks the computer in the plus menu.
- **In use elsewhere.** A screen a phone or another Mac has is never taken by itself: the tab says who
  has it, with Use it here.
- **The keyboard** goes to the computer while its picture has focus (`computerKeyboard.ts`), Pane's own
  keys included; a blue edge and a keyboard on the tab say so. Holding esc for half a second, or a click
  elsewhere, brings it back. ⌘Tab and ⌘Space never reach Pane, so they stay with this Mac.
- **Copy and paste** move text only while the tab has the keyboard: ⌘V sends this Mac's text just
  before the key, and text copied there arrives here. Main carries it (`main/src/services/computerScreens.ts`);
  the window never sees it, and nothing logs it.

A `computer` tab is saved with its Session and names the computer by install id. `panels:list` leaves
these tabs out for a client that doesn't ask for them (`computerTabs`), since phone apps from before
them crash on an unknown kind. Newer ones show a line saying where the screen is.

## How it travels

1. The device calls `remote-screen:open`. A full-access phone, or a full-access linked computer this
   Mac knows as its owner's (`ownerOf`: This is my computer, or the owner's own Tailscale login), gets a
   single-use ticket, good for 30 seconds (`main/src/daemon/httpApiServer.ts`). `remote-screen:check`
   gives the same answer without a ticket, for "Set up" in the plus menu. Pane on a computer says it is
   one (`FROM_COMPUTER`), so it always needs to be the owner's, whichever way it was linked. Everyone
   else is refused: a Read only link gets `ERR_READ_ONLY_ACCESS`, any other computer
   `ERR_REMOTE_SCREEN_NOT_YOURS`, an agent's call `ERR_REMOTE_SCREEN_AGENT`, and any caller without a
   link's own token (the Tailscale workspace listener, or a local caller with pairing off)
   `ERR_REMOTE_SCREEN_PHONES_ONLY`.
2. The phone's web view (`native/screen-web/page.ts`, bundled by
   `node native/scripts/build-screen-web.mjs`) opens a WebSocket at `/screen?ticket=…` on the route
   the app's other requests take: the same Wi-Fi, else the direct (iroh) connection's loopback port,
   else the relay. Each TCP connection is its own QUIC stream, so the screen never holds up chats.
   The ticket stands in for the token, which a web view can't put in a header, and the socket
   closes within a heartbeat when the device is removed, and at once when a setting stops allowing
   it, such as This is my computer turned off.
3. On the Mac, `main/src/services/remoteScreen/` starts the `pane-screen` helper
   (`screen-helper/main.swift`): ScreenCaptureKit films the main display, the hardware H.264
   encoder squeezes it in low-latency mode, and CGEvent moves the pointer and types. It sends a
   picture only when the phone has answered for the earlier ones, skipping rather than queueing, and
   lowers the bitrate when pictures back up. One device at a time: a second takes over.
   However a stream ends, Pane and the helper let go of any mouse button or key the phone still
   held, so a drag cut short never leaves the button down. `PANE_SCREEN_DEBUG=1` logs each click
   the helper posts.
4. The page plays pictures with WebCodecs and acknowledges each one. A tab on another Mac uses the same
   player (`shared/remoteScreen/screenPictures.ts`); Pane's main process opens its WebSocket over the
   connection it already has to that Mac and passes the pictures to the window.

Sharpness is full on the same Wi-Fi and half elsewhere (often mobile data), with Full sharpness
one tap away. Settings › Computer screen › Speed readout shows delay, pictures a second and route.

## On the Mac

While a device watches, a notice at the top right says so, with Stop (`frontend/screen.html`). The
first time, the same window lists Screen Recording and Accessibility with Turn on, which opens each
System Settings page. The helper ends the screen when the Mac sleeps, and says if the lid closed.

The helper is built with Xcode's command line tools by `scripts/build-pane-screen.js` and packaged
beside `pane-direct` (`scripts/after-pack.js`). In a development build, run
`node scripts/build-pane-screen.js` once; `PANE_SCREEN_BIN` points at another copy.

The phone side is JavaScript only, so it ships over the air.

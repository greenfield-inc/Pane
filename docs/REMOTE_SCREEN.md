# A Mac's screen on the phone

A phone linked with Full access can show its Mac's whole screen, edge to edge, and use it with
touch, like a touchscreen: a tap clicks exactly where the thumb is; one finger sliding pans the
picture while zoomed in and scrolls what is under it at the whole screen; hold then slide drags
(select text, move a window); pinch zooms (never smaller than the whole screen); and a quick
two-finger tap right-clicks. There is no pointer to steer (`screenGestures.ts`).

The phone's own keyboard comes up by itself when the Mac's focus goes into a text field: the
helper reads the focused element's Accessibility role four times a second and sends a `focus`
line when it changes. The keyboard button beside the faint button brings it up or puts it away.
Text goes to the Mac as typed characters, so the phone's keyboard switcher picks any installed
keyboard, emoji and other languages included. A row above the keyboard has esc, tab, ⌘ ⌥ ⌃
(each held for the next key, so ⌘ then a is ⌘A) and the arrows (`screenKeys.ts`). A paired
keyboard, Speak and Paste work too.

It is experimental and off on every Mac until turned on in Settings › Advanced › Use this Mac
from your phone (`remoteScreenEnabled`). The Mac advertises it to phones in
`remote:pwa-affordances` (`remoteScreen`), so a computer with it off, or on older Pane, shows no
screen button. Off, the Mac refuses `remote-screen:open` with `ERR_REMOTE_SCREEN_OFF` and starts
nothing; turning it off ends a screen in use and voids unused tickets.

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

## How it travels

1. The phone calls `remote-screen:open`. Only a full-access phone gets an answer: a single-use
   ticket, good for 30 seconds (`main/src/daemon/httpApiServer.ts`). A Read only phone gets
   `ERR_READ_ONLY_ACCESS`. A linked computer, glasses, and any caller without a phone's own token
   (the Tailscale workspace listener, or a local caller with pairing off) get `ERR_REMOTE_SCREEN_PHONES_ONLY`.
2. The phone's web view (`native/screen-web/page.ts`, bundled by
   `node native/scripts/build-screen-web.mjs`) opens a WebSocket at `/screen?ticket=…` on the route
   the app's other requests take: the same Wi-Fi, else the direct (iroh) connection's loopback port,
   else the relay. Each TCP connection is its own QUIC stream, so the screen never holds up chats.
   The ticket stands in for the token, which a web view can't put in a header, and the socket
   closes within a heartbeat when the phone is removed.
3. On the Mac, `main/src/services/remoteScreen/` starts the `pane-screen` helper
   (`screen-helper/main.swift`): ScreenCaptureKit films the main display, the hardware H.264
   encoder squeezes it in low-latency mode, and CGEvent moves the pointer and types. It sends a
   picture only when the phone has answered for the earlier ones, skipping rather than queueing, and
   lowers the bitrate when pictures back up. One phone at a time: a second takes over.
   However a stream ends, Pane and the helper let go of any mouse button or key the phone still
   held, so a drag cut short never leaves the button down. `PANE_SCREEN_DEBUG=1` logs each click
   the helper posts.
4. The page plays pictures with WebCodecs and acknowledges each one.

Sharpness is full on the same Wi-Fi and half elsewhere (often mobile data), with Full sharpness
one tap away. Settings › Computer screen › Speed readout shows delay, pictures a second and route.

## On the Mac

While a phone watches, a notice at the top right says so, with Stop (`frontend/screen.html`). The
first time, the same window lists Screen Recording and Accessibility with Turn on, which opens each
System Settings page. The helper ends the screen when the Mac sleeps, and says if the lid closed.

The helper is built with Xcode's command line tools by `scripts/build-pane-screen.js` and packaged
beside `pane-direct` (`scripts/after-pack.js`). In a development build, run
`node scripts/build-pane-screen.js` once; `PANE_SCREEN_BIN` points at another copy.

The phone side is JavaScript only, so it ships over the air.

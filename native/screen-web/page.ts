// The computer's screen, inside the app's WebView (src/features/remoteScreen/ScreenPlayer.tsx).
// It opens the screen's WebSocket itself, plays the pictures with WebCodecs, and turns touches and
// a paired keyboard's keys into the computer's pointer and keys (shared/types/remoteScreen.ts). A hidden
// typing box brings up the phone's keyboard when the app asks for it.
// The app drives it with `window.paneScreen(command)` and hears back through postMessage.
import { createScreenGestures, type View } from '../src/features/remoteScreen/screenGestures';
import { codeOf, press, typed, typesText, type Modifier } from '../src/features/remoteScreen/screenKeys';
import type { PageCommand, PageEvent } from '../src/features/remoteScreen/screenPage';

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(message: string): void };
    paneScreen: (command: PageCommand) => void;
  }
}

const HEADER = 23;
const post = (event: PageEvent) => window.ReactNativeWebView?.postMessage(JSON.stringify(event));

const canvas = document.getElementById('screen') as HTMLCanvasElement;
const context = canvas.getContext('2d', { alpha: false, desynchronized: true });
const readout = document.getElementById('readout') as HTMLDivElement;
const typing = document.getElementById('typing') as HTMLTextAreaElement;

let socket: WebSocket | null = null;
let decoder: VideoDecoder | null = null;
let configured = '';
let newest: VideoFrame | null = null;
let newestCaptured = 0;
let drawScheduled = false;
let picture = { w: 0, h: 0 };
let view: View = { scale: 1, x: 0, y: 0 };
let mini = false;
let debug = false;
let route = '';
let lastZoom = 1;
/** The window's bottom the phone's keyboard and its key row cover. */
let covered = 0;
/** ⌘ ⌥ ⌃ tapped on the key row, held for the next key. */
let sticky: Modifier[] = [];
/** Keys whose key-down went to the computer and whose key-up hasn't yet: only these get a key-up. */
const held = new Set<string>();
// Clock: the Mac's host ms minus ours, from the fastest ping of the last 30 s.
let offset: number | null = null;
let pings: Array<{ at: number; rtt: number; offset: number }> = [];
const shown: number[] = [];
const delays: number[] = [];
let timers: number[] = [];

const send = (message: object) => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
};

const roomHeight = () => Math.max(1, window.innerHeight - covered);

function fit(): View {
  const width = window.innerWidth;
  const height = roomHeight();
  if (!picture.w || !picture.h) return { scale: 1, x: 0, y: 0 };
  const scale = Math.min(width / picture.w, height / picture.h);
  return { scale, x: (width - picture.w * scale) / 2, y: (height - picture.h * scale) / 2 };
}

/** Never smaller than the whole screen, never more than 8 times that; the picture covers the window where it can. */
function clampView(next: View): View {
  const whole = fit();
  const scale = Math.min(whole.scale * 8, Math.max(whole.scale, next.scale));
  const clampAxis = (offsetValue: number, size: number, room: number) => {
    const shownSize = size * scale;
    if (shownSize <= room) return (room - shownSize) / 2;
    return Math.min(0, Math.max(room - shownSize, offsetValue));
  };
  return { scale, x: clampAxis(next.x, picture.w, window.innerWidth), y: clampAxis(next.y, picture.h, roomHeight()) };
}

function setView(next: View): void {
  view = clampView(next);
  canvas.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  const level = Math.round((view.scale / fit().scale) * 10) / 10;
  if (level !== lastZoom) {
    lastZoom = level;
    post({ t: 'zoom', level });
  }
}

const gesture = createScreenGestures({
  view: () => view,
  picture: () => picture,
  setView,
  zoomed: () => view.scale > fit().scale * 1.01,
  out: send,
}, () => performance.now());

/** The phone's keyboard comes up with the typing box; a space in it lets Delete work in an empty field. */
const SPACE = ' ';
function resetTyping(): void {
  typing.value = SPACE;
  typing.setSelectionRange(1, 1);
}
function setSticky(next: Modifier[]): void {
  sticky = next;
  post({ t: 'sticky', modifiers: sticky });
}
function sendAll(messages: object[]): void {
  for (const message of messages) send(message);
}
function showKeyboard(on: boolean): void {
  if (on) {
    resetTyping();
    typing.focus({ preventScroll: true });
  } else typing.blur();
}

function draw(): void {
  drawScheduled = false;
  const frame = newest;
  if (!frame || !context) return;
  newest = null;
  if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
    canvas.width = frame.displayWidth;
    canvas.height = frame.displayHeight;
  }
  context.drawImage(frame, 0, 0);
  frame.close();
  const now = performance.now();
  shown.push(now);
  if (offset !== null) delays.push(now + offset - newestCaptured);
}

function configure(avcC: Uint8Array): void {
  const key = Array.from(avcC).join(',');
  if (key === configured && decoder?.state === 'configured') return;
  decoder?.close();
  decoder = new VideoDecoder({
    output: (frame) => {
      newest?.close();
      newest = frame;
      newestCaptured = captured.get(frame.timestamp) ?? 0;
      captured.delete(frame.timestamp);
      send({ t: 'ack', seq: frame.timestamp });
      if (!drawScheduled) {
        drawScheduled = true;
        requestAnimationFrame(draw);
      }
    },
    // A broken stream asks for a fresh start, which begins with a key picture.
    error: () => {
      configured = '';
      send({ t: 'set', sharpness: currentSharpness });
    },
  });
  const hex = (value: number) => value.toString(16).padStart(2, '0');
  decoder.configure({
    codec: `avc1.${hex(avcC[1])}${hex(avcC[2])}${hex(avcC[3])}`,
    description: avcC,
    optimizeForLatency: true,
    hardwareAcceleration: 'prefer-hardware',
  });
  configured = key;
}

const captured = new Map<number, number>();
let currentSharpness: 'full' | 'half' = 'full';

function onPicture(data: ArrayBuffer): void {
  const bytes = new DataView(data);
  const seq = bytes.getUint32(0, true);
  const width = bytes.getUint16(4, true);
  const height = bytes.getUint16(6, true);
  const capturedAt = bytes.getFloat64(8, true);
  const key = (bytes.getUint8(20) & 1) === 1;
  const avcLength = bytes.getUint16(21, true);
  if (key) configure(new Uint8Array(data, HEADER, avcLength));
  if (!decoder || decoder.state !== 'configured') return;
  if (width !== picture.w || height !== picture.h) {
    const share = picture.w ? { x: (window.innerWidth / 2 - view.x) / (picture.w * view.scale), y: (roomHeight() / 2 - view.y) / (picture.h * view.scale) } : null;
    const level = picture.w ? view.scale / fit().scale : 1;
    picture = { w: width, h: height };
    canvas.width = width;
    canvas.height = height;
    // A change of sharpness keeps the same part of the screen in view.
    const whole = fit();
    const scale = whole.scale * level;
    setView(share ? { scale, x: window.innerWidth / 2 - share.x * width * scale, y: roomHeight() / 2 - share.y * height * scale } : whole);
    post({ t: 'picture' });
  }
  captured.set(seq, capturedAt);
  decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: seq, data: new Uint8Array(data, HEADER + avcLength) }));
}

function onLine(text: string): void {
  let line: { t?: string; c?: number; s?: number };
  try {
    line = JSON.parse(text) as typeof line;
  } catch {
    return;
  }
  if (line.t === 'pong' && line.c !== undefined && line.s !== undefined) {
    const now = performance.now();
    const rtt = now - line.c;
    pings = [...pings.filter(ping => now - ping.at < 30_000), { at: now, rtt, offset: line.s - (line.c + rtt / 2) }];
    offset = pings.reduce((best, ping) => (ping.rtt < best.rtt ? ping : best)).offset;
    return;
  }
  post({ t: 'line', line });
}

function showReadout(): void {
  const now = performance.now();
  while (shown.length && now - shown[0] > 1_000) shown.shift();
  const recent = delays.splice(0).sort((a, b) => a - b);
  const delay = recent.length ? `${Math.round(recent[Math.floor(recent.length / 2)])} ms` : '–';
  readout.textContent = `${delay} · ${shown.length}/s · ${route}`;
}

function close(): void {
  for (const timer of timers) clearInterval(timer);
  timers = [];
  const closing = socket;
  socket = null;
  closing?.close();
  decoder?.close();
  decoder = null;
  configured = '';
  newest?.close();
  newest = null;
  captured.clear();
  pings = [];
  offset = null;
  typing.blur();
  held.clear();
  setSticky([]);
}

function open(url: string, sharpness: 'full' | 'half'): void {
  close();
  currentSharpness = sharpness;
  const opened = new WebSocket(url);
  opened.binaryType = 'arraybuffer';
  socket = opened;
  opened.onopen = () => {
    send({ t: 'set', sharpness });
    post({ t: 'open' });
  };
  opened.onmessage = (event) => {
    if (typeof event.data === 'string') onLine(event.data);
    else onPicture(event.data as ArrayBuffer);
  };
  opened.onclose = (event) => {
    if (socket !== opened) return;
    close();
    post({ t: 'closed', code: event.code });
  };
  timers = [
    window.setInterval(() => send({ t: 'ping', c: performance.now() }), 1_000),
    window.setInterval(() => { if (debug) showReadout(); }, 500),
  ];
  // A paired keyboard's keys reach the page with nothing focused but the page itself.
  document.body.focus();
}

window.paneScreen = (command) => {
  switch (command.t) {
    case 'open':
      debug = command.debug;
      route = command.route;
      readout.hidden = !debug || mini;
      open(command.url, command.sharpness);
      break;
    case 'sharpness':
      currentSharpness = command.value;
      send({ t: 'set', sharpness: command.value });
      break;
    case 'text': send({ t: 'text', text: command.text }); break;
    case 'rightClick': gesture.rightClickAtLastTouch(); break;
    case 'whole': setView(fit()); break;
    case 'mini':
      mini = command.on;
      if (mini) {
        typing.blur();
        gesture.cancel();
      }
      readout.hidden = !debug || mini;
      setView(fit());
      break;
    case 'debug':
      debug = command.on;
      route = command.route;
      readout.hidden = !debug || mini;
      break;
    case 'keyboard': showKeyboard(command.on); break;
    case 'press':
      sendAll(press(command.code, sticky));
      setSticky([]);
      break;
    case 'sticky':
      setSticky(sticky.includes(command.modifier) ? sticky.filter(mod => mod !== command.modifier) : [...sticky, command.modifier]);
      break;
    case 'covered': {
      const whole = !gestureZoomed();
      covered = command.bottom;
      setView(whole ? fit() : view);
      break;
    }
    case 'close': close(); break;
  }
};

const onTouch = (event: TouchEvent) => {
  event.preventDefault();
  if (mini || !picture.w) return;
  gesture.update(Array.from(event.touches, touch => ({ id: touch.identifier, x: touch.clientX, y: touch.clientY })));
};
for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) document.addEventListener(type, onTouch as EventListener, { passive: false });
const gestureZoomed = () => view.scale > fit().scale * 1.01;

// Typed text reaches the Mac as text, from any keyboard the phone has, emoji and other languages included.
// Words still being composed (Japanese, Chinese) go when they're done.
typing.addEventListener('beforeinput', (event) => {
  if (event.isComposing || event.inputType === 'insertCompositionText') return;
  event.preventDefault();
  sendAll(typed(event.inputType, event.data, sticky));
  if (sticky.length) setSticky([]);
});
typing.addEventListener('compositionend', (event) => {
  if (event.data) send({ t: 'text', text: event.data });
  resetTyping();
});
typing.addEventListener('focus', () => post({ t: 'typing', on: true }));
typing.addEventListener('blur', () => {
  // A held ⌘ ⌥ ⌃ goes with the keyboard, so a paired key later can't become a shortcut nobody sees coming.
  setSticky([]);
  post({ t: 'typing', on: false });
});

const key = (down: boolean) => (event: KeyboardEvent) => {
  if (event.isComposing || event.keyCode === 229) return;
  const code = codeOf(event.code, event.key);
  if (!down) {
    // Only a key whose key-down went gets a key-up, even when ⌘ lifted first and it would now read as text.
    if (code && held.delete(code)) {
      event.preventDefault();
      send({ t: 'key', code, down: false });
    }
    return;
  }
  // A plain character in the typing box goes as text (beforeinput above); everything else is a key.
  if (event.target === typing && typesText(event.key, { meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey })) return;
  event.preventDefault();
  if (!code) return;
  // Shift joins a held ⌘ ⌥ ⌃ (⌘⇧Z) rather than being the key they wait for.
  if (sticky.length && !code.startsWith('Shift')) {
    sendAll(press(code, sticky));
    setSticky([]);
    return;
  }
  held.add(code);
  send({ t: 'key', code, down: true });
};
window.addEventListener('keydown', key(true));
window.addEventListener('keyup', key(false));
window.addEventListener('resize', () => setView(view));

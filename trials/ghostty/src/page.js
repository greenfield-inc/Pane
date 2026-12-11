// Runs inside Electron's renderer. main.cjs calls these functions and owns timing that crosses processes.
import { createEngine, THEMES } from './engines.js';
import { WORKLOADS, chunks } from './workloads.js';

const bridge = window.bridge;
const stage = document.getElementById('stage');
const engines = [];
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Two frames: whatever was drawn in the last one has been handed to the compositor. */
const settle = async () => { await frame(); await frame(); };
const painted = engine => new Promise(resolve => {
  let done = false;
  engine.onPaint(() => { if (!done) { done = true; resolve(performance.now()); } });
  setTimeout(() => { if (!done) { done = true; resolve(performance.now()); } }, 1500);
});

async function open(kind, options = {}) {
  const box = document.createElement('div');
  box.className = 'terminal';
  stage.append(box);
  const engine = await createEngine(kind, box, options);
  engine.box = box;
  engines.push(engine);
  await settle();
  return engines.length - 1;
}

/** Writes everything in 64 KB strings and waits for the last callback and the frame that shows it. */
async function throughput(index, workload, bytes, visible) {
  const engine = engines[index];
  const text = WORKLOADS[workload](bytes);
  const size = new TextEncoder().encode(text).length;
  const parts = chunks(text, 65536);
  engine.box.style.display = visible ? '' : 'none';
  await settle();
  const started = performance.now();
  await new Promise(resolve => parts.forEach((part, i) => engine.write(part, i === parts.length - 1 ? resolve : undefined)));
  const parsed = performance.now();
  if (visible) await frame();
  const ended = performance.now();
  engine.box.style.display = '';
  await settle();
  return { bytes: size, parseMs: parsed - started, totalMs: ended - started };
}

/** Resizes back and forth with a full scrollback and times each step to its frame. */
async function resizes(index, steps) {
  const engine = engines[index];
  engine.reset();
  await new Promise(resolve => engine.write(WORKLOADS.wrapped(3000), resolve));
  await settle();
  const scrollback = engine.lineCount();
  const samples = [];
  for (let i = 0; i < steps; i++) {
    await settle();
    const cols = i % 2 === 0 ? 84 : 120;
    const started = performance.now();
    engine.resize(cols, 40);
    const returned = performance.now();
    await frame();
    samples.push({ callMs: returned - started, frameMs: performance.now() - started });
  }
  return { scrollback, samples };
}

// Keys: the press is timed by the browser (event.timeStamp), the echo comes back from the main process.
const keys = [];
function watchKeys(index) {
  const engine = engines[index];
  let pending = null;
  window.addEventListener('keydown', event => {
    if (event.key.length !== 1) return;
    pending = { at: event.timeStamp, key: event.key };
    performance.mark('trial-key', { startTime: event.timeStamp });
  }, true);
  engine.onData(data => { if (pending) bridge.send('input', data); });
  engine.onPaint(() => {
    if (!pending?.echoed) return;
    const drawn = performance.now();
    performance.mark('trial-drawn', { startTime: drawn });
    keys.push({ at: pending.at, drawn });
    pending = null;
  });
  return { echo: () => { if (pending) pending.echoed = true; } };
}

/** Output from the main process, acknowledged as Pane's TerminalPanel does: every 5,000 bytes. */
let watcher = null;
let received = 0;
bridge.on('output', (index, data, echo) => {
  engines[index].write(data, () => {
    received += data.length;
    if (echo) watcher?.echo();
    bridge.send('ack', index, data.length);
  });
});

/** Frames the page managed to produce, and the longest gap between two. */
function startFrames() {
  let last = performance.now();
  let count = 0;
  let longest = 0;
  const gaps = [];
  let running = true;
  const tick = now => {
    if (!running) return;
    const gap = now - last;
    if (count > 0) { gaps.push(gap); longest = Math.max(longest, gap); }
    last = now;
    count += 1;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return () => { running = false; return { frames: count, longestGapMs: longest, late: gaps.filter(g => g > 25).length }; };
}
let stopFrames = null;

/** Plays a recording [[seconds, text], ...] at its own pace, with pauses cut to `maxGap` ms. */
async function replay(index, recording, maxGap) {
  const engine = engines[index];
  const stop = startFrames();
  let paints = 0;
  engine.onPaint(() => { paints += 1; });
  const started = performance.now();
  let due = 0;
  let previous = 0;
  for (const [at, data] of recording) {
    due += Math.min(maxGap, (at - previous) * 1000);
    previous = at;
    const wait = due - (performance.now() - started);
    if (wait > 1) await sleep(wait);
    engine.write(data);
  }
  await new Promise(resolve => engine.write('', resolve)).catch(() => {});
  await settle();
  return { ms: performance.now() - started, paints, ...stop() };
}

async function fill(index) {
  const engine = engines[index];
  await new Promise(resolve => engine.write(WORKLOADS.colour(1_200_000), resolve));
  await settle();
  return engine.lineCount();
}

window.trial = {
  open, throughput, resizes, replay, fill, engines, WORKLOADS, THEMES, settle, painted, sleep,
  watchKeys: index => { watcher = watchKeys(index); },
  keys: () => keys.splice(0),
  received: () => received,
  startFrames: () => { stopFrames = startFrames(); },
  stopFrames: () => stopFrames(),
  hide: hidden => { stage.style.display = hidden ? 'none' : ''; },
  wasmBytes: () => Math.max(0, ...engines.map(e => e.wasmBytes())),
  heap: () => { window.gc?.(); window.gc?.(); return performance.memory.usedJSHeapSize; },
  requestPaste: () => bridge.send('paste'),
  ready: document.fonts.load('14px "Geist Mono"').then(() => document.fonts.load('14px "Symbols Nerd Font Mono"', '')).then(() => true),
};

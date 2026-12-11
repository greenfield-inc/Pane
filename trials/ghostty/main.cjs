// One Electron process: one engine, the scenarios named on the command line, one JSON file out.
// electron main.cjs --engine xterm --scenarios keys,throughput --out result.json [--files workloads-dir]
const { app, BrowserWindow, ipcMain, contentTracing } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const ENGINE = arg('engine', 'xterm');
const SCENARIOS = arg('scenarios', 'keys').split(',');
const OUT = path.resolve(arg('out', 'result.json'));
const QUICK = process.argv.includes('--quick');
const data = path.join(path.dirname(OUT), `.profile-${process.pid}`);
app.setPath('userData', data);
// The window must keep drawing at full rate when another window covers it, and never take focus.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,MacWebContentsOcclusion');
app.commandLine.appendSwitch('enable-precise-memory-info');
app.commandLine.appendSwitch('js-flags', '--expose-gc');
if (process.env.TRIAL_SWITCHES) for (const s of process.env.TRIAL_SWITCHES.split(' ')) { const [k, v] = s.replace(/^--/, '').split('='); app.commandLine.appendSwitch(k, v); }

// Pane's own output pipeline, from terminalPanelManager.ts and flowControl.ts.
const FLUSH_MS = 32;
const FLUSH_BYTES = 131072;
const HIGH_WATERMARK = 100000;
const LOW_WATERMARK = 5000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let win;
const js = code => win.webContents.executeJavaScript(`(async () => { ${code} })()`, true);
const cdp = (method, params) => win.webContents.debugger.sendCommand(method, params);
const cpuTimes = () => os.cpus().reduce((sum, c) => ({ busy: sum.busy + c.times.user + c.times.sys + c.times.nice + c.times.irq, all: sum.all + c.times.user + c.times.sys + c.times.nice + c.times.irq + c.times.idle }), { busy: 0, all: 0 });

async function newWindow() {
  win?.destroy();
  win = new BrowserWindow({
    width: 1300, height: 900, show: false, skipTaskbar: true, title: 'Ghostty trial',
    webPreferences: { preload: path.join(__dirname, 'dist/preload.cjs'), backgroundThrottling: false, sandbox: true },
  });
  win.webContents.on('console-message', event => { if (process.env.TRIAL_VERBOSE || event.level === 'error') console.error(`[page] ${event.message}`); });
  await win.loadFile(path.join(__dirname, 'dist/index.html'));
  win.showInactive();
  win.webContents.debugger.attach();
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  await cdp('Performance.enable');
  await js('await window.trial.ready;');
}
const taskSeconds = async () => Object.fromEntries((await cdp('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
const usage = () => {
  const total = { cpu: 0, gpuKB: 0, pageKB: 0, pagePrivateKB: 0, gpuPrivateKB: 0 };
  for (const p of app.getAppMetrics()) {
    if (p.type !== 'Browser') total.cpu += p.cpu.cumulativeCPUUsage ?? 0;
    if (p.type === 'Tab') { total.pageKB += p.memory.workingSetSize; total.pagePrivateKB += p.memory.privateBytes ?? 0; }
    if (p.type === 'GPU') { total.gpuKB += p.memory.workingSetSize; total.gpuPrivateKB += p.memory.privateBytes ?? 0; }
  }
  return total;
};

/** Sends text to a terminal exactly as Pane does: batches, a high and a low watermark, acknowledgements. */
class Pipeline {
  constructor(index) {
    this.index = index; this.pending = 0; this.buffer = ''; this.paused = false; this.timer = null; this.sent = 0; this.waiters = [];
    this.onAck = (_event, i, bytes) => { if (i !== this.index) return; this.ackedAt = performance.now(); this.pending = Math.max(0, this.pending - bytes); if (this.paused && this.pending <= LOW_WATERMARK) { this.paused = false; this.resume?.(); } if (!this.pending && !this.buffer) this.waiters.splice(0).forEach(w => w()); };
    ipcMain.on('ack', this.onAck);
  }
  push(text) {
    this.buffer += text;
    if (this.buffer.length >= FLUSH_BYTES) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), FLUSH_MS);
  }
  flush(echo = false) {
    clearTimeout(this.timer); this.timer = null;
    if (!this.buffer) return;
    const text = this.buffer; this.buffer = '';
    win.webContents.send('output', this.index, text, echo);
    this.pending += text.length; this.sent += text.length;
    if (this.pending >= HIGH_WATERMARK) this.paused = true;
  }
  ready() { return this.paused ? new Promise(resolve => { this.resume = resolve; }) : null; }
  idle() { return this.pending || this.buffer ? new Promise(resolve => this.waiters.push(resolve)) : null; }
  dispose() { clearTimeout(this.timer); ipcMain.off('ack', this.onAck); }
}

async function key(text) {
  const code = `Key${text.toUpperCase()}`;
  const vk = text.toUpperCase().charCodeAt(0);
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: text, code, text, unmodifiedText: text, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: text, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}

/** Adds the time the frame reached the screen, from Chromium's own frame records. */
function presentation(traceFile, samples) {
  const { traceEvents } = JSON.parse(fs.readFileSync(traceFile, 'utf8'));
  traceEvents.sort((a, b) => a.ts - b.ts);
  const marks = traceEvents.filter(e => e.name === 'trial-drawn' && e.ph !== 'E').map(e => e.ts).slice(-samples.length);
  // Frame ids are reused, so each begin starts a new record.
  const open = new Map();
  const frames = [];
  for (const e of traceEvents) {
    const id = `${e.pid}:${e.id ?? e.id2?.local}`;
    if (e.name === 'PipelineReporter' && e.ph === 'b') open.set(id, { state: e.args?.frame_reporter?.state ?? e.args?.chrome_frame_reporter?.state ?? '' });
    const record = open.get(id);
    if (!record) continue;
    if (e.name === 'SendBeginMainFrameToCommit' && e.ph === 'e') record.mainEnd = e.ts;
    if (e.name === 'PipelineReporter' && e.ph === 'e') { record.end = e.ts; open.delete(id); if (record.mainEnd && record.state.startsWith('STATE_PRESENTED')) frames.push(record); }
  }
  frames.sort((a, b) => a.mainEnd - b.mainEnd);
  // The frame that carries a drawing is the first one committed after it.
  return samples.map((sample, i) => {
    const frame = frames.find(f => f.mainEnd >= marks[i]);
    return { drawnMs: sample.drawn - sample.at, screenMs: frame ? (frame.end - marks[i]) / 1000 + sample.drawn - sample.at : null };
  });
}

async function keys(loaded) {
  await newWindow();
  await js(`const i = await trial.open('${ENGINE}'); trial.watchKeys(i); trial.engines[i].focus();`);
  const pipeline = new Pipeline(0);
  const echo = (_event, input) => { pipeline.buffer += input; pipeline.flush(true); };
  ipcMain.on('input', echo);
  let running = loaded;
  const log = loaded ? await js("return trial.WORKLOADS.colour(2_000_000);") : '';
  // A busy agent or build: 1 MB of coloured output a second, in Pane's 32 ms batches.
  const stream = (async () => { for (let at = 0; running; at = (at + 32768) % log.length) { pipeline.push(log.slice(at, at + 32768)); await sleep(FLUSH_MS); await pipeline.ready(); } })();
  await sleep(500);
  const letters = 'thequickbrownfoxjumpsoverthelazydog';
  for (let i = 0; i < 10; i++) { await key('a'); await sleep(60); }
  const traceFile = path.join(path.dirname(OUT), `.trace-${process.pid}.json`);
  await contentTracing.startRecording({ included_categories: ['cc', 'benchmark', 'viz', 'blink.user_timing'], excluded_categories: ['*'] });
  await sleep(500);
  await js('trial.keys();');
  const count = QUICK ? 15 : 60;
  for (let i = 0; i < count; i++) { await key(letters[i % letters.length]); await sleep(70 + (i * 37) % 50); }
  await sleep(300);
  await contentTracing.stopRecording(traceFile);
  running = false;
  await stream;
  const samples = await js('return trial.keys();');
  const result = { sent: count, samples: presentation(traceFile, samples) };
  if (!process.env.TRIAL_KEEP_TRACE) fs.rmSync(traceFile, { force: true });
  ipcMain.off('input', echo);
  pipeline.dispose();
  return result;
}

async function throughput() {
  const result = {};
  for (const workload of ['plain', 'colour', 'unicode', 'redraw']) {
    await newWindow();
    await js(`await trial.open('${ENGINE}');`);
    const bytes = QUICK ? 2_000_000 : 10_000_000;
    await js(`await trial.throughput(0, '${workload}', 500_000, true);`); // warm up
    result[workload] = {
      drawn: await js(`return trial.throughput(0, '${workload}', ${bytes}, true);`),
      hidden: await js(`return trial.throughput(0, '${workload}', ${bytes}, false);`),
    };
    // The same bytes through Pane's batching, watermarks and IPC.
    const text = await js(`return trial.WORKLOADS.${workload}(${bytes / 2});`);
    const pipeline = new Pipeline(0);
    const before = await taskSeconds();
    const started = performance.now();
    for (let i = 0; i < text.length; i += 65536) { pipeline.push(text.slice(i, i + 65536)); await pipeline.ready(); if (i % 262144 === 0) await new Promise(setImmediate); }
    pipeline.flush();
    await pipeline.idle();
    const after = await taskSeconds();
    result[workload].pane = { chars: text.length, ms: performance.now() - started, mainThreadMs: (after.TaskDuration - before.TaskDuration) * 1000 };
    pipeline.dispose();
  }
  return result;
}

async function resize() {
  await newWindow();
  await js(`await trial.open('${ENGINE}');`);
  return js(`return trial.resizes(0, ${QUICK ? 6 : 24});`);
}

async function sessions() {
  const result = {};
  const dir = path.join(__dirname, 'recordings');
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
    const recording = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    await newWindow();
    await js(`await trial.open('${ENGINE}', { cols: ${recording.cols}, rows: ${recording.rows} });`);
    await sleep(300);
    const before = await taskSeconds();
    const cpu = usage().cpu;
    const played = await js(`return trial.replay(0, ${JSON.stringify(recording.events.filter(e => e[1]).map(e => [e[0], e[1]]))}, ${QUICK ? 30 : 120});`);
    const after = await taskSeconds();
    result[recording.name] = { ...played, bytes: recording.events.reduce((n, e) => n + Buffer.byteLength(e[1]), 0), mainThreadMs: (after.TaskDuration - before.TaskDuration) * 1000, cpuMs: (usage().cpu - cpu) * 1000 };
  }
  return result;
}

async function memory(count) {
  await newWindow();
  // One small terminal stays open through both readings, so code and fonts are not counted.
  await js(`await trial.open('${ENGINE}', { fontSize: 8 });`);
  await sleep(1000);
  await js('trial.heap();');
  const before = { ...usage(), heap: await js('return trial.heap();'), wasm: await js('return trial.wasmBytes();') };
  const lines = [];
  for (let i = 0; i < count; i++) {
    await js(`await trial.open('${ENGINE}', { fontSize: 8 });`);
    lines.push(await js(`return trial.fill(${i + 1});`));
  }
  await sleep(2000);
  await js('trial.heap();');
  await sleep(1000);
  const after = { ...usage(), heap: await js('return trial.heap();'), wasm: await js('return trial.wasmBytes();') };
  return { count, lines, before, after };
}

async function ten() {
  await newWindow();
  win.setSize(1900, 1000);
  for (let i = 0; i < 10; i++) await js(`await trial.open('${ENGINE}', { cols: 80, rows: 24, fontSize: 7 });`);
  await sleep(500);
  const text = await js('return trial.WORKLOADS.colour(1_000_000);');
  const redraw = await js('return trial.WORKLOADS.redraw(1_000_000);');
  const lanes = Array.from({ length: 10 }, (_, i) => new Pipeline(i));
  const ms = QUICK ? 2000 : 6000;
  const before = await taskSeconds();
  const cpu = usage().cpu;
  await js('trial.startFrames();');
  const started = performance.now();
  // Half scroll coloured logs, half repaint a full screen, 200 KB a second each.
  await Promise.all(lanes.map(async (lane, i) => {
    const source = i % 2 ? redraw : text;
    for (let at = i * 5000; performance.now() - started < ms; at = (at + 6500) % (source.length - 6500)) { lane.push(source.slice(at, at + 6500)); await sleep(FLUSH_MS); await lane.ready(); }
    lane.flush();
  }));
  const frames = await js('return trial.stopFrames();');
  const after = await taskSeconds();
  const burst = { ms: performance.now() - started, ...frames, mainThreadMs: (after.TaskDuration - before.TaskDuration) * 1000, cpuMs: (usage().cpu - cpu) * 1000, chars: lanes.reduce((n, l) => n + l.sent, 0) };
  // As fast as they will go.
  const rush = performance.now();
  await Promise.all(lanes.map(async lane => { for (let i = 0; i < text.length; i += 65536) { lane.push(text.slice(i, i + 65536)); await lane.ready(); await new Promise(setImmediate); } lane.flush(); await lane.idle(); }));
  const flood = { ms: performance.now() - rush, chars: text.length * 10 };
  lanes.forEach(l => l.dispose());

  const window_ = QUICK ? 3000 : 10000;
  const quiet = async () => { await sleep(1500); const a = usage().cpu; const t = performance.now(); await sleep(window_); return ((usage().cpu - a) * 1000) / (performance.now() - t) * 100; };
  const idlePercent = await quiet();
  await js('trial.hide(true);');
  const hiddenPercent = await quiet();
  return { burst, flood, idlePercent, hiddenPercent };
}

/** A real `cat` in a real PTY, with Pane's flow control: time from start until the last byte is on screen. */
async function cat() {
  const pty = require(require.resolve('@lydell/node-pty', { paths: [__dirname, path.join(__dirname, '../../main')] }));
  const result = {};
  for (const workload of ['plain', 'colour', 'redraw']) {
    await newWindow();
    await js(`await trial.open('${ENGINE}');`);
    await js(`await trial.throughput(0, '${workload}', 500_000, true);`); // warm up
    const text = await js(`return trial.WORKLOADS.${workload}(${QUICK ? 1_000_000 : 5_000_000});`);
    const file = path.join(path.dirname(OUT), `.cat-${process.pid}.txt`);
    fs.writeFileSync(file, text);
    const windows = process.platform === 'win32';
    const pipeline = new Pipeline(0);
    let received = 0;
    let last = 0;
    const before = await taskSeconds();
    const started = performance.now();
    const child = pty.spawn(windows ? 'cmd.exe' : 'cat', windows ? ['/d', '/c', 'type', file] : [file], { name: 'xterm-256color', cols: 120, rows: 40, ...(windows ? { useConpty: true, useConptyDll: true } : {}) });
    const ended = new Promise(resolve => child.onExit(resolve));
    child.onData(data => { received += data.length; last = performance.now(); pipeline.push(data); const wait = pipeline.ready(); if (wait) { child.pause(); void wait.then(() => child.resume()); } });
    await ended;
    while (performance.now() - last < 300 || pipeline.pending || pipeline.buffer) await sleep(5);
    const after = await taskSeconds();
    result[workload] = { fileBytes: Buffer.byteLength(text), received, ms: pipeline.ackedAt - started, mainThreadMs: (after.TaskDuration - before.TaskDuration) * 1000 };
    pipeline.dispose();
    fs.rmSync(file, { force: true });
  }
  return result;
}

const RUN = {
  keys: () => keys(false), 'keys-busy': () => keys(true), throughput, cat, resize, sessions, ten,
  memory: async () => [await memory(1), await memory(10)],
};

app.whenReady().then(async () => {
  const started = cpuTimes();
  const result = {
    engine: ENGINE, platform: process.platform, release: os.release(), cpu: os.cpus()[0]?.model, threads: os.cpus().length, memoryGB: Math.round(os.totalmem() / 2 ** 30),
    electron: process.versions.electron, chrome: process.versions.chrome, startedAt: new Date().toISOString(), loadavg: os.loadavg(), freeGB: os.freemem() / 2 ** 30, scenarios: {},
  };
  for (const name of SCENARIOS) {
    try { result.scenarios[name] = await RUN[name](); } catch (error) { result.scenarios[name] = { error: String(error?.stack ?? error) }; console.error(name, error); }
  }
  const ended = cpuTimes();
  result.machineBusyPercent = (ended.busy - started.busy) / (ended.all - started.all) * 100;
  result.gpu = await app.getGPUInfo('complete').then(info => ({ renderer: info.auxAttributes?.glRenderer, features: app.getGPUFeatureStatus().webgl })).catch(() => null);
  result.webgl = await js(`const gl = document.createElement('canvas').getContext('webgl2'); return gl ? gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) : 'none';`).catch(() => null);
  const { screen } = require('electron');
  result.display = (({ displayFrequency, scaleFactor, size }) => ({ displayFrequency, scaleFactor, size }))(screen.getPrimaryDisplay());
  fs.writeFileSync(OUT, JSON.stringify(result));
  win?.destroy();
  app.on('quit', () => { try { fs.rmSync(data, { recursive: true, force: true }); } catch { /* Windows may still hold it; run.mjs sweeps */ } });
  app.quit();
});
app.on('window-all-closed', () => {});

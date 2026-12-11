// A real program in a real PTY, shown by one engine, driven by scripted keys.
// electron live.cjs --engine xterm --script recordings/claude.script.json --out dir [--record file]
// A script is { name, command, args, cwd, cols, rows, steps: [...] }. Steps:
//   {"wait":ms} {"until":"regex","ms":20000} {"type":"text"} {"key":"Enter","mods":["ctrl"]} {"paste":"text"}
//   {"until":"regex","ms":3000,"optional":true,"press":"Escape"} answers a prompt that may not appear.
//   A required "until" that never matches ends the script, so later keys go nowhere.
//   {"resize":[cols,rows]} {"mouse":[col,row]} {"wheel":-3,"at":[col,row]} {"shot":"name"}
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const pty = require('@lydell/node-pty');

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const ENGINE = arg('engine', 'xterm');
const script = JSON.parse(fs.readFileSync(arg('script'), 'utf8').replaceAll('$CWD', JSON.stringify(process.cwd()).slice(1, -1)));
const out = path.resolve(arg('out', 'results/live'));
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', path.join(out, `.profile-${process.pid}`));
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,MacWebContentsOcclusion');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const VK = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, PageUp: 33, PageDown: 34, Home: 36, End: 35, Delete: 46, ' ': 32, '.': 190, ',': 188, '-': 189, '/': 191, ';': 186, "'": 222, ':': 186 };
// US-layout keys for punctuation, so '%' is not sent with the code of an arrow key.
for (const [chars, code] of [['!1', 49], ['@2', 50], ['#3', 51], ['$4', 52], ['%5', 53], ['^6', 54], ['&7', 55], ['*8', 56], ['(9', 57], [')0', 48], ['"', 222], ['[{', 219], [']}', 221], ['\\|', 220], ['=+', 187], ['_', 189], ['?', 191], ['<', 188], ['>', 190], ['`~', 192]]) for (const c of chars) VK[c] = code;
const TEXT = { Enter: '\r', Tab: '\t', ' ': ' ' };

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1300, height: 900, show: false, skipTaskbar: true, title: 'Ghostty trial', webPreferences: { preload: path.join(__dirname, 'dist/preload.cjs'), backgroundThrottling: false } });
  const problems = [];
  win.webContents.on('console-message', e => { if (e.level === 'error') problems.push(e.message); });
  await win.loadFile(path.join(__dirname, 'dist/index.html'));
  win.showInactive();
  win.webContents.debugger.attach();
  const cdp = (m, p) => win.webContents.debugger.sendCommand(m, p);
  const js = code => win.webContents.executeJavaScript(`(async () => { ${code} })()`, true);
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  const cols = script.cols ?? 120;
  const rows = script.rows ?? 40;
  await js(`await trial.ready; await trial.open('${ENGINE}', { cols: ${cols}, rows: ${rows} }); const e = trial.engines[0]; e.onData(d => bridge.send('input', d)); e.focus();`);
  const grid = await js('return [trial.engines[0].cols, trial.engines[0].rows];');

  const events = [];
  const inputs = [];
  const started = performance.now();
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', ...script.env };
  for (const name of Object.keys(env)) if (/^(CLAUDE|CODEX_|AGENT_FARM|PANE_|ELECTRON_)/.test(name)) delete env[name];
  const child = pty.spawn(script.command, script.args ?? [], { name: 'xterm-256color', cols: grid[0], rows: grid[1], cwd: script.cwd ?? process.cwd(), env });
  let exited = false;
  child.onExit(() => { exited = true; });
  child.onData(data => { events.push([(performance.now() - started) / 1000, data]); win.webContents.send('output', 0, data, false); });
  ipcMain.on('input', (_e, data) => { inputs.push(data); if (!exited) child.write(data); });
  ipcMain.on('ack', () => {});

  const key = async (name, mods = []) => {
    const modifiers = (mods.includes('alt') ? 1 : 0) | (mods.includes('ctrl') ? 2 : 0) | (mods.includes('meta') ? 4 : 0) | (mods.includes('shift') ? 8 : 0);
    const single = name.length === 1;
    const plain = !modifiers || modifiers === 8;
    const vk = VK[name] ?? name.toUpperCase().charCodeAt(0);
    const code = single ? (/[a-z]/i.test(name) ? `Key${name.toUpperCase()}` : /\d/.test(name) ? `Digit${name}` : name === ' ' ? 'Space' : '') : name;
    const text = plain ? (TEXT[name] ?? (single ? name : undefined)) : undefined;
    await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: name, code, text, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  };
  const screen = () => js('return trial.engines[0].screen();');
  const point = async ([col, row]) => js(`const e = trial.engines[0]; const c = e.cell(); const p = e.inset ?? 0; const r = (e.box.querySelector('canvas') ?? e.box).getBoundingClientRect(); return [r.left + p + (${col} + 0.5) * c.width, r.top + p + (${row} + 0.5) * c.height];`);
  const shots = {};
  const missed = [];
  for (const step of script.steps) {
    if (step.wait) await sleep(step.wait);
    if (step.until) {
      const deadline = Date.now() + (step.ms ?? 20000);
      const pattern = new RegExp(step.until);
      while (!pattern.test((await screen()).join('\n')) && Date.now() < deadline) await sleep(100);
      // Never press keys at a screen the script did not expect: an update or a delete prompt would take them.
      if (Date.now() >= deadline) {
        missed.push(step.until);
        if (step.optional) continue;
        shots.stopped = { screen: await screen() };
        break;
      }
      if (step.optional) await key(step.press);
      if (step.optional) continue;
    }
    if (step.type) for (const ch of step.type) { if (ch.codePointAt(0) > 126) await cdp('Input.insertText', { text: ch }); else await key(ch); await sleep(step.every ?? 25); }
    if (step.key) await key(step.key, step.mods);
    if (step.paste) await js(`trial.engines[0].paste(${JSON.stringify(step.paste)});`);
    if (step.resize) {
      // Pane resizes the terminal, then the PTY. --pty-first reverses that.
      if (process.argv.includes('--pty-first')) child.resize(...step.resize);
      await js(`trial.engines[0].resize(${step.resize});`);
      if (!process.argv.includes('--pty-first')) child.resize(...step.resize);
      events.push([(performance.now() - started) / 1000, '', step.resize]); }
    if (step.mouse) { const [x, y] = await point(step.mouse); for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }); }
    if (step.wheel) { const [x, y] = await point(step.at ?? [10, 10]); await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: step.wheel * 40 }); }
    if (step.shot) {
      await sleep(400);
      const file = path.join(out, `${script.name}-${step.shot}-${ENGINE}.png`);
      fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG());
      shots[step.shot] = { screen: await screen(), cursor: await js('return trial.engines[0].cursor();') };
      events.push([(performance.now() - started) / 1000, '', null, step.shot]);
    }
  }
  if (!exited) child.kill(process.platform === 'win32' ? undefined : 'SIGKILL');
  fs.writeFileSync(path.join(out, `${script.name}-${ENGINE}.json`), JSON.stringify({ engine: ENGINE, grid, shots, missed, inputs, problems }));
  if (arg('record')) fs.writeFileSync(arg('record'), JSON.stringify({ name: script.name, platform: process.platform, cols: grid[0], rows: grid[1], events }));
  console.log(script.name, ENGINE, 'events', events.length, 'missed', JSON.stringify(missed), 'problems', problems.slice(0, 3));
  win.destroy();
  setTimeout(() => process.kill(process.pid, 'SIGKILL'), 2000); // a PTY read can hold the exit
  app.exit(0);
}).catch(error => { console.log(script.name, ENGINE, String(error)); app.exit(1); });
app.on('window-all-closed', () => {});

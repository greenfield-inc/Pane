// Pass or fail checks in a real window, one fresh page per check, driven through the browser's own input.
// electron correctness.cjs --engine xterm --out results/correctness-windows-xterm.json [--only id,id] [--shots dir]
// --scale 1.25 starts Electron at that display scale and runs only the scaling checks.
// Expected values are literals from the terminal specs or from what Pane promises today, never read from an engine.
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const ENGINE = arg('engine', 'xterm');
const OUT = path.resolve(arg('out', `results/correctness-${process.platform}-${ENGINE}.json`));
const ONLY = arg('only')?.split(',');
const SHOTS = arg('shots') && path.resolve(arg('shots'));
const SCALE = arg('scale');
if (SCALE) app.commandLine.appendSwitch('force-device-scale-factor', SCALE);
const MAC = process.platform === 'darwin';
const WIN = process.platform === 'win32';
const XTERM_API = ENGINE === 'xterm' || ENGINE.startsWith('ghostty-webgl');
fs.mkdirSync(path.dirname(OUT), { recursive: true });
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const profile = path.join(path.dirname(OUT), `.profile-${process.pid}`);
app.setPath('userData', profile);
for (const s of ['disable-backgrounding-occluded-windows', 'disable-renderer-backgrounding']) app.commandLine.appendSwitch(s);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,MacWebContentsOcclusion');
for (const s of (process.env.TRIAL_SWITCHES ?? '').split(' ').filter(Boolean)) { const [k, v] = s.replace(/^--/, '').split('='); app.commandLine.appendSwitch(k, v); }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let win;
let pageErrors = [];
let pastesAsked = 0;
ipcMain.on('paste', () => { pastesAsked += 1; });
const cdp = (m, p) => win.webContents.debugger.sendCommand(m, p);
const js = code => win.webContents.executeJavaScript(`(async () => { const e = window.trial.engines[0]; ${code} })()`, true);

async function fresh(options = {}) {
  win?.destroy();
  pageErrors = [];
  pastesAsked = 0;
  win = new BrowserWindow({ width: 1300, height: 900, show: false, skipTaskbar: true, title: 'Ghostty trial', webPreferences: { preload: path.join(__dirname, 'dist/preload.cjs'), backgroundThrottling: false } });
  win.webContents.on('console-message', e => { if (e.level === 'error') pageErrors.push(e.message); });
  await win.loadFile(path.join(__dirname, 'dist/index.html'));
  win.showInactive();
  win.webContents.debugger.attach();
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  // Copies and opened links are recorded, so the person's own clipboard and browser are never touched.
  await win.webContents.executeJavaScript(`
    window.copied = []; window.opened = []; window.thrown = [];
    addEventListener('error', e => thrown.push(String(e.error ?? e.message))); addEventListener('unhandledrejection', e => thrown.push(String(e.reason)));
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async t => { copied.push(t); }, write: async () => { copied.push('[item]'); },
      readText: async () => 'CLIP', read: async () => [{ types: ['text/plain'], getType: async () => new Blob(['CLIP'], { type: 'text/plain' }) }],
    } });
    document.execCommand = name => { if (name === 'copy') copied.push(document.activeElement?.value || String(getSelection())); return true; };
    window.open = url => { opened.push(String(url)); return { opener: null, location: {} }; };
    window.out = ''; 0`);
  await win.webContents.executeJavaScript(`(async () => { await trial.ready; await trial.open('${ENGINE}', ${JSON.stringify({ cols: 80, rows: 24, ...options })}); const e = trial.engines[0]; e.onData(d => { window.out += d; }); e.focus(); await trial.sleep(150); window.out = ''; })()`, true);
}

const write = async data => { await js(`await new Promise(r => e.write(${JSON.stringify(data)}, r)); await trial.settle();`); await sleep(40); };
const sent = async () => { await sleep(60); return js('const o = window.out; window.out = ""; return o;'); };
const screen = () => js('return e.screen();');
const cursor = () => js('return e.cursor();');
const VK = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Insert: 45 };
const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
async function key(name, mods = [], code = undefined, vk = undefined) {
  const modifiers = mods.reduce((m, x) => m | MOD[x], 0);
  const plain = !(modifiers & 7);
  const text = plain ? ({ Enter: '\r', Tab: '\t' }[name] ?? (name.length === 1 ? name : undefined)) : undefined;
  const p = { key: name, code: code ?? (/^[a-z]$/i.test(name) ? `Key${name.toUpperCase()}` : name), modifiers, windowsVirtualKeyCode: vk ?? VK[name] ?? name.toUpperCase().charCodeAt(0) };
  await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, ...p });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...p });
}
const at = (col, row) => js(`const c = e.cell(); const b = e.box.querySelector('canvas') ?? e.box; const r = b.getBoundingClientRect(); const p = e.inset ?? 0; return [r.left + p + (${col} + 0.5) * c.width, p + r.top + (${row} + 0.5) * c.height];`);
async function mouse(type, col, row, more = {}) { const [x, y] = await at(col, row); await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...more }); await sleep(15); }
async function click(col, row, more = {}) { await mouse('mouseMoved', col, row, { button: 'none', ...more }); await mouse('mousePressed', col, row, { buttons: 1, ...more }); await mouse('mouseReleased', col, row, more); }
async function drag(a, b) { await mouse('mouseMoved', ...a, { button: 'none' }); await mouse('mousePressed', ...a, { buttons: 1 }); await mouse('mouseMoved', (a[0] + b[0]) >> 1, b[1], { buttons: 1 }); await mouse('mouseMoved', ...b, { buttons: 1 }); await mouse('mouseReleased', ...b); await sleep(80); }
const wheel = async (col, row, deltaY) => { const [x, y] = await at(col, row); await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY }); await sleep(120); };
/** An input method: composes each step, then commits. Windows and Linux report key 229 around it. */
async function compose(steps, commit) {
  for (const step of steps) {
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Process', code: 'KeyA', windowsVirtualKeyCode: 229 });
    await cdp('Input.imeSetComposition', { text: step, selectionStart: step.length, selectionEnd: step.length });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Process', code: 'KeyA', windowsVirtualKeyCode: 229 });
    await sleep(25);
  }
  await cdp('Input.insertText', { text: commit });
  await sleep(60);
}
/** Device pixels of a cell rectangle, as [r, g, b] by (x, y). */
async function pixels(col, row, cols, rows) {
  const clip = await js(`const c = e.cell(); const r = (e.box.querySelector('canvas') ?? e.box).getBoundingClientRect(); const p = e.inset ?? 0; return { x: r.left + p + ${col} * c.width, y: r.top + p + ${row} * c.height, width: ${cols} * c.width, height: ${rows} * c.height };`);
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
  const size = image.getSize();
  const scale = size.width / await js('return innerWidth;');
  const bits = image.toBitmap();
  const x0 = Math.round(clip.x * scale);
  const y0 = Math.round(clip.y * scale);
  return { width: Math.round(clip.width * scale), height: Math.round(clip.height * scale), get: (x, y) => { const i = ((y0 + y) * size.width + x0 + x) * 4; return [bits[i + 2], bits[i + 1], bits[i]]; } };
}
const near = (a, b, d = 40) => a.every((v, i) => Math.abs(v - b[i]) <= d);
const lit = async (col, row, cols, rows, background = [17, 24, 39]) => { const p = await pixels(col, row, cols, rows); let n = 0; for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) if (!near(p.get(x, y), background, 24)) n++; return n / (p.width * p.height); };
const expect = (ok, detail) => { if (!ok) throw new Error(detail); return detail; };
const same = (got, want, what = '') => expect(JSON.stringify(got) === JSON.stringify(want), `${what} got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`.trim());
const COPY = MAC ? ['c', ['meta']] : WIN ? ['c', ['ctrl']] : ['C', ['ctrl', 'shift']];
const copies = () => js('return [...window.copied, ...e.log.copies];');

const CHECKS = {
  'korean-ime': ['Korean input arrives once, whole', async () => { await compose(['ㅎ', '하', '한'], '한'); await compose(['ㄱ', '그', '글'], '글'); return same(await sent(), '한글'); }],
  'japanese-ime': ['Japanese input arrives once, whole', async () => { await compose(['ｎ', 'に', 'にほ', 'にほん', '日本'], '日本'); return same(await sent(), '日本'); }],
  'chinese-ime': ['Chinese input arrives once, whole', async () => { await compose(['n', 'ni', 'ni hao'], '你好'); return same(await sent(), '你好'); }],
  'vietnamese-ime': ['Vietnamese input keeps every letter', async () => { await compose(['t', 'ti', 'tie', 'tiê', 'tiên', 'tiêng', 'tiếng'], 'tiếng'); await key(' ', [], 'Space', 32); await compose(['v', 'vi', 'vie', 'viê', 'việ', 'việt'], 'việt'); return same(await sent(), 'tiếng việt'); }],
  'inserted-text': ['Text from dictation or the emoji panel arrives', async () => { await cdp('Input.insertText', { text: 'done 😀' }); return same(await sent(), 'done 😀'); }],
  'ime-position': ['The input method opens beside the cursor', async () => {
    await write('\x1b[10;21H');
    await cdp('Input.imeSetComposition', { text: '한', selectionStart: 1, selectionEnd: 1 }); await sleep(80);
    const d = await js(`const c = e.cell(); const o = (e.box.querySelector('canvas') ?? e.box).getBoundingClientRect(); const r = document.activeElement.getBoundingClientRect(); return [Math.round((r.left - o.left) / c.width), Math.round((r.top - o.top) / c.height)];`);
    return expect(Math.abs(d[0] - 20) <= 2 && Math.abs(d[1] - 9) <= 1, `the input sits at column ${d[0]}, row ${d[1]}; the cursor is at 20, 9`);
  }],
  'dead-keys': ['A dead key then a letter sends one accented letter', async () => { await compose(['´'], 'é'); await key('x'); return same(await sent(), 'éx'); }],
  'alt-keys': ['Alt+B and Alt+Left reach the program', async () => {
    if (MAC) return 'not checked on macOS, where Option types symbols by default';
    await key('b', ['alt']); const b = await sent(); await key('ArrowLeft', ['alt']); const left = await sent();
    return expect(b === '\x1bb' && left === '\x1b[1;3D', `Alt+B sent ${JSON.stringify(b)}, Alt+Left sent ${JSON.stringify(left)}`);
  }],
  'ctrl-c-interrupt': ['Ctrl+C with nothing selected interrupts', async () => { await key('c', ['ctrl']); return same(await sent(), '\x03'); }],
  'copy-selection': ['The copy shortcut copies the selection and sends nothing', async () => {
    await write('hello copied world'); await drag([6, 0], [12, 0]); await key(...COPY);
    await sleep(80); const [c, s] = [await copies(), await sent()];
    return expect(c.some(t => t.trim() === 'copied') && s === '', `copied ${JSON.stringify(c)}, sent ${JSON.stringify(s)}`);
  }],
  'paste-shortcut': ['The paste shortcut pastes and does not type a control character', async () => {
    await key('v', [MAC ? 'meta' : 'ctrl']); await sleep(100); const s = await sent();
    return expect(!s.includes('\x16'), `sent ${JSON.stringify(s)}, app asked to paste ${pastesAsked} times`);
  }],
  'paste-bracketed': ['Pasted lines arrive bracketed, with returns', async () => {
    await write('\x1b[?2004h'); await js(`e.paste('one\\ntwo');`); const s = await sent();
    return same(s.replaceAll('\n', '\r'), '\x1b[200~one\rtwo\x1b[201~');
  }],
  'paste-escape': ['Pasted text cannot end the paste early', async () => {
    await write('\x1b[?2004h'); await js(`e.paste('a\\x1b[201~rm');`); const s = await sent();
    return expect(s.indexOf('\x1b[201~') === s.length - 6, `sent ${JSON.stringify(s)}`);
  }],
  'wide-characters': ['Korean, Japanese, Chinese and emoji take two columns', async () => {
    const got = {}; for (const t of ['한', '日', '你', '😀', '✅']) { await write(`\x1b[2J\x1b[H${t}`); got[t] = (await cursor())[0]; }
    return same(got, { '한': 2, '日': 2, '你': 2, '😀': 2, '✅': 2 });
  }],
  'joined-emoji': ['Joined emoji, flags and accents keep every part', async () => {
    const t = '👩‍👩‍👧 🇰🇷 ❤️ ẹ́'; await write(t); const widths = {};
    const s = (await screen())[0]; for (const g of ['👩‍👩‍👧', '🇰🇷', '❤️']) { await write(`\x1b[2J\x1b[H${g}`); widths[g] = (await cursor())[0]; }
    return expect(s === t, `read back ${JSON.stringify(s)}; columns ${JSON.stringify(widths)}`);
  }],
  'agent-replay': ['Recorded Claude Code and Codex sessions end on the right screen', async () => {
    const found = {};
    for (const [file, wanted] of [['codex-linux', ['🇰🇷 주석이 포함된 Fibonacci 파일을', '🇯🇵 コメント付きのFibonacciファイルを', 'Radix (LSD)           O(d(n + k))']], ['claude-windows', ['정렬 알고리즘은 데이터를 순서대로 배열하는', '│ Heap sort      │ O(n log n) │']]]) {
      const { cols, rows, events } = JSON.parse(fs.readFileSync(path.join(__dirname, 'recordings', `${file}.json`), 'utf8'));
      await js(`e.reset(); e.resize(${cols}, ${rows}); await trial.settle();`);
      for (let i = 0; i < events.length; i += 40) await write(events.slice(i, i + 40).map(x => x[1]).join(''));
      const seen = (await screen()).join('\n');
      for (const w of wanted) found[w] = seen.includes(w);
    }
    const missing = Object.keys(found).filter(w => !found[w]);
    return expect(missing.length === 0, `not on screen as written: ${JSON.stringify(missing)}`);
  }],
  'empty-cells': ['Skipped columns read as spaces', async () => { await write('a\x1b[5Gb'); return same((await screen())[0], 'a   b'); }],
  'empty-write': ['An empty write is harmless', async () => { const r = await js(`try { (e.term.write ?? e.write).call(e.term, ''); return 'ok'; } catch (x) { return String(x); }`); return same(r, 'ok'); }],
  'screen-title': ['tmux and screen titles do not print as text', async () => { await write('\x1bktitle\x1b\\after'); return same((await screen())[0], 'after'); }],
  'alternate-screen': ['Leaving a full-screen program restores the screen', async () => {
    await write('before\r\n$ '); await write('\x1b[?1049h\x1b[2J\x1b[HFULL'); const inside = (await screen())[0]; await write('\x1b[?1049l');
    return same([inside, ...(await screen()).slice(0, 2).map(l => l.trimEnd()), await cursor()], ['FULL', 'before', '$', [2, 1]]);
  }],
  'scrollback-size': ['Keeps about 2,500 lines of history', async () => {
    await write(Array.from({ length: 4000 }, (_, i) => `line ${i}`).join('\r\n')); const n = await js('return e.lineCount();');
    return expect(n > 2250 && n < 3000, `${n} lines kept`);
  }],
  'scrolled-stays': ['New output does not move a reader who scrolled up', async () => {
    await write(Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\r\n')); await wheel(10, 10, -600);
    const top = () => js(`return e.topLine();`); const a = await top(); await write('\r\nnew 1\r\nnew 2'); const b = await top();
    return expect(a !== 'line 176' && a === b, `top line was ${JSON.stringify(a)}, then ${JSON.stringify(b)}`);
  }],
  'typing-returns': ['Typing returns a scrolled terminal to the bottom', async () => {
    await write(Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\r\n')); await wheel(10, 10, -600); const a = await js('return e.topLine();'); await key('x'); await sleep(120); const b = await js('return e.topLine();');
    return expect(a !== b && b === 'line 176', `top line was ${JSON.stringify(a)}, then ${JSON.stringify(b)}`);
  }],
  'reflow': ['A long line survives narrowing and widening', async () => {
    const t = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' '); await write(`${t}\r\n$ `);
    await js('e.resize(33, 24); await trial.settle(); e.resize(100, 24); await trial.settle();'); await sleep(60);
    const s = await js('return e.allText();'); const joined = s.map(l => l.padEnd(100)).slice(0, 3).join('').trimEnd();
    return expect(joined.startsWith(t), `read ${JSON.stringify(s.slice(0, 4))}`);
  }],
  'reflow-cursor': ['The cursor stays on the prompt after widening', async () => {
    await js('e.resize(40, 24); await trial.settle();'); await write(`$ ${'x'.repeat(60)}`); await js('e.resize(100, 24); await trial.settle();'); await sleep(60);
    const c = await cursor(); const s = (await screen())[0]; await write('END'); const after = (await screen()).slice(0, 2);
    // xterm.js leaves the cursor's own line wrapped for the shell to redraw; joining it is fine too.
    return expect(after.join('') === `$ ${'x'.repeat(60)}END`, `cursor ${c}, row ${JSON.stringify(s)}, then ${JSON.stringify(after)}`);
  }],
  'select-drag': ['Dragging selects the text under it', async () => { await write('alpha beta gamma'); await drag([6, 0], [10, 0]); return same((await js('return e.selection();')).trim(), 'beta'); }],
  'select-wide': ['Selecting wide characters is exact', async () => { await write('가나다라 end'); await drag([2, 0], [6, 0]); return same((await js('return e.selection();')).trim(), '나다'); }],
  'select-word': ['Double-click selects a word', async () => { await write('alpha beta gamma'); await click(7, 0); await mouse('mousePressed', 7, 0, { clickCount: 2, buttons: 1 }); await mouse('mouseReleased', 7, 0, { clickCount: 2 }); await sleep(80); return same(await js('return e.selection();'), 'beta'); }],
  'select-cursor-row': ['A cleared selection on the cursor row disappears', async () => {
    await write('alpha beta gamma'); const before = await lit(6, 0, 4, 1); await drag([6, 0], [10, 0]); await click(40, 12); await sleep(200); const after = await lit(6, 0, 4, 1);
    return expect(Math.abs(before - after) < 0.03, `cells lit ${before.toFixed(2)} before, ${after.toFixed(2)} after`);
  }],
  'link-osc8': ['Clicking a marked link opens it', async () => {
    await write('\x1b]8;;https://example.com/a\x1b\\here\x1b]8;;\x1b\\'); await click(1, 0); await click(1, 0, { modifiers: MAC ? 4 : 2 }); await sleep(100);
    const l = await js('return [...e.log.links, ...window.opened];'); return expect(l.some(u => u.includes('https://example.com/a')), `opened ${JSON.stringify(l)}`);
  }],
  'link-text': ['Clicking a plain address opens it', async () => {
    await write('see https://example.com/b now'); await mouse('mouseMoved', 8, 0, { button: 'none' }); await sleep(150); await click(8, 0); await click(8, 0, { modifiers: MAC ? 4 : 2 }); await sleep(100);
    const l = await js('return [...e.log.links, ...window.opened];'); return expect(l.some(u => u.includes('https://example.com/b')), `opened ${JSON.stringify(l)}`);
  }],
  'search': ['Find reaches scrollback and wrapped lines', async () => {
    expect(XTERM_API, 'no search in this engine');
    await write(`needle one\r\n${'z'.repeat(76)}needle two\r\n${'\r\n'.repeat(100)}`);
    const r = await js(`const n = []; e.search.onDidChangeResults(x => n.push(x.resultCount)); const d = { matchBackground: '#ffff00', activeMatchBackground: '#ff9900', matchOverviewRuler: '#ffff00', activeMatchColorOverviewRuler: '#ff9900' }; const ok = e.search.findNext('needle', { decorations: d }); await trial.sleep(400); return [ok, n.at(-1)];`);
    return same(r, [true, 2]);
  }],
  'search-huge-line': ['Find over a 500,000-character line is quick', async () => {
    expect(XTERM_API, 'no search in this engine');
    await js(`await new Promise(r => e.write('q'.repeat(190000), r)); await trial.settle();`);
    const ms = await js(`const s = performance.now(); e.search.findNext('nomatch'); return performance.now() - s;`);
    return expect(ms < 500, `${Math.round(ms)} ms for a ${190000}-character line`);
  }],
  'search-clears': ['Find highlights go when the screen is reset', async () => {
    expect(XTERM_API, 'no search in this engine');
    await write('needle\r\nneedle\r\n');
    const n = await js(`e.search.findNext('needle', { decorations: { matchBackground: '#ffff00', activeMatchBackground: '#ff9900', matchOverviewRuler: '#ffff00', activeMatchColorOverviewRuler: '#ff9900' } }); await trial.sleep(300); e.reset(); await trial.settle(); e.search.clearDecorations(); await trial.sleep(100); return [...e.term._core._decorationService.decorations].length;`);
    return same(n, 0, 'highlights left');
  }],
  'search-trim': ['Find highlights follow their line as history is trimmed', async () => {
    expect(XTERM_API, 'no search in this engine');
    await write(`${Array.from({ length: 2400 }, (_, i) => `line ${i}`).join('\r\n')}\r\nneedle here`);
    const r = await js(`e.search.findNext('needle', { decorations: { matchBackground: '#ffff00', activeMatchBackground: '#ff9900', matchOverviewRuler: '#ffff00', activeMatchColorOverviewRuler: '#ff9900' } }); await trial.sleep(300); await new Promise(r => e.write('\\r\\nmore'.repeat(600), r)); await trial.settle(); const d = [...e.term._core._decorationService.decorations][0]; return d ? e.term.buffer.active.getLine(d.marker.line)?.translateToString(true) ?? null : 'no highlight';`);
    return same(r, 'needle here', 'highlighted line');
  }],
  'line-bounds': ['Reading past the last line gives nothing', async () => { expect(XTERM_API, 'not the xterm.js API'); await write('a\r\nb'); return same(await js('return [e.term.buffer.active.getLine(99999) === undefined, e.term.buffer.active.getLine(-1) === undefined];'), [true, true]); }],
  'mouse-click': ['A program that asks for the mouse gets clicks', async () => { await write('\x1b[?1000h\x1b[?1006h'); await click(5, 3); return same(await sent(), '\x1b[<0;6;4M\x1b[<0;6;4m'); }],
  'mouse-wheel': ['A program that asks for the mouse gets the wheel', async () => { await write('\x1b[?1000h\x1b[?1006h'); await wheel(5, 3, 120); const s = await sent(); return expect(/^(\x1b\[<65;6;4M)+$/.test(s), `sent ${JSON.stringify(s)}`); }],
  'mouse-drag': ['A program that asks for drags gets them', async () => { await write('\x1b[?1002h\x1b[?1006h'); await drag([5, 3], [9, 3]); const s = await sent(); return expect(s.startsWith('\x1b[<0;6;4M') && s.includes('\x1b[<32;10;4M') && s.endsWith('\x1b[<0;10;4m'), `sent ${JSON.stringify(s)}`); }],
  'mouse-hidden': ['A hidden terminal never reports a broken position', async () => {
    await write('\x1b[?1003h\x1b[?1006h'); await js(`const c = e.box.querySelector('.xterm-screen') ?? e.box.querySelector('canvas'); e.box.style.display = 'none'; for (const t of ['mousedown', 'mouseup', 'mousemove']) c.dispatchEvent(new MouseEvent(t, { bubbles: true, button: 0, clientX: 50, clientY: 50 })); e.box.style.display = '';`);
    const s = await sent(); return expect(!/NaN|Infinity|undefined/.test(s), `sent ${JSON.stringify(s)}`);
  }],
  'wheel-pager': ['The wheel scrolls less and man', async () => { await write('\x1b[?1049h'); await wheel(5, 5, 120); const s = await sent(); return expect(/^(\x1b\[B|\x1bOB)+$/.test(s), `sent ${JSON.stringify(s)}`); }],
  'kitty-query': ['Kitty keyboard support is announced', async () => { await write('\x1b[>1u\x1b[?u'); return same(await sent(), '\x1b[?1u'); }],
  'kitty-shift-enter': ['Shift+Enter is told apart from Enter', async () => { await write('\x1b[>1u'); await key('Enter', ['shift']); const s = await sent(); return expect(['\x1b[13;2u', '\x1b[13;2;13u', '\x1b\r'].includes(s), `sent ${JSON.stringify(s)}`); }],
  'cyrillic-ctrl-c': ['Ctrl+C interrupts on a Russian keyboard', async () => {
    await key('с', ['ctrl'], 'KeyC', 67); const plain = await sent(); await write('\x1b[>1u'); await key('с', ['ctrl'], 'KeyC', 67); const kitty = await sent();
    return expect(plain === '\x03' && /^\x1b\[(1089::)?99;5u$/.test(kitty), `sent ${JSON.stringify(plain)}, in kitty mode ${JSON.stringify(kitty)}`);
  }],
  'replies': ['Programs get answers about the terminal', async () => {
    await write('\x1b[3;5H\x1b[6n'); const pos = await sent(); await write('\x1b[c'); const da = await sent(); await write('\x1b]11;?\x1b\\'); const bg = await sent(); await write('\x1b[?2026$p'); const sync = await sent();
    return expect(pos === '\x1b[3;5R' && /^\x1b\[\?[\d;]+c$/.test(da) && /^\x1b\]11;rgb:1111\/1818\/2727/.test(bg) && sync === '\x1b[?2026;2$y', `position ${JSON.stringify(pos)}, device ${JSON.stringify(da)}, background ${JSON.stringify(bg)}, synchronized output ${JSON.stringify(sync)}`);
  }],
  'focus-reports': ['A program that asks is told about focus', async () => { await write('\x1b[?1004h'); await sent(); await js(`document.activeElement.blur(); await trial.sleep(30); e.focus(); await trial.sleep(30);`); return same(await sent(), '\x1b[O\x1b[I'); }],
  'focus-kept': ['Opening another terminal leaves the keyboard where it was', async () => { const r = await js(`const i = document.createElement('input'); document.body.append(i); i.focus(); await trial.open('${ENGINE}', { cols: 40, rows: 5 }); await trial.sleep(200); return document.activeElement === i;`); return same(r, true, 'focus stayed'); }],
  'theme-change': ['A theme change repaints what is already there', async () => {
    await write('\x1b[41m    \x1b[0m'); await js(`e.setTheme('light'); await trial.sleep(250);`); const b = (await pixels(20, 10, 1, 1)).get(3, 3); const r = (await pixels(1, 0, 1, 1)).get(3, 6);
    return expect(near(b, [255, 255, 255], 3) && near(r, [220, 38, 38], 6), `background ${b}, red cell ${r}; expected 255,255,255 and 220,38,38`);
  }],
  'colours-set-by-program': ['A program can change a palette colour', async () => { await write('\x1b]4;1;rgb:00/ff/00\x1b\\\x1b[41m    \x1b[0m'); await sleep(150); const r = (await pixels(1, 0, 1, 1)).get(3, 6); return expect(near(r, [0, 255, 0], 40), `cell is ${r}, expected 0,255,0`); }],
  'cursor-shape': ['A program can change the cursor to a bar', async () => { const before = await lit(0, 0, 1, 1); await write('\x1b[6 q'); await sleep(150); const after = await lit(0, 0, 1, 1); return expect(before > 0.8 && after > 0.01 && after < 0.4, `cursor covers ${Math.round(before * 100)}% of the cell, then ${Math.round(after * 100)}%`); }],
  'screen-reader': ['Screen reader mode exposes the text', async () => { await write('read me aloud'); await sleep(1800); const t = await js(`return [...e.box.querySelectorAll('.xterm-accessibility, [role=list], [role=log], [aria-live]')].map(n => n.textContent).join(' ') + ' ' + [...e.box.querySelectorAll('textarea')].map(n => n.value).join(' ');`); return expect(t.includes('read me aloud'), `exposed ${JSON.stringify(t.slice(0, 60))}`); }, { screenReader: true }],
  'powerline': ['Prompt symbols are drawn in one column', async () => { await write('\x1b[?25lx'); await sleep(200); const on = await lit(0, 0, 1, 1); const c = (await cursor())[0]; return expect(on > 0.2 && c === 2, `${Math.round(on * 100)}% of the cell drawn, cursor at ${c}`); }],
  'images': ['An inline image is shown', async () => {
    const png = nativeImage.createFromBitmap(Buffer.alloc(40 * 40 * 4, Buffer.from([0, 0, 255, 255])), { width: 40, height: 40 }).toPNG();
    await write(`\x1b[?25l\x1b]1337;File=inline=1;size=${png.length};width=40px;height=40px:${png.toString('base64')}\x07`); await sleep(500); const p = (await pixels(1, 0, 1, 1)).get(2, 8); return expect(near(p, [255, 0, 0], 20), `pixel ${p}, expected 255,0,0`);
  }],
  'title': ['The window title reaches the app', async () => { const t = await js(`const t = []; e.term.onTitleChange?.(x => t.push(x)); await new Promise(r => e.write('\\x1b]0;my title\\x07', r)); await trial.settle(); return t;`); return same(t, ['my title']); }],
  'custom-sequences': ["Pane's own sequence handlers still run", async () => { const t = await js(`if (!e.term.parser) return 'no parser hooks'; const t = []; e.term.parser.registerOscHandler(7777, d => { t.push(d); return true; }); await new Promise(r => e.write('\\x1b]7777;hi\\x07', r)); return t;`); return same(t, ['hi']); }],
  'reset-reuse': ["Pane's refresh (reset, then write the saved screen) works", async () => {
    await write(Array.from({ length: 60 }, (_, i) => `old ${i}`).join('\r\n')); await js('e.reset(); await trial.settle();'); await write('\x1b[1mfresh\x1b[0m\r\n$ '); const s = (await screen()).map(l => l.trimEnd()); const n = await js('return e.lineCount();');
    return same([s[0], s[1], s[2], n], ['fresh', '$', '', 24]);
  }],
  'hide-resize-show': ['A terminal resized while hidden comes back right', async () => {
    await write('visible text'); await js(`e.box.style.display = 'none'; await trial.settle(); e.resize(60, 20); await new Promise(r => e.write('\\r\\nwhile hidden', r)); e.box.style.display = ''; await trial.sleep(300);`);
    const s = (await screen()).slice(0, 2); const on = await lit(0, 1, 12, 1); return expect(s[0] === 'visible text' && s[1] === 'while hidden' && on > 0.05, `${JSON.stringify(s)}, ${Math.round(on * 100)}% drawn`);
  }],
  'many-writes': ['Four terminals survive ten seconds of mixed output and resizes', async () => {
    const r = await js(`
      for (let i = 0; i < 3; i++) await trial.open('${ENGINE}', { cols: 60, rows: 10 });
      const w = Object.keys(trial.WORKLOADS).filter(k => k !== 'wrapped').map(k => trial.WORKLOADS[k](200000)); const end = performance.now() + 10000; let n = 0;
      try { while (performance.now() < end) { for (const t of trial.engines) { t.write(w[n++ % w.length].slice(0, 60000)); if (n % 7 === 0) t.resize(40 + n % 90, 8 + n % 20); } await trial.sleep(12); } } catch (x) { return String(x); }
      await trial.sleep(500); return thrown[0] ?? 'ok';`);
    return same(r, 'ok');
  }],
};
if (SCALE) {
  for (const id of Object.keys(CHECKS)) delete CHECKS[id];
  CHECKS[`scale-${SCALE}-blocks`] = [`At ${SCALE * 100}% scaling, filled cells join without seams`, async () => {
    await write('\x1b[?25l\x1b[38;2;255;255;255m' + Array.from({ length: 6 }, () => '█'.repeat(20)).join('\r\n')); await sleep(250); const p = await pixels(1, 1, 16, 4); let bad = 0;
    for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) if (!near(p.get(x, y), [255, 255, 255], 12)) bad++;
    return expect(bad === 0, `${bad} of ${p.width * p.height} pixels are not filled`);
  }];
  CHECKS[`scale-${SCALE}-lines`] = [`At ${SCALE * 100}% scaling, box lines are unbroken`, async () => {
    await write('\x1b[?25l\x1b[38;2;255;255;255m' + Array.from({ length: 6 }, () => '│    │').join('\r\n')); await sleep(250); const p = await pixels(0, 1, 1, 4); let gaps = 0;
    for (let y = 0; y < p.height; y++) { let m = 0; for (let x = 0; x < p.width; x++) m = Math.max(m, p.get(x, y)[0]); if (m < 110) gaps++; }
    return expect(gaps === 0, `${gaps} of ${p.height} pixel rows have a gap`);
  }];
}

app.whenReady().then(async () => {
  const results = {};
  for (const [id, [title, run, options]] of Object.entries(CHECKS)) {
    if (ONLY && !ONLY.includes(id)) continue;
    let result;
    try {
      await fresh(options);
      const detail = await Promise.race([run(), sleep(40_000).then(() => { throw new Error('no answer after 40 seconds'); })]);
      result = { pass: true, detail: String(detail) };
    } catch (error) { result = { pass: false, detail: String(error.message ?? error) }; }
    if (SHOTS) try { const { data } = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, `${id}-${ENGINE}.png`), Buffer.from(data, 'base64')); } catch { /* the page is gone */ }
    results[id] = { title, ...result, pageErrors: pageErrors.slice(0, 3) };
    console.log(result.pass ? 'pass' : 'FAIL', id, result.pass ? '' : result.detail.slice(0, 260));
  }
  // With --only, the rest of an earlier run is kept.
  if (ONLY && fs.existsSync(OUT)) { const old = JSON.parse(fs.readFileSync(OUT, 'utf8')).results; for (const id of Object.keys(old)) results[id] ??= old[id]; }
  fs.writeFileSync(OUT, JSON.stringify({ engine: ENGINE, platform: process.platform, electron: process.versions.electron, startedAt: new Date().toISOString(), results }, null, 1));
  win?.destroy();
  app.on('quit', () => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* swept later */ } });
  app.quit();
});
app.on('window-all-closed', () => {});

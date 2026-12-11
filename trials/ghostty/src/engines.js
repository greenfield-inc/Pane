// Every engine behind one interface, so the measurements never know which one they drive.
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { SerializeAddon } from '@xterm/addon-serialize';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { createPaneTerminal } from '../../../frontend/src/utils/paneTerminal';
import { loadTerminalCapabilities } from '../../../frontend/src/utils/terminalCapabilities';
import { resolveTerminalActionBindings } from '../../../shared/utils/keyboardBindings';
import { terminalKeyPlatform, terminalKeyboardSettings } from '../../../shared/terminal/terminalKeyPolicy';
import { attachGhostty } from './ghostty-engine.js';
import { loadGhostty, wasmBytes } from './libghostty.js';

export const FONT_FAMILY = '"Geist Mono", "Symbols Nerd Font Mono", monospace';
export const THEMES = {
  dark: {
    background: '#111827', foreground: '#f3f4f6', cursor: '#818cf8', selectionBackground: '#374151',
    black: '#111827', red: '#f87171', green: '#4ade80', yellow: '#facc15', blue: '#60a5fa', magenta: '#c084fc', cyan: '#22d3ee', white: '#f3f4f6',
    brightBlack: '#6b7280', brightRed: '#fca5a5', brightGreen: '#86efac', brightYellow: '#fde047', brightBlue: '#93c5fd', brightMagenta: '#d8b4fe', brightCyan: '#67e8f9', brightWhite: '#ffffff',
  },
  light: {
    background: '#ffffff', foreground: '#1e2026', cursor: '#6366f1', selectionBackground: '#c7d2fe',
    black: '#1e2026', red: '#dc2626', green: '#16a34a', yellow: '#ca8a04', blue: '#2563eb', magenta: '#9333ea', cyan: '#0891b2', white: '#f9fafb',
    brightBlack: '#6b7280', brightRed: '#ef4444', brightGreen: '#22c55e', brightYellow: '#eab308', brightBlue: '#3b82f6', brightMagenta: '#a855f7', brightCyan: '#06b6d4', brightWhite: '#f3f4f6',
  },
};
const SCROLLBACK = 2500;
const platform = navigator.platform.startsWith('Mac') ? 'mac' : navigator.platform.startsWith('Win') ? 'windows' : 'linux';

/** Pane's terminal as TerminalPanel.tsx builds it, minus the app around it. */
async function createXterm(container, options, ghostty) {
  const dataListeners = [];
  const log = { links: [], copies: [] };
  const send = data => dataListeners.forEach(listener => listener(data));
  const keyboard = terminalKeyboardSettings({ kittyKeyboardEnabled: true }, platform);
  const bindings = resolveTerminalActionBindings({}, terminalKeyPlatform(platform));
  let term;
  term = createPaneTerminal({
    cols: options.cols, rows: options.rows,
    fontSize: options.fontSize, fontFamily: FONT_FAMILY, theme: THEMES.dark, scrollback: SCROLLBACK,
    cursorBlink: false, cursorStyle: 'block', cursorWidth: 1, cursorInactiveStyle: 'outline',
    allowTransparency: false, scrollOnUserInput: true, scrollSensitivity: 1, altClickMovesCursor: true,
    drawBoldTextInBrightColors: true, rescaleOverlappingGlyphs: true, minimumContrastRatio: 3,
    screenReaderMode: options.screenReader ?? false,
    linkHandler: { activate: (_event, uri) => log.links.push(`osc8:${uri}`) },
  }, keyboard, {
    platform, registry: null, bindings: () => bindings,
    state: () => ({ shortcutsEnabled: true, isTuiActive: term?.buffer.active.type === 'alternate', isCliPanel: false, findOpen: false }),
    copySelection: text => log.copies.push(text),
    paste: () => { window.trial?.requestPaste(); return true; },
    clear: () => term.clear(),
    sendInput: send,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(container);
  term.loadAddon(new WebLinksAddon((_event, uri) => log.links.push(`text:${uri}`)));
  const serialize = new SerializeAddon();
  term.loadAddon(serialize);
  const search = new SearchAddon({ highlightLimit: 1000 });
  term.loadAddon(search);
  await loadTerminalCapabilities(term, { label: 'trial', images: true });
  const webgl = new WebglAddon();
  term.loadAddon(webgl);
  let engine = null;
  if (ghostty) {
    await loadGhostty('ghostty-vt.wasm', 'ghostty-write-pty.wasm');
    engine = attachGhostty(term, { scrollback: SCROLLBACK, theme: THEMES.dark, windowsPty: options.windowsPty, graphemes: options.graphemes });
  }
  term.onData(send);
  term.onBinary(send);
  return {
    term, log, search, serialize, ghostty: engine, fit: () => fit.fit(),
    get cols() { return term.cols; }, get rows() { return term.rows; },
    write: (data, done) => term.write(data, done),
    resize: (cols, rows) => term.resize(cols, rows),
    reset: () => term.reset(),
    onData: listener => dataListeners.push(listener),
    onPaint: listener => term.onRender(listener),
    focus: () => term.focus(),
    paste: text => term.paste(text),
    setTheme: name => { term.options.theme = THEMES[name]; engine?.setTheme(THEMES[name]); },
    scrollLines: n => term.scrollLines(n),
    selection: () => term.getSelection(),
    // The screen as text, trailing spaces trimmed, from the top of the active screen.
    screen: () => {
      const b = term.buffer.active;
      return Array.from({ length: term.rows }, (_, y) => b.getLine(b.baseY + y)?.translateToString(true) ?? '');
    },
    allText: () => {
      const b = term.buffer.active;
      return Array.from({ length: b.length }, (_, y) => b.getLine(y)?.translateToString(true) ?? '');
    },
    topLine: () => term.buffer.active.getLine(term.buffer.active.viewportY)?.translateToString(true) ?? '',
    lineCount: () => term.buffer.active.length, // without reading the lines, which would fill the adapter's cache
    cursor: () => [term.buffer.active.cursorX, term.buffer.active.cursorY],
    cell: () => { const c = term._core._renderService.dimensions.css.cell; return { width: c.width, height: c.height }; },
    wasmBytes: () => (ghostty ? wasmBytes() : 0),
    dispose: () => { engine?.dispose(); try { term.dispose(); } catch { /* addons may already be gone */ } },
  };
}

async function createGhosttyWeb(container, options, next) {
  const lib = next ? await import('ghostty-web-next') : await import('ghostty-web');
  const log = { links: [], copies: [] };
  await lib.init();
  const dataListeners = [];
  const paintListeners = [];
  const term = new lib.Terminal({
    cols: options.cols, rows: options.rows, fontSize: options.fontSize, fontFamily: FONT_FAMILY,
    theme: THEMES.dark, // Documented as lines, read as bytes (coder/ghostty-web#140): this many bytes hold about 2,500 rows.
    scrollback: options.scrollback ?? 4_000_000, cursorBlink: false, cursorStyle: 'block',
  });
  term.open(container);
  term.onData(data => dataListeners.forEach(listener => listener(data)));
  // Its loop calls render() on every animation frame, so a paint counts only when it has new output to show.
  const renderer = term.renderer;
  const render = renderer.render.bind(renderer);
  let pending = false;
  renderer.render = (...args) => {
    render(...args);
    if (!pending) return;
    pending = false;
    paintListeners.forEach(listener => listener());
  };
  const line = (buffer, y) => buffer.getLine(y)?.translateToString(true) ?? '';
  return {
    term, log, ghostty: null,
    get cols() { return term.cols; }, get rows() { return term.rows; },
    write: (data, done) => { if (data.length) term.write(data); pending = true; if (done) done(); },
    resize: (cols, rows) => { term.resize(cols, rows); pending = true; },
    reset: () => term.reset(),
    onData: listener => dataListeners.push(listener),
    onPaint: listener => paintListeners.push(listener),
    focus: () => term.focus(),
    paste: text => term.paste(text),
    setTheme: name => { term.options.theme = THEMES[name]; },
    scrollLines: n => term.scrollLines(n),
    selection: () => term.getSelection(),
    screen: () => { const b = term.buffer.active; return Array.from({ length: term.rows }, (_, y) => line(b, b.baseY + y)); },
    allText: () => { const b = term.buffer.active; return Array.from({ length: b.length }, (_, y) => line(b, y)); },
    topLine: () => { const b = term.buffer.active; return line(b, b.length - term.rows - Math.round(term.getViewportY())); },
    lineCount: () => term.buffer.active.length,
    cursor: () => [term.buffer.active.cursorX, term.buffer.active.cursorY],
    cell: () => ({ width: renderer.charWidth, height: renderer.charHeight }),
    wasmBytes: () => term.ghostty?.memory?.buffer.byteLength ?? 0,
    dispose: () => term.dispose(),
  };
}

async function createT3(container, options) {
  const { GhosttyTerminalSurface } = await import('t3-surface');
  const log = { links: [], copies: [] };
  const dataListeners = [];
  const paintListeners = [];
  const color = css => ({ r: parseInt(css.slice(1, 3), 16), g: parseInt(css.slice(3, 5), 16), b: parseInt(css.slice(5, 7), 16) });
  const toTheme = t => ({
    foreground: color(t.foreground), background: color(t.background), cursor: color(t.cursor), selectionBackground: t.selectionBackground,
    palette: ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'].map(n => color(t[n])),
  });
  const send = data => dataListeners.forEach(listener => listener(data));
  container.style.width = '3000px';
  container.style.height = '2000px';
  const surface = await GhosttyTerminalSurface.create(container, {
    theme: toTheme(THEMES.dark), font: { family: 'Geist Mono', size: options.fontSize },
    onData: send, onBinary: send, onReply: send, onResize() {}, onSelectionChange() {}, beforeKey: () => true,
    onLinkActivate: text => log.links.push(`text:${text}`),
  });
  const size = (cols, rows) => {
    container.style.width = `${cols * surface.metrics.width + 8.5}px`;
    container.style.height = `${rows * surface.metrics.height + 8.5}px`;
    surface.fit();
  };
  size(options.cols, options.rows);
  let pending = false;
  const { render } = Object.getPrototypeOf(surface);
  if (render) surface.render = (...args) => { render.apply(surface, args); if (pending) { pending = false; paintListeners.forEach(l => l()); } };
  const rowText = row => row.cells.map(c => (c.wide === 2 ? '' : c.text || ' ')).join('').trimEnd();
  const screen = () => surface.core.snapshot().rowData.map(rowText);
  return {
    term: surface, log, ghostty: null, inset: 8, // T3 Code pads its canvas
    get cols() { return surface.cols; }, get rows() { return surface.rows; },
    write: (data, done) => { surface.write(data); pending = true; if (done) done(); },
    resize: (cols, rows) => { size(cols, rows); pending = true; },
    reset: () => surface.resetAndWrite(''),
    onData: listener => dataListeners.push(listener),
    onPaint: listener => paintListeners.push(listener),
    focus: () => surface.focus(),
    paste: text => send(surface.core.encodePaste(text)),
    setTheme: name => surface.setTheme(toTheme(THEMES[name])),
    scrollLines: n => { surface.core.scroll(n); surface.forceFullRender = true; surface.scheduleRender?.(); },
    selection: () => surface.getSelection(),
    screen, allText: screen,
    topLine: () => screen()[0],
    lineCount: () => surface.core.snapshot().scrollbar?.total ?? screen().length,
    cursor: () => { const s = surface.core.snapshot(); return [s.cursorX, s.cursorY]; },
    cell: () => ({ width: surface.metrics.width, height: surface.metrics.height }),
    wasmBytes: () => 0,
    dispose: () => surface.dispose(),
  };
}

export function createEngine(kind, container, options) {
  const full = { cols: 120, rows: 40, fontSize: 14, windowsPty: platform === 'windows', ...options };
  if (kind === 'xterm') return createXterm(container, full, false);
  if (kind === 'ghostty-webgl') return createXterm(container, full, true);
  // Mode 2027: a flag or joined emoji takes two columns, as the agents count it. Ghostty's library leaves it off.
  if (kind === 'ghostty-webgl-2027') return createXterm(container, { ...full, graphemes: true }, true);
  if (kind === 'ghostty-web') return createGhosttyWeb(container, full, false);
  if (kind === 'ghostty-web-next') return createGhosttyWeb(container, full, true);
  if (kind === 't3') return createT3(container, full);
  throw new Error(`unknown engine ${kind}`);
}

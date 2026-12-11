// Candidate 1: libghostty-vt parses the output and owns the screen, scrollback, modes and replies.
// xterm.js keeps its WebGL renderer, textarea, IME, selection, links, search and screen-reader code,
// and reads Ghostty's rows through a stand-in for its own line list.
import { VtTerminal, exportsOf, mem, opaque, check } from './libghostty.js';

const WRITE_SLICE_MS = 12; // xterm.js's own WriteBuffer yields after this long
const decoder = new TextDecoder();

export function attachGhostty(term, { scrollback, theme, windowsPty = false, graphemes = false }) {
  const x = exportsOf();
  const core = term._core;
  const buffers = core._bufferService.buffers;
  const modes = core.coreService;
  const mouse = core.mouseStateService;
  const links = core._oscLinkService;
  const ExtendedAttrs = buffers.normal.getNullCell().extended.constructor;
  const stats = { rowsRead: 0, updates: 0, readMs: 0, parseMs: 0 };

  const vt = new VtTerminal({
    cols: term.cols, rows: term.rows, scrollback, theme, windowsPty, graphemes,
    onReply: data => modes.triggerDataEvent(data),
  });
  const state = opaque(slot => x.ghostty_render_state_new(0, slot));
  const iterator = x.ghostty_wasm_alloc_opaque();
  check(x.ghostty_render_state_row_iterator_new(0, iterator), 'row iterator');
  const cells = x.ghostty_wasm_alloc_opaque();
  check(x.ghostty_render_state_row_cells_new(0, cells), 'row cells');
  const out = x.ghostty_wasm_alloc(64);
  const textCap = 1024;
  const text = x.ghostty_wasm_alloc(textCap);

  let bar = { total: term.rows, offset: 0, len: term.rows };
  let cursorX = 0;
  let cursorY = 0;
  let stale = false;        // the render state is behind the terminal
  let generation = 0;       // bumped by every write, drops rows read from scrollback
  let dirtyFrom = Infinity; // rows changed since the last painted frame
  let dirtyTo = -1;
  let rows = [];
  let history = new Map();
  let historyGeneration = -1;

  const blank = () => buffers.normal.getBlankLine(buffers.normal.getNullCell());
  const makeRows = () => { rows = Array.from({ length: term.rows }, blank); };
  makeRows();
  const touch = (from, to) => { dirtyFrom = Math.min(dirtyFrom, from); dirtyTo = Math.max(dirtyTo, to); };

  // Style ids belong to one page, and a row lies in one page, so the cache lives for one row.
  const styleIds = [];
  const styleFg = [];
  const styleBg = [];
  const styleExt = [];
  let styleCount = 0;
  const colour = (u8, p) => {
    const tag = u8[p];
    if (tag === 0) return 0;
    if (tag === 1) return (u8[p + 1] < 16 ? 0x1000000 : 0x2000000) | u8[p + 1];
    return 0x3000000 | (u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3];
  };
  function loadStyle(id, p) {
    const { u8, dv } = mem();
    const flags = dv.getUint16(p + 12, true);
    const underline = (flags >> 8) & 7;
    let fg = colour(u8, p);
    let bg = colour(u8, p + 4);
    let ext = 0;
    if (flags & 1) fg |= 0x8000000;
    if (flags & 2) bg |= 0x4000000;
    if (flags & 4) bg |= 0x8000000;
    if (flags & 8) fg |= 0x20000000;
    if (flags & 16) fg |= 0x4000000;
    if (flags & 32) fg |= 0x40000000;
    if (flags & 64) fg |= 0x80000000;
    if (flags & 128) bg |= 0x40000000;
    if (underline) {
      fg |= 0x10000000;
      const underlineColour = colour(u8, p + 8);
      if (underline > 1 || underlineColour) { ext = (underline << 26) | underlineColour; bg |= 0x10000000; }
    }
    styleIds[styleCount] = id;
    styleFg[styleCount] = fg;
    styleBg[styleCount] = bg;
    styleExt[styleCount] = ext;
    return styleCount++;
  }

  const linkId = (readUri) => {
    const uri = readUri();
    return uri ? links.registerLink({ uri, id: uri }) : 0;
  };

  /** Writes one Ghostty row into an xterm BufferLine. `access` reads what the packed cell only points at. */
  function fillLine(line, ptr, length, access) {
    const data = line._data;
    const cols = Math.min(length, line.length);
    styleCount = 0;
    let previous = -1;
    let slot = 0;
    line._invalidateStringCache();
    for (let i = 0; i < cols; i++) {
      const { u32 } = mem();
      const at = (ptr >> 2) + i * 2;
      const lo = u32[at];
      const hi = u32[at + 1];
      const tag = lo & 3;
      const value = (lo >>> 2) & 0xffffff;
      const wide = (hi >>> 10) & 3;
      const styleId = (lo >>> 26) | ((hi & 0x3ff) << 6);
      let content = (wide === 1 ? 2 : wide === 2 ? 0 : 1) << 22;
      let fg = 0;
      let bg = 0;
      if (styleId !== 0) {
        if (styleId !== previous) {
          slot = -1;
          for (let s = 0; s < styleCount; s++) if (styleIds[s] === styleId) { slot = s; break; }
          if (slot < 0) slot = loadStyle(styleId, access.style(i));
          previous = styleId;
        }
        fg = styleFg[slot];
        bg = styleBg[slot];
        if (styleExt[slot]) line._extendedAttrs[i] = new ExtendedAttrs(styleExt[slot], 0);
      }
      if (tag === 0) content |= value;
      else if (tag === 1) { line._combined[i] = access.graphemes(i); content |= 0x200000 | value; }
      else if (tag === 2) bg = (bg & 0xfc000000) | ((value & 0xff) < 16 ? 0x1000000 : 0x2000000) | (value & 0xff);
      else bg = (bg & 0xfc000000) | 0x3000000 | ((value & 0xff) << 16) | (value & 0xff00) | ((value >>> 16) & 0xff);
      if ((hi >>> 13) & 1) {
        const extended = new ExtendedAttrs(styleId !== 0 ? styleExt[slot] : 0, 0);
        extended.urlId = linkId(() => access.link(i));
        line._extendedAttrs[i] = extended;
        bg |= 0x10000000;
      }
      data[i * 3] = content;
      data[i * 3 + 1] = fg;
      data[i * 3 + 2] = bg;
    }
  }

  const uriOf = ref => {
    if (x.ghostty_grid_ref_hyperlink_uri(ref, text, textCap, out + 32) !== 0) return '';
    const { u8, u32 } = mem();
    return decoder.decode(u8.slice(text, text + u32[(out + 32) >> 2]));
  };

  let viewportRow = 0;
  let cellsLoaded = false;
  const viewportAccess = {
    select(i) {
      if (!cellsLoaded) { x.ghostty_render_state_row_get(mem().u32[iterator >> 2], 3, cells); cellsLoaded = true; }
      const handle = mem().u32[cells >> 2];
      x.ghostty_render_state_row_cells_select(handle, i);
      return handle;
    },
    style(i) { x.ghostty_render_state_row_cells_get(this.select(i), 2, out); return out; },
    graphemes(i) {
      const handle = this.select(i);
      const { u32 } = mem();
      u32[(out + 32) >> 2] = text;
      u32[(out + 36) >> 2] = textCap;
      x.ghostty_render_state_row_cells_get(handle, 9, out + 32);
      const m = mem();
      return decoder.decode(m.u8.slice(text, text + m.u32[(out + 40) >> 2]));
    },
    link(i) { return vt.gridRef(i, bar.offset + viewportRow, out + 48) ? uriOf(out + 48) : ''; },
  };

  /** Brings the mirrored viewport up to date. Cheap when nothing changed. */
  function refreshViewport() {
    if (!stale) return;
    stale = false;
    const started = performance.now();
    check(x.ghostty_render_state_update(state, vt.handle), 'render state');
    x.ghostty_render_state_get(state, 3, out);
    if (mem().u32[out >> 2] !== 0) {
      x.ghostty_render_state_get(state, 4, iterator);
      const handle = mem().u32[iterator >> 2];
      while (x.ghostty_render_state_row_iterator_next_dirty(handle, out + 16)) {
        viewportRow = mem().dv.getUint16(out + 16, true);
        if (viewportRow >= rows.length) break;
        cellsLoaded = false;
        x.ghostty_render_state_row_get(handle, 5, out);
        let m = mem();
        const ptr = m.u32[out >> 2];
        const length = m.u32[(out >> 2) + 1];
        const line = rows[viewportRow];
        fillLine(line, ptr, length, viewportAccess);
        x.ghostty_render_state_row_get(handle, 2, out);
        m = mem();
        const raw = m.dv.getBigUint64(out, true);
        x.ghostty_row_get(raw, 2, out);
        line.isWrapped = mem().u8[out] !== 0;
        touch(viewportRow, viewportRow);
        stats.rowsRead += 1;
      }
      x.ghostty_render_state_clean(state);
    }
    stats.updates += 1;
    stats.readMs += performance.now() - started;
  }

  const refCell = x.ghostty_wasm_alloc(8 * 1024);
  const historyAccess = row => ({
    style(i) { vt.gridRef(i, row, out + 48); x.ghostty_grid_ref_style(out + 48, out); return out; },
    graphemes(i) {
      vt.gridRef(i, row, out + 48);
      x.ghostty_grid_ref_graphemes(out + 48, text, textCap / 4, out + 32);
      const m = mem();
      return String.fromCodePoint(...m.u32.slice(text >> 2, (text >> 2) + m.u32[(out + 32) >> 2]));
    },
    link(i) { return vt.gridRef(i, row, out + 48) ? uriOf(out + 48) : ''; },
  });
  function readHistory(row) {
    if (historyGeneration !== generation) { history.clear(); historyGeneration = generation; }
    let line = history.get(row);
    if (line) return line;
    line = blank();
    for (let i = 0; i < term.cols; i++) {
      if (!vt.gridRef(i, row, out + 48)) return undefined;
      x.ghostty_grid_ref_cell(out + 48, refCell + i * 8);
    }
    fillLine(line, refCell, term.cols, historyAccess(row));
    vt.gridRef(0, row, out + 48);
    x.ghostty_grid_ref_row(out + 48, out);
    x.ghostty_row_get(mem().dv.getBigUint64(out, true), 2, out);
    line.isWrapped = mem().u8[out] !== 0;
    history.set(row, line);
    return line;
  }

  const shimLines = original => ({
    onDelete: original.onDelete, onInsert: original.onInsert, onTrim: original.onTrim,
    onDeleteEmitter: original.onDeleteEmitter, onInsertEmitter: original.onInsertEmitter, onTrimEmitter: original.onTrimEmitter,
    get length() { return bar.total; },
    set length(_value) {},
    get maxLength() { return term.rows + scrollback; },
    set maxLength(_value) {},
    get isFull() { return false; },
    get(row) {
      if (row < 0 || row >= bar.total) return undefined;
      if (row >= bar.offset && row < bar.offset + rows.length) { refreshViewport(); return rows[row - bar.offset]; }
      return readHistory(row);
    },
    set() {}, push() {}, pop() {}, splice() {}, recycle: blank, trimStart() {}, shiftElements() {},
  });
  for (const buffer of [buffers.normal, buffers.alt]) {
    const lines = shimLines(buffer.lines);
    Object.defineProperties(buffer, {
      lines: { get: () => lines, set() {} },
      ybase: { get: () => bar.total - bar.len, set() {} },
      ydisp: { get: () => bar.offset, set: scrollTo },
      x: { get: () => cursorX, set() {} },
      y: { get: () => cursorY, set() {} },
    });
    buffer.clear = () => {};
    buffer.fillViewportRows = () => {};
    buffer.resize = () => {};
  }

  function scrollTo(row) {
    if (row === bar.offset) return;
    if (row >= bar.total - bar.len) vt.scrollToBottom(); else vt.scrollToRow(row);
    bar = vt.scrollbar();
    stale = true;
    touch(0, term.rows - 1);
  }

  const setMode = (name, value) => { modes.decPrivateModes[name] = value; };
  function syncState() {
    const before = bar;
    bar = vt.scrollbar();
    const alt = vt.u32(6) === 1;
    if (alt !== (buffers.active === buffers.alt)) {
      if (alt) buffers.activateAltBuffer(); else buffers.activateNormalBuffer();
      touch(0, term.rows - 1);
    }
    const y = vt.u16(4);
    const x0 = vt.u16(3);
    if (y !== cursorY || x0 !== cursorX) { touch(Math.min(y, cursorY), Math.max(y, cursorY)); cursorX = x0; cursorY = y; }
    modes.isCursorInitialized = true;
    modes.isCursorHidden = !vt.mode(25);
    setMode('applicationCursorKeys', vt.mode(1));
    setMode('applicationKeypad', vt.mode(66));
    setMode('bracketedPasteMode', vt.mode(2004));
    setMode('sendFocus', vt.mode(1004));
    setMode('synchronizedOutput', vt.mode(2026));
    setMode('win32InputMode', Boolean(term.options.vtExtensions?.win32InputMode) && vt.mode(9001));
    modes.kittyKeyboard.flags = term.options.vtExtensions?.kittyKeyboard ? vt.u32(8) & 0xff : 0;
    const protocol = vt.bool(11)
      ? (vt.mode(1003) ? 'ANY' : vt.mode(1002) ? 'DRAG' : vt.mode(1000) ? 'VT200' : 'X10') : 'NONE';
    if (mouse.activeProtocol !== protocol) mouse.activeProtocol = protocol;
    const encoding = vt.mode(1016) ? 'SGR_PIXELS' : vt.mode(1006) ? 'SGR' : 'DEFAULT';
    if (mouse.activeEncoding !== encoding) mouse.activeEncoding = encoding;
    if (before.offset !== bar.offset || before.total !== bar.total) core._bufferService._onScroll.fire(bar.offset);
  }

  let frame = 0;
  const renderService = core._renderService;
  function paint() {
    frame = 0;
    if (renderService._isPaused) { renderService._needsFullRefresh = true; return; }
    if (modes.decPrivateModes.synchronizedOutput) { renderService.refreshRows(0, term.rows - 1); return; }
    refreshViewport();
    if (dirtyTo < 0) return;
    const from = dirtyFrom;
    const to = Math.min(dirtyTo, term.rows - 1);
    dirtyFrom = Infinity;
    dirtyTo = -1;
    renderService.refreshRows(from, to, true);
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };

  const queue = [];
  let head = 0;
  let timer = 0;
  function drain() {
    timer = 0;
    const started = performance.now();
    const done = [];
    while (head < queue.length) {
      const [data, callback] = queue[head++];
      vt.write(data);
      if (callback) done.push(callback);
      if (performance.now() - started >= WRITE_SLICE_MS) break;
    }
    generation += 1;
    stale = true;
    syncState();
    stats.parseMs += performance.now() - started;
    schedule();
    for (const callback of done) callback();
    core._onWriteParsed.fire();
    if (head < queue.length) timer = setTimeout(drain, 0);
    else { queue.length = 0; head = 0; }
  }
  // Like xterm.js: the first write after a key is parsed at once, the rest wait for a timer.
  let typed = false;
  modes.onUserInput(() => { typed = true; });
  function write(data, callback) {
    queue.push([data, callback]);
    if (timer) return;
    if (typed) { typed = false; drain(); return; }
    timer = setTimeout(drain, 0);
  }
  function flush() { if (timer) { clearTimeout(timer); while (head < queue.length) drain(); } }

  core.write = write;
  const cellSize = () => { const d = renderService.dimensions.css.cell; return [d.width || 10, d.height || 20]; };
  buffers.resize = (cols, rowCount) => {
    flush();
    vt.resize(cols, rowCount, ...cellSize());
    makeRows();
    generation += 1;
    stale = true;
    bar = vt.scrollbar();
    cursorX = vt.u16(3);
    cursorY = vt.u16(4);
    touch(0, rowCount - 1);
  };
  buffers.reset = () => {}; // would replace both buffers, and with them the stand-in line lists
  const coreReset = core.reset.bind(core);
  core.reset = () => { vt.reset(); generation += 1; stale = true; makeRows(); coreReset(); syncState(); schedule(); };
  core.clear = () => { write('\x1b[H\x1b[2J\x1b[3J'); };
  term.onResize(() => { x.ghostty_render_state_get(state, 3, out); schedule(); });

  const dispose = () => {
    if (frame) cancelAnimationFrame(frame);
    if (timer) clearTimeout(timer);
    x.ghostty_render_state_row_cells_free(x.ghostty_wasm_take_opaque(cells));
    x.ghostty_render_state_row_iterator_free(x.ghostty_wasm_take_opaque(iterator));
    x.ghostty_wasm_free_opaque(cells);
    x.ghostty_wasm_free_opaque(iterator);
    x.ghostty_render_state_free(state);
    x.ghostty_wasm_free(out, 64);
    x.ghostty_wasm_free(text, textCap);
    x.ghostty_wasm_free(refCell, 8 * 1024);
    vt.dispose();
  };
  return { vt, stats, dispose, setTheme: next => { vt.setTheme(next); stale = true; touch(0, term.rows - 1); schedule(); } };
}

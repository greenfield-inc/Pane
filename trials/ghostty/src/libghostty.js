// Thin binding to the official libghostty-vt wasm: one shared instance, as one page would use it.
let x; // exports
let layouts;
let table;
const ptyWriters = new Map(); // terminal handle -> (string) => void
let writePtyIndex = 0;
let buffer = null;
let u8, u32, dv;
const dec = new TextDecoder('utf-8', { ignoreBOM: true });
const enc = new TextEncoder();

export function mem() {
  if (u8 === undefined || u8.byteLength === 0 || buffer !== x.memory.buffer) {
    buffer = x.memory.buffer;
    u8 = new Uint8Array(buffer);
    u32 = new Uint32Array(buffer);
    dv = new DataView(buffer);
  }
  return { u8, u32, dv };
}

export async function loadGhostty(wasmUrl, trampolineUrl) {
  if (x) return x;
  const bytes = async url => new Uint8Array(await (await fetch(url)).arrayBuffer());
  x = (await WebAssembly.instantiate(await bytes(wasmUrl), {})).instance.exports;
  const p = x.ghostty_type_json();
  const m = mem().u8;
  let end = p;
  while (m[end]) end += 1;
  layouts = JSON.parse(dec.decode(m.subarray(p, end))).types;
  // Terminal replies (DA, DSR, colour and keyboard queries) come out through a C callback. T3 Code's
  // 137-byte trampoline turns that into a JS call.
  table = x.__indirect_function_table;
  const trampoline = (await WebAssembly.instantiate(await bytes(trampolineUrl), {
    env: {
      t3_write_pty: (terminal, _userdata, ptr, len) => {
        const write = ptyWriters.get(terminal);
        if (write && len) write(dec.decode(mem().u8.slice(ptr, ptr + len)));
      },
    },
  })).instance.exports.ghostty_write_pty;
  writePtyIndex = table.length;
  table.grow(1);
  table.set(writePtyIndex, trampoline);
  return x;
}

export const wasmBytes = () => (x ? x.memory.buffer.byteLength : 0);
export const exportsOf = () => x;
export const layoutOf = name => layouts[name];

export function check(result, what) {
  if (result !== 0) throw new Error(`${what}: libghostty-vt error ${result}`);
}

export function opaque(create) {
  const slot = x.ghostty_wasm_alloc_opaque();
  check(create(slot), 'create');
  const handle = x.ghostty_wasm_take_opaque(slot);
  x.ghostty_wasm_free_opaque(slot);
  return handle;
}

const rgb = css => {
  const h = css.replace('#', '');
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
};

const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];

/** One terminal: the parser, the screen and its scrollback. */
export class VtTerminal {
  constructor({ cols, rows, scrollback, theme, onReply, windowsPty = false, graphemes = false }) {
    this.handle = opaque(slot => x.ghostty_terminal_new(0, slot, cols, rows));
    this.scratch = x.ghostty_wasm_alloc(64);
    this.inputCap = 0;
    this.input = 0;
    this.setU32(28, 0xffffffff); // no byte limit: lines decide, as in xterm.js
    this.setU32(29, scrollback);
    if (windowsPty) this.setBool(41, false); // RESIZE_PULL_SCROLLBACK: ConPTY keeps its own screen
    if (graphemes) { // mode 2027 as the default, so a reset keeps it
      const { dv } = mem();
      dv.setUint16(this.scratch, 2027, true);
      dv.setUint8(this.scratch + 2, 1);
      check(x.ghostty_terminal_set(this.handle, 34, this.scratch), 'grapheme mode');
    }
    this.setTheme(theme);
    ptyWriters.set(this.handle, onReply);
    x.ghostty_terminal_set(this.handle, 2, writePtyIndex);
    this.resize(cols, rows, 10, 20);
  }

  setU32(option, value) {
    mem().dv.setUint32(this.scratch, value, true);
    check(x.ghostty_terminal_set(this.handle, option, this.scratch), `set ${option}`);
  }

  setBool(option, value) {
    mem().u8[this.scratch] = value ? 1 : 0;
    check(x.ghostty_terminal_set(this.handle, option, this.scratch), `set ${option}`);
  }

  setTheme(theme) {
    for (const [option, css] of [[12, theme.foreground], [13, theme.background], [14, theme.cursor]]) {
      if (!css) continue;
      mem().u8.set(rgb(css), this.scratch);
      x.ghostty_terminal_set(this.handle, option, this.scratch);
    }
    const palette = x.ghostty_wasm_alloc(768);
    check(x.ghostty_terminal_get(this.handle, 25, palette), 'palette');
    const names = [...ANSI, ...ANSI.map(n => `bright${n[0].toUpperCase()}${n.slice(1)}`)];
    names.forEach((name, i) => theme[name] && mem().u8.set(rgb(theme[name]), palette + i * 3));
    x.ghostty_terminal_set(this.handle, 15, palette);
    x.ghostty_wasm_free(palette, 768);
  }

  /** Parses output. Strings are encoded first, which is what a Pane integration would pay. */
  write(data) {
    const need = typeof data === 'string' ? data.length * 3 : data.length;
    if (need > this.inputCap) {
      if (this.input) x.ghostty_wasm_free(this.input, this.inputCap);
      this.inputCap = Math.max(need, 65536);
      this.input = x.ghostty_wasm_alloc(this.inputCap);
      if (!this.input) throw new Error('libghostty-vt: out of memory');
    }
    const target = mem().u8.subarray(this.input, this.input + this.inputCap);
    let length;
    if (typeof data === 'string') length = enc.encodeInto(data, target).written;
    else { target.set(data); length = data.length; }
    x.ghostty_terminal_vt_write(this.handle, this.input, length);
  }

  resize(cols, rows, cellWidth, cellHeight) {
    check(x.ghostty_terminal_resize(this.handle, cols, rows, Math.max(1, Math.round(cellWidth)), Math.max(1, Math.round(cellHeight))), 'resize');
  }

  reset() { x.ghostty_terminal_reset(this.handle); }

  mode(number) {
    const { dv } = mem();
    dv.setUint16(this.scratch, number, true);
    dv.setUint8(this.scratch + 2, 0);
    return x.ghostty_terminal_get(this.handle, 37, this.scratch) === 0 && mem().u8[this.scratch + 2] !== 0;
  }

  u16(data) { x.ghostty_terminal_get(this.handle, data, this.scratch); return mem().dv.getUint16(this.scratch, true); }
  u32(data) { mem().dv.setUint32(this.scratch, 0, true); x.ghostty_terminal_get(this.handle, data, this.scratch); return mem().dv.getUint32(this.scratch, true); }
  bool(data) { mem().u8[this.scratch] = 0; x.ghostty_terminal_get(this.handle, data, this.scratch); return mem().u8[this.scratch] !== 0; }

  scrollbar() {
    x.ghostty_terminal_get(this.handle, 9, this.scratch);
    const { dv } = mem();
    const p = this.scratch;
    return { total: dv.getUint32(p, true), offset: dv.getUint32(p + 8, true), len: dv.getUint32(p + 16, true) };
  }

  scrollToRow(row) {
    const { dv } = mem();
    dv.setUint32(this.scratch, 3, true);
    dv.setUint32(this.scratch + 8, row, true);
    x.ghostty_terminal_scroll_viewport(this.handle, this.scratch);
  }

  scrollToBottom() {
    mem().dv.setUint32(this.scratch, 1, true);
    x.ghostty_terminal_scroll_viewport(this.handle, this.scratch);
  }

  /** Grid reference for a row counted from the top of scrollback; written at `out`. */
  gridRef(col, row, out) {
    const { dv } = mem();
    dv.setUint32(this.scratch, 2, true);
    dv.setUint16(this.scratch + 8, col, true);
    dv.setUint32(this.scratch + 12, row, true);
    return x.ghostty_terminal_grid_ref(this.handle, this.scratch, out) === 0;
  }

  dispose() {
    ptyWriters.delete(this.handle);
    if (this.input) x.ghostty_wasm_free(this.input, this.inputCap);
    x.ghostty_wasm_free(this.scratch, 64);
    x.ghostty_terminal_free(this.handle);
    this.handle = 0;
  }
}

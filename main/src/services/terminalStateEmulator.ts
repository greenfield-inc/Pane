import { SerializeAddon } from '@xterm/addon-serialize';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal } from '@xterm/headless';
import { ProgramStatusRecords, type ProgramStatus } from './agentStatus/programStatus';
import { DEVICE_ATTRIBUTES_REPLY, DEVICE_STATUS_REPLY, SECONDARY_DEVICE_ATTRIBUTES_REPLY } from '../ptyHost/bundledConpty';

const HEADLESS_SCROLLBACK_LINES = 2500;

// Activation and its delayed check both read the screen. Serializing 2500 rows is
// the costliest step, so keep the last few serializations until their emulators change.
const RESTORE_CACHE_LIMIT = 4;
const restoreCache = new Map<TerminalStateEmulator, { includeScrollback: boolean; serialized: string }>();

/** Which cells a screen read keeps: all of them, typed (non-ghost) cells, or only ghost cells. */
type ScreenTextCells = keyof ScreenTexts;

/** One reading of the screen for each kind of cell. */
interface ScreenTexts {
  all: string;
  typed: string;
  ghost: string;
}

type BufferCell = ReturnType<Terminal['buffer']['active']['getNullCell']>;
type BufferLine = NonNullable<ReturnType<Terminal['buffer']['active']['getLine']>>;

// Frame and prompt glyphs agents draw in grey (Claude's composer rules, and
// its `❯` while it works) are structure, not placeholder text.
const STRUCTURAL_GLYPH = /^[─-╿❯›»>▌]$/u;

/**
 * A cell agent TUIs draw as placeholder or suggestion text rather than input:
 * dim (SGR 2), or a mid-grey foreground. Claude Code 2.1.283 draws its
 * composer placeholder and prompt suggestions dim, and hints, queued messages
 * and its busy `❯` in theme grey (#999999 dark; #666666 light, 241-246 on 256
 * colours, bright black on 16); Codex draws its placeholders dim. Typed input
 * uses the default foreground.
 */
function isGhostCell(cell: BufferCell): boolean {
  if (cell.isDim()) return true;
  return isGreyForeground(cell) && !STRUCTURAL_GLYPH.test(cell.getChars());
}

function isGreyForeground(cell: BufferCell): boolean {
  if (cell.isFgDefault()) return false;
  const color = cell.getFgColor();
  if (cell.isFgPalette()) return color === 8 || (color >= 240 && color <= 250);
  if (!cell.isFgRGB()) return false;
  const red = (color >> 16) & 0xff;
  const green = (color >> 8) & 0xff;
  const blue = color & 0xff;
  const spread = Math.max(red, green, blue) - Math.min(red, green, blue);
  const level = (red + green + blue) / 3;
  return spread <= 24 && level >= 0x60 && level <= 0xb8;
}

/**
 * Whether a row whose text is `textLength` long must be read cell by cell: it
 * holds a ghost cell, or a zero-width cell that is not the second half of a
 * wide one. Each cell gives at least one character, so the scan ends with the text.
 */
function needsCellRead(line: BufferLine, textLength: number, cell: BufferCell): boolean {
  let column = 0;
  for (let read = 0; read < textLength && column < line.length; read += 1) {
    line.getCell(column, cell);
    const width = cell.getWidth();
    if (width === 0 || isGhostCell(cell)) return true;
    column += width;
  }
  return false;
}

/** Join screen rows, without the blank ones at the end. */
function joinRows(rows: string[]): string {
  let end = rows.length;
  while (end > 0 && rows[end - 1] === '') end -= 1;
  return rows.slice(0, end).join('\n');
}

/**
 * Maintains an xterm-compatible terminal model for state restoration and
 * local-control screen reads. PTY output parsing is asynchronous, so callers
 * that need a coherent snapshot must await waitForIdle first. The app runs
 * these on the emulator thread (terminalEmulatorHost.ts), not the main thread.
 */
export class TerminalStateEmulator {
  private readonly terminal: Terminal;
  private readonly serializeAddon = new SerializeAddon();
  private pendingWrites = 0;
  private idleResolvers: Array<() => void> = [];
  private disposed = false;
  private finalIsAlternateScreen = false;
  private finalScrollbackFull = false;
  private finalSerializedBuffer = '';
  private finalScreenText = '';
  private finalScrollbackText = '';
  private currentTitle = '';
  private currentProgress = '';
  private win32InputMode = false;
  private mouseEncoding: 1006 | 1016 | undefined;
  private readonly programStatus = new ProgramStatusRecords();
  private shellPrompt?: ReturnType<Terminal['registerMarker']>;
  // A program that reports over OSC 7501 has its OSC 9;4 progress ignored until a full reset, as the spec asks.
  private programStatusReported = false;
  /** Called when a program asks whether this terminal reads OSC 7501 (`OSC 7501 ; ? ST`). */
  onProgramStatusQuery: (() => void) | undefined;
  /**
   * Called with this terminal's answer when a program, or the bundled Windows
   * ConPTY, asks for device attributes (`CSI c`) or the cursor position
   * (`CSI 6 n`). See ptyHost/bundledConpty.ts for who sends the answer.
   */
  onConsoleQuery: ((answer: string) => void) | undefined;
  /** Called with the body of each OSC 7577 resume report; the owner of the terminal's token verifies it. */
  onProgramResumeReport: ((body: string) => void) | undefined;

  constructor(cols: number, rows: number) {
    this.terminal = new Terminal({
      cols,
      rows,
      scrollback: HEADLESS_SCROLLBACK_LINES,
      allowProposedApi: true,
    });
    this.terminal.loadAddon(this.serializeAddon);
    // Match the renderer's cell widths. This model backs terminal restore,
    // runpane's screen reads, and agent status detection, so if it measures a
    // wide emoji as one cell while the renderer measures two, every one of
    // those drifts from what the user is actually looking at.
    this.terminal.loadAddon(new Unicode11Addon());
    this.terminal.unicode.activeVersion = '11';
    // The headless 6.0 model/serializer does not know DECSET 9001. Retain it
    // explicitly so a renderer reset or remount does not lose ConPTY's request.
    // The serializer also omits SGR/SGR-pixel mouse encoding; preserve xterm's
    // active encoding separately from its serialized mouse tracking protocol.
    for (const [final, enabled] of [['h', true], ['l', false]] as const) {
      this.terminal.parser.registerCsiHandler({ prefix: '?', final }, (params) => {
        for (const param of params) {
          if (param === 9001) this.win32InputMode = enabled;
          // xterm has one active encoding: the last SET wins, while either
          // RESET returns to DEFAULT, even when resetting the other encoding.
          if (param === 1006 || param === 1016) this.mouseEncoding = enabled ? param : undefined;
        }
        return false;
      });
    }
    this.terminal.parser.registerEscHandler({ final: 'c' }, () => {
      this.win32InputMode = false;
      this.mouseEncoding = undefined;
      this.programStatus.reset();
      this.programStatusReported = false;
      return false;
    });
    this.terminal.parser.registerCsiHandler({ intermediates: '!', final: 'p' }, () => {
      this.win32InputMode = false;
      return false;
    });
    // The requests the ConPTY built into Windows answers itself: device
    // attributes (CSI c, CSI > c), device status (CSI 5 n) and the cursor
    // position (CSI 6 n, CSI ? 6 n). This model sees them in order with an
    // OSC 7501 query and knows the cursor with no renderer attached, so its
    // owner can answer them all in the order they were asked.
    const firstParamIsZero = (params: (number | number[])[]) => params.length <= 1 && (params[0] ?? 0) === 0;
    this.terminal.parser.registerCsiHandler({ final: 'c' }, (params) => {
      if (firstParamIsZero(params)) this.onConsoleQuery?.(DEVICE_ATTRIBUTES_REPLY);
      return false;
    });
    this.terminal.parser.registerCsiHandler({ prefix: '>', final: 'c' }, (params) => {
      if (firstParamIsZero(params)) this.onConsoleQuery?.(SECONDARY_DEVICE_ATTRIBUTES_REPLY);
      return false;
    });
    const cursorReport = (prefix: string) => {
      const { cursorX, cursorY } = this.terminal.buffer.active;
      return `\x1b[${prefix}${cursorY + 1};${cursorX + 1}R`;
    };
    this.terminal.parser.registerCsiHandler({ final: 'n' }, (params) => {
      if (params.length === 1 && params[0] === 5) this.onConsoleQuery?.(DEVICE_STATUS_REPLY);
      if (params.length === 1 && params[0] === 6) this.onConsoleQuery?.(cursorReport(''));
      return false;
    });
    this.terminal.parser.registerCsiHandler({ prefix: '?', final: 'n' }, (params) => {
      if (params.length === 1 && params[0] === 6) this.onConsoleQuery?.(cursorReport('?'));
      return false;
    });
    // Capture OSC window/icon title (OSC 0 / OSC 2) — agents encode live status
    // (spinner, "Action Required") into it, which the status detector reads.
    this.terminal.onTitleChange((title) => {
      this.currentTitle = title;
    });
    // Capture OSC 9;4 progress payloads (e.g. "4;0") where terminals emit them.
    this.terminal.parser.registerOscHandler(9, (data) => {
      this.currentProgress = data;
      return false; // allow other handlers to also process
    });
    // OSC 7501: programs report their own status (agentStatus/programStatus.ts).
    this.terminal.parser.registerOscHandler(7501, (data) => {
      if (data.trim() === '?') this.onProgramStatusQuery?.();
      else if (this.programStatus.report(data)) this.programStatusReported = true;
      return true;
    });
    // OSC 7577: a program reports the command that resumes it (programResume/programResume.ts).
    // The body `?` is reserved and ignored.
    this.terminal.parser.registerOscHandler(7577, (data) => {
      if (data !== '?') this.onProgramResumeReport?.(data);
      return true;
    });
    // OSC 133 A: a new shell prompt began, so running programs have ended.
    this.terminal.parser.registerOscHandler(133, (data) => {
      if (data.startsWith('A')) {
        this.programStatus.dropRunning();
        this.shellPrompt?.dispose();
        this.shellPrompt = this.terminal.registerMarker();
      }
      return false;
    });
  }

  /** The latest OSC 133 A prompt moves with the normal buffer as the screen scrolls. */
  get shellPromptRow(): number | undefined {
    if (this.disposed || !this.shellPrompt || this.shellPrompt.isDisposed || this.isAlternateScreen) return undefined;
    const row = this.shellPrompt.line - this.terminal.buffer.active.viewportY;
    return row >= 0 ? row : undefined;
  }

  write(data: string): void {
    if (!data || this.disposed) return;

    restoreCache.delete(this);
    this.pendingWrites += 1;
    this.terminal.write(data, () => {
      if (this.disposed) return;
      this.pendingWrites -= 1;
      if (this.pendingWrites === 0) {
        const resolvers = this.idleResolvers;
        this.idleResolvers = [];
        for (const resolve of resolvers) resolve();
      }
    });
  }

  waitForIdle(): Promise<void> {
    if (this.pendingWrites === 0) return Promise.resolve();
    return new Promise(resolve => this.idleResolvers.push(resolve));
  }

  resize(cols: number, rows: number): void {
    if (this.disposed || (cols === this.terminal.cols && rows === this.terminal.rows)) return;
    restoreCache.delete(this);
    this.terminal.resize(cols, rows);
  }

  get isAlternateScreen(): boolean {
    return this.disposed
      ? this.finalIsAlternateScreen
      : this.terminal.buffer.active.type === 'alternate';
  }

  /**
   * Serialize the visible normal buffer and, when active, the alternate buffer.
   * Pass includeScrollback to also serialize normal-buffer scrollback history —
   * the restore source for normal buffers, since this model rendered every PTY
   * byte and therefore contains no repaint duplication.
   */
  serializeForRestore(includeScrollback = false): string {
    if (this.disposed) return this.finalSerializedBuffer;
    const cached = restoreCache.get(this);
    restoreCache.delete(this);
    const serialized = cached?.includeScrollback === includeScrollback
      ? cached.serialized
      : this.serializeAddon.serialize({
          scrollback: includeScrollback ? HEADLESS_SCROLLBACK_LINES : 0,
        }) + (this.win32InputMode ? '\x1b[?9001h' : '')
          // Append after buffer activation and serialized tracking modes.
          + (this.mouseEncoding ? `\x1b[?${this.mouseEncoding}h` : '');
    // Only a fully parsed buffer is safe to reuse; mid-parse reads are partial.
    if (this.pendingWrites === 0) restoreCache.set(this, { includeScrollback, serialized });
    const oldest = restoreCache.size > RESTORE_CACHE_LIMIT ? restoreCache.keys().next().value : undefined;
    if (oldest) restoreCache.delete(oldest);
    return serialized;
  }

  /**
   * Return plain text for the currently visible viewport. `cells: 'typed'`
   * blanks ghost cells (dim or placeholder grey, see isGhostCell), which agent
   * TUIs use for placeholder hints and suggestions in their composer;
   * `cells: 'ghost'` keeps only those cells, row for row.
   */
  getScreenText({ cells = 'all' }: { cells?: ScreenTextCells } = {}): string {
    return this.getScreenTexts()[cells];
  }

  /** Every `getScreenText` reading of the viewport, from one pass over its cells. */
  getScreenTexts(): ScreenTexts {
    if (this.disposed) return { all: this.finalScreenText, typed: this.finalScreenText, ghost: '' };

    const buffer = this.terminal.buffer.active;
    const cell = buffer.getNullCell();
    const all: string[] = [];
    const typed: string[] = [];
    const ghost: string[] = [];

    for (let index = buffer.viewportY; index < buffer.viewportY + this.terminal.rows; index += 1) {
      const line = buffer.getLine(index);
      const text = line?.translateToString(true) ?? '';
      all.push(text);
      if (!line || !needsCellRead(line, text.length, cell)) {
        typed.push(text.trimEnd());
        ghost.push('');
        continue;
      }
      let typedText = '';
      let ghostText = '';
      for (let column = 0; column < line.length; column += 1) {
        line.getCell(column, cell);
        const width = cell.getWidth();
        if (width === 0) continue;
        const chars = cell.getChars() || ' ';
        const blank = ' '.repeat(width);
        const isGhost = isGhostCell(cell);
        typedText += isGhost ? blank : chars;
        ghostText += isGhost ? chars : blank;
      }
      typed.push(typedText.trimEnd());
      ghost.push(ghostText.trimEnd());
    }

    return { all: joinRows(all), typed: joinRows(typed), ghost: joinRows(ghost) };
  }

  /**
   * Return plain text for the buffer's scrollback history plus the current
   * viewport, optionally limited to the last `maxLines` rows. This model
   * rendered every PTY byte with cursor motions applied in place, so the text
   * is free of the overlapping-fragment corruption that plagues an ANSI-stripped
   * raw append log (spinners, progress bars, TUI status lines that repaint via
   * cursor moves rather than carriage returns). With `joinWrapped`, a line the
   * terminal wrapped reads as the one line its program printed.
   */
  getScrollbackText(maxLines?: number, joinWrapped = false): string {
    if (maxLines !== undefined && (!Number.isSafeInteger(maxLines) || maxLines < 0)) {
      throw new RangeError('maxLines must be a non-negative safe integer');
    }

    if (this.disposed) {
      const lines = this.finalScrollbackText.split('\n');
      return lines.slice(Math.max(0, lines.length - (maxLines ?? lines.length))).join('\n');
    }

    // Read up from the last row, so a bounded read costs `maxLines` rows and not the whole history.
    const buffer = this.terminal.buffer.active;
    const newestFirst: string[] = [];
    let wrappedText = '';
    for (let index = buffer.length - 1; index >= 0 && newestFirst.length < (maxLines ?? Infinity); index -= 1) {
      const row = buffer.getLine(index);
      const continued = joinWrapped && buffer.getLine(index + 1)?.isWrapped === true;
      const text = (row?.translateToString(!continued) ?? '') + wrappedText;
      if (joinWrapped && row?.isWrapped && index > 0) {
        wrappedText = text;
        continue;
      }
      wrappedText = '';
      // Skip the blank rows below the cursor so `maxLines` counts real content.
      if (text !== '' || newestFirst.length > 0) newestFirst.push(text);
    }
    return newestFirst.reverse().join('\n');
  }

  /** Latest OSC window/icon title, preserved after dispose. */
  getOscTitle(): string {
    return this.currentTitle;
  }

  /**
   * Latest OSC 9;4 progress payload (e.g. "4;0"), preserved after dispose.
   * Empty once the program has reported over OSC 7501, until a full reset.
   */
  getOscProgress(): string {
    return this.programStatusReported ? '' : this.currentProgress;
  }

  /** The most urgent OSC 7501 record, preserved after dispose. */
  getProgramStatus(): ProgramStatus | undefined {
    return this.programStatus.current();
  }

  /**
   * End OSC 7501 records the terminal saw outlive their program: `running`
   * when the program exited (working, blocked and idle go), `finished` when
   * the person came back to the terminal (done and error go).
   */
  dropProgramStatus(which: 'running' | 'finished'): void {
    if (which === 'running') this.programStatus.dropRunning();
    else this.programStatus.dropFinished();
  }

  /** Every row is in use, so earlier lines may have been dropped to make room. */
  get scrollbackFull(): boolean {
    return this.disposed ? this.finalScrollbackFull : this.terminal.buffer.normal.length >= this.terminal.rows + HEADLESS_SCROLLBACK_LINES;
  }

  clearScrollback(): void {
    restoreCache.delete(this);
    this.terminal.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.finalIsAlternateScreen = this.isAlternateScreen;
    this.finalScrollbackFull = this.scrollbackFull;
    // Preserve scrollback for reads that resume after natural exit or shutdown.
    // Explicit destruction drains and saves the model before disposal.
    this.finalSerializedBuffer = this.serializeForRestore(true);
    restoreCache.delete(this);
    this.finalScreenText = this.getScreenText();
    this.finalScrollbackText = this.getScrollbackText();
    this.disposed = true;
    this.terminal.dispose();
    const resolvers = this.idleResolvers;
    this.idleResolvers = [];
    this.pendingWrites = 0;
    for (const resolve of resolvers) resolve();
  }
}

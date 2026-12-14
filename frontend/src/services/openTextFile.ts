import { mergeText } from '../../../shared/utils/mergeText';
import { withEndingsOf, toLf } from '../../../shared/utils/lineEndings';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import type { KeptVersion, TextReadResult, TextWriteRequest, TextWriteResult } from '../../../shared/types/textFile';

/** How this window reaches one file on the computer that has it. */
export interface TextFileHost {
  read(writer: string): Promise<TextReadResult>;
  write(request: Pick<TextWriteRequest, 'content' | 'base' | 'writer' | 'recreate'>): Promise<TextWriteResult>;
  closeKept(id: number): Promise<void>;
}

export interface OpenTextFileOptions {
  host: TextFileHost;
  /** Names this file's unsaved text in this browser's storage. */
  draftKey: string;
  /** How long after the last key a save starts; null saves only when asked. */
  autosaveMs: number | null;
  /** Names the computer with the file, which can become known after the file is open. */
  machine: () => string | null;
}

export interface OpenTextState {
  /** The text in the editor (LF). */
  content: string;
  unsaved: boolean;
  saving: boolean;
  /** Why the text is not in the file. It is safe here until it is. */
  problem: { message: string; missing?: boolean } | null;
  /** Text that is not in the file and can be brought in. */
  kept: KeptVersion | null;
}

const RETRY_MS = 5000;
const DRAFT_PREFIX = 'pane:unsaved-text:';
const unsavedTextSchema = boundary.object({ base: boundary.string, content: boundary.string });
let opened = 0;

/**
 * One text file open in an editor, which other programs may be changing. Its saves and reads run one
 * at a time, each from the text the last one left in the file, so what is typed meanwhile and what
 * another program wrote both stay. It outlives its editor: a save in flight finishes by itself.
 */
export class OpenTextFile {
  private state: OpenTextState;
  /** The file's text as this editor last knew it. */
  private base: string;
  private raw: string;
  private savesSafely: boolean;
  private readonly listeners = new Set<() => void>();
  private turn: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** Reads the file and opens it. Answers the read itself when there is no text to edit. */
  static async open(options: OpenTextFileOptions): Promise<OpenTextFile | TextReadResult> {
    const writer = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${opened += 1}`;
    const read = await options.host.read(writer);
    const left = readDraft(options.draftKey) ?? read.kept?.find(version => version.kind === 'unsaved');
    return read.success || (read.missing && left) ? new OpenTextFile(read, left, writer, options) : read;
  }

  private constructor(read: TextReadResult, left: UnsavedText | undefined, private readonly writer: string, private readonly options: OpenTextFileOptions) {
    this.raw = read.content ?? '';
    this.base = toLf(this.raw);
    this.savesSafely = read.savesSafely === true;
    this.state = { content: this.base, unsaved: false, saving: false, problem: null, kept: offered(read.kept) };
    if (left && read.missing) {
      this.base = left.base;
      this.set({ content: left.content, problem: { message: read.error ?? 'The file was deleted or renamed.', missing: true } });
    } else if (left && mergeText(left.base, left.content, this.base).text !== this.base) {
      // Saved from the text it was typed on, so the host merges it like any other save.
      this.base = left.base;
      this.set({ content: left.content });
      this.schedule(0);
    } else {
      this.dropDraft();
    }
    globalThis.window?.addEventListener('pagehide', this.keepDraft);
  }

  get = (): OpenTextState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  edit(content: string): void {
    const text = toLf(content);
    if (text === this.state.content) return;
    this.set({ content: text });
    if (this.state.unsaved) this.schedule(this.options.autosaveMs);
    else if (!this.state.problem) clearTimeout(this.timer);
  }

  /** Saves what is typed now. `recreate` puts a deleted file back. */
  save({ recreate = false } = {}): Promise<void> {
    clearTimeout(this.timer);
    return this.inTurn(async () => {
      const { content: sent, problem } = this.state;
      if (sent === this.base && !problem) return;
      this.set({ saving: true });
      // A linked computer can take minutes to answer, and this window may close before it does.
      const waiting = setInterval(this.keepDraft, 1000);
      const result = await this.write(sent, recreate)
        .catch((error: Error): TextWriteResult => ({ success: false, error: error.message }))
        .finally(() => clearInterval(waiting));
      this.set({ saving: false });
      if (!result.success) {
        this.set({ problem: { message: result.error ?? 'Could not save the file.', missing: result.missing } });
        this.keepDraft();
        if (!result.missing && this.options.autosaveMs !== null) this.schedule(RETRY_MS);
        return;
      }
      this.dropDraft();
      const merged = this.follow(sent, toLf(result.content ?? sent));
      this.set({ problem: null, ...(result.kept && { kept: offered(result.kept) }) });
      if (!merged || this.state.unsaved) this.schedule(merged ? this.options.autosaveMs : 0);
    });
  }

  /** Reads the file again, after another program changed it. */
  refresh(): Promise<void> {
    return this.inTurn(async () => {
      const read = await this.options.host.read(this.writer).catch(() => null);
      if (read?.missing) this.set({ problem: { message: read.error ?? 'The file was deleted or renamed.', missing: true } });
      if (!read?.success || read.content === undefined) return;
      this.raw = read.content;
      this.savesSafely = read.savesSafely === true;
      const merged = this.follow(this.base, toLf(read.content));
      if (this.state.problem?.missing) this.set({ problem: null });
      this.set({ kept: offered(read.kept) });
      if (!merged) this.schedule(0);
    });
  }

  /** The computer with the file can be reached again: takes in what changed there, then saves what could not be. */
  async reconnected(): Promise<void> {
    await this.refresh();
    if (this.state.unsaved && this.options.autosaveMs !== null) await this.save();
  }

  /** Brings the kept text into the file, around what was typed since. */
  useKept(): Promise<void> {
    const { kept } = this.state;
    if (!kept) return Promise.resolve();
    this.edit(mergeText(kept.base, this.state.content, kept.content, { prefer: 'theirs' }).text);
    this.dismissKept();
    return this.save();
  }

  dismissKept(): void {
    const { kept } = this.state;
    if (!kept) return;
    this.set({ kept: null });
    void this.options.host.closeKept(kept.id).catch(() => undefined);
  }

  /** Gives up what could not be saved, and shows the file as it is. */
  discard(): Promise<void> {
    clearTimeout(this.timer);
    return this.inTurn(async () => {
      this.dropDraft();
      const read = await this.options.host.read(this.writer).catch((error: Error): TextReadResult => ({ success: false, error: error.message }));
      if (!read.success || read.content === undefined) {
        this.set({ problem: { message: read.error ?? 'Could not read the file.', missing: read.missing } });
        return;
      }
      for (const version of read.kept ?? []) if (version.kind === 'unsaved') await this.options.host.closeKept(version.id).catch(() => undefined);
      this.raw = read.content;
      this.base = toLf(read.content);
      this.set({ content: this.base, problem: null, kept: offered(read.kept) });
    });
  }

  /** The editor closed: what is typed is saved now, and nothing is tried again after that. */
  async close(): Promise<void> {
    if (this.options.autosaveMs !== null && this.state.unsaved && !this.state.problem?.missing) await this.save();
    await this.turn;
    clearTimeout(this.timer);
    if (this.state.unsaved) this.keepDraft();
    globalThis.window?.removeEventListener('pagehide', this.keepDraft);
  }

  /**
   * The file went from `from` to `now` while this editor held text typed on `from`. False when both
   * changed the same words: the next save then starts from `from`, so the host settles it and keeps the rest.
   */
  private follow(from: string, now: string): boolean {
    const { text, conflicts } = mergeText(from, this.state.content, now);
    this.base = conflicts ? from : now;
    this.set(conflicts ? {} : { content: text });
    return conflicts === 0;
  }

  private async write(content: string, recreate: boolean): Promise<TextWriteResult> {
    const { host, machine } = this.options;
    if (this.savesSafely) return host.write({ content, base: this.base, writer: this.writer, ...(recreate && { recreate }) });
    // An older Pane writes without looking, so look first, and never write over a change.
    const read = await host.read(this.writer);
    this.savesSafely = read.savesSafely === true;
    if (this.savesSafely) return this.write(content, recreate);
    if (read.success && toLf(read.content ?? '') !== this.base) return { success: false, error: `Another program changed this file. Update Pane on ${machine() ?? 'the computer with the file'} to merge the two.` };
    if (!read.success && !recreate) return { success: false, error: read.error };
    return host.write({ content: withEndingsOf(read.content ?? this.raw, content) });
  }

  private set(change: Partial<OpenTextState>): void {
    const next = { ...this.state, ...change };
    this.state = { ...next, unsaved: next.content !== this.base };
    for (const listener of this.listeners) listener();
  }

  private schedule(ms: number | null): void {
    clearTimeout(this.timer);
    if (this.options.autosaveMs !== null && ms !== null) this.timer = setTimeout(() => { void this.save(); }, ms);
  }

  private inTurn(work: () => Promise<void>): Promise<void> {
    this.turn = this.turn.then(work);
    return this.turn;
  }

  /** Keeps unsaved text in this browser until it is in the file. */
  keepDraft = (): void => {
    if (!this.state.unsaved) return;
    // Storage can be full or off; the text is still in the editor, and on the host when it was reached.
    try { localStorage.setItem(DRAFT_PREFIX + this.options.draftKey, JSON.stringify({ base: this.base, content: this.state.content })); } catch { /* as above */ }
  };

  private dropDraft(): void {
    try { localStorage.removeItem(DRAFT_PREFIX + this.options.draftKey); } catch { /* nothing was kept */ }
  }
}

interface UnsavedText { base: string; content: string }

function readDraft(draftKey: string): UnsavedText | undefined {
  try {
    return decodeBoundary(JSON.parse(localStorage.getItem(DRAFT_PREFIX + draftKey) ?? ''), unsavedTextSchema);
  } catch { return undefined; }
}

/** The newest text to offer; text that never reached the file goes back into the editor instead. */
function offered(kept: readonly KeptVersion[] | undefined): KeptVersion | null {
  return kept?.filter(version => version.kind !== 'unsaved').at(-1) ?? null;
}

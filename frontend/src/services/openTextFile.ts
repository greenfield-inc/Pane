import { mergeText } from '../../../shared/utils/mergeText';
import { withEndingsOf, toLf } from '../../../shared/utils/lineEndings';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import type { KeptVersion, TextReadResult, TextWriteRequest, TextWriteResult } from '../../../shared/types/textFile';

/** How this window reaches one file on the computer that has it. */
export interface TextFileHost {
  read(writer: string): Promise<TextReadResult>;
  write(request: Pick<TextWriteRequest, 'content' | 'base' | 'writer' | 'recreate' | 'adopts'>): Promise<TextWriteResult>;
  closeKept(id: number): Promise<void>;
}

export interface OpenTextFileOptions {
  host: TextFileHost;
  /** Names this file, and the computer it is on, in this browser's storage of unsaved text. */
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
const GONE = 'The file was deleted or renamed.';
const UNREADABLE = { message: 'The file can\'t be read as text, so Pane won\'t write over it. Copy your text from here.' };
/** Text an earlier editor left: shown, and not written until the person saves it or types on. */
const LEFT = { message: 'The file does not have this text from an earlier edit.' };
const DRAFT_PREFIX = 'pane:unsaved-text:';
const unsavedTextSchema = boundary.object({ base: boundary.string, content: boundary.string, adopts: boundary.optional(boundary.array(boundary.number)) });
let editors = 0;
/** Every editor that may still write its text to this browser's storage. */
const keeping = new Set<OpenTextFile>();
/** Files whose unsaved text this window no longer keeps, for as long as it is open. */
const notKept: Array<(draftKey: string) => boolean> = [];

/**
 * Deletes the unsaved text of the files whose draft key `matches`, and lets no open editor write it again before it
 * is `reconnected`. An editor keeps what it shows. With `keepNoMore`, nothing in this window writes it from here on.
 */
export function forgetUnsavedText(matches: (draftKey: string) => boolean, keepNoMore: boolean): void {
  if (keepNoMore) notKept.push(matches);
  for (const editor of keeping) editor.forget(matches);
  try {
    for (const name of Object.keys(localStorage)) if (name.startsWith(DRAFT_PREFIX) && matches(name.slice(DRAFT_PREFIX.length))) localStorage.removeItem(name);
  } catch { /* blocked storage kept nothing */ }
}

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
  /** The computer with the file may hold unsaved text of this editor, to offer when the file opens again. */
  private held = false;
  private readonly listeners = new Set<() => void>();
  private turn: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private host: TextFileHost;
  private keeps: boolean;

  /** Reads the file and opens it. Answers the read itself when there is no text to edit. */
  static async open(options: OpenTextFileOptions): Promise<OpenTextFile | TextReadResult> {
    const writer = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${editors += 1}`;
    const read = await options.host.read(writer);
    const drafts = readDrafts(options.draftKey);
    const waiting = (read.kept ?? []).filter(version => version.kind === 'unsaved');
    // Taken back here, which the computer with the file has not heard yet.
    const takenBack = drafts.filter(draft => draft.content === draft.base);
    const heldFor = (draft: UnsavedText) => waiting.filter(version => version === draft || (draft.writer && version.writer === draft.writer) || draft.adopts?.includes(version.id));
    const over = takenBack.flatMap(heldFor);
    const text = toLf(read.content ?? '');
    // Said as the editor it was taken back in, whose text it is; another editor's stays there.
    if (read.savesSafely) for (const { writer: from, adopts } of takenBack) {
      options.host.write({ content: text, base: text, writer: from, adopts })
        .then(({ success, missing }) => { if (from && (success || missing)) dropDraft(options.draftKey, from); }, () => undefined);
    }
    // One editor's text at a time: another's waits until the file opens again.
    const left = drafts.filter(draft => !takenBack.includes(draft)).at(-1) ?? waiting.filter(version => !over.includes(version)).at(-1);
    if (!read.success && !((read.missing || (read.binary && read.savesSafely)) && left)) return read;
    const opened = new OpenTextFile(read, left, left ? heldFor(left).map(({ id }) => id) : [], writer, options);
    // With no room for both, the earlier draft stays.
    if (left?.writer && opened.keepDraft()) dropDraft(options.draftKey, left.writer);
    return opened;
  }

  private constructor(read: TextReadResult, left: UnsavedText | undefined, private adopted: number[], private readonly writer: string, private readonly options: OpenTextFileOptions) {
    this.host = options.host;
    this.raw = read.content ?? '';
    this.base = toLf(this.raw);
    this.savesSafely = read.savesSafely === true;
    this.state = { content: this.base, unsaved: false, saving: false, problem: null, kept: offered(read.kept) };
    if (left && (!read.success || left.content !== this.base)) {
      // Saved from the text it was typed on, so the host merges it like any other save.
      this.base = left.base;
      this.set({ content: left.content, problem: read.missing ? { message: read.error ?? GONE, missing: true } : read.binary ? UNREADABLE : LEFT });
    }
    this.held = this.state.unsaved;
    this.keeps = !notKept.some(matches => matches(options.draftKey));
    keeping.add(this);
    globalThis.window?.addEventListener('pagehide', this.keepDraft);
  }

  /** Nothing typed here is kept in this browser until it is `reconnected`, if its file is one that `matches`. */
  forget(matches: (draftKey: string) => boolean): void {
    if (matches(this.options.draftKey)) this.keeps = false;
  }

  get = (): OpenTextState => this.state;

  /** Nothing typed here waits anywhere, so this can be dropped. */
  get settled(): boolean { return !this.state.unsaved && !this.state.saving && !this.held; }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  edit(content: string): void {
    const text = toLf(content);
    if (text === this.state.content) return;
    this.set({ content: text });
    if (this.state.unsaved) {
      if (this.state.problem === LEFT) this.set({ problem: null });
      this.schedule(this.options.autosaveMs);
      return;
    }
    clearTimeout(this.timer);
    this.keepDraft();
    void this.inTurn(() => this.takeBack());
  }

  /** Saves what is typed now. `recreate` puts a deleted file back. */
  save({ recreate = false } = {}): Promise<void> {
    clearTimeout(this.timer);
    return this.inTurn(async () => {
      if (this.state.unsaved || this.held || recreate) await this.send(recreate);
    });
  }

  /** Saves now what would be saved soon: not text that waits for the person to decide. */
  async autosave(): Promise<void> {
    if (this.options.autosaveMs !== null && !this.state.problem?.missing && this.state.problem !== LEFT) await this.save();
  }

  /** The text is what the file had again, so a failed save of something else must not come back. */
  private async takeBack(): Promise<void> {
    if (this.held && !this.state.unsaved) await this.send(false);
  }

  private async send(recreate: boolean): Promise<void> {
    const sent = this.state.content;
    const typed = sent !== this.base;
    if (typed) this.held = true;
    this.set({ saving: true });
    // A linked computer can take minutes to answer, and this window may close before it does.
    const waiting = setInterval(this.keepDraft, 1000);
    const result = await this.write(sent, recreate)
      .catch((error: Error): TextWriteResult => ({ success: false, error: error.message }))
      .finally(() => clearInterval(waiting));
    // A deleted file's computer has let go of what was taken back, too.
    if (result.success || (result.missing && !typed)) {
      this.held = false;
      this.adopted = [];
    }
    if (!result.success) {
      this.set({ saving: false, problem: typed || result.missing ? { message: result.error ?? 'Could not save the file.', missing: result.missing } : null });
      this.keepDraft();
      if (!result.missing) this.schedule(RETRY_MS);
      return;
    }
    const merged = this.follow(sent, toLf(result.content ?? sent));
    this.set({ saving: false, problem: null, ...(result.kept && { kept: offered(result.kept) }) });
    // What was typed during the save is only here until the next one.
    this.keepDraft();
    if (!merged || this.state.unsaved) this.schedule(merged ? this.options.autosaveMs : 0);
  }

  /** Reads the file again, after another program changed it. */
  refresh(): Promise<void> {
    return this.inTurn(() => this.reread());
  }

  private async reread(): Promise<void> {
    const read = await this.host.read(this.writer).catch(() => null);
    if (read?.missing) this.set({ problem: { message: read.error ?? GONE, missing: true } });
    if (read?.binary && read.savesSafely && this.state.unsaved) this.set({ problem: UNREADABLE });
    if (!read?.success || read.content === undefined) return;
    this.raw = read.content;
    this.savesSafely = read.savesSafely === true;
    this.set({ kept: offered(read.kept) });
    const now = toLf(read.content);
    const waits = this.state.problem === LEFT || this.state.problem?.missing;
    if (waits && this.state.unsaved && this.state.content !== now) {
      this.set({ problem: LEFT });
      return;
    }
    this.follow(this.base, now);
    if (waits) this.set({ problem: null });
  }

  /**
   * The computer with the file can be reached again, over `host` when the connection is a new one:
   * takes in what changed there, then saves what could not be.
   */
  async reconnected(host = this.host): Promise<void> {
    this.host = host;
    if (!this.keeps) {
      // Signed out of and in again on the same page: what is typed here is kept again.
      this.keeps = !notKept.some(matches => matches(this.options.draftKey));
      this.keepDraft();
    }
    await this.refresh();
    await this.autosave();
    await this.inTurn(() => this.takeBack());
  }

  /** Brings the kept text into the file, around what was typed since. */
  async useKept(): Promise<void> {
    const { kept } = this.state;
    if (!kept) return;
    this.edit(mergeText(kept.base, this.state.content, kept.content, { prefer: 'theirs' }).text);
    await this.save();
    // Until it is in the file, it stays on offer, on every device.
    if (!this.state.problem) this.dismissKept(kept);
  }

  dismissKept(kept = this.state.kept): void {
    if (!kept) return;
    if (this.state.kept?.id === kept.id) this.set({ kept: null });
    void this.host.closeKept(kept.id).catch(() => undefined);
  }

  /** Gives up what could not be saved, and shows the file as it is. */
  discard(): Promise<void> {
    const giveUp = () => {
      clearTimeout(this.timer);
      this.set({ content: this.base, problem: null });
      this.keepDraft();
    };
    giveUp();
    return this.inTurn(async () => {
      // Again, after a save that was still running.
      giveUp();
      await this.takeBack();
      await this.reread();
    });
  }

  /** The editor closed: what is typed is saved now, and nothing is tried again after that. */
  async close(): Promise<void> {
    await this.autosave();
    await this.turn;
    clearTimeout(this.timer);
    this.keepDraft();
    keeping.delete(this);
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
    const { host } = this;
    if (this.savesSafely) return host.write({ content, base: this.base, writer: this.writer, ...(recreate && { recreate }), ...(this.adopted.length && { adopts: this.adopted }) });
    // An older Pane holds nothing to take back.
    if (content === this.base && !recreate) return { success: true };
    // An older Pane writes without looking, so look first, and never write over a change.
    const read = await host.read(this.writer);
    this.savesSafely = read.savesSafely === true;
    if (this.savesSafely) return this.write(content, recreate);
    if (read.success && toLf(read.content ?? '') !== this.base) return { success: false, error: `Another program changed this file. Update Pane on ${this.options.machine() ?? 'the computer with the file'} to merge the two.` };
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

  /**
   * Keeps unsaved text in this browser until it is in the file. Text taken back leaves an empty draft
   * until the computer with the file has let go of it, or it would come back when the file opens again.
   * False when there is no room for it, or it is not to be kept.
   */
  keepDraft = (): boolean => {
    if (!this.keeps) return false;
    const { draftKey } = this.options;
    if (!this.state.unsaved && !this.held) { dropDraft(draftKey, this.writer); return true; }
    const text = this.state.unsaved ? { base: this.base, content: this.state.content } : { base: '', content: '' };
    // Storage can be full or off; the text is still in the editor, and on the host when it was reached.
    try { localStorage.setItem(draftName(draftKey, this.writer), JSON.stringify({ ...text, adopts: this.adopted })); return true; } catch { return false; }
  };
}

interface UnsavedText { base: string; content: string; writer?: string; adopts?: number[] }

/** Each editor has its own draft of a file, so two windows don't clear each other's. */
const draftName = (draftKey: string, writer: string) => `${DRAFT_PREFIX}${draftKey}\n${writer}`;

function dropDraft(draftKey: string, writer: string): void {
  try { localStorage.removeItem(draftName(draftKey, writer)); } catch { /* nothing was kept */ }
}

/** The drafts editors of this file left, the newest editor's last. */
function readDrafts(draftKey: string): UnsavedText[] {
  try {
    const names = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? '').filter(name => name.startsWith(draftName(draftKey, ''))).sort();
    return names.map(name => ({ ...decodeBoundary(JSON.parse(localStorage.getItem(name) ?? ''), unsavedTextSchema), writer: name.slice(draftName(draftKey, '').length) }));
  } catch { return []; }
}

/** The newest text to offer; text that never reached the file goes back into the editor instead. */
function offered(kept: readonly KeptVersion[] | undefined): KeptVersion | null {
  return kept?.filter(version => version.kind !== 'unsaved').at(-1) ?? null;
}

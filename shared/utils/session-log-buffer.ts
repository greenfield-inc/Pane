export interface LogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'debug';
  message: string;
  source?: string;
}

const MAX_ENTRIES = 1000;
const MAX_BYTES = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
/** What a dropped line's place holds, so its text is freed at once. */
const EMPTY: LogEntry = { timestamp: '', level: 'info', message: '' };

interface SizedText {
  text: string;
  bytes: number;
}

/** `value` cut to at most `limit` UTF-8 bytes, never inside a character, with its size. */
function fitUtf8(value: string, limit: number): SizedText {
  // ASCII is one byte a character; anything else is encoded, which also repairs a lone surrogate.
  // oxlint-disable-next-line no-control-regex -- the whole ASCII range, control characters included
  if (value.length <= limit && /^[\x00-\x7f]*$/.test(value)) return { text: value, bytes: value.length };
  const bytes = encoder.encode(value.slice(0, limit));
  let end = Math.min(bytes.length, limit);
  if (bytes.length > limit) while ((bytes[end] & 0xc0) === 0x80) end--;
  return { text: decoder.decode(bytes.subarray(0, end)), bytes: end };
}

/** Shared limits for retained main-process history and the renderer's live view. */
export class SessionLogBuffer {
  // A ring: the oldest line is at `head`, and a new one takes the place of one dropped.
  private entries: LogEntry[] = [];
  private sizes: number[] = [];
  private head = 0;
  private count = 0;
  private bytes = 0;

  append(value: LogEntry): LogEntry {
    const source = value.source === undefined ? undefined : fitUtf8(value.source, 1024);
    const message = fitUtf8(value.message, MAX_BYTES - (source?.bytes ?? 0));
    const entry = { ...value, source: source?.text, message: message.text };
    const size = message.bytes + (source?.bytes ?? 0);
    while (this.count === MAX_ENTRIES || this.bytes + size > MAX_BYTES) this.dropOldest();
    const place = (this.head + this.count) % MAX_ENTRIES;
    this.entries[place] = entry;
    this.sizes[place] = size;
    this.count += 1;
    this.bytes += size;
    return entry;
  }

  private dropOldest(): void {
    this.entries[this.head] = EMPTY;
    this.bytes -= this.sizes[this.head];
    this.head = (this.head + 1) % MAX_ENTRIES;
    this.count -= 1;
  }

  /** The entries now. An entry is never changed, so the same line is the same object in each snapshot. */
  snapshot(): Readonly<LogEntry>[] {
    const end = this.head + this.count;
    return [...this.entries.slice(this.head, end), ...this.entries.slice(0, Math.max(0, end - MAX_ENTRIES))];
  }

  clear(): void {
    this.entries = [];
    this.sizes = [];
    this.head = this.count = this.bytes = 0;
  }
}

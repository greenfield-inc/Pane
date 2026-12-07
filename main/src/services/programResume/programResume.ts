/**
 * Program Resume Protocol (OSC 7577): a program prints
 * `ESC ] 7577 ; pid=74877:time=1795543200:argv=<base64>,<base64>:mac=<sha256> ST`
 * to tell the terminal which command brings it back after the terminal
 * restarts. Spec, revision 0.6:
 * https://www.superlogical.com/rex/docs/build/program-resume
 *
 * A report counts only when its `mac` proves the sender holds the token Pane
 * put in that terminal's environment (`OSC7577_TOKEN`), so text that merely
 * passes through the terminal (`cat`, a log, `ssh`) cannot register a command.
 */

import { createHash, randomBytes, timingSafeEqual } from 'crypto';

/** The environment variable that carries a terminal's token to its first process. */
export const PROGRAM_RESUME_TOKEN_ENV = 'OSC7577_TOKEN';

/** How paths in a report are read: by the system the reporting program runs on. */
export type ProgramResumePathStyle = 'posix' | 'windows';

/** The command a program asked to be resumed with. */
export interface ProgramResumeCommand {
  /** Element 0 is the program: a bare command name or an absolute path. */
  argv: string[];
  /** The directory the report named, absolute. */
  cwd?: string;
}

export interface ProgramResumeRecord extends ProgramResumeCommand {
  pid: number;
  /** Unix seconds the program made the report. */
  time: number;
}

/**
 * What one report did. `ignored` (bad mac or time, or not a whole report)
 * changes nothing; `rejected` (a signed report that breaks a rule) removes its
 * owner's record.
 */
export type ProgramResumeOutcome =
  | { kind: 'ignored'; reason: string }
  | { kind: 'rejected'; pid?: number; reason: string }
  | { kind: 'clear'; pid: number; time: number }
  | { kind: 'report'; record: ProgramResumeRecord };

/** What one report did, and whether the record to resume changed. */
export interface ProgramResumeReportResult {
  outcome: ProgramResumeOutcome;
  changed: boolean;
}

// A whole sequence, `ESC ] 7577 ;` through ST, that Pane reads. The spec's floor is 2048 bytes.
const MAX_SEQUENCE_BYTES = 16 * 1024;
const SEQUENCE_OVERHEAD_BYTES = 9;
// The spec's floor is 64 elements.
const MAX_ARGV_ELEMENTS = 256;
const MAX_RECORDS = 64;
/** How far a report's `time` may be from this machine's clock, in seconds. */
const TIME_WINDOW_SECONDS = 60;

const MAC_SUFFIX = /:mac=([0-9a-f]{64})$/;
const KEY = /^[a-z]+$/;
const VALUE = /^[A-Za-z0-9_.,+/=-]*$/;
const POSITIVE_INTEGER = /^[1-9][0-9]{0,15}$/;
const NEED = /^[a-z]+(?:,[a-z]+)*$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const IMPLEMENTED_KEYS = new Set(['pid', 'time', 'argv', 'cwd', 'clear', 'need', 'mac']);

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** A new token: 32 characters of `[A-Za-z0-9_-]` from the system's random source (192 bits). */
export function newProgramResumeToken(): string {
  return randomBytes(24).toString('base64url');
}

/** The `mac` of a report body (everything before `:mac=`) under a token: plain SHA-256, as the spec defines. */
export function programResumeMac(signedBody: string, token: string): string {
  return createHash('sha256').update(`${signedBody}:${token}`, 'utf8').digest('hex');
}

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** Standard base64 of UTF-8 text with no control characters; padding is optional but must be right when present. */
function decodeText(value: string): string | undefined {
  if (!BASE64.test(value)) return undefined;
  const unpadded = value.replace(/=+$/, '');
  if (unpadded.length % 4 === 1) return undefined;
  if (value.length !== unpadded.length && value.length % 4 !== 0) return undefined;
  let text: string;
  try {
    text = utf8.decode(Buffer.from(unpadded, 'base64'));
  } catch {
    return undefined;
  }
  return hasControlCharacter(text) ? undefined : text;
}

/** Absolute on the reporting system: `/x` on POSIX; a drive letter path or a UNC share on Windows. */
function isAbsoluteProgramResumePath(value: string, style: ProgramResumePathStyle): boolean {
  if (style === 'posix') return value.startsWith('/');
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(value);
}

/** A bare command name (found on PATH when resumed) or an absolute path; never a relative path or an option. */
export function isProgramResumeProgram(value: string, style: ProgramResumePathStyle): boolean {
  if (value === '') return false;
  const bare = !/[\\/]/.test(value) && !/^[A-Za-z]:/.test(value);
  return bare ? !value.startsWith('-') : isAbsoluteProgramResumePath(value, style);
}

/** A command read back from disk still fits the grammar a report must meet. */
export function isProgramResumeCommand(command: ProgramResumeCommand, style: ProgramResumePathStyle): boolean {
  return Array.isArray(command.argv)
    && command.argv.length > 0
    && command.argv.length <= MAX_ARGV_ELEMENTS
    && command.argv.every(element => !hasControlCharacter(element))
    && isProgramResumeProgram(command.argv[0], style)
    && (command.cwd === undefined
      || (!hasControlCharacter(command.cwd) &&isAbsoluteProgramResumePath(command.cwd, style)));
}

function parsePositive(value: string | undefined): number | undefined {
  return value !== undefined && POSITIVE_INTEGER.test(value) ? Number(value) : undefined;
}

/**
 * Read one report body, the text between `OSC 7577 ;` and ST. The mac is
 * checked first over the bytes as sent, then the time, and only then is any
 * other key decoded.
 */
export function readProgramResumeReport(
  body: string,
  options: { token: string; nowSeconds: number; pathStyle: ProgramResumePathStyle; lastAccepted?: (pid: number) => number | undefined },
): ProgramResumeOutcome {
  if (Buffer.byteLength(body) + SEQUENCE_OVERHEAD_BYTES > MAX_SEQUENCE_BYTES) return { kind: 'ignored', reason: 'too long' };
  const mac = MAC_SUFFIX.exec(body);
  if (!mac) return { kind: 'ignored', reason: 'no mac at the end' };
  const signed = body.slice(0, mac.index);
  const expected = Buffer.from(programResumeMac(signed, options.token), 'latin1');
  if (!timingSafeEqual(expected, Buffer.from(mac[1], 'latin1'))) return { kind: 'ignored', reason: 'mac does not match' };

  const pairs = new Map<string, string>();
  let malformed: string | undefined;
  for (const pair of signed.split(':')) {
    const equals = pair.indexOf('=');
    const key = equals === -1 ? '' : pair.slice(0, equals);
    const value = pair.slice(equals + 1);
    if (!KEY.test(key) || !VALUE.test(value)) malformed ??= 'a malformed pair';
    else if (key === 'mac' || pairs.has(key)) malformed ??= `${key} is repeated`;
    else pairs.set(key, value);
  }

  const pid = parsePositive(pairs.get('pid'));
  const time = parsePositive(pairs.get('time'));
  if (time !== undefined) {
    if (Math.abs(options.nowSeconds - time) > TIME_WINDOW_SECONDS) return { kind: 'ignored', reason: 'time is outside the window' };
    const last = pid === undefined ? undefined : options.lastAccepted?.(pid);
    if (last !== undefined && time < last) return { kind: 'ignored', reason: 'older than the last report' };
  }
  const reject = (reason: string): ProgramResumeOutcome => ({ kind: 'rejected', pid, reason });
  if (malformed) return reject(malformed);
  if (pid === undefined) return reject('pid is missing or not a number');
  if (time === undefined) return reject('time is missing or not a number');

  const need = pairs.get('need');
  if (need !== undefined) {
    if (!NEED.test(need)) return reject('need is not a list of keys');
    const missing = need.split(',').find(key => !IMPLEMENTED_KEYS.has(key));
    if (missing) return reject(`needs ${missing}, which Pane does not implement`);
  }

  const clear = pairs.get('clear');
  const argvValue = pairs.get('argv');
  if ((clear === undefined) === (argvValue === undefined)) return reject('exactly one of argv and clear is required');
  if (clear !== undefined) return clear === '1' ? { kind: 'clear', pid, time } : reject('clear is not 1');

  // SAFETY: exactly one of clear and argv is present, and clear returned above.
  const elements = (argvValue as string).split(',');
  if (elements.length > MAX_ARGV_ELEMENTS) return reject('too many arguments');
  const argv: string[] = [];
  for (const element of elements) {
    const text = decodeText(element);
    if (text === undefined) return reject('an argument is not base64 of plain UTF-8 text');
    argv.push(text);
  }
  if (!isProgramResumeProgram(argv[0], options.pathStyle)) return reject('the program is neither a command name nor an absolute path');

  const record: ProgramResumeRecord = { pid, time, argv };
  const cwdValue = pairs.get('cwd');
  if (cwdValue !== undefined) {
    const cwd = decodeText(cwdValue);
    if (cwd === undefined || !isAbsoluteProgramResumePath(cwd, options.pathStyle)) return reject('cwd is not an absolute path');
    record.cwd = cwd;
  }
  return { kind: 'report', record };
}

function sameRecord(a: ProgramResumeRecord | undefined, b: ProgramResumeRecord | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined
    && a.pid === b.pid && a.cwd === b.cwd && a.argv.length === b.argv.length && a.argv.every((element, index) => element === b.argv[index]));
}

/**
 * The resume records of one terminal, keyed by owning process. Pane keeps the
 * latest report and resumes that one, which the spec allows.
 */
export class ProgramResumeRecords {
  // Insertion order is report order.
  private readonly records = new Map<number, ProgramResumeRecord>();
  private readonly lastAccepted = new Map<number, number>();

  constructor(private readonly token: string, private readonly pathStyle: ProgramResumePathStyle) {}

  /** Apply one report body. Returns what it did and whether the record to resume changed. */
  report(body: string, nowSeconds: number): ProgramResumeReportResult {
    const before = this.current();
    const outcome = readProgramResumeReport(body, {
      token: this.token,
      nowSeconds,
      pathStyle: this.pathStyle,
      lastAccepted: pid => this.lastAccepted.get(pid),
    });
    if (outcome.kind === 'rejected' && outcome.pid !== undefined) this.records.delete(outcome.pid);
    if (outcome.kind === 'clear') {
      this.records.delete(outcome.pid);
      this.accepted(outcome.pid, outcome.time);
    }
    if (outcome.kind === 'report') {
      this.records.delete(outcome.record.pid);
      this.records.set(outcome.record.pid, outcome.record);
      this.accepted(outcome.record.pid, outcome.record.time);
      if (this.records.size > MAX_RECORDS) {
        const oldest = this.records.keys().next().value;
        if (oldest !== undefined) this.records.delete(oldest);
      }
    }
    return { outcome, changed: !sameRecord(before, this.current()) };
  }

  /** The owner exited: its record ends. Returns whether the record to resume changed. */
  drop(pid: number): boolean {
    const before = this.current();
    this.records.delete(pid);
    this.lastAccepted.delete(pid);
    return !sameRecord(before, this.current());
  }

  /** The record Pane resumes: the latest one reported. */
  current(): ProgramResumeRecord | undefined {
    let latest: ProgramResumeRecord | undefined;
    for (const record of this.records.values()) latest = record;
    return latest;
  }

  owners(): number[] {
    return [...this.records.keys()];
  }

  private accepted(pid: number, time: number): void {
    this.lastAccepted.delete(pid);
    this.lastAccepted.set(pid, time);
    if (this.lastAccepted.size > MAX_RECORDS * 4) {
      const oldest = this.lastAccepted.keys().next().value;
      if (oldest !== undefined) this.lastAccepted.delete(oldest);
    }
  }
}

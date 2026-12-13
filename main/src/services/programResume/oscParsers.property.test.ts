import { createHash } from 'crypto';
import { describe, expect, it } from 'vitest';
import { assertSame, forAll, PROPERTY_TEST_TIMEOUT_MS, randomChunks, rngFrom, shorterLists, showText, type Rng } from '../../../../shared/testing/propertyTest';
import type { ProgramStatus } from '../agentStatus/programStatus';
import { TerminalStateEmulator } from '../terminalStateEmulator';
import { ProgramResumeRecords } from './programResume';

// A terminal's output reaches Pane in chunks cut anywhere. These feed one stream of text, colors,
// OSC 7501 status reports and OSC 7577 resume reports through the terminal model whole, one UTF-16
// unit at a time and in random chunks, and compare everything a program's reports changed.

const TOKEN = 'property-test-token-0123456789ab';
const NOW = 1_795_543_200;
const BEL = '\x07';
const ST = '\x1b\\';
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
/** The spec's mac: SHA-256 of the body, a colon and the terminal's token. */
const signed = (body: string, token = TOKEN) => `${body}:mac=${createHash('sha256').update(`${body}:${token}`, 'utf8').digest('hex')}`;

const STATES = ['idle', 'working', 'done', 'blocked', 'error', 'clear'] as const;
const TEXT = ['build ok', ' ', '\r\n', 'é', '日本語', '🙂', '👩‍💻', '$ ', 'state=working', '7501;', ']', '\\', 'mac='];
const COLORS = ['\x1b[31m', '\x1b[0m', '\x1b[1;32m', '\x1b[38;5;200m', '\x1b[2K', '\x1b[10;4H'];
/** What a program that died mid-write, or a file shown with `cat`, leaves in the stream. */
const FRAGMENTS = ['\x1b', '\x1b]', '\x1b]75', '\x1b]7501', '\x1b]7501;state=working', '\x1b]7501;state=blocked:msg=', '\x1b]7577;pid=7:time=', '\x1b[', '\x1b[3', ST, BEL, '\x18', '\x1b]0;half a title'];

const end = (rng: Rng) => rng.pick([BEL, ST]);

function statusReport(rng: Rng): string {
  const pairs = [`state=${rng.pick(STATES)}`];
  if (rng.bool(0.4)) pairs.push(`id=${rng.pick(['build', 'build/lint', 'test', 'a/b/c'])}`);
  if (rng.bool(0.4)) pairs.push(`app=${rng.pick(['cargo', 'claude-code', 'codex'])}`);
  if (rng.bool(0.3)) pairs.push(`kind=${rng.pick(['permission', 'question', 'auth', 'other'])}`);
  if (rng.bool(0.4)) pairs.push(`msg=${b64(rng.text(['trust this folder', ' é', ' 🙂', ' 12 of 40'], 0, 3))}`);
  if (rng.bool(0.1)) pairs.push('note=not a key Pane reads', '=', 'state');
  return `\x1b]7501;${rng.bool(0.5) ? pairs.join(':') : [...pairs].reverse().join(':')}`;
}

function resumeReport(rng: Rng): string {
  const pid = rng.pick([42, 43, 74877]);
  const time = NOW + rng.int(-70, 70);
  const body = rng.bool(0.25)
    ? `pid=${pid}:time=${time}:clear=1`
    : `pid=${pid}:time=${time}:argv=${rng.list(1, 3, () => b64(rng.pick(['nvim', '-S', '/tmp/session.vim', 'lazygit', '../relative', 'ssh']))).join(',')}`;
  const kind = rng.int(0, 9);
  if (kind === 0) return `\x1b]7577;${signed(body, 'someone-elses-token')}`;
  if (kind === 1) return `\x1b]7577;${body}`;
  if (kind === 2) return `\x1b]7577;${signed(body)}:need=pid`;
  return `\x1b]7577;${signed(body)}`;
}

/** One piece of a stream. A report or query here always carries its terminator. */
function piece(rng: Rng): string {
  const kind = rng.int(0, 19);
  if (kind <= 3) return rng.text(TEXT, 1, 4);
  if (kind <= 5) return rng.pick(COLORS);
  if (kind <= 9) return statusReport(rng) + end(rng);
  if (kind <= 12) return resumeReport(rng) + end(rng);
  // The query is the probe: when the terminal reads it, the test notes the status at that point.
  if (kind <= 14) return `\x1b]7501;?${end(rng)}`;
  if (kind === 15) return rng.pick(['\x1b]133;A\x07', '\x1bc', `\x1b]0;${rng.text(TEXT, 0, 2)}\x07`, '\x1b]9;4;1;50\x07']);
  return rng.pick(FRAGMENTS);
}

/**
 * Building a terminal model costs about 10 ms, so each way of feeding keeps one and starts every
 * stream from a clean slate: any sequence left open is cancelled, and the terminal is fully reset.
 * None of this reaches a report handler.
 */
const CLEAN_SLATE = '\x18\x1bc\x1b]0;\x07\x1b]9;\x07';

/** One thing a stream's reports did, or where the terminal ended up; `also` is the rest of what must match. */
type Seen =
  | { what: 'status at a query' | 'at the end'; status: ProgramStatus | null; also: unknown[] }
  | { what: 'resume report'; body: string; also: unknown[] };

/** Everything the stream's reports did, in the order the terminal read them, and where it ended up. */
async function read(emulator: TerminalStateEmulator, chunks: readonly string[]): Promise<Seen[]> {
  emulator.write(CLEAN_SLATE);
  const resume = new ProgramResumeRecords(TOKEN, 'posix');
  const seen: Seen[] = [];
  emulator.onProgramStatusQuery = () => seen.push({ what: 'status at a query', status: emulator.getProgramStatus() ?? null, also: [emulator.getOscProgress()] });
  emulator.onProgramResumeReport = (body) => {
    const { outcome, changed } = resume.report(body, NOW);
    seen.push({ what: 'resume report', body: body.length > 400 ? `${body.length} characters` : body, also: [outcome.kind, changed, resume.current() ?? null] });
  };
  for (const chunk of chunks) emulator.write(chunk);
  await emulator.waitForIdle();
  seen.push({ what: 'at the end', status: emulator.getProgramStatus() ?? null, also: [emulator.getOscProgress(), emulator.getOscTitle(), resume.current() ?? null, resume.owners()] });
  return seen;
}

describe('OSC 7501 and OSC 7577 in a terminal stream', () => {
  it('reads the same reports however the stream is cut into chunks', async () => {
    let reports = 0;
    const emulators = [new TerminalStateEmulator(80, 24), new TerminalStateEmulator(80, 24), new TerminalStateEmulator(80, 24)];
    await forAll({
      runs: 300,
      seed: 0x7501,
      generate: rng => ({ pieces: rng.list(1, 12, () => piece(rng)), chunkSeed: rng.int(0, 1e9) }),
      shrink: value => [...shorterLists(value.pieces)].map(pieces => ({ ...value, pieces })),
      show: value => showText(value.pieces.join('')),
    }, async ({ pieces, chunkSeed }) => {
      const stream = pieces.join('');
      const [whole, units, chunked] = await Promise.all([
        read(emulators[0], [stream]),
        read(emulators[1], stream.split('')),
        read(emulators[2], randomChunks(rngFrom(chunkSeed), stream, 11)),
      ]);
      assertSame(units, whole, 'one unit at a time');
      assertSame(chunked, whole, 'in random chunks');
      reports += whole.length - 1;
    });
    for (const emulator of emulators) emulator.dispose();
    // The streams did exercise the handlers: most carry several reports the terminal acted on.
    expect(reports).toBeGreaterThan(300);
  }, PROPERTY_TEST_TIMEOUT_MS);

  it('gives each whole report to its handler once, in order, with the body as sent', async () => {
    const emulator = new TerminalStateEmulator(80, 24);
    await forAll({
      runs: 100,
      seed: 0x7577,
      generate: rng => ({
        // No fragments here, so every report stands alone and what the terminal must see is known.
        pieces: rng.list(1, 20, () => {
          const kind = rng.int(0, 5);
          if (kind === 0) return { text: rng.text(TEXT, 1, 3) + rng.pick(COLORS) };
          // The spec writes the query with spaces around its `?`; both forms are the query.
          if (kind === 1) return { text: `\x1b]7501;${rng.pick(['?', ' ? '])}${end(rng)}`, query: true };
          if (kind === 2) {
            const state = rng.pick(STATES);
            // Alone, padded with spaces, or beside a message as long as a sentence.
            const body = rng.pick([`state=${state}`, ` state = ${state} `, `state=${state}:msg=${b64('Waiting for you to trust this folder before the build can start. '.repeat(2))}`]);
            return { text: `\x1b]7501;${body}${end(rng)}`, state };
          }
          // A resume report's `?` is reserved: no handler hears of it.
          if (kind === 3) return { text: `\x1b]7577;?${end(rng)}` };
          // A body reaches its handler as sent, spaces included: checking it is the handler's work.
          const report = resumeReport(rng) + rng.pick(['', '', ' ']);
          return { text: report + end(rng), resume: report.slice('\x1b]7577;'.length) };
        }),
        chunkSeed: rng.int(0, 1e9),
      }),
      shrink: value => [...shorterLists(value.pieces)].map(pieces => ({ ...value, pieces })),
      show: value => showText(value.pieces.map(each => each.text).join('')),
    }, async ({ pieces, chunkSeed }) => {
      // The terminal's one unnamed record: the last state reported, and none after `clear`.
      let state: string | undefined;
      const expected: unknown[] = [];
      for (const each of pieces) {
        if ('state' in each) state = each.state === 'clear' ? undefined : each.state;
        if ('query' in each) expected.push(state ?? null);
        if ('resume' in each) expected.push(each.resume);
      }
      expected.push(state ?? null);
      const seen = await read(emulator, randomChunks(rngFrom(chunkSeed), pieces.map(each => each.text).join(''), 7));
      const told = seen.map(entry => (entry.what === 'resume report' ? entry.body : entry.status?.state ?? null));
      assertSame(told, expected, 'what the handlers were given');
    });
    emulator.dispose();
  }, PROPERTY_TEST_TIMEOUT_MS);

  it('survives a report that never ends, keeps nothing of it, and reads the next whole one', async () => {
    const emulator = new TerminalStateEmulator(80, 24);
    await forAll({
      runs: 5,
      seed: 0x0bad,
      generate: rng => ({
        opener: rng.pick(['\x1b]7501;state=blocked:msg=', '\x1b]7501;state=working:id=', '\x1b]7577;pid=42:time=1795543200:argv=']),
        // Past every limit either protocol sets (4 KB and 16 KB), many times over.
        length: rng.int(20_000, 120_000),
        chunk: rng.int(1_000, 70_000),
        fill: rng.pick(['A', 'QUJD', 'é', ':', '=']),
      }),
    }, async ({ opener, length, chunk, fill }) => {
      const flood = fill.repeat(Math.ceil(length / fill.length));
      const after = `pid=42:time=${NOW}:argv=${b64('nvim')}`;
      const stream = `${opener}${flood}\x1b]7501;state=done:app=cargo${BEL}\x1b]7577;${signed(after)}${ST}`;
      const chunks: string[] = [];
      for (let at = 0; at < stream.length; at += chunk) chunks.push(stream.slice(at, at + chunk));
      const seen = await read(emulator, chunks);
      // The flood changed no record; the two whole reports after it are the only state.
      expect(seen.at(-1)).toEqual({ what: 'at the end', status: { state: 'done', app: 'cargo' }, also: ['', '', { pid: 42, time: NOW, argv: ['nvim'] }, [42]] });
    });
    emulator.dispose();
  }, PROPERTY_TEST_TIMEOUT_MS);
});

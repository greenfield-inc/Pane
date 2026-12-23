import { describe, it } from 'vitest';
import { PaneSseParser, type ParsedSseEvent } from '../../../../shared/sseParser';
import { assertSame, forAll, PROPERTY_TEST_TIMEOUT_MS, randomChunks, rngFrom, showText, type Rng } from '../../../../shared/testing/propertyTest';

const WORDS = ['ready', 'daemon-event', '{"channel":"session:updated"}', ' ', '  ', ':', 'data', 'event', '\u00e9', '日本', '🙂', '👩‍💻', 'e\u0301', '\t', '=', '\uFEFF'];
const ENDINGS = ['\n', '\r\n', '\r'] as const;

interface Stream {
  text: string;
  /** What the stream says, read off the blocks it was built from. */
  events: ParsedSseEvent[];
}

/** An SSE stream built block by block, so what it must parse to is known without parsing it. */
function stream(rng: Rng): Stream {
  const lines: string[] = [];
  const events: ParsedSseEvent[] = [];
  const bom = rng.bool(0.2);
  const blocks = rng.int(0, 8);
  for (let block = 0; block < blocks; block += 1) {
    let event = 'message';
    const data: string[] = [];
    for (let field = rng.int(0, 6); field > 0; field -= 1) {
      // A value keeps its spaces but the one after the colon.
      const value = rng.text(WORDS, 0, 4);
      const afterColon = value.startsWith(' ') || rng.bool() ? ' ' : '';
      const kind = rng.int(0, 10);
      if (kind === 10) {
        // Only the stream's first character is a byte order mark; any other is part of a field's name.
        const first = lines.length === 0 && !bom;
        if (first) data.push(value);
        lines.push(`\uFEFFdata:${afterColon}${value}`);
      } else if (kind <= 3) {
        data.push(value);
        lines.push(`data:${afterColon}${value}`);
      } else if (kind === 4) {
        data.push('');
        lines.push('data');
      } else if (kind <= 6) {
        event = value || 'message';
        lines.push(`event:${afterColon}${value}`);
      } else {
        lines.push(`${rng.pick(['', 'id', 'retry', 'Data', 'unknown'])}:${afterColon}${value}`);
      }
    }
    // The last block may be cut off before its blank line: it is never an event.
    if (block === blocks - 1 && rng.bool(0.3)) break;
    lines.push('');
    if (data.length > 0) events.push({ event, data: data.join('\n') });
  }
  let text = bom ? '\uFEFF' : '';
  let previous = '';
  for (const line of lines) {
    let ending: string = rng.pick(ENDINGS);
    // A blank line's "\n" straight after "\r" would read as one CRLF.
    if (line === '' && previous === '\r' && ending === '\n') ending = '\r\n';
    text += line + ending;
    previous = ending;
  }
  return { text, events };
}

function parsed(feed: (parser: PaneSseParser) => ParsedSseEvent[][]): ParsedSseEvent[] {
  return feed(new PaneSseParser()).flat();
}

describe('PaneSseParser, on any stream', () => {
  it('reads the same events from bytes whole, one byte at a time and in chunks of any size', async () => {
    await forAll({ runs: 400, seed: 0x55e0, generate: rng => ({ ...stream(rng), chunkSeed: rng.int(0, 1e9) }), show: value => showText(value.text) }, ({ text, events, chunkSeed }) => {
      const bytes = new TextEncoder().encode(text);
      assertSame(parsed(parser => [parser.pushBytes(bytes)]), events, 'the bytes whole');
      assertSame(parsed(parser => [...bytes].map(byte => parser.pushBytes(Uint8Array.of(byte)))), events, 'one byte at a time');
      const chunkRng = rngFrom(chunkSeed);
      assertSame(parsed(parser => randomChunks(chunkRng, bytes, 9).map(chunk => parser.pushBytes(chunk))), events, 'bytes in chunks');
    });
  }, PROPERTY_TEST_TIMEOUT_MS);

  it('reads the same events from text whole, one UTF-16 unit at a time and in chunks of any size', async () => {
    await forAll({ runs: 400, seed: 0x7e87, generate: rng => ({ ...stream(rng), chunkSeed: rng.int(0, 1e9) }), show: value => showText(value.text) }, ({ text, events, chunkSeed }) => {
      assertSame(parsed(parser => [parser.push(text)]), events, 'the text whole');
      assertSame(parsed(parser => text.split('').map(unit => parser.push(unit))), events, 'one unit at a time');
      const chunkRng = rngFrom(chunkSeed);
      assertSame(parsed(parser => randomChunks(chunkRng, text, 9).map(chunk => parser.push(chunk))), events, 'text in chunks');
    });
  }, PROPERTY_TEST_TIMEOUT_MS);
});

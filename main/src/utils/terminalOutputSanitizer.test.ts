import { describe, expect, it } from 'vitest';
import { sanitizeTerminalOutput } from './terminalOutputSanitizer';

describe('sanitizeTerminalOutput', () => {
  it('strips ANSI sequences and degraded xterm mode fragments', () => {
    const input = [
      '\x1b[31mred\x1b[0m',
      '[?25h[?2004hprompt$ [?2004lecho hello',
      'hello[?25l[?25h',
    ].join('\n');

    expect(sanitizeTerminalOutput(input)).toBe([
      'red',
      'prompt$ echo hello',
      'hello',
    ].join('\n'));
  });

  it('keeps ordinary bracketed output intact', () => {
    expect(sanitizeTerminalOutput('result [ok] [?not-a-mode] [123h]\n')).toBe(
      'result [ok] [?not-a-mode] [123h]\n',
    );
  });

  it('keeps literal xterm-looking text intact', () => {
    expect(sanitizeTerminalOutput('docs mention [?25h and [?2004l fragments\n')).toBe(
      'docs mention [?25h and [?2004l fragments\n',
    );
  });

  it.each([
    ['shows only the last redraw of a line', 'start\n10%\r50%\rdone\nnext', 'start\ndone\nnext'],
    ['keeps CRLF lines, including empty ones', 'one\r\n\r\ntwo\r\n', 'one\r\n\r\ntwo\r\n'],
    ['drops redraws from a line that ends in CRLF', 'old\rnew\r\nnext', 'new\r\nnext'],
    ['drops a last line that ends in a carriage return', 'kept\npending\r', 'kept\n'],
    ['drops a line whose carriage return is cut off from the newline by a stray escape', 'old\r\x1b\nnext', '\nnext'],
    ['treats U+2028 as part of the line', 'a\u2028b\rc', 'c'],
  ])('%s', (_name, input, expected) => {
    expect(sanitizeTerminalOutput(input)).toBe(expected);
  });
});

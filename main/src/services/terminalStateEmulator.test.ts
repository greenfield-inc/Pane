import { describe, expect, it } from 'vitest';
import { TerminalStateEmulator } from './terminalStateEmulator';

describe('TerminalStateEmulator', () => {
  it('preserves negotiated Win32 input mode across snapshots and split output chunks', async () => {
    const emulator = new TerminalStateEmulator(20, 5);
    emulator.write('\x1b[?90');
    emulator.write('01h');
    await emulator.waitForIdle();
    expect(emulator.serializeForRestore()).toContain('\x1b[?9001h');
    emulator.write('\x1b[?1049h');
    await emulator.waitForIdle();
    const snapshot = emulator.serializeForRestore();
    expect(snapshot).toContain('\x1b[?9001h');
    const restored = new TerminalStateEmulator(20, 5);
    restored.write(snapshot);
    await restored.waitForIdle();
    expect(restored.serializeForRestore()).toContain('\x1b[?9001h');
    restored.dispose();
    emulator.dispose();
    expect(emulator.serializeForRestore()).toContain('\x1b[?9001h');
  });

  it.each(['\x1b[?9001l', '\x1bc', '\x1b[!p'])('honors Win32 mode reset %j', async (reset) => {
    const emulator = new TerminalStateEmulator(20, 5);
    emulator.write(`\x1b[?9001h${reset}`);
    await emulator.waitForIdle();
    expect(emulator.serializeForRestore()).not.toContain('\x1b[?9001h');
    emulator.dispose();
  });

  it.each([1006, 1016])('restores mouse encoding %i after alternate buffer activation', async (mode) => {
    const emulator = new TerminalStateEmulator(20, 5);
    emulator.write('\x1b[?10');
    emulator.write(`${mode === 1006 ? '06' : '16'}h\x1b[?1049h\x1b[?1003h`);
    await emulator.waitForIdle();
    const snapshot = emulator.serializeForRestore();
    expect(snapshot).toContain('\x1b[?1003h');
    expect(snapshot.endsWith(`\x1b[?${mode}h`)).toBe(true);
    expect(snapshot.indexOf(`\x1b[?${mode}h`)).toBeGreaterThan(snapshot.indexOf('\x1b[?1049h'));
    const restored = new TerminalStateEmulator(20, 5);
    restored.write(snapshot);
    await restored.waitForIdle();
    expect(restored.serializeForRestore()).toContain(`\x1b[?${mode}h`);
    restored.dispose();
    emulator.dispose();
    expect(emulator.serializeForRestore()).toContain(`\x1b[?${mode}h`);
  });

  it.each<[string, 1006 | 1016 | undefined]>([
    ['\x1b[?1006;1016h', 1016],
    ['\x1b[?1016;1006h', 1006],
    ['\x1b[?1006h\x1b[?1016l', undefined],
    ['\x1b[?1016h\x1b[?1006l', undefined],
    ['\x1b[?1006h\x1bc', undefined],
    // DECSTR does not reset xterm's mouse service.
    ['\x1b[?1016h\x1b[!p', 1016],
  ])('honors ordered encoding transitions %j', async (stream, mode) => {
    const emulator = new TerminalStateEmulator(20, 5);
    emulator.write(stream);
    await emulator.waitForIdle();
    const snapshot = emulator.serializeForRestore();
    expect(snapshot.includes('\x1b[?1006h')).toBe(mode === 1006);
    expect(snapshot.includes('\x1b[?1016h')).toBe(mode === 1016);
    emulator.dispose();
  });

  it('renders cursor-addressed alternate-screen output as a coherent screen', async () => {
    const emulator = new TerminalStateEmulator(20, 5);

    emulator.write('\x1b[?1049h\x1b[2J\x1b[HClaude\x1b[2;1Hanswer\rworking');
    await emulator.waitForIdle();

    expect(emulator.isAlternateScreen).toBe(true);
    expect(emulator.getScreenText()).toBe('Claude\nworking');
    const serialized = emulator.serializeForRestore();
    expect(serialized).toContain('\x1b[?1049h');

    const restored = new TerminalStateEmulator(20, 5);
    restored.write(serialized);
    await restored.waitForIdle();
    expect(restored.isAlternateScreen).toBe(true);
    expect(restored.getScreenText()).toBe('Claude\nworking');
    restored.dispose();
    emulator.dispose();
  });

  it('can blank dim cells, which TUIs use for placeholder suggestions', async () => {
    const emulator = new TerminalStateEmulator(40, 5);

    emulator.write('❯ \x1b[2mTry "fix the tests"\x1b[22m\r\ntyped \x1b[2mhint\x1b[22m kept');
    await emulator.waitForIdle();

    expect(emulator.getScreenText()).toBe('❯ Try "fix the tests"\ntyped hint kept');
    expect(emulator.getScreenText({ cells: 'typed' })).toBe('❯\ntyped      kept');
    expect(emulator.getScreenText({ cells: 'ghost' })).toBe('  Try "fix the tests"\n      hint');
    emulator.dispose();
  });

  it('treats placeholder-grey text as ghost text but keeps grey frame glyphs and typed text', async () => {
    const emulator = new TerminalStateEmulator(60, 8);
    const rule = '─'.repeat(10);
    // Captured from Claude Code 2.1.283 (dark theme): rules in #888888, a busy
    // composer's `❯` and hints in #999999, a queued message above the box.
    emulator.write([
      `\x1b[38;2;80;80;80m❯\x1b[39m \x1b[38;2;153;153;153mReply with QUEUED\x1b[39m`,
      `\x1b[38;2;136;136;136m${rule}\x1b[39m`,
      `\x1b[38;2;153;153;153m❯ merge it\x1b[39m`,
      `\x1b[38;2;136;136;136m${rule}\x1b[39m`,
      `❯ typed \x1b[38;5;246msuggested\x1b[39m \x1b[90mgrey16\x1b[39m \x1b[38;2;255;255;255mwhite\x1b[39m \x1b[38;2;215;119;87mcoral\x1b[39m`,
    ].join('\r\n'));
    await emulator.waitForIdle();

    expect(emulator.getScreenText({ cells: 'typed' })).toBe([
      '❯',
      rule,
      '❯',
      rule,
      '❯ typed                  white coral',
    ].join('\n'));
    expect(emulator.getScreenText({ cells: 'ghost' })).toBe([
      '  Reply with QUEUED',
      '',
      '  merge it',
      '',
      '        suggested grey16',
    ].join('\n'));
    emulator.dispose();
  });

  it('reads typed and ghost cells of wide characters, padded rows and blank rows', async () => {
    const emulator = new TerminalStateEmulator(20, 6);
    // A plain wide row, a mixed row, a row of spaces only, and a ghost wide row.
    emulator.write('你好😀 ok  \r\n你\x1b[2m好😀\x1b[22mx\x1b[90m界\x1b[39m!\r\n   \r\n\x1b[38;5;245m提示\x1b[39m');
    await emulator.waitForIdle();

    expect(emulator.getScreenTexts()).toEqual({
      all: '你好😀 ok  \n你好😀x界!\n   \n提示',
      typed: '你好😀 ok\n你    x  !',
      ghost: '\n  好😀 界\n\n提示',
    });
    emulator.dispose();
    expect(emulator.getScreenTexts()).toEqual({
      all: '你好😀 ok  \n你好😀x界!\n   \n提示',
      typed: '你好😀 ok  \n你好😀x界!\n   \n提示',
      ghost: '',
    });
  });

  it('keeps a grey Codex » prompt glyph as structure, not ghost text', async () => {
    const emulator = new TerminalStateEmulator(60, 4);
    emulator.write('\x1b[38;2;153;153;153m»\x1b[39m \x1b[38;2;153;153;153mAsk Codex to do anything\x1b[39m');
    await emulator.waitForIdle();

    expect(emulator.getScreenText({ cells: 'typed' })).toBe('»');
    expect(emulator.getScreenText({ cells: 'ghost' })).toBe('  Ask Codex to do anything');
    emulator.dispose();
  });

  it('restores the normal screen after leaving the alternate buffer', async () => {
    const emulator = new TerminalStateEmulator(20, 5);

    emulator.write('shell prompt\r\n$ claude');
    emulator.write('\x1b[?1049h\x1b[Hagent response');
    await emulator.waitForIdle();
    expect(emulator.getScreenText()).toBe('agent response');

    emulator.write('\x1b[?1049l');
    await emulator.waitForIdle();

    expect(emulator.isAlternateScreen).toBe(false);
    expect(emulator.getScreenText()).toBe('shell prompt\n$ claude');
    emulator.dispose();
  });

  it('tracks terminal resizes', async () => {
    const emulator = new TerminalStateEmulator(10, 2);
    emulator.write('1234567890abc');
    await emulator.waitForIdle();

    emulator.resize(20, 2);
    expect(emulator.getScreenText()).toContain('1234567890');
    emulator.dispose();
  });

  it('keeps restore serialization current across output, resizes, and clears', async () => {
    const emulator = new TerminalStateEmulator(40, 2);
    emulator.write('line-1\r\nline-2\r\nline-3');
    await emulator.waitForIdle();
    expect(emulator.serializeForRestore()).not.toContain('line-1');

    // Growing the viewport pulls scrollback rows back into view.
    emulator.resize(40, 5);
    expect(emulator.serializeForRestore()).toContain('line-1');

    expect(emulator.serializeForRestore(true)).not.toContain('line-4');
    emulator.write('\r\nline-4');
    await emulator.waitForIdle();
    expect(emulator.serializeForRestore(true)).toContain('line-4');

    emulator.clearScrollback();
    expect(emulator.serializeForRestore(true)).not.toContain('line-1');
    emulator.dispose();
  });

  it('retains scrollback history in the post-dispose serialization snapshot', async () => {
    const emulator = new TerminalStateEmulator(40, 3);
    // 10 lines through a 3-row viewport: the early lines live only in scrollback
    for (let i = 1; i <= 10; i++) {
      emulator.write(`history-line-${String(i).padStart(2, '0')}\r\n`);
    }
    await emulator.waitForIdle();

    emulator.dispose();

    // destroyTerminal fires saveTerminalState without awaiting it, so the save
    // reads this snapshot after disposal — it must still include scrollback,
    // or closing a terminal silently truncates its persisted history.
    const serialized = emulator.serializeForRestore(true);
    expect(serialized).toContain('history-line-01');
    expect(serialized).toContain('history-line-10');
  });

  it('includes active input modes in restore serialization', async () => {
    const emulator = new TerminalStateEmulator(20, 5);
    emulator.write('\x1b[?1h\x1b[?1004h\x1b[?2004h');
    await emulator.waitForIdle();

    const serialized = emulator.serializeForRestore();
    expect(serialized).toContain('\x1b[?1h');
    expect(serialized).toContain('\x1b[?1004h');
    expect(serialized).toContain('\x1b[?2004h');
    emulator.dispose();
  });

  it('captures the OSC window title and updates it as it changes', async () => {
    const emulator = new TerminalStateEmulator(20, 5);
    expect(emulator.getOscTitle()).toBe('');

    emulator.write('\x1b]2;⠙ Claude\x07body');
    await emulator.waitForIdle();
    expect(emulator.getOscTitle()).toBe('⠙ Claude');

    emulator.write('\x1b]2;✳ Ready\x07');
    await emulator.waitForIdle();
    expect(emulator.getOscTitle()).toBe('✳ Ready');

    emulator.dispose();
    // Preserved after dispose, like screen text.
    expect(emulator.getOscTitle()).toBe('✳ Ready');
  });

  it('renders in-place cursor-motion repaints as clean scrollback text', async () => {
    const emulator = new TerminalStateEmulator(20, 5);

    // A spinner that repaints its status line in place via cursor-column moves
    // (not carriage returns). The raw append log of these bytes, once ANSI is
    // stripped, collapses into overlapping garbage ("Workingorking•rking...").
    // The emulator applies the motions in place, so the rendered line is clean.
    emulator.write('Working');
    emulator.write('\x1b[7D\x1b[KWorking.');
    emulator.write('\x1b[8D\x1b[KWorking..');
    emulator.write('\x1b[9D\x1b[KWorking...');
    await emulator.waitForIdle();

    const text = emulator.getScrollbackText();
    expect(text).toBe('Working...');
    expect(text).not.toContain('orking•');
    emulator.dispose();
  });

  it('limits scrollback text to the last N rendered lines', async () => {
    const emulator = new TerminalStateEmulator(40, 3);
    for (let i = 1; i <= 10; i++) {
      emulator.write(`line-${String(i).padStart(2, '0')}\r\n`);
    }
    await emulator.waitForIdle();

    const lastThree = emulator.getScrollbackText(3);
    expect(lastThree).toBe('line-08\nline-09\nline-10');

    const all = emulator.getScrollbackText();
    expect(all).toContain('line-01');
    expect(all).toContain('line-10');
    emulator.dispose();
  });

  it('counts a wrapped line as one line when joining, and skips the blank rows below it', async () => {
    const emulator = new TerminalStateEmulator(5, 8);
    // The last line wraps over three rows; its first row ends in a space.
    emulator.write('one\r\n\r\ntwo\r\nabcd efghijkl\r\n\r\n');
    await emulator.waitForIdle();

    expect(emulator.getScrollbackText(1, true)).toBe('abcd efghijkl');
    expect(emulator.getScrollbackText(3, true)).toBe('\ntwo\nabcd efghijkl');
    expect(emulator.getScrollbackText(undefined, true)).toBe('one\n\ntwo\nabcd efghijkl');
    expect(emulator.getScrollbackText(2)).toBe('efghi\njkl');
    expect(emulator.getScrollbackText(0, true)).toBe('');
    emulator.dispose();
  });

  it('preserves bounded scrollback reads after disposal', async () => {
    const emulator = new TerminalStateEmulator(40, 3);
    for (let i = 1; i <= 10; i++) {
      emulator.write(`line-${String(i).padStart(2, '0')}\r\n`);
    }
    await emulator.waitForIdle();

    emulator.dispose();

    expect(emulator.getScrollbackText(2)).toBe('line-09\nline-10');
    expect(emulator.getScrollbackText()).toContain('line-01');
  });

  it('rejects invalid scrollback line limits', () => {
    const emulator = new TerminalStateEmulator(40, 3);

    expect(() => emulator.getScrollbackText(-1)).toThrow(RangeError);
    expect(() => emulator.getScrollbackText(1.5)).toThrow(RangeError);
    expect(() => emulator.getScrollbackText(Number.POSITIVE_INFINITY)).toThrow(RangeError);

    emulator.dispose();
  });

  it('captures OSC title set via the OSC 0 form', async () => {
    const emulator = new TerminalStateEmulator(20, 5);
    emulator.write('\x1b]0;Action Required · Codex\x07');
    await emulator.waitForIdle();
    expect(emulator.getOscTitle()).toBe('Action Required · Codex');
    emulator.dispose();
  });

  it('answers a primary device-attributes request, in order with an OSC 7501 query', async () => {
    const emulator = new TerminalStateEmulator(40, 5);
    const asked: string[] = [];
    emulator.onProgramStatusQuery = () => asked.push('7501');
    emulator.onConsoleQuery = answer => asked.push(answer);
    emulator.write('\x1b]7501;?\x1b\\\x1b[c');
    emulator.write('\x1b[0c');
    // A tertiary request and a primary answer are not requests for this.
    emulator.write('\x1b[=c\x1b[?1;2c\x1b[1c');
    await emulator.waitForIdle();
    expect(asked).toEqual(['7501', '\x1b[?1;2c', '\x1b[?1;2c']);
    emulator.dispose();
  });

  it('answers a cursor-position request with where the cursor is when it is asked', async () => {
    const emulator = new TerminalStateEmulator(40, 5);
    const answers: string[] = [];
    emulator.onConsoleQuery = answer => answers.push(answer);
    emulator.write('\x1b[6n$ ls\x1b[6n\r\nab\x1b[6n');
    await emulator.waitForIdle();
    expect(answers).toEqual(['\x1b[1;1R', '\x1b[1;5R', '\x1b[2;3R']);

    // After a resize the answer follows the reflowed screen, as the bundled ConPTY expects.
    emulator.write('\r\n' + 'w'.repeat(30));
    emulator.resize(20, 5);
    emulator.write('\x1b[6n');
    await emulator.waitForIdle();
    expect(answers.at(-1)).toBe('\x1b[4;11R');
    emulator.dispose();
  });

  it('answers the other requests the built-in Windows ConPTY answers itself, in the order asked', async () => {
    const emulator = new TerminalStateEmulator(40, 5);
    const answers: string[] = [];
    emulator.onConsoleQuery = answer => answers.push(answer);
    // What a full-screen program asks at start: secondary attributes, status, DEC cursor, then primary attributes.
    emulator.write('ab\x1b[>c\x1b[5n\x1b[?6n\x1b[c');
    // Requests with other parameters, and a background-colour request, are not these.
    emulator.write('\x1b[>1c\x1b[?15n\x1b[3n\x1b]11;?\x1b\\');
    await emulator.waitForIdle();
    expect(answers).toEqual(['\x1b[>0;276;0c', '\x1b[0n', '\x1b[?1;3R', '\x1b[?1;2c']);
    emulator.dispose();
  });

  it('ends OSC 7501 running records at a new shell prompt and every record at a full reset', async () => {
    const emulator = new TerminalStateEmulator(40, 5);
    emulator.write('\x1b]7501;state=done:id=lint\x1b\\\x1b]7501;state=working:id=build\x1b\\');
    emulator.write('\x1b]133;A\x07$ ');
    await emulator.waitForIdle();
    expect(emulator.getProgramStatus()).toEqual({ state: 'done' });
    emulator.write('\x1bc');
    await emulator.waitForIdle();
    expect(emulator.getProgramStatus()).toBeUndefined();
    emulator.dispose();
  });

  it('reads OSC 7501 reports ended with BEL or ST, as Claude Code and Codex send them', async () => {
    const emulator = new TerminalStateEmulator(40, 5);
    // Claude Code 2.1.335 ends with BEL; Codex 0.172.0 with ST.
    emulator.write('\x1b]7501;state=blocked:app=claude-code:kind=permission:msg=dHJ1c3QgdGhpcyBmb2xkZXI=\x07');
    await emulator.waitForIdle();
    expect(emulator.getProgramStatus()).toEqual({ state: 'blocked', kind: 'permission', app: 'claude-code', msg: 'trust this folder' });
    emulator.write('\x1b]7501;state=clear\x07\x1b]7501;state=working:app=codex\x1b\\');
    await emulator.waitForIdle();
    expect(emulator.getProgramStatus()).toEqual({ state: 'working', app: 'codex' });
    emulator.dispose();
  });

  it('stops reading OSC 9;4 progress once a program reports over OSC 7501, until a full reset', async () => {
    const emulator = new TerminalStateEmulator(40, 5);
    emulator.write('\x1b]9;4;1;40\x07');
    await emulator.waitForIdle();
    expect(emulator.getOscProgress()).toBe('4;1;40');
    // A malformed report is not a report.
    emulator.write('\x1b]7501;state=paused\x1b\\');
    await emulator.waitForIdle();
    expect(emulator.getOscProgress()).toBe('4;1;40');
    emulator.write('\x1b]7501;state=working\x1b\\\x1b]9;4;1;80\x07');
    await emulator.waitForIdle();
    expect(emulator.getOscProgress()).toBe('');
    emulator.write('\x1bc\x1b]9;4;3\x07');
    await emulator.waitForIdle();
    expect(emulator.getOscProgress()).toBe('4;3');
    emulator.dispose();
  });

  it('hands each OSC 7577 report body to its listener unread, and ignores the reserved `?`', async () => {
    const emulator = new TerminalStateEmulator(40, 5);
    const bodies: string[] = [];
    emulator.onProgramResumeReport = body => bodies.push(body);
    emulator.write('\x1b]7577;pid=7:time=1795543200:clear=1:mac=00\x1b\\\x1b]7577;?\x07\x1b]7577;pid=8:time=1:argv=dmlt:mac=11\x07$ ');
    await emulator.waitForIdle();
    expect(bodies).toEqual(['pid=7:time=1795543200:clear=1:mac=00', 'pid=8:time=1:argv=dmlt:mac=11']);
    expect(emulator.getScreenText().trim()).toBe('$');
    emulator.dispose();
  });

  it('clears an OSC 7501 record and its children, not a sibling that shares its prefix', async () => {
    const emulator = new TerminalStateEmulator(40, 5);
    emulator.write('\x1b]7501;state=blocked:id=build/test\x1b\\\x1b]7501;state=working:id=build2\x1b\\');
    emulator.write('\x1b]7501;state=clear:id=build\x1b\\');
    await emulator.waitForIdle();
    expect(emulator.getProgramStatus()).toEqual({ state: 'working' });
    emulator.dispose();
  });
});

import { describe, expect, it } from 'vitest';
import { assessComposerEvidence, hasConfiguredCodexScreen, isSlashCommandInput, looksLikePendingComposer } from './runpaneComposerEvidence';

const stagedText = '/do TM-x';

describe('isSlashCommandInput', () => {
  it.each([
    ['/do TM-x', true],
    ['  /frobnicate x', true],
    ['\n/status\nmore', true],
    ['/', false],
    ['$discussion issue', false],
    ['ordinary prose', false],
  ])('classifies %j as %s', (input, expected) => {
    expect(isSlashCommandInput(input)).toBe(expected);
  });
});

describe('looksLikePendingComposer', () => {
  const rule = '─'.repeat(40);

  it.each([
    ['a Claude paste marker in the composer', `${rule}\n❯ [Pasted text #1 +14 lines]\n${rule}\n  ⏵⏵ bypass permissions on`, true],
    ['a Codex paste marker in the composer', '• Ran tests\n› [Pasted Content 2048 chars]\n  ctrl+enter to submit', true],
    ['a Codex » paste marker above more than the composer-less tail', '» [Pasted Content 2048 chars]\none\ntwo\nthree', true],
    ['the Codex Ctrl+Enter hint under the composer', '› deploy it\n  Press Ctrl+Enter to submit', true],
    ['a composer-less screen ending in a paste marker', 'loading…\n[Pasted Content +5 lines]', true],
    ['an earlier pasted turn above an empty Claude composer', `❯ [Pasted text #1 +14 lines]\n⏺ PASTED\n${rule}\n❯\n${rule}`, false],
    ['an earlier pasted turn far above a composer-less screen', '[Pasted text #2 +3 lines]\none\ntwo\nthree\nfour', false],
    ['ordinary output', 'normal output without markers\n[Some other bracket]', false],
  ])('%s → %s', (_label, text, expected) => {
    expect(looksLikePendingComposer(text)).toBe(expected);
  });
});

describe('hasConfiguredCodexScreen', () => {
  const rule = '─'.repeat(78);
  /** Codex 0.177's bottom rows: its framed input box, its status, then the shortcuts. */
  const framed = (draft: string[], status: string[]) =>
    ['  >_ OpenAI Codex (v0.177.0)', '', rule, ...draft, rule, ...status, '  ← for agents · ? for shortcuts     ⚠ 7 warnings · f2 to view'].join('\n');
  const empty = ['› Ask Codex to do anything'];

  it.each([
    ['a framed input box over its status', framed(empty, ['  GPT-6.2-Astra low · ~/repo']), true],
    ['a framed » input box over its status', framed(['» Ask Codex to do anything'], ['  GPT-6.3-Astra low · ~/repo']), true],
    ['a numbered draft in a » composer', framed(['» 1. write the tests'], ['  GPT-6.3-Astra low · ~/repo']), true],
    ['a » numbered menu where the composer would be', framed(['» 1. Trust and continue', '  2. Quit'], ['  GPT-6.3-Astra low · ~/repo']), false],
    ['a loading header above a » composer', `model:     loading\n${framed(['» Ask Codex to do anything'], ['  GPT-6.3-Astra low · ~/repo'])}`, false],
    ['a status wrapped over three rows', framed(empty, ['  GPT-6.2-Sol low · /mnt/c/Users/me/projects/', '  a-folder-with-a-long-name/__orchestration_session_afccfc9c-', '  6aa1-49ae-898c-25ef7cf4a13c__']), true],
    ['a frame whose status is still empty', framed(empty, ['']), false],
    ['a frame with no status row', framed(empty, []), false],
    ['a model named only in the framed draft', framed(['› Compare these models:', '  gpt-5.6 high'], ['']), false],
    ['a model named in output above, with no frame', '• Ran it\n  gpt-5.6 high\n  and more output\n› Ask Codex to do anything\n  ? for shortcuts', false],
  ])('reads %s', (_label, text, expected) => {
    expect(hasConfiguredCodexScreen(text)).toBe(expected);
  });
});

describe('assessComposerEvidence', () => {
  it.each(['? for shortcuts', '← for agents · ? for shortcuts'])(
    'keeps a Codex prompt staged with persistent footer %s', (hint) => {
      const screen = `› /do TM-x\n\n  GPT-6.1-Sol low fast · /tmp/qa\n  ${hint}`;
      expect(assessComposerEvidence({ beforeText: screen, afterText: screen, stagedText })).toBe('staged');
    },
  );
  const openCodeComposer = (text: string) => `  ┃\n  ┃  ${text.replaceAll('\n', '\n  ┃  ')}\n  ┃\n  ┃  Build\n  ╹▀▀▀▀▀▀▀▀▀▀▀▀\n  shift+tab agents  ctrl+p commands`;

  it.each(['Build', 'Build\nMake a change'])('excludes metadata when verifying %j', (input) => {
    expect(assessComposerEvidence({ beforeText: openCodeComposer(input), afterText: openCodeComposer('Ask anything…'), stagedText: input, agentType: 'opencode' })).toBe('cleared');
  });

  it('does not mistake metadata for observed staged input', () => {
    const frame = openCodeComposer('Ask anything…');
    expect(assessComposerEvidence({ beforeText: frame, afterText: frame, stagedText: 'Build', agentType: 'opencode' })).toBe('unknown');
  });

  it.each(['staged', 'cleared'] as const)('recognizes a wrapped paste badge as %s', (expected) => {
    const beforeText = openCodeComposer('[Pasted ~3\nlines]');
    const afterText = expected === 'staged' ? beforeText : openCodeComposer('Ask anything…');
    expect(assessComposerEvidence({ beforeText, afterText, stagedText: 'First\nSecond\nThird', agentType: 'opencode' })).toBe(expected);
  });

  it('verifies a transparent-theme composer without the opaque bottom border', () => {
    const transparent = (input: string) => openCodeComposer(input).replace('╹▀▀▀▀▀▀▀▀▀▀▀▀', '             ');
    expect(assessComposerEvidence({ beforeText: transparent('Do this'), afterText: transparent('Ask anything…'), stagedText: 'Do this', agentType: 'opencode' })).toBe('cleared');
  });

  it.each([
    ['unchanged input', openCodeComposer('Please implement this'), openCodeComposer('Please implement this'), 'staged'],
    ['a blank redraw', openCodeComposer('Please implement this'), '', 'unknown'],
    ['no staged input observed', openCodeComposer('Ask anything…'), openCodeComposer('Ask anything…'), 'unknown'],
    ['a wrapped input line', openCodeComposer('Please implem\nent this'), openCodeComposer('Ask anything…'), 'cleared'],
  ] as const)('handles OpenCode %s conservatively', (_name, beforeText, afterText, expected) => {
    expect(assessComposerEvidence({ beforeText, afterText, stagedText: 'Please implement this', agentType: 'opencode' }))
      .toBe(expected);
  });

  it('observes an OpenCode submission with the user turn still visible in history', () => {
    const composer = (text: string) => `  ┃\n  ┃  ${text}\n  ┃\n  ┃  Build\n  ╹▀▀▀▀▀▀▀▀▀▀▀▀\n  shift+tab agents  ctrl+p commands`;
    expect(assessComposerEvidence({
      beforeText: composer('Please implement this'),
      afterText: `  ┃  Please implement this\n\nDone.\n\n${composer('Ask anything…')}`,
      stagedText: 'Please implement this',
      agentType: 'opencode',
    })).toBe('cleared');
  });

  it('observes a submitted OpenCode paste marker without requiring the hidden text', () => {
    expect(assessComposerEvidence({
      beforeText: openCodeComposer('[Pasted ~3 lines]'),
      afterText: `First line\nSecond line\nThird line\n\n${openCodeComposer('Ask anything…')}`,
      stagedText: 'First line\nSecond line\nThird line',
      agentType: 'opencode',
    })).toBe('cleared');
  });

  const agyFrame = (prompt: string, below: string[] = ['? for shortcuts'], above: string[] = []) =>
    [...above, '─'.repeat(40), prompt, '─'.repeat(40), ...below].join('\n');

  it('tracks Antigravity staged text, paste badges, and mode placeholders', () => {
    expect(assessComposerEvidence({
      beforeText: agyFrame('> Fix the login test'),
      afterText: agyFrame('> Fix the login test'),
      stagedText: 'Fix the login test',
      agentType: 'agy',
    })).toBe('staged');

    expect(assessComposerEvidence({
      beforeText: agyFrame('> Fix the login test'),
      afterText: agyFrame('>', ['  ● Generating · 1s', '─'.repeat(40), '? for shortcuts'], ['> Fix the login test']),
      stagedText: 'Fix the login test',
      agentType: 'agy',
    })).toBe('cleared');

    expect(assessComposerEvidence({
      beforeText: agyFrame('> [Pasted text #1 +18 lines]'),
      afterText: agyFrame('>'),
      stagedText: 'Line 1\nLine 2\nLine 3',
      agentType: 'agy',
    })).toBe('cleared');

    const longSingleLine = 'x'.repeat(1001);
    expect(assessComposerEvidence({
      beforeText: agyFrame('> [Pasted text #1 1001 chars]'),
      afterText: agyFrame('> [Pasted text #1 1001 chars]'),
      stagedText: longSingleLine,
      agentType: 'agy',
    })).toBe('staged');

    expect(assessComposerEvidence({
      beforeText: agyFrame('> [Pasted text #1 1001 chars]'),
      afterText: agyFrame('>'),
      stagedText: longSingleLine,
      agentType: 'agy',
    })).toBe('cleared');

    const placeholderOnly = agyFrame('> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)', ['auto · gemini-4-neon-high']);
    expect(assessComposerEvidence({
      beforeText: placeholderOnly,
      afterText: placeholderOnly,
      stagedText: 'Auto',
      agentType: 'agy',
    })).toBe('unknown');

    for (const [prompt, footer, word] of [
      ['> Accept-edits mode: file edits auto-approved (shift+tab to cycle)', 'accept-edits · gemini-4-neon-high', 'Accept-edits'],
      ['> Best-of-N mode: parallel arms, /model to pick models (shift+tab to cycle)', 'best-of-n · gemini-4-neon-high', 'Best-of-N'],
      ['> Auto mode: edits & safe commands auto-approv...', 'auto · Gemini 4 Carbon · high', 'Auto'],
    ] as const) {
      const frame = agyFrame(prompt, [footer]);
      expect(assessComposerEvidence({
        beforeText: frame,
        afterText: frame,
        stagedText: word,
        agentType: 'agy',
      })).toBe('unknown');
    }

    const overlay = agyFrame('> Fix the login test', ['Keyboard: ↑/↓ Navigate · enter Select · esc Cancel', '? for shortcuts']);
    expect(assessComposerEvidence({
      beforeText: agyFrame('> Fix the login test'),
      afterText: overlay,
      stagedText: 'Fix the login test',
      agentType: 'agy',
    })).toBe('unknown');
  });

  const cases: Array<{
    name: string;
    beforeText: string;
    afterText: string;
    expected: ReturnType<typeof assessComposerEvidence>;
  }> = [
    {
      name: 'Codex staged input with autocomplete popup',
      beforeText: '› /do TM-x\n  /do  Run implementation workflow',
      afterText: '› /do TM-x\n  /do  Run implementation workflow',
      expected: 'staged',
    },
    {
      name: 'Codex staged input after popup closes',
      beforeText: '› /do TM-x\n  /do  Run implementation workflow',
      afterText: '› /do TM-x',
      expected: 'staged',
    },
    {
      name: 'Codex » staged input with autocomplete popup',
      beforeText: '» /do TM-x\n  /do  Run implementation workflow',
      afterText: '» /do TM-x\n  /do  Run implementation workflow',
      expected: 'staged',
    },
    {
      name: 'Codex » composer cleared with no echo',
      beforeText: '» /do TM-x',
      afterText: 'Working (1s)\n»',
      expected: 'cleared',
    },
    {
      name: 'Claude staged input row',
      beforeText: '❯ /do TM-x\n  ctrl+enter to submit',
      afterText: '❯ /do TM-x\n  ctrl+enter to submit',
      expected: 'staged',
    },
    {
      name: 'submitted input echoed in transcript with spinner',
      beforeText: '› /do TM-x',
      afterText: '› /do TM-x\nWorking (2s)\n›',
      expected: 'unknown',
    },
    {
      name: 'submitted input echoed in idle transcript',
      beforeText: '❯ /do TM-x',
      afterText: 'Human: /do TM-x\nAssistant: Done.\n❯',
      expected: 'unknown',
    },
    {
      name: 'composer cleared with no echo',
      beforeText: '› /do TM-x',
      afterText: 'Working (1s)\n›',
      expected: 'cleared',
    },
    {
      name: 'empty screen',
      beforeText: '› /do TM-x',
      afterText: '',
      expected: 'cleared',
    },
    {
      name: 'marker moved between prompt styles',
      beforeText: '› /do TM-x',
      afterText: '❯ /do TM-x',
      expected: 'unknown',
    },
  ];

  it.each(cases)('$name -> $expected', ({ beforeText, afterText, expected }) => {
    expect(assessComposerEvidence({ beforeText, afterText, stagedText })).toBe(expected);
  });

  it('keeps a framed » draft staged above the configured footer', () => {
    const rule = '─'.repeat(40);
    const screen = [
      rule,
      '» fix the bug',
      rule,
      '  GPT-6.3-Astra low · ~/repo',
      '  ? for shortcuts',
    ].join('\n');
    expect(assessComposerEvidence({
      beforeText: screen,
      afterText: screen,
      stagedText: 'fix the bug',
    })).toBe('staged');
  });

  it('returns unknown when staged text has no usable marker', () => {
    expect(assessComposerEvidence({
      beforeText: '›',
      afterText: '›',
      stagedText: ' \n ',
    })).toBe('unknown');
  });

  it('keeps a numbered Claude draft staged below a transcript numbered list', () => {
    const screen = [
      '1. an earlier item',
      '2. another earlier item',
      '',
      'Do you want to proceed?',
      '',
      '❯ 1. fix the bug',
    ].join('\n');
    expect(assessComposerEvidence({
      beforeText: screen,
      afterText: screen,
      stagedText: '1. fix the bug',
      agentType: 'claude',
    })).toBe('staged');
  });
});

// Pi 1.5.0 frames: the composer between two rules, then the folder and stats footer.
describe('assessComposerEvidence for Pi', () => {
  const rule = '─'.repeat(60);
  const piFrame = (composer: string[], topRule = rule, transcript: string[] = []) => [
    ' ▀▀█  v1.5.0', '', ...transcript, '', topRule, ...(composer.length ? composer : ['']), rule,
    '/home/dev/repo (main)', '↑10 ↓5 0.0%/128k (auto)                       mock-model',
  ].join('\n');

  it('sees staged text in the composer, and the composer cleared once pi takes it', () => {
    const staged = piFrame(['please go slow']);
    expect(assessComposerEvidence({ beforeText: staged, afterText: staged, stagedText: 'please go slow', agentType: 'pi' })).toBe('staged');
    const taken = piFrame([], '── ⠋ Working ' + '─'.repeat(47), [' please go slow']);
    expect(assessComposerEvidence({ beforeText: staged, afterText: taken, stagedText: 'please go slow', agentType: 'pi' })).toBe('cleared');
  });

  it('reads a long paste by its marker', () => {
    const text = Array.from({ length: 12 }, (_, i) => `paste line ${i}`).join('\n');
    const staged = piFrame(['[paste #1 +12 lines]']);
    expect(assessComposerEvidence({ beforeText: staged, afterText: staged, stagedText: text, agentType: 'pi' })).toBe('staged');
    expect(assessComposerEvidence({ beforeText: staged, afterText: piFrame([]), stagedText: text, agentType: 'pi' })).toBe('cleared');
  });

  it('does not count the message echoed in the transcript as still staged', () => {
    const staged = piFrame(['run a tool now']);
    const after = piFrame([], rule, [' run a tool now', ' $ sleep 4; echo tool-ran']);
    expect(assessComposerEvidence({ beforeText: staged, afterText: after, stagedText: 'run a tool now', agentType: 'pi' })).toBe('cleared');
  });

  it('is unknown without pi\'s footer, as on the trust prompt', () => {
    const trust = [rule, ' Trust project folder?', ' → Trust', ' ↑↓ navigate  enter select  escape/ctrl+c cancel', rule].join('\n');
    expect(assessComposerEvidence({ beforeText: trust, afterText: trust, stagedText: 'hello', agentType: 'pi' })).toBe('unknown');
  });
});

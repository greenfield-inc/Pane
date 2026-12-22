import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { claudeFolderTrustKey, detectAgentBackgroundWork, detectAgentComposer, detectAgentFromScreen, readComposerFor, screenShowsQueuedMessage } from './agentScreenSignature';
import { CLAUDE_API_ENOTFOUND_SCREEN, CLAUDE_API_SLEEP_SCREEN } from '../agentStatus/__fixtures__/claudeApiErrorScreens';
import { NOTICE } from '../sessionEvents/sessionEvents';

const rule = '─'.repeat(40);

describe('detectAgentFromScreen', () => {
  it('recognises Claude by its closed composer box', () => {
    expect(detectAgentFromScreen(`✻ Done\n${rule}\n❯ \n${rule}\n  ? for shortcuts`)).toBe('claude');
    expect(detectAgentFromScreen(`${rule}\n❯ half-typed prompt\n${rule}`)).toBe('claude');
  });

  it('does not take a shell prompt or a Claude menu for the composer box', () => {
    expect(detectAgentFromScreen('~/repo on main\n❯ ')).toBeUndefined();
    expect(detectAgentFromScreen(`${rule}\n❯ `)).toBeUndefined();
    expect(detectAgentFromScreen(`${rule}\n Accessing workspace:\n\n ❯ No, exit\n   Yes, I trust this folder`)).toBeUndefined();
  });

  it('recognises Codex by its header and prompt', () => {
    const codex = '╭────────────╮\n│ >_ OpenAI Codex (v0.157.1) │\n╰────────────╯\n\n› Ask Codex to do anything\n';
    expect(detectAgentFromScreen(codex)).toBe('codex');
    expect(detectAgentFromScreen('› Ask Codex to do anything\n')).toBeUndefined();
    expect(detectAgentFromScreen('OpenAI Codex docs\n$ ')).toBeUndefined();
  });

  // A wrapper (`agent-farm run`) can start the agent in a folder it has not trusted yet (#743).
  it("recognises Claude and Codex by their folder-trust prompts", () => {
    const claudeTrust = [
      rule,
      ' Accessing workspace:',
      ' /tmp/untrusted-repo',
      " Quick safety check: Is this a project you created or one you trust? (Like your",
      " Claude Code'll be able to read, edit, and execute files here.",
      ' ❯ No, exit',
      '   Yes, I trust this folder',
      ' Enter to confirm · Esc to cancel',
    ].join('\n');
    expect(detectAgentFromScreen(claudeTrust)).toBe('claude');
    const codexTrust = [
      '  Folder access',
      '  Trust this folder? Codex can read, edit, and run files here, subject to your permission',
      '› 1. Trust and continue',
      '  2. Quit',
      '  enter continue · esc quit',
    ].join('\n');
    expect(detectAgentFromScreen(codexTrust)).toBe('codex');
  });

  it('ignores empty screens', () => {
    expect(detectAgentFromScreen(undefined)).toBeUndefined();
    expect(detectAgentFromScreen('')).toBeUndefined();
  });
});

describe('detectAgentComposer', () => {
  it('reads held text in the Claude and Codex composers', () => {
    expect(detectAgentComposer(`${rule}\n❯ ship it\n${rule}`, 'claude')).toEqual({ isPresent: true, hasUndeliveredText: true });
    expect(detectAgentComposer(`${rule}\n❯ \n${rule}`, 'claude')).toEqual({ isPresent: true, hasUndeliveredText: false });
    expect(detectAgentComposer('› Ask Codex to do anything', 'codex')).toEqual({ isPresent: true, hasUndeliveredText: false });
    expect(detectAgentComposer('› run tests', 'codex')).toEqual({ isPresent: true, hasUndeliveredText: true });
    expect(detectAgentComposer('model:     loading\n› ', 'codex')).toEqual({ isPresent: false, hasUndeliveredText: false });
  });

  it('reports no composer for agents Pane cannot read', () => {
    expect(detectAgentComposer(`${rule}\n❯ ship it\n${rule}`, 'cursor')).toEqual({ isPresent: false, hasUndeliveredText: false });
    expect(detectAgentComposer(`${rule}\n❯ ship it\n${rule}`, undefined)).toEqual({ isPresent: false, hasUndeliveredText: false });
  });
});

describe('detectAgentComposer with typed and ghost layers', () => {
  it('reads a Claude suggestion as ghost text, not held input, and keeps real typed text', () => {
    const text = `✻ Done\n${rule}\n❯ merge it\n${rule}\n  ? for shortcuts`;
    const typedText = `✻ Done\n${rule}\n❯\n${rule}\n  ? for shortcuts`;
    const ghostText = '\n\n  merge it\n\n';
    expect(detectAgentComposer(text, 'claude', { typedText, ghostText })).toEqual({
      isPresent: true,
      hasUndeliveredText: false,
      ghostText: 'merge it',
    });

    const typed = `${rule}\n❯ ship it\n${rule}`;
    expect(detectAgentComposer(typed, 'claude', { typedText: typed, ghostText: '' })).toEqual({ isPresent: true, hasUndeliveredText: true });
  });

  it('reads Claude\'s queued-messages hint as ghost text and ignores the queued message above the box', () => {
    const text = `❯ Reply with QUEUED\n  ctrl+x ctrl+s to send now\n${rule}\n❯ Press up to edit queued messages\n${rule}`;
    const typedText = `❯\n\n${rule}\n❯\n${rule}`;
    const ghostText = '  Reply with QUEUED\n  ctrl+x ctrl+s to send now\n\n  Press up to edit queued messages\n';
    expect(detectAgentComposer(text, 'claude', { typedText, ghostText })).toEqual({
      isPresent: true,
      hasUndeliveredText: false,
      ghostText: 'Press up to edit queued messages',
    });
  });

  it('reads any dim Codex placeholder as ghost text, and the loading header from the full screen', () => {
    const text = '│ model:     gpt │\n› Explain this codebase\n  ? for shortcuts';
    const typedText = '│            gpt │\n›\n';
    const ghostText = '│ model:         │\n  Explain this codebase\n  ? for shortcuts';
    expect(detectAgentComposer(text, 'codex', { typedText, ghostText })).toEqual({
      isPresent: true,
      hasUndeliveredText: false,
      ghostText: 'Explain this codebase',
    });
    expect(detectAgentComposer('│ model:     loading │\n› ', 'codex', { typedText: '│            loading │\n›', ghostText: '' }))
      .toEqual({ isPresent: false, hasUndeliveredText: false });
  });
});

describe('a Claude composer whose border carries a label (#1757)', () => {
  const titledTop = '──────────────────────────────────────── 1 task running ──';
  const titledBottom = '──────────────────────────────────────────── queued ──';

  it('finds an empty composer under a titled top border', () => {
    expect(detectAgentComposer(`✻ Done\n${titledTop}\n❯ \n${rule}\n  ? for shortcuts`, 'claude'))
      .toEqual({ isPresent: true, hasUndeliveredText: false });
  });

  it('finds the composer with a titled closing border and still reads held text', () => {
    expect(detectAgentComposer(`${titledTop}\n❯ half typed\n${titledBottom}`, 'claude'))
      .toEqual({ isPresent: true, hasUndeliveredText: true });
    expect(detectAgentComposer(`${rule}\n❯ \n${titledBottom}\n  ⏵⏵ bypass permissions on · 1 shell`, 'claude'))
      .toEqual({ isPresent: true, hasUndeliveredText: false });
  });

  it('does not count the queued-message or paste-again hints as a draft', () => {
    expect(detectAgentComposer(`${titledTop}\n❯ Press up to edit queued messages\n${rule}`, 'claude'))
      .toEqual({ isPresent: true, hasUndeliveredText: false });
    expect(detectAgentComposer(`${rule}\n❯ Paste again to expand\n${rule}`, 'claude'))
      .toEqual({ isPresent: true, hasUndeliveredText: false });
  });

  it('does not take a prompt under no border for a composer', () => {
    expect(detectAgentComposer('some output ── note ──\n❯ ', 'claude')).toEqual({ isPresent: false, hasUndeliveredText: false });
  });

  it('identifies Claude and reads its background shell under a titled border', () => {
    const screen = `✻ Crunched for 4s\n${titledTop}\n❯ \n${titledBottom}\n  ⏵⏵ bypass permissions on · 1 shell · ← 1 agent`;
    expect(detectAgentFromScreen(screen)).toBe('claude');
    expect(detectAgentBackgroundWork(screen, 'claude')).toBe('1 shell');
  });
});

describe('screenShowsQueuedMessage', () => {
  it('finds a message Claude queued above its composer', () => {
    const screen = `✻ Working…\n❯ Reply with the single word QUEUED\n  ctrl+x ctrl+s to send now\n${rule}\n❯ Press up to edit queued messages\n${rule}`;
    expect(screenShowsQueuedMessage(screen, 'claude', 'Reply with the single word QUEUED')).toBe(true);
    expect(screenShowsQueuedMessage(screen, 'claude', 'Something else')).toBe(false);
    // Without the queue hint, the same line is an earlier turn.
    const earlier = `❯ Reply with the single word QUEUED\n⏺ QUEUED\n${rule}\n❯\n${rule}`;
    expect(screenShowsQueuedMessage(earlier, 'claude', 'Reply with the single word QUEUED')).toBe(false);
  });

  it('finds a message Codex holds for its next turn', () => {
    const screen = '• Messages to be submitted after next tool call (press esc to interrupt and send immediately)\n'
      + '  ↳ Reply with the single word QUEUED\n› Ask Codex to do anything';
    expect(screenShowsQueuedMessage(screen, 'codex', 'Reply with the single word QUEUED\nmore lines')).toBe(true);
    expect(screenShowsQueuedMessage(screen, 'claude', 'Reply with the single word QUEUED')).toBe(false);
    expect(screenShowsQueuedMessage(screen, undefined, 'Reply with the single word QUEUED')).toBe(false);
  });
});

// Bottoms of real screens: Claude Code 2.1.301 and Codex 0.163.0, captured in tmux at 120 columns.
const claudeRule = '────────────────────────────────────────────────────────────';
const claudeIdle = (footer: string[]) => [
  '⏺ STARTED',
  '',
  '✻ Crunched for 4s · done 11:08 AM · 1 shell still running',
  '',
  claudeRule,
  '❯ wait for the background sleep to finish',
  claudeRule,
  '   Model: Haiku 5.5  Ctx: 55.4k (5%)  rr-repo  ● main',
  ...footer,
].join('\n');
const codexIdle = (aboveprompt: string[]) => [
  '• STARTED2',
  '',
  '  Worked for 4s • 11:22 AM',
  ...aboveprompt,
  '',
  '› Ask Codex to do anything',
  '',
  '  GPT-6.1-Sol default · ~/repo',
  '  ← for agents · ? for shortcuts                                         ⚠ 1 warning · f2 to view',
].join('\n');

describe('detectAgentBackgroundWork', () => {
  it('reads running background shells from the Claude footer', () => {
    expect(detectAgentBackgroundWork(claudeIdle(['  ⏵⏵ bypass permissions on · 1 shell · ← 1 agent']), 'claude')).toBe('1 shell');
    expect(detectAgentBackgroundWork(claudeIdle(['  ? for shortcuts · 3 shells']), 'claude')).toBe('3 shells');
  });

  it('reads a running background subagent listed under the Claude footer', () => {
    const screen = claudeIdle([
      '  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← 1 agent',
      '  ⏺ main',
      '  ◯ general-purpose  Count lines in /usr/share/dict files                  14s · ↓ 35.4k tokens',
    ]);
    expect(detectAgentBackgroundWork(screen, 'claude')).toBe('background agent general-purpose');
  });

  it('sees nothing once Claude\'s background work has ended, whatever the transcript above says', () => {
    expect(detectAgentBackgroundWork(claudeIdle(['  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← 1 agent']), 'claude')).toBeUndefined();
    expect(detectAgentBackgroundWork(claudeIdle(['  ⏵⏵ bypass permissions on (shift+tab to cycle) · /tasks to see subagents · ← 1 agent']), 'claude')).toBeUndefined();
  });

  it('reads Codex background terminals above its prompt', () => {
    expect(detectAgentBackgroundWork(codexIdle(['  1 background terminal running · /ps to view · /stop to close']), 'codex')).toBe('1 background terminal running');
    expect(detectAgentBackgroundWork(codexIdle([]), 'codex')).toBeUndefined();
  });

  it('ignores agents it cannot read and a footer from the wrong agent', () => {
    expect(detectAgentBackgroundWork(claudeIdle(['  · 1 shell']), 'cursor')).toBeUndefined();
    expect(detectAgentBackgroundWork(codexIdle(['  1 background terminal running · /ps to view']), 'claude')).toBeUndefined();
  });
});

describe('a Claude turn that ended on an API error', () => {
  it('still identifies Claude, so a wrapper around it (agent-farm) gets agent events', () => {
    expect(detectAgentFromScreen(CLAUDE_API_ENOTFOUND_SCREEN)).toBe('claude');
    expect(detectAgentFromScreen(CLAUDE_API_SLEEP_SCREEN)).toBe('claude');
  });

  it('shows no background work, so a missing report is not held back', () => {
    expect(detectAgentBackgroundWork(CLAUDE_API_ENOTFOUND_SCREEN, 'claude')).toBeUndefined();
    expect(detectAgentBackgroundWork(CLAUDE_API_SLEEP_SCREEN, 'claude')).toBeUndefined();
  });
});

describe('claudeFolderTrustKey', () => {
  const menu = (pathRows: string[], selected: 'No' | 'Yes') => [
    ' Accessing workspace:', '', ...pathRows, '',
    " Claude Code'll be able to read, edit, and execute files here.", '',
    ` ${selected === 'No' ? '❯' : ' '} No, exit`, ` ${selected === 'Yes' ? '❯' : ' '} Yes, I trust this folder`,
  ].join('\n');
  const folder = '/Users/me/.pane/sessions/__orchestration_session_0123__';
  // At 40 columns Claude fits 38 path characters a row, inside a one-column margin.
  const wrapped = [` ${folder.slice(0, 38)}`, ` ${folder.slice(38)}`];

  it('moves to Yes, then confirms, for the folder itself, on one row or wrapped', () => {
    expect(claudeFolderTrustKey(menu([` ${folder}`], 'No'), folder, 80)).toBe('\x1b[B');
    expect(claudeFolderTrustKey(menu(wrapped, 'Yes'), folder, 40)).toBe('\r');
  });

  describe('as Claude Code 2.1.355 words it', () => {
    const own = '/Users/Shared/pcr/pane/sessions/__orchestration_session_00000000-0000-4000-8000-000000000001__';
    const fixture = (name: string) => readFileSync(new URL(`../agentStatus/__fixtures__/screens/claude-trust-2.1.355-${name}.txt`, import.meta.url), 'utf8');

    it('answers for the folder itself, behind a bar when wrapped and without one on a single row', () => {
      expect(claudeFolderTrustKey(fixture('80'), own, 80)).toBe('\x1b[B');
      expect(claudeFolderTrustKey(fixture('80-yes'), own, 80)).toBe('\r');
      expect(claudeFolderTrustKey(fixture('40'), own, 40)).toBe('\x1b[B');
      expect(claudeFolderTrustKey(fixture('160'), own, 160)).toBe('\x1b[B');
      expect(detectAgentFromScreen(fixture('80'))).toBe('claude');
    });

    it('leaves a whole repository to the person, and still knows Claude by it', () => {
      expect(claudeFolderTrustKey(fixture('80-repository'), '/Users/Shared/pcr/gitrepo', 80)).toBeUndefined();
      expect(detectAgentFromScreen(fixture('80-repository'))).toBe('claude');
    });

    it('leaves another folder, one with spaces, and one wrapped at another width', () => {
      const spaced = '/Users/Shared/pcr/my shop folder with spaces in its name that is long enough to wrap';
      expect(claudeFolderTrustKey(fixture('80'), `${own}x`, 80)).toBeUndefined();
      expect(claudeFolderTrustKey(fixture('80'), own, 100)).toBeUndefined();
      for (const folder of [spaced, spaced.replace('name that', 'namethat')]) expect(claudeFolderTrustKey(fixture('60-spaces'), folder, 60)).toBeUndefined();
    });
  });

  it('leaves any other path unanswered', () => {
    for (const other of ['/tmp/project/sessions/__orchestration_session_0123__', `${folder}-project`, `${folder}/project`]) {
      expect(claudeFolderTrustKey(menu([` ${other}`], 'Yes'), folder, 80)).toBeUndefined();
    }
  });

  it('leaves the menu when a space could hide at a line break', () => {
    // `.../__orchestr ation...`: the space ends the first row and the screen drops it.
    expect(claudeFolderTrustKey(menu([` ${folder.slice(0, 37)} `, ` ${folder.slice(37)}`], 'Yes'), folder, 40)).toBeUndefined();
    // The same space starting the second row.
    expect(claudeFolderTrustKey(menu([` ${folder.slice(0, 38)}`, `  ${folder.slice(38)}`], 'Yes'), folder, 40)).toBeUndefined();
    // Rows that do not match the terminal's width cannot be read as one path.
    expect(claudeFolderTrustKey(menu(wrapped, 'Yes'), folder, 80)).toBeUndefined();
  });
});

describe('the line Pane types for Session events', () => {
  // Claude Code 2.1.355 at 80x30, from the run where an event stayed in the box for good.
  const event = `[From Pane] 1 event. Act on each once, by its id.
[M-3] hours: report done
  | Added src/hours.js (isOpen, describe) and test/hours.test.js, committed as 916553a on bench/hours. npm test: 13 of 13 pass; worktree clean.`;
  const border = (columns: number, label = '') => label.padEnd(columns, '─');
  const scrolled = [border(80, '─── ↑ 1 more '), '  [M-3] hours: report done', '    | Added src/hours.js (isOpen, describe) and test/hours.test.js, committed',
    '  as 916553a on bench/hours. npm test: 13 of 13 pass; worktree clean.', border(80), '  ⏵⏵ bypass permissions on (shift+tab to cycle)'].join('\n');
  /** Claude's box around text it wraps at `columns`, at a word or, `hard`, in the middle of one. */
  const box = (text: string, columns: number, hard = false) => {
    const rows: string[] = [''];
    for (const part of hard ? [...text] : text.split(/(?<= )/u)) {
      if ((rows[rows.length - 1] + part).trimEnd().length > columns - 3) rows.push('');
      rows[rows.length - 1] += part;
    }
    return ['⏺ Done.', border(columns), ...rows.map((row, index) => `${index === 0 ? '❯' : ' '} ${row}`), border(columns), '  ⏵⏵ bypass permissions on'].join('\n');
  };

  it('is why the event itself is never typed: a box that scrolled can\'t be told from another text', () => {
    expect(readComposerFor(event, scrolled, 'claude', {}, true)).toBe('other');
  });

  it.each([20, 40, NOTICE.length + 2, NOTICE.length + 3, NOTICE.length + 4, 80, 200])('is known in a box %i columns wide, just typed or left from before', columns => {
    for (const screen of [box(NOTICE, columns), box(NOTICE, columns, true)]) {
      expect(screen.split('\n').length).toBeLessThanOrEqual(3 + 4);
      expect(readComposerFor(NOTICE, screen, 'claude', {}, true)).toBe('holds');
      expect(readComposerFor(NOTICE, screen, 'claude', {}, false)).toBe('holds');
    }
  });

  it.each(['wait, first look at 日本語 ', 'x'])('is not sent with the person\'s draft %s before, after or around it', draft => {
    for (const text of [draft, draft + NOTICE, NOTICE + draft, draft + NOTICE + draft]) {
      expect(readComposerFor(NOTICE, box(text, 80), 'claude', {}, false)).toBe('other');
    }
    expect(readComposerFor(NOTICE, scrolled, 'claude', {}, false)).toBe('other');
    expect(readComposerFor(NOTICE, box('', 80), 'claude', {}, false)).toBe('empty');
  });
});

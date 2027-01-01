import { describe, expect, it } from 'vitest';
import { agentFrameOnScreen, claudeFolderTrustKey, detectAgentBackgroundWork, detectAgentComposer, detectAgentFromScreen, readAgentComposerText, readComposerFor, screenShowsQueuedMessage, showsCodexSecurityBanner } from './agentScreenSignature';
import { CLAUDE_API_ENOTFOUND_SCREEN, CLAUDE_API_SLEEP_SCREEN } from '../agentStatus/__fixtures__/claudeApiErrorScreens';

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

  it('recognises Codex startup menus by its header and prompt glyphs', () => {
    const update = [
      '╭────────────────────────────╮',
      '│ >_ OpenAI Codex (v0.160.1) │',
      '╰────────────────────────────╯',
      '  Update available · 0.160.1 → 0.999.0',
      '› 1. Update now',
      '  2. Skip',
      '  3. Skip until next version',
      '',
      '  enter continue · esc skip',
    ].join('\n');
    expect(detectAgentFromScreen(update)).toBe('codex');
    expect(agentFrameOnScreen(update)).toBeDefined();

    const daemon = [
      '  OpenAI Codex',
      '  Background server has incompatible feature settings',
      '  1. Run without daemon this time',
      '  2. Restart with these settings',
      '» 3. Cancel',
    ].join('\n');
    expect(detectAgentFromScreen(daemon)).toBe('codex');
  });

  it('does not take a plain shell ❯ prompt for Codex', () => {
    const screen = ['  >_ OpenAI Codex (v0.157.1)', '• Done', '❯ '].join('\n');
    expect(detectAgentFromScreen(screen)).toBeUndefined();
    expect(agentFrameOnScreen(screen)).toBeUndefined();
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

describe('Codex’s » composer (#2285 Bug 2)', () => {
  const frame = (content: string) => `${rule}\n${content}\n${rule}`;
  const header = '╭────────────────────────────╮\n│ >_ OpenAI Codex (v0.177.0) │\n╰────────────────────────────╯';

  it('recognises the framed » composer from the screen and its header', () => {
    const screen = `${header}\n${frame('» Ask Codex to do anything')}\n  GPT-6.3-Astra low · ~/repo`;
    expect(detectAgentFromScreen(screen)).toBe('codex');
    expect(agentFrameOnScreen(screen)).toBeDefined();
    expect(detectAgentComposer(frame('» Ask Codex to do anything'), 'codex')).toEqual({ isPresent: true, hasUndeliveredText: false });
  });

  it('reads an empty prompt, held drafts and pasted content', () => {
    expect(detectAgentComposer(frame('»'), 'codex')).toEqual({ isPresent: true, hasUndeliveredText: false });
    expect(detectAgentComposer(frame('» Continue the existing task'), 'codex')).toEqual({ isPresent: true, hasUndeliveredText: true });
    expect(readAgentComposerText(frame('» Continue the existing task'), 'codex')).toBe('Continue the existing task');
    expect(readAgentComposerText(frame('» [Pasted Content 2048 chars]'), 'codex')).toBe('[Pasted Content 2048 chars]');
    expect(readComposerFor('Continue the existing task', frame('» Continue the existing task'), 'codex', {}, false)).toBe('holds');
    expect(readComposerFor(undefined, frame('» Ask Codex to do anything'), 'codex', {}, false)).toBe('empty');
  });

  it('keeps a numbered draft in the composer', () => {
    expect(detectAgentComposer(frame('» 1. write the tests'), 'codex')).toEqual({ isPresent: true, hasUndeliveredText: true });
    expect(readAgentComposerText(frame('» 1. write the tests'), 'codex')).toBe('1. write the tests');
  });

  it('does not treat numbered Codex menu rows as its composer', () => {
    for (const glyph of ['›', '»']) {
      const menu = [
        '  Trust this folder? Codex can read, edit, and run files here',
        `${glyph} 1. Trust and continue`,
        '  2. Quit',
        '  enter continue · esc quit',
      ].join('\n');
      expect(detectAgentComposer(menu, 'codex')).toEqual({ isPresent: false, hasUndeliveredText: false });
      expect(readAgentComposerText(menu, 'codex')).toBeUndefined();
    }

    const update = [
      '  Update available · 0.160.1 → 0.999.0',
      '» 1. Update now',
      '  2. Skip',
      '  3. Skip until next version',
      '',
      '  enter continue · esc skip',
    ].join('\n');
    expect(detectAgentComposer(update, 'codex')).toEqual({ isPresent: false, hasUndeliveredText: false });
  });

  it('recognises a footerless approval menu across a blank line and command snippet', () => {
    const approval = [
      '  Would you like to run the following command?',
      '',
      '  $ rm -rf build',
      '',
      '› 1. Yes, proceed (y)',
      "  2. Yes, and don't ask again for commands that start with `rm -rf` (p)",
      '  3. No, and tell Codex what to do differently (esc)',
    ].join('\n');
    expect(detectAgentComposer(approval, 'codex')).toEqual({ isPresent: false, hasUndeliveredText: false });
    expect(readAgentComposerText(approval, 'codex')).toBeUndefined();
  });

  it('recognises a footerless update menu across its release notes', () => {
    const update = [
      '  Update available · 0.160.1 → 0.999.0',
      '  Release notes: https://github.com/openai/codex/releases/latest',
      '',
      '› 1. Update now (runs `brew upgrade --cask codex`)',
      '  2. Skip',
      '  3. Skip until next version',
    ].join('\n');
    expect(detectAgentComposer(update, 'codex')).toEqual({ isPresent: false, hasUndeliveredText: false });
    expect(readAgentComposerText(update, 'codex')).toBeUndefined();
  });

  it('recognises a menu whose wrapped option descriptions reach the footer', () => {
    const menu = [
      '  Update Model Permissions',
      '',
      '› 1. Ask for approval  Read and edit workspace files and run commands, with',
      '                       approval required for internet access or edits outside',
      '                       the workspace',
      '  2. Full Access       Use with caution: Codex can edit files outside this',
      '                       workspace and access the internet without approval',
      '',
      '  enter select · esc back',
    ].join('\n');
    expect(detectAgentComposer(menu, 'codex')).toEqual({ isPresent: false, hasUndeliveredText: false });
    expect(readAgentComposerText(menu, 'codex')).toBeUndefined();
  });

  it('recognises a model-migration menu with slash-form controls', () => {
    const menu = [
      '  Codex just got an upgrade. Introducing',
      '  gpt-5.1-codex-max.',
      '',
      '› 1. Try new model',
      '  2. Use existing model',
      '',
      '  enter/esc confirm · ⌃c quit',
    ].join('\n');
    expect(detectAgentComposer(menu, 'codex')).toEqual({ isPresent: false, hasUndeliveredText: false });
    expect(readAgentComposerText(menu, 'codex')).toBeUndefined();
  });

  it('keeps numbered drafts local instead of reading earlier transcript lines as menu structure', () => {
    const framed = [rule, '» 1. fix the tests', '2. add tests', rule].join('\n');
    expect(detectAgentComposer(framed, 'codex')).toEqual({ isPresent: true, hasUndeliveredText: true });
    expect(readAgentComposerText(framed, 'codex')).toBe('1. fix the tests');

    const unframed = ['» 1. fix the tests', '2. add tests'].join('\n');
    expect(detectAgentComposer(unframed, 'codex')).toEqual({ isPresent: true, hasUndeliveredText: true });

    const withComposerFooter = [
      '» 1. fix the bug',
      '  2. run tests',
      '  gpt-5.5 high · 98% left',
      '  ? for shortcuts',
    ].join('\n');
    expect(detectAgentComposer(withComposerFooter, 'codex')).toEqual({ isPresent: true, hasUndeliveredText: true });
    expect(readAgentComposerText(withComposerFooter, 'codex')).toBe('1. fix the bug');

    const belowTranscript = [
      '1. an earlier item',
      '2. another earlier item',
      '',
      'Do you want to proceed?',
      '',
      '» 1. fix the bug',
    ].join('\n');
    expect(detectAgentComposer(belowTranscript, 'codex')).toEqual({ isPresent: true, hasUndeliveredText: true });
    expect(readAgentComposerText(belowTranscript, 'codex')).toBe('1. fix the bug');
  });

  it('recognises the security setup selector with the new marker', () => {
    const banner = [
      '  Set up security for Daybreak mode',
      '» 1. Set up security',
      '  Press a number to choose · esc to dismiss · type to continue',
    ].join('\n');
    expect(showsCodexSecurityBanner(banner, 'codex')).toBe(true);
  });

  it('finds background work above the new prompt', () => {
    const screen = [
      '• STARTED',
      '  1 background terminal running · /ps to view · /stop to close',
      frame('» Ask Codex to do anything'),
      '  GPT-6.3-Astra low · ~/repo',
      '  ? for shortcuts',
    ].join('\n');
    expect(detectAgentBackgroundWork(screen, 'codex')).toBe('1 background terminal running');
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

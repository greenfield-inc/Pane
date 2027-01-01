import { describe, expect, it } from 'vitest';
import { detectAgentState } from './manifestEngine';
import {
  AGY_MANIFEST,
  CLAUDE_MANIFEST,
  CODEX_MANIFEST,
  CURSOR_MANIFEST,
  GENERIC_MANIFEST,
  OPENCODE_MANIFEST,
  PI_MANIFEST,
  getManifestForAgent,
} from './manifests';
import { CLAUDE_API_ENOTFOUND_SCREEN, CLAUDE_API_RETRYING_SCREEN, CLAUDE_API_SLEEP_SCREEN } from './__fixtures__/claudeApiErrorScreens';

const screen = (s: string, oscTitle = '', oscProgress = '') => ({ screen: s, oscTitle, oscProgress });

describe('getManifestForAgent', () => {
  it('resolves bespoke manifests, with the generic fallback covering everything else', () => {
    expect(getManifestForAgent('claude')).toBe(CLAUDE_MANIFEST);
    expect(getManifestForAgent('codex')).toBe(CODEX_MANIFEST);
    expect(getManifestForAgent('cursor')).toBe(CURSOR_MANIFEST);
    expect(getManifestForAgent('opencode')).toBe(OPENCODE_MANIFEST);
    expect(getManifestForAgent('pi')).toBe(PI_MANIFEST);
    expect(getManifestForAgent('agy')).toBe(AGY_MANIFEST);
    expect(getManifestForAgent('aider')).toBe(GENERIC_MANIFEST);
    expect(getManifestForAgent(undefined)).toBe(GENERIC_MANIFEST);
    expect(getManifestForAgent(null)).toBe(GENERIC_MANIFEST);
  });
});

describe('CLAUDE_MANIFEST', () => {
  it('classifies a bash permission prompt as blocked', () => {
    const s = [
      '● I will run a command',
      '',
      'Bash command',
      '  ls -la',
      '',
      'Do you want to proceed?',
      '❯ 1. Yes',
      '  2. No, and tell Claude what to do differently (esc)',
    ].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
    expect(r.visibleBlocker).toBe(true);
  });

  it('classifies a generic permission prompt after a rule as blocked', () => {
    const s = [
      'context',
      '──────────────────────',
      'Do you want to proceed?',
      '❯ 1. Yes',
      '  2. No (esc to cancel)',
    ].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
  });

  // Claude Code 2.1.289 titles: "◐ Hi" / "◑ Hi" while a turn runs, "✳ Hi" between turns.
  it.each(['◐ Hi', '◑ Hi'])('sees the half-circle title %s as visible work over an idle prompt box', title => {
    const s = ['some prior output', '────────────', ' ❯ ', '────────────'].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s, title));
    expect(r.state).toBe('working');
    expect(r.visibleWorking).toBe(true);
  });

  it('keeps the star title between turns idle', () => {
    const s = ['some prior output', '────────────', ' ❯ ', '────────────'].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s, '✳ Hi'));
    expect(r.state).toBe('idle');
    expect(r.visibleWorking).toBe(false);
  });

  it('classifies an empty prompt box as idle via live_prompt_box', () => {
    const s = ['some prior output', '────────────', ' ❯ ', '────────────'].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s));
    expect(r.state).toBe('idle');
    expect(r.matchedRuleId).toBe('live_prompt_box');
  });

  // Real Claude Code 2.1.282 screens from launching in an untrusted folder.
  it('classifies the folder-trust prompt as blocked', () => {
    const s = [
      '',
      '─'.repeat(100),
      ' Accessing workspace:',
      '',
      ' /tmp/untrusted-repo',
      '',
      " Quick safety check: Is this a project you created or one you trust? (Like your own code, a",
      " well-known open source project, or work from your team). If not, take a moment to review what's in",
      ' this folder first.',
      '',
      " Claude Code'll be able to read, edit, and execute files here.",
      '',
      ' Security guide',
      '',
      ' ❯ No, exit',
      '   Yes, I trust this folder',
      '',
      ' Enter to confirm · Esc to cancel',
    ].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
    expect(r.visibleBlocker).toBe(true);
    expect(r.matchedRuleId).toBe('workspace_trust_prompt');
  });

  it('stops matching the folder-trust prompt once Claude exits to the shell below it', () => {
    const s = [
      '',
      '─'.repeat(100),
      ' Accessing workspace:',
      '',
      ' /tmp/untrusted-repo',
      '',
      ' ❯ No, exit',
      '   Yes, I trust this folder',
      '',
      ' Enter to confirm · Esc to cancel',
      'parsas@host untrusted-repo % ',
    ].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s));
    expect(r.matchedRuleId).not.toBe('workspace_trust_prompt');
  });

  // Real Claude Code 2.1.314 screen from `claude --dangerously-skip-permissions` before the person accepted it.
  const bypassWarning = [
    '─'.repeat(100),
    '  WARNING: Claude Code running in Bypass Permissions mode',
    '',
    '  In Bypass Permissions mode, Claude Code will not ask for your approval before running',
    '  potentially dangerous commands.',
    '',
    '  This mode should only be used in a sandboxed container/VM that has restricted internet access',
    '  and can easily be restored if damaged.',
    '',
    '  By proceeding, you accept all responsibility for actions taken while running in Bypass',
    '  Permissions mode.',
    '',
    '  https://code.claude.com/docs/en/security',
    '',
    '  ❯ No, exit',
    '    Yes, I accept',
    '',
    '  Enter to confirm · Esc to cancel',
  ];

  it('names the bypass-permissions warning, so the Onboarding Session can answer it', () => {
    const r = detectAgentState(CLAUDE_MANIFEST, screen(bypassWarning.join('\n')));
    expect(r.state).toBe('blocked');
    expect(r.matchedRuleId).toBe('bypass_permissions_warning');
  });

  it('stops naming the bypass-permissions warning once Claude exits to the shell below it', () => {
    const r = detectAgentState(CLAUDE_MANIFEST, screen([...bypassWarning, 'parsas@host demo % '].join('\n')));
    expect(r.matchedRuleId).not.toBe('bypass_permissions_warning');
  });

  // Real Claude Code 2.1.282 startup screens: bypass-permissions warning and first-run setup.
  it.each([
    [
      'bypass-permissions warning',
      [
        '─'.repeat(100),
        '  WARNING: Claude Code running in Bypass Permissions mode',
        '',
        '  In Bypass Permissions mode, Claude Code will not ask for your approval before running',
        '  potentially dangerous commands.',
        '',
        '  ❯ No, exit',
        '    Yes, I accept',
        '',
        '  Enter to confirm · Esc to cancel',
      ],
    ],
    [
      'theme picker',
      [
        ' Let\'s get started.',
        '',
        ' Choose the text style that looks best with your terminal',
        ' To change this later, run /theme',
        '',
        '   1. Auto (match terminal)',
        ' ❯ 2. Dark mode ✔',
        '   3. Light mode',
        '',
        ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
        '  1  function greet() {',
        '  2 -  console.log("Hello, World!");',
        '  2 +  console.log("Hello, Claude!");',
        '  3  }',
        ' ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
        '  Syntax theme: Monokai Extended (ctrl+t to disable)',
      ],
    ],
    [
      'login method picker',
      [
        ' Select login method:',
        '',
        ' ❯ 1. Claude account with subscription · Pro, Max, Team, or Enterprise',
        '   2. Anthropic Console account · API usage billing',
        '   3. 3rd-party platform · Amazon Bedrock, Microsoft Foundry, or Vertex AI',
      ],
    ],
    [
      'login code prompt',
      [
        ' Browser didn\'t open? Use the url below to sign in (c to copy)',
        '',
        'https://claude.com/cai/oauth/authorize?code=true',
        '',
        ' Paste code here if prompted >',
      ],
    ],
  ])('classifies the %s as blocked', (_name, lines) => {
    const r = detectAgentState(CLAUDE_MANIFEST, screen(lines.join('\n')));
    expect(r.state).toBe('blocked');
    expect(r.matchedRuleId).not.toBe('workspace_trust_prompt');
  });

  it('classifies the fresh prompt box after trusting the folder as idle', () => {
    const s = [
      ' ▐▛███▛█   Claude Code v2.1.282',
      '▝▜██████▀  Opus 5.5 (1M context) · Claude Max',
      ' ▝▝   ▝▝   /tmp/untrusted-repo',
      '',
      '                                                                                ◐ medium · /effort',
      '─'.repeat(100),
      '❯ Try "how do I log an error?"',
      '─'.repeat(100),
      '  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents',
    ].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s, '✳ Claude Code'));
    expect(r.state).toBe('idle');
  });

  it('detects working from a braille-spinner OSC title', () => {
    const r = detectAgentState(CLAUDE_MANIFEST, screen('', '⠙ Building the thing'));
    expect(r.state).toBe('working');
    expect(r.visibleWorking).toBe(true);
  });

  it('detects high-effort thinking redraws as working', () => {
    const s = [
      '· Newspapering… (3m 52s · ↓ 5.9k tokens · thinking with high effort)',
      'esc to interrupt',
      '────────────────────',
      ' ❯ ',
    ].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s));
    expect(r.state).toBe('working');
    expect(r.visibleWorking).toBe(true);
    expect(r.matchedRuleId).toBe('high_effort_thinking_working');
  });

  it.each([
    'Connection lost while your computer was asleep · Retrying in 0s · attempt 3/10',
    'API error · Retrying in 0s · attempt 1/10',
    'Connection dropped (ECONNRESET) · Retrying in 0s · attempt 4/10',
  ])('keeps retry banners working: %s', (banner) => {
    const s = [banner, '────────────────────', ' ❯ ', '────────────────────'].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s));
    expect(r.state).toBe('working');
    expect(r.visibleWorking).toBe(true);
    expect(r.matchedRuleId).toBe('api_retry_working');
  });

  it('does not treat a terminal API Error line as a live retry banner', () => {
    const s = ['API Error: request failed', '────────────────────', ' ❯ ', '────────────────────'].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s));
    expect(r.state).toBe('idle');
    expect(r.matchedRuleId).toBe('live_prompt_box');
  });

  it('detects idle from the ✳ OSC title', () => {
    const r = detectAgentState(CLAUDE_MANIFEST, screen('', '✳ Ready'));
    expect(r.state).toBe('idle');
  });

  it('holds prior state on the transcript viewer', () => {
    const s = ['Showing detailed transcript (ctrl+o to toggle)'].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s));
    expect(r.skipStateUpdate).toBe(true);
    expect(r.matchedRuleId).toBe('transcript_viewer');
  });
});

describe('CLAUDE_MANIFEST prompts seen in Claude Code 2.1.300', () => {
  it('classifies the external CLAUDE.md imports dialog as blocked', () => {
    const s = [
      ' p1-missing ?1 > claude --session-id 5c828cae-a5fd-4c8a-a3e9-afbe81f92fb4',
      '',
      '─'.repeat(80),
      '  Allow external CLAUDE.md file imports?',
      '',
      '  This project\'s CLAUDE.md or .claude/rules imports files outside the current',
      '  working directory. Never allow this for third-party repositories.',
      '',
      '  External imports:',
      '    /private/tmp/scratchpad/ext-memory.md',
      '',
      '  Important: Only use Claude Code with files you trust. Accessing untrusted',
      '  files may pose security risks https://code.claude.com/docs/en/security',
      '',
      '  ❯ No, disable external imports',
      '    Yes, allow external imports',
      '',
      '  Enter to confirm · Esc to cancel',
    ].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
    expect(r.visibleBlocker).toBe(true);
  });

  it('classifies a Bash permission prompt as blocked', () => {
    const s = [
      '─'.repeat(80),
      ' Bash command',
      ' Tip: auto mode handles these prompts for you — choose "switch to auto mode"',
      ' below',
      ' Create empty proof-permission.txt file',
      '╌'.repeat(80),
      ' touch proof-permission.txt',
      '╌'.repeat(80),
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. Yes, and don’t ask again for: touch *',
      '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
      '   4. No',
      ' Esc to cancel · Tab to amend',
    ].join('\n');
    const r = detectAgentState(CLAUDE_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
    expect(r.visibleBlocker).toBe(true);
  });
});

describe('CODEX_MANIFEST', () => {
  it('classifies the Action Required title as blocked', () => {
    const r = detectAgentState(CODEX_MANIFEST, screen('working on it', 'Action Required · Codex'));
    expect(r.state).toBe('blocked');
    expect(r.visibleBlocker).toBe(true);
  });

  it('detects working from a codex spinner OSC title', () => {
    const r = detectAgentState(CODEX_MANIFEST, screen('', '⠹ Codex'));
    expect(r.state).toBe('working');
  });

  it('classifies an allow-command prompt as blocked', () => {
    const s = ['Codex wants to run a command', 'allow command?', '  Yes    No'].join('\n');
    const r = detectAgentState(CODEX_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
  });

  // Real Codex 0.156.1 screen from launching in an untrusted folder; the title is still empty.
  it('classifies the folder-trust prompt as blocked', () => {
    const s = [
      '',
      '  Folder access',
      '  /tmp/untrusted-repo',
      '',
      '  Trust this folder? Codex can read, edit, and run files here, subject to your permission',
      '  settings. Folder settings can run code automatically, even without a model request. Continue',
      '  only if you trust these files. Your trust decision will be saved.',
      '',
      '› 1. Trust and continue',
      '  2. Quit',
      '',
      '  enter continue · esc quit',
    ].join('\n');
    const r = detectAgentState(CODEX_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
    expect(r.visibleBlocker).toBe(true);
  });

  // Real Codex 0.160.1 startup screens (Pane dev build, 2026-10-15).
  it.each([
    ['update offer', 'update_prompt', [
      '',
      '',
      '  Update available · 0.160.1 → 0.999.0',
      '  Release notes: https://github.com/openai/codex/releases/latest',
      '',
      '› 1. Update now (runs `brew upgrade --cask codex`)                              ',
      '  2. Skip',
      '  3. Skip until next version',
      '',
      '  enter continue · esc skip',
    ]],
    ['sign-in choice', 'sign_in_prompt', [
      '  Welcome to Codex, OpenAI\'s command-line coding agent',
      '',
      '  Sign in with ChatGPT to use Codex as part of your paid plan',
      '  or connect an API key for usage-based billing',
      ' ',
      '> 1. Sign in with ChatGPT',
      '     Usage included with Plus, Pro, Business, and Enterprise plans',
      '',
      '  2. Sign in with Device Code',
      '     Sign in from another device with a one-time code',
      '',
      '  3. Provide your own API key',
      '     Pay for what you use',
      '',
      '  Press enter to continue',
    ]],
    ['folder trust with the 0.160 footer', 'folder_trust_prompt', [
      '  Folder access',
      '  /tmp/rr-repo/worktrees/p1-missing',
      '',
      '  Note: You’re in a subdirectory of a Git project. Trusting will apply to the',
      '  repository root:',
      '  /tmp/rr-repo',
      '',
      '  Trust this folder? Codex can read, edit, and run files here, subject to your',
      '  permission settings. Folder settings can run code automatically, even',
      '  without a model request. Continue only if you trust these files. Your trust',
      '  decision will be saved.',
      '',
      '› 1. Trust and continue                                                         ',
      '  2. Back to Agent Command Center',
      '',
      '  enter continue · esc back',
    ]],
    ['background server menu', 'daemon_prompt', [
      '  Background server has incompatible feature settings',
      '  This session requires api_key_model_discovery to be disabled',
      '  Restart may interrupt active or queued work.',
      '',
      '  1. Run without daemon this time',
      '  2. Restart with these settings',
      '› 3. Cancel',
    ]],
  ])('classifies the %s as blocked', (_name, ruleId, lines) => {
    const r = detectAgentState(CODEX_MANIFEST, screen(lines.join('\n')));
    expect(r.state).toBe('blocked');
    expect(r.matchedRuleId).toBe(ruleId);
    expect(r.visibleBlocker).toBe(true);
  });

  it('classifies a background server menu whose cursor uses the » marker', () => {
    const s = [
      '  Background server has incompatible feature settings',
      '  This session requires api_key_model_discovery to be disabled',
      '  Restart may interrupt active or queued work.',
      '',
      '  1. Run without daemon this time',
      '  2. Restart with these settings',
      '» 3. Cancel',
    ].join('\n');
    const r = detectAgentState(CODEX_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
    expect(r.matchedRuleId).toBe('daemon_prompt');
    expect(r.visibleBlocker).toBe(true);
  });

  it('stops matching a startup prompt once Codex moved past it', () => {
    const s = [
      '  Update available · 0.160.1 → 0.999.0',
      '  3. Skip until next version',
      '  enter continue · esc skip',
      '',
      '› Summarize recent commits',
      '',
      '  gpt-5.5 default · ~/repo',
    ].join('\n');
    expect(detectAgentState(CODEX_MANIFEST, screen(s)).matchedRuleId).not.toBe('update_prompt');

    const daemon = [
      '  Cannot use the background server',
      '› 1. Run without daemon this time',
      '  2. Cancel',
      '',
      '› Summarize recent commits',
      '',
      '  gpt-5.5 default · ~/repo',
    ].join('\n');
    expect(detectAgentState(CODEX_MANIFEST, screen(daemon)).state).toBe('idle');
  });

  // A pattern that can match each line in several ways would never come to an end here.
  it('reads a long numbered list below the background server menu at once', () => {
    const s = [
      '  Cannot use the background server',
      '  1. Run without daemon this time',
      ...Array.from({ length: 40 }, (_, step) => `  ${step + 2}. Step`),
      'Done.',
    ].join('\n');
    expect(detectAgentState(CODEX_MANIFEST, screen(s)).matchedRuleId).not.toBe('daemon_prompt');
  });

  // Real Codex 0.156.1 boot frame: the composer shows before the trust prompt replaces it.
  it('classifies the boot screen as working, not idle', () => {
    const s = [
      '╭───────────────────────────────────────╮',
      '│ >_ OpenAI Codex (v0.156.1)            │',
      '│                                       │',
      '│ model:     loading   /model to change │',
      '│ directory: loading                    │',
      '╰───────────────────────────────────────╯',
      '› Ask Codex to do anything',
    ].join('\n');
    const r = detectAgentState(CODEX_MANIFEST, screen(s));
    expect(r.state).toBe('working');
  });

  it('reads a finished reply that quotes a [y/N] as finished', () => {
    const reply = '• The script now asks first:\n    read -p "Deploy? [y/N] " ok\n  Do you want to keep that? Yes is the default.\n\n› Ask Codex to do anything\n\n  gpt-5.5 high · 98% left';
    expect(detectAgentState(CODEX_MANIFEST, screen(reply, 'project')).state).toBe('idle');
  });

  it('classifies a [y/n] weak blocker as blocked', () => {
    const r = detectAgentState(CODEX_MANIFEST, screen('Continue? [y/n]'));
    expect(r.state).toBe('blocked');
  });

  it.each(['›', '»'])('leaves a footerless %s composer question idle instead of a weak blocker', (glyph) => {
    const r = detectAgentState(CODEX_MANIFEST, screen(`${glyph} do you want to refactor?`));
    expect(r.state).toBe('idle');
  });

  it('detects working from the "Working (… esc to interrupt)" status line', () => {
    const s = ['some output', '• Working (5s • esc to interrupt) · thinking'].join('\n');
    const r = detectAgentState(CODEX_MANIFEST, screen(s));
    expect(r.state).toBe('working');
  });

  it('classifies a plain title as idle', () => {
    const r = detectAgentState(CODEX_MANIFEST, screen('', 'Codex'));
    expect(r.state).toBe('idle');
  });
});

// Fixtures below are distilled from real cursor-agent 2026.08.11-e8db854 screens.
describe('CURSOR_MANIFEST', () => {
  it('classifies the workspace-trust dialog as blocked', () => {
    const s = [
      '  ╭──────────────────────────────────────────────────╮',
      '  │  ⚠ Workspace Trust Required                      │',
      '  │  Cursor Agent can execute code and access files  │',
      '  │  in this directory.                              │',
      '  │  Do you trust the contents of this directory?    │',
      '  │  ▶ [a] Trust this workspace                      │',
      '  │    [q] Quit                                      │',
      '  ╰──────────────────────────────────────────────────╯',
    ].join('\n');
    const r = detectAgentState(CURSOR_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
    expect(r.visibleBlocker).toBe(true);
    expect(r.matchedRuleId).toBe('workspace_trust_prompt');
  });

  it('classifies a shell-approval prompt as blocked', () => {
    const s = [
      '  $ rm -f probe-none.txt Waiting for approval...',
      '────────────────────────────────────────────────────',
      ' $  rm -f probe-none.txt in .',
      ' Run this command?',
      ' Not in allowlist: rm',
      '  → Run (once) (y)',
      '    Add Shell(rm) to allowlist? (tab)',
      '    Run Everything (shift+tab)',
      '    Skip & tell the agent what to do instead (esc or n)',
    ].join('\n');
    const r = detectAgentState(CURSOR_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
    expect(r.visibleBlocker).toBe(true);
    expect(r.matchedRuleId).toBe('live_approval_prompt');
  });

  it('detects working from the braille spinner status line', () => {
    const s = [
      '  Add a note to the README',
      ' ⠘⠤ Working  410 tokens',
      ' ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄',
      '  → Add a follow-up                    ctrl+c to stop',
      ' ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
      '  /repo/path | Gemini 3.5 Flash',
    ].join('\n');
    const r = detectAgentState(CURSOR_MANIFEST, screen(s));
    expect(r.state).toBe('working');
    expect(r.visibleWorking).toBe(true);
  });

  it('detects working while the shell tool runs, via the interruptible composer', () => {
    const s = [
      '  $ sleep 5 in .',
      ' ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄',
      '  → Add a follow-up                    ctrl+c to stop',
      ' ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
      '  /repo/path | Gemini 3.5 Flash',
    ].join('\n');
    const r = detectAgentState(CURSOR_MANIFEST, screen(s));
    expect(r.state).toBe('working');
  });

  it('detects working while a resumed conversation loads', () => {
    const s = [
      '  ⠀⠞ Loading conversation',
      ' ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄',
      '  ⌆ Plan, search, build anything',
      ' ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
    ].join('\n');
    const r = detectAgentState(CURSOR_MANIFEST, screen(s));
    expect(r).toMatchObject({ state: 'working', matchedRuleId: 'loading_conversation' });
  });

  it('classifies the fresh composer as idle', () => {
    const s = [
      '  Cursor Agent',
      '  v2026.08.11-e8db854',
      '  Tip: Use /skills to give Cursor specialized knowledge for tasks.',
      ' ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄',
      '  ⌆ Plan, search, build anything',
      ' ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
      '  /repo/path | Gemini 3.5 Flash',
    ].join('\n');
    const r = detectAgentState(CURSOR_MANIFEST, screen(s));
    expect(r.state).toBe('idle');
    expect(r.visibleIdle).toBe(true);
  });

  it('classifies the post-response composer as idle', () => {
    const s = [
      '  done-marker.',
      ' ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄',
      '  → Add a follow-up',
      ' ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
      '  /repo/path | Gemini 3.5 Flash | ctx 11%',
    ].join('\n');
    const r = detectAgentState(CURSOR_MANIFEST, screen(s));
    expect(r.state).toBe('idle');
  });

  it('does not stay blocked once an answered approval scrolls above the live composer', () => {
    const s = [
      '  $ rm -f probe-none.txt Waiting for approval...',
      '────────────────────────────────────────────────────',
      '  I have deleted the file.',
      ' ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄',
      '  → Add a follow-up',
      ' ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
      '  /repo/path | Gemini 3.5 Flash',
    ].join('\n');
    const r = detectAgentState(CURSOR_MANIFEST, screen(s));
    expect(r.state).toBe('idle');
  });
});

// Minimal fixtures distilled from isolated OpenCode v2.0.19 PTY captures.
describe('OPENCODE_MANIFEST', () => {
  const permissionChoices = '  ┃   Allow once   Always allow   Reject';
  const permissionConfirmationFooter =
    '  ┃   ctrl+f fullscreen  ⇆ select  enter confirm';
  const permissionOneLineFooter =
    '  ┃   Allow once   Always allow   Reject   ctrl+f fullscreen  ⇆ select  enter confirm';
  const idleComposer = [
    '  ┃',
    '  ┃  Ask anything…',
    '  ┃',
    '  ┃  Build',
    `  ╹${'▀'.repeat(44)}`,
    '  [project]                          shift+tab agents  ctrl+p commands',
  ].join('\n');

  it('leaves the blank pre-render startup frame idle for monitor startup grace', () => {
    const r = detectAgentState(OPENCODE_MANIFEST, screen(''));
    expect(r.state).toBe('idle');
    expect(r.visibleIdle).toBe(false);
    expect(r.matchedRuleId).toBeNull();
  });

  it('classifies the rendered startup composer as idle', () => {
    const r = detectAgentState(OPENCODE_MANIFEST, screen(idleComposer, 'OpenCode'));
    expect(r.state).toBe('idle');
    expect(r.visibleIdle).toBe(true);
    expect(r.matchedRuleId).toBe('idle_composer');
  });

  it('recognizes a transparent-theme composer without an opaque bottom border', () => {
    const r = detectAgentState(OPENCODE_MANIFEST, screen(idleComposer.replace(/╹▀+/u, ' '), 'OpenCode'));
    expect(r.visibleIdle).toBe(true);
    expect(r.matchedRuleId).toBe('idle_composer');
  });

  it.each([
    '  ⬝⬝■■■■ esc interrupt                    shift+tab agents  ctrl+p commands',
    '  ■■⬝⬝⬝⬝ esc again to interrupt           shift+tab agents  ctrl+p commands',
  ])('classifies a live working footer as working: %s', (footer) => {
    const s = ['⠙ New session', '', '  ┃  Build', `  ╹${'▀'.repeat(44)}`, footer].join('\n');
    const r = detectAgentState(OPENCODE_MANIFEST, screen(s, 'OpenCode'));
    expect(r.state).toBe('working');
    expect(r.visibleWorking).toBe(true);
    expect(r.matchedRuleId).toBe('interruptible_composer');
  });

  it('classifies the split-line live permission action as blocked', () => {
    const s = [
      '  ┃  △ Permission required',
      '  ┃',
      '  ┃  $ sanitized-command',
      '  ┃',
      permissionChoices,
      permissionConfirmationFooter,
    ].join('\n');
    const r = detectAgentState(OPENCODE_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
    expect(r.visibleBlocker).toBe(true);
    expect(r.matchedRuleId).toBe('live_permission_action');
  });

  it('classifies the captured one-line live permission action as blocked', () => {
    const s = ['  ┃  △ Permission required', '  ┃  $ sanitized-command', permissionOneLineFooter].join('\n');
    const r = detectAgentState(OPENCODE_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
    expect(r.matchedRuleId).toBe('live_permission_action');
  });

  it('keeps a wrapped live permission action blocked beyond the old eight-line boundary', () => {
    const s = [
      '  ┃  △ Permission required',
      '  ┃  $ sanitized-command --first',
      '  ┃    --second',
      '  ┃    --third',
      '  ┃    --fourth',
      '  ┃  Review the requested action.',
      '  ┃  Only the displayed action is affected.',
      '  ┃  Choose how to continue.',
      permissionChoices,
      permissionConfirmationFooter,
    ].join('\n');
    const r = detectAgentState(OPENCODE_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
    expect(r.matchedRuleId).toBe('live_permission_action');
  });

  it('prioritizes the live permission footer over coexisting working and idle markers', () => {
    const s = [
      `  ╹${'▀'.repeat(44)}`,
      '  ⬝⬝■■■■ esc interrupt                    shift+tab agents  ctrl+p commands',
      permissionChoices,
      permissionConfirmationFooter,
    ].join('\n');
    const r = detectAgentState(OPENCODE_MANIFEST, screen(s));
    expect(r.state).toBe('blocked');
    expect(r.matchedRuleId).toBe('live_permission_action');
  });

  it('classifies a session error above the current idle composer as idle', () => {
    const s = ['  Session failed  x', '  Error: fixture rejected request', '', idleComposer].join('\n');
    const r = detectAgentState(OPENCODE_MANIFEST, screen(s));
    expect(r.state).toBe('idle');
    expect(r.matchedRuleId).toBe('idle_composer');
  });

  it('does not treat action-looking history at the old eight-line boundary as a live blocker', () => {
    const s = [
      permissionChoices,
      permissionConfirmationFooter,
      idleComposer,
    ].join('\n');
    const r = detectAgentState(OPENCODE_MANIFEST, screen(s));
    expect(r.state).toBe('idle');
    expect(r.matchedRuleId).toBe('idle_composer');
  });
});

describe('GENERIC_MANIFEST', () => {
  it('detects a live prompt on the last line as blocked', () => {
    expect(detectAgentState(GENERIC_MANIFEST, screen('Overwrite file? (y/n)')).state).toBe('blocked');
    expect(detectAgentState(GENERIC_MANIFEST, screen('Do you want to proceed? [y/n] ')).state).toBe('blocked');
    expect(
      detectAgentState(GENERIC_MANIFEST, screen('Apply migration to database?\nDo you want to proceed? [y/n] ')).state,
    ).toBe('blocked');
    expect(detectAgentState(GENERIC_MANIFEST, screen('Continue? [Y/n]:')).state).toBe('blocked');
  });

  it('does not stay blocked once the prompt is answered or scrolled past', () => {
    expect(detectAgentState(GENERIC_MANIFEST, screen('Do you want to proceed? [y/n] y\nok: y')).state).toBe('idle');
    expect(detectAgentState(GENERIC_MANIFEST, screen('Overwrite file? (y/n)\n$ ')).state).toBe('idle');
    expect(detectAgentState(GENERIC_MANIFEST, screen('$ ')).state).toBe('idle');
  });

  // Agent Farm's variant picker, captured from a live `agent-farm run` panel (#743).
  const agentFarmPicker = [
    '~/r/blooma/bloom-mono/w/ios-xcode27-launch on ios-xcode27-launch > agent-farm ru',
    'n bigbrain/investigator --arg parent=/Users/x/.agent/status/investigator.json',
    '│',
    '◆  Which bigbrain/investigator variant?',
    '│  ● claude (claude · claude-opus-5-5 high · default)',
    '│  ○ codex',
    '│  ↑/↓ to navigate • Enter: confirm',
    '└',
    '',
    '',
  ].join('\n');

  it("detects a wrapper's open choice prompt as blocked", () => {
    const r = detectAgentState(GENERIC_MANIFEST, screen(agentFarmPicker));
    expect(r.state).toBe('blocked');
    expect(r.matchedRuleId).toBe('live_choice_prompt');
    expect(detectAgentState(GENERIC_MANIFEST, screen('◆  Project name?\n│  my-app\n└')).state).toBe('blocked');
  });

  it('does not stay blocked once the choice is answered', () => {
    const answered = ['◇  Which bigbrain/investigator variant?', '│  claude', '', 'Starting Claude Code…'].join('\n');
    expect(detectAgentState(GENERIC_MANIFEST, screen(answered)).state).toBe('idle');
    const exited = [agentFarmPicker.trimEnd(), '$ '].join('\n');
    expect(detectAgentState(GENERIC_MANIFEST, screen(exited)).state).toBe('idle');
  });
});

describe('CLAUDE_MANIFEST API errors seen in Claude Code 2.1.302', () => {
  // An agent-farm worker that loses the network or sleeps mid-turn ends here; the turn must read as
  // over (idle), so READY fires and a missing report can be raised, while a retry is still work.
  it('keeps a turn that is still retrying the API as working', () => {
    for (const title of ['', '✳ Claude Code']) {
      expect(detectAgentState(CLAUDE_MANIFEST, screen(CLAUDE_API_RETRYING_SCREEN, title)).state).toBe('working');
    }
  });

  it('reads a turn that ended on a network error or a sleep as idle', () => {
    for (const s of [CLAUDE_API_ENOTFOUND_SCREEN, CLAUDE_API_SLEEP_SCREEN]) {
      for (const title of ['', '✳ Claude Code']) {
        expect(detectAgentState(CLAUDE_MANIFEST, screen(s, title))).toMatchObject({ state: 'idle', matchedRuleId: 'live_prompt_box' });
      }
    }
  });
});

// Screens distilled from pi 1.5.0 PTY captures (120x40 and 40x24); only the working folder is renamed.
describe('PI_MANIFEST', () => {
  const rule = (width = 120) => '─'.repeat(width);
  const footer = (stats = '0.0%/128k (auto)', width = 120) => [
    '/home/dev/repo (main)',
    `${stats}${' '.repeat(Math.max(1, width - stats.length - 10))}mock-model`,
  ];
  const header = [
    ' ▀▀█  v1.5.0',
    ' █▀ █ escape interrupt · ctrl+c/ctrl+d clear/exit · / commands · ! bash · ctrl+o more',
    ' Press ctrl+o to show full startup help and loaded resources.',
    '',
  ];
  const piScreen = (topRule: string, composer: string[], stats?: string, transcript: string[] = []) =>
    [...header, ...transcript, '', '', topRule, ...(composer.length ? composer : ['']), rule(), ...footer(stats)].join('\n');

  it('leaves the blank alternate-screen frame idle for monitor startup grace', () => {
    const r = detectAgentState(PI_MANIFEST, screen(''));
    expect(r).toMatchObject({ state: 'idle', visibleIdle: false, matchedRuleId: null });
  });

  it('classifies the empty startup composer as idle', () => {
    const r = detectAgentState(PI_MANIFEST, screen(piScreen(rule(), []), 'π - repo'));
    expect(r).toMatchObject({ state: 'idle', visibleIdle: true, matchedRuleId: 'idle_composer' });
  });

  it('stays idle with a typed draft, a multi-line draft, a paste marker, or no model configured', () => {
    for (const composer of [['please go slow'], ['raw first', 'raw second'], ['[paste #1 +12 lines]']]) {
      expect(detectAgentState(PI_MANIFEST, screen(piScreen(rule(), composer, '↑20 ↓10 0.0%/128k (auto)'))).matchedRuleId).toBe('idle_composer');
    }
    const noModel = piScreen(rule(), [], '0.0%/0 (auto)', [' Warning: No models available. Use /login to log into a provider via OAuth or API key. See:']);
    expect(detectAgentState(PI_MANIFEST, screen(noModel)).matchedRuleId).toBe('idle_composer');
  });

  it.each([
    ['streaming', '── ⠦ Working ' + '─'.repeat(107)],
    ['a tool call', '── ⠋ Working ' + '─'.repeat(107)],
    ['a provider retry', '── ⠋ Retrying (1/3) in 2s... (escape to cancel) ' + '─'.repeat(72)],
    ['compaction', '── ⠙ Auto-compacting... (escape to cancel) ' + '─'.repeat(77)],
    ['an extension message', '── ⠸ Reticulating splines ' + '─'.repeat(94)],
    ['an overflowing draft', '── ⠼ Working ────────────────── ↑ 3 more ' + '─'.repeat(80)],
    ['a 40-column composer', '── ⠋ Retrying (1/3) in 2s... (escape ───'],
  ])('classifies the spinner in the composer rule during %s as working', (_name, topRule) => {
    const r = detectAgentState(PI_MANIFEST, screen(piScreen(topRule, [], '↑30 ↓15 1.1%/128k (auto)')));
    expect(r).toMatchObject({ state: 'working', visibleWorking: true, matchedRuleId: 'status_in_composer' });
  });

  it('classifies the status row of tuiMode regular as working', () => {
    const regular = [...header, ' please go slow', '', ' ⠋ Working (escape to interrupt)', rule(), '', rule(), ...footer()].join('\n');
    expect(detectAgentState(PI_MANIFEST, screen(regular)).matchedRuleId).toBe('status_in_composer');
  });

  it('does not read a finished tool row or a quoted spinner in the transcript as working', () => {
    const transcript = [' $ sleep 4; echo tool-ran', '', ' tool-ran', '', ' Took 4.0s', '', ' pong: ⠋ Working is what pi shows'];
    expect(detectAgentState(PI_MANIFEST, screen(piScreen(rule(), [], undefined, transcript))).matchedRuleId).toBe('idle_composer');
  });

  // Pi builds the key hint from the person's keybindings, so the rule must not depend on it.
  it.each([
    ' ↑↓ navigate  enter select  escape/ctrl+c cancel',
    ' j/k navigate  space select  q cancel',
    '',
  ])('blocks on the project trust prompt shown before the composer, with hint %j', (hint) => {
    const trust = [
      "Warning: No project session found with id '7a000000-0000-4000-8000-000000000002'; creating a new session with that id.",
      rule(),
      '',
      ' Trust project folder?',
      ' /home/dev/repo-trust',
      '',
      ' This allows pi to load .pi settings and resources, install missing project packages, and execute project extensions.',
      '',
      ' → Trust',
      '   Trust parent folder (/home/dev)',
      '   Trust (this session only)',
      '   Do not trust',
      '   Do not trust (this session only)',
      '',
      hint,
      '',
      rule(),
    ].join('\n');
    const r = detectAgentState(PI_MANIFEST, screen(trust));
    expect(r).toMatchObject({ state: 'blocked', visibleBlocker: true, matchedRuleId: 'project_trust_prompt' });
  });

  // Pi's dialogs replace the input box between two border rows and keep any below-editor
  // widgets and the footer (two rows, three when an extension sets a status) under them.
  const dialog = (body: string[], below: string[] = []) => [
    ...header,
    ' earlier answer from the model',
    '',
    rule(),
    '',
    ...body,
    '',
    rule(),
    ...below,
    ...footer('↑30 ↓15 1.1%/128k (auto)'),
  ].join('\n');
  const hint = ' ↑↓ navigate  enter select  escape/ctrl+c cancel';
  const selector = (title: string, options: string[], keys = hint) =>
    [` ${title}`, '', ...options.map((option, index) => (index === 0 ? ` → ${option}` : `   ${option}`)), '', keys];
  const statusLine = 'deploy-guard: watching';

  it.each([
    ['an in-session trust menu', dialog(selector('Trust project folder?', ['Trust', 'Trust parent folder', 'Do not trust']))],
    ['an extension confirm', dialog(selector('Allow deploy?', ['Yes', 'No']))],
    ['a selector with a reworded hint', dialog(selector('Pick a model', ['mock-1', 'mock-2'], ' j/k navigate  space select  q cancel'))],
    // Reported in review: a below-editor widget and an extension status line push the border up.
    ['a confirm above a widget and a status line', dialog(selector('Allow deploy?', ['Yes', 'No']), [' ▸ deploy queue: 1 waiting', statusLine])],
    ['a confirm above many widget lines', dialog(selector('Allow deploy?', ['Yes', 'No']), Array.from({ length: 10 }, (_, index) => ` widget line ${index}`))],
    ['an extension input dialog', dialog([' Type the repo name to delete it', '', ' > ', '', ' enter submit  escape/ctrl+c cancel'])],
  ])('blocks on %s', (_label, text) => {
    const r = detectAgentState(PI_MANIFEST, screen(text));
    expect(r).toMatchObject({ state: 'blocked', visibleBlocker: true, matchedRuleId: 'live_dialog' });
    expect(r.visibleIdle).not.toBe(true);
  });

  it('reads arrows in the transcript above the input box as idle', () => {
    const transcript = [' Plan:', ' → read the file', ' → explain it', '', ' → done', ''];
    expect(detectAgentState(PI_MANIFEST, screen(piScreen(rule(), [], undefined, transcript)))).toMatchObject({ state: 'idle', visibleIdle: true });
  });

  it('holds when an arrow row sits between two border rows anywhere on screen', () => {
    // Indistinguishable from a dialog frame, so it fails safe.
    const transcript = [rule(), ' → step one', ''];
    expect(detectAgentState(PI_MANIFEST, screen(piScreen(rule(), [], undefined, transcript))).state).toBe('blocked');
  });

  it('does not block on a trust prompt answered earlier in the transcript', () => {
    const answered = piScreen(rule(), [], undefined, [' Trust project folder?', ' → Trust', '   Do not trust', ' ↑↓ navigate  enter select  escape/ctrl+c cancel']);
    expect(detectAgentState(PI_MANIFEST, screen(answered)).state).not.toBe('blocked');
  });
});

describe('AGY_MANIFEST', () => {
  const rule = (width = 120) => '─'.repeat(width);
  const header = [
    '    ▄▀▀▄        Antigravity CLI 1.5.18',
    '   ▀▀▀▀▀▀       dev@example.com',
    '  ▀▀▀▀▀▀▀▀      ~/repo',
    '   ▄▀▀    ▀▀▄',
    '  ▄▀▀      ▀▀▄',
    '',
  ];
  const agyIdle = (prompt = '>', footer = '? for shortcuts', transcript: string[] = []) =>
    [...header, ...transcript, rule(), prompt, rule(), footer].join('\n');

  it('leaves a blank startup frame unconfirmed for held starting messages', () => {
    expect(detectAgentState(AGY_MANIFEST, screen(''))).toMatchObject({
      state: 'idle',
      visibleIdle: false,
      matchedRuleId: null,
    });
  });

  it.each([
    ['startup composer', agyIdle('>', '? for shortcuts')],
    ['draft input', agyIdle('> fix the tests', '? for shortcuts')],
    ['paste badge', agyIdle('> [Pasted text #1 +24 lines]', '? for shortcuts')],
    ['mode footer', agyIdle('>\n  Auto (shift+tab to cycle)', 'auto · gemini-4-neon-high')],
    ['best-of-n draft footer', agyIdle('> compare options', 'best-of-n · Gemini 4 Carbon · high')],
    ['exit confirmation hint', agyIdle('>', 'press ctrl+d again to exit')],
  ])('classifies %s as visibleIdle', (_label, text) => {
    expect(detectAgentState(AGY_MANIFEST, screen(text))).toMatchObject({
      state: 'idle',
      visibleIdle: true,
      matchedRuleId: 'idle_composer',
    });
  });

  it('stays idle when slash-command autocomplete shows tab Complete below the composer', () => {
    const autocomplete = [
      ...header,
      rule(),
      '> /res',
      rule(),
      '  /resume    Resume an earlier conversation',
      '  ↑↓ Navigate · tab Complete · esc Dismiss',
      '? for shortcuts',
    ].join('\n');
    expect(detectAgentState(AGY_MANIFEST, screen(autocomplete))).toMatchObject({
      state: 'idle',
      visibleIdle: true,
    });
  });

  it.each([
    ['double-bordered working tray', [...header, '> ping', '', '  ● Generating · 3s (esc to interrupt)', rule(), '>', rule(), '  ⎿  Running tests', rule(), '? for shortcuts'].join('\n')],
    ['spinner status line', [...header, ' ⠋ Thinking · 12s', rule(), '>', rule(), '? for shortcuts'].join('\n')],
    ['esc to interrupt hint', [...header, ' Working on changes (esc to interrupt)', rule(), '>', rule(), '? for shortcuts'].join('\n')],
  ])('classifies %s as working', (_label, text) => {
    expect(detectAgentState(AGY_MANIFEST, screen(text))).toMatchObject({
      state: 'working',
      visibleWorking: true,
      matchedRuleId: 'working_tray',
    });
  });

  it('blocks on the untrusted workspace prompt and clears once the composer appears below it', () => {
    const trustPrompt = [
      'Do you trust the contents of this project?',
      '  /tmp/untrusted-repo',
      '',
      '  ❯ 1. Yes, I trust this folder',
      '    2. No, exit',
    ].join('\n');
    expect(detectAgentState(AGY_MANIFEST, screen(trustPrompt))).toMatchObject({
      state: 'blocked',
      visibleBlocker: true,
      matchedRuleId: 'workspace_trust_prompt',
    });
    expect(detectAgentState(AGY_MANIFEST, screen(agyIdle('>', '? for shortcuts', [trustPrompt])))).toMatchObject({
      state: 'idle',
      visibleIdle: true,
    });
  });

  it('blocks on the sign-in prompt and clears once signed in', () => {
    const signIn = ' Welcome to the Antigravity CLI. You are currently not signed in.\n\n ⣷  Signing in...';
    expect(detectAgentState(AGY_MANIFEST, screen(signIn))).toMatchObject({
      state: 'blocked',
      visibleBlocker: true,
      matchedRuleId: 'sign_in_prompt',
    });
    expect(detectAgentState(AGY_MANIFEST, screen(agyIdle('>', '? for shortcuts', [signIn])))).toMatchObject({
      state: 'idle',
      visibleIdle: true,
    });
  });

  it.each([
    ['/model picker overlay', [...header, ' Select Model', ' ❯ Gemini 4 Neon (High)', ' Keyboard: ↑/↓ Navigate · enter Select · esc Cancel'].join('\n')],
    ['/resume picker overlay', [...header, ' Resume Conversation', ' ❯ Fix tests', ' Keyboard: ↑/↓ Navigate · enter Confirm · esc Close'].join('\n')],
    ['tool approval prompt', [...header, ' Run command: rm -rf build', ' Allow once   Always allow   Reject (esc)'].join('\n')],
  ])('blocks on %s', (_label, text) => {
    expect(detectAgentState(AGY_MANIFEST, screen(text))).toMatchObject({
      state: 'blocked',
      visibleBlocker: true,
      matchedRuleId: 'live_overlay',
    });
  });
});

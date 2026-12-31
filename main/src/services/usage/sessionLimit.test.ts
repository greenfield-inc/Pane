import { describe, expect, it } from 'vitest';
import { sessionLimit } from './sessionLimit';

const now = Date.parse('2026-12-28T01:00:00Z');

const RULE = '─'.repeat(60);
const claudeScreen = (...above: string[]) => [...above, '', RULE, '❯ ', RULE].join('\n');

describe('agent usage limit notices', () => {
  it.each([
    ["You've hit your limit · resets 7pm (America/Los_Angeles)", '2026-12-28T03:00:00Z'],
    ['Claude Code usage limit reached, resets at 12:05 AM (America/Los_Angeles)', '2026-12-28T08:05:00Z'],
    ['You’ve hit your weekly limit · resets Jan 3 at 12pm (UTC)', '2027-01-03T12:00:00Z'],
    ["You've hit your usage limit. Upgrade to Pro or try again at 03:40 (UTC).", '2026-12-28T03:40:00Z'],
    ["You've hit your usage limit. Try again at 00:10 UTC.", '2026-12-29T00:10:00Z'],
    ['Rate limit exceeded. Please try again in 20 minutes.', '2026-12-28T01:20:00Z'],
    ['Usage limit reached. Resets at 2026-12-28T05:00:00+02:00', '2026-12-28T03:00:00Z'],
  ])('parses %s', (turnText, expected) => {
    expect(sessionLimit({ turnText }, now)?.resetAt).toBe(Date.parse(expected));
  });

  it('reads a failed chat prompt, even when it generated partial text', () => {
    expect(sessionLimit({ turnText: 'Working...', turnError: 'The agent reported an error: Usage limit reached.' }, now)).toEqual({ resetAt: undefined });
  });

  it('uses a structured reset and falls back to the turn notice if the adapter only says quota exceeded', () => {
    const failed = { turnText: 'Usage limit reached, resets 8pm UTC', turnError: 'Quota exceeded' };
    expect(sessionLimit({ ...failed, quota: {} }, now)).toEqual({ resetAt: Date.parse('2026-12-28T20:00:00Z') });
    expect(sessionLimit({ ...failed, quota: { resetsAt: '2026-12-28T03:10:00Z' } }, now)).toEqual({ resetAt: Date.parse('2026-12-28T03:10:00Z') });
  });

  it('recognizes the blocked Claude limit menu before the terminal returns to idle', () => {
    const screen = ["  ⎿  You've hit your limit · resets 4pm (America/New_York)", '     /extra-usage to request more usage from your admin.', '', '❯ /rate-limit-options', '▔'.repeat(60),
      '  What do you want to do?', '', '  ❯ 1. Stop and wait for limit to reset', '', '  Enter to confirm · Esc to cancel'].join('\n');
    expect(sessionLimit({ agent: 'claude', screen, blocked: true }, now)).toEqual({ resetAt: Date.parse('2026-12-28T21:00:00Z') });
  });

  it('recognizes wrapped terminal notices above the composer', () => {
    expect(sessionLimit({ agent: 'codex', screen: "Previous output\n■ You've hit your usage limit. Upgrade to Pro or\n try again at 3:40 PM UTC.\n› " }, now)?.resetAt).toBe(Date.parse('2026-12-28T15:40:00Z'));
    expect(sessionLimit({ agent: 'claude', screen: claudeScreen('  ⎿  You’ve hit your limit · resets 3pm (UTC)') }, now)?.resetAt).toBe(Date.parse('2026-12-28T15:00:00Z'));
  });

  it('rejects a different agent’s marker in tool output', () => {
    expect(sessionLimit({ agent: 'claude', screen: claudeScreen('⏺ Bash(cat fixture.txt)', '  ⎿  Example output', '     ■ Usage limit reached.') }, now)).toBeUndefined();
    expect(sessionLimit({ agent: 'codex', screen: '■ Usage limit reached.\n›' }, now)).toEqual({ advisory: true });
  });

  it.each(['25:99', '12:79pm', '8pm (Mars/Olympus)'])('keeps the limit without guessing a reset for %s', time => {
    expect(sessionLimit({ turnText: 'Usage limit reached, resets at ' + time }, now)).toEqual({ resetAt: undefined, advisory: true });
  });

  it.each([
    { agent: 'claude' as const, screen: claudeScreen('⏺ Bash(test)', '  ⎿  usage limit reached') },
    { agent: 'claude' as const, screen: claudeScreen('⏺ Bash(test)', "  ⎿  You've hit your limit · resets 3pm (UTC)", '⏺ All tests passed.') },
    { turnText: "You've hit your limit · resets 3pm (UTC) is an example." },
    { agent: 'claude' as const, screen: claudeScreen('echo test', 'usage limit reached') },
    { agent: 'claude' as const, screen: claudeScreen('  ⎿  grep "usage limit reached" index.ts', '     2 matches') },
    { turnText: 'The test prints "usage limit reached".' },
    { turnText: 'Usage limit reached is an error in the example.' },
    { turnText: 'const message = "Usage limit reached";' },
    { turnText: '429 Too Many Requests' },
    { turnText: 'You have 10% of your usage limit left.' },
  ])('ignores ordinary output %j', output => {
    expect(sessionLimit(output, now)).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';
import { TabListener } from '../tabListener';
import { ClaudeCheckBacks } from './claudeCheckBacks';

describe('ClaudeCheckBacks', () => {
  function tracker() {
    let now = 1_000_000;
    const checkBacks = new ClaudeCheckBacks(new TabListener(), () => now);
    const changed: string[] = [];
    checkBacks.on('changed', (panelId: string) => changed.push(panelId));
    return { checkBacks, changed, advance: (ms: number) => { now += ms; } };
  }

  it('shows a check-back until its time, then drops it as run', () => {
    const { checkBacks, changed, advance } = tracker();
    checkBacks.record('panel-1', { hook_event_name: 'PostToolUse', tool_name: 'ScheduleWakeup', tool_input: { delaySeconds: 1200, reason: 'watching CI' } });
    expect(checkBacks.of('panel-1')).toEqual({ at: 1_000_000 + 1_200_000, reason: 'watching CI' });
    expect(changed).toEqual(['panel-1']);
    advance(1_200_000);
    expect(checkBacks.of('panel-1')).toBeUndefined();
  });

  it('clears it when Claude cancels it or its session ends', () => {
    const { checkBacks } = tracker();
    checkBacks.record('panel-1', { hook_event_name: 'PostToolUse', tool_name: 'ScheduleWakeup', tool_input: { delaySeconds: 60 } });
    checkBacks.record('panel-1', { hook_event_name: 'PostToolUse', tool_name: 'ScheduleWakeup', tool_input: { stop: true } });
    expect(checkBacks.of('panel-1')).toBeUndefined();
    checkBacks.record('panel-2', { hook_event_name: 'PostToolUse', tool_name: 'ScheduleWakeup', tool_input: { delaySeconds: 60 } });
    checkBacks.record('panel-2', { hook_event_name: 'SessionEnd' });
    expect(checkBacks.of('panel-2')).toBeUndefined();
  });

  it('ignores every other tool', () => {
    const { checkBacks, changed } = tracker();
    checkBacks.record('panel-1', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { delaySeconds: 60 } });
    expect(checkBacks.of('panel-1')).toBeUndefined();
    expect(changed).toEqual([]);
  });
});

import { describe, expect, it, vi } from 'vitest';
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

  it('explains a refused check-back hook without logging its token', async () => {
    const listener = new TabListener();
    const checkBacks = new ClaudeCheckBacks(listener, () => 1_000_000);
    await checkBacks.start();
    try {
      const settings = JSON.parse(JSON.stringify(checkBacks.hookSettings('panel-1')));
      const hook = settings.hooks.PostToolUse[0].hooks[0];
      const warn = vi.mocked(console.warn);
      warn.mockClear();
      const call = (token: string) => fetch(hook.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-Pane-Hook-Token': token },
        body: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'ScheduleWakeup', tool_input: { delaySeconds: 60 } }),
      });

      const response = await call('a-secret-that-is-not-live');
      await call('another-secret-that-is-not-live');

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: 'CLAUDE_HOOK_TOKEN_REFUSED',
        reason: 'unknown-or-revoked-token',
        message: expect.any(String),
        next: expect.any(String),
      });
      expect(warn).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).toContain('/check-back');
      expect(logged).toContain('unknown-or-revoked-token');
      expect(logged).not.toContain('a-secret-that-is-not-live');
      expect(logged).not.toContain('another-secret-that-is-not-live');
      expect(logged).not.toContain(hook.headers['X-Pane-Hook-Token']);
    } finally {
      checkBacks.stop();
      await listener.stop();
    }
  });
});

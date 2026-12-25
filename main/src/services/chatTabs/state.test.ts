import { describe, expect, it } from 'vitest';
import { decodeChatPanelState } from './state';

describe('decodeChatPanelState', () => {
  // T-83 P3 QA finding 1: a linked agent's chat tab kept its parent in saved state, but decoding dropped it,
  // so every start ran without --parent and Agent Farm recorded the child as a root.
  it('keeps a profile launch\'s parent token', () => {
    const state = decodeChatPanelState({
      agent: 'claude', cwd: '/repo', status: 'starting',
      launch: { kind: 'profile', profile: 'greenfield/planner', args: { docs: 'grain' }, parent: 'greenfield/orchestrator:claude@af-1' },
    });
    expect(state?.launch).toEqual({ kind: 'profile', profile: 'greenfield/planner', args: { docs: 'grain' }, parent: 'greenfield/orchestrator:claude@af-1' });
  });

  it('reads a profile launch without a parent as before', () => {
    expect(decodeChatPanelState({ agent: 'claude', cwd: '/repo', status: 'idle', launch: { kind: 'profile', profile: 'greenfield/orchestrator' } })?.launch)
      .toEqual({ kind: 'profile', profile: 'greenfield/orchestrator' });
  });

  // The notice about a used-up account comes back after Not now only for the person's own message, so a dropped mark hides it for good.
  it('keeps who sent a waiting message, and whose message ran into a usage limit', () => {
    const queue = [{ operationId: 'op', text: 'go on', queuedAt: '2026-12-24T12:00:00.000Z', person: true as const }];
    const limit = { at: '2026-12-24T12:00:00.000Z', words: 'You\'ve hit your session limit', resetsAt: '2026-12-24T15:00:00.000Z', account: 'claude/work' as const, person: true as const };
    const state = decodeChatPanelState({ agent: 'claude', cwd: '/repo', status: 'idle', launch: { kind: 'agent' }, queue, limit });
    expect(state?.queue).toMatchObject(queue);
    expect(state?.limit).toEqual(limit);
  });
});

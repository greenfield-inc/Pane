import { describe, expect, it, vi } from 'vitest';
import { POLL, startPane, withScriptedAgent } from '../../test/notifyChatTurns';
import { startUsageHandoffs } from './usageHandoffs';

describe('a Session lead runs out of usage mid-task', () => {
  withScriptedAgent();

  it('presents the limit once, then gives the new agent the transcript and remembers the way back', { timeout: 60000 }, async () => {
    const pane = await startPane();
    pane.sessions.attachAgentFarm({
      pluginHash: async () => 'h', profiles: async () => ({ profiles: [] }),
      harness: vi.fn(), explain: vi.fn(), pluginProblem: vi.fn(),
      snapshot: async () => ({ path: '.agent-farm/snapshots/test', digest: 'test', plugins: { pane: '1' } }),
      snapshotHashes: async () => ({ pane: 'h' }), receiptHash: async () => 'h',
    });
    const queue = pane.queue();
    const stop = startUsageHandoffs({
      sessions: pane.sessions, queue, settings: () => ({ chatTabsEnabled: true, sessionProfilesEnabled: true }),
      available: async () => ['claude', 'codex'], replying: id => pane.chat.replying(id), toChat: vi.fn(), alwaysSwitch: vi.fn(),
    });
    try {
      pane.say('quota check the release');
      const cards = () => queue.snapshot().items.filter(item => item.title.includes('hit its usage limit'));
      await expect.poll(() => cards().length, POLL).toBe(1);
      expect((await pane.record()).agent).toBe('claude');
      await queue.run({ type: 'answer', id: cards()[0].id, answer: { picks: ['Switch to Codex'] } });
      await expect.poll(async () => (await pane.record()).agent, POLL).toBe('codex');
      const record = await pane.record();
      expect(record.usageLimits).toMatchObject([{ agent: 'claude', previous: 'pane/claude', fallback: 'pane/codex', resetAt: expect.any(Number) }]);
      await expect.poll(() => JSON.stringify(pane.chat.view(record.panelIds.codex).transcript), POLL)
        .toMatch(/Claude hit its usage limit.*Take over the interrupted request.*transcripts/);
    } finally { stop(); }
  });
});

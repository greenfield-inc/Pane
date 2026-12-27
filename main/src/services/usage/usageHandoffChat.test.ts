import { describe, expect, it, vi } from 'vitest';
import { POLL, startPane, withScriptedAgent } from '../../test/notifyChatTurns';
import { startUsageHandoffs } from './usageHandoffs';

describe('a Session lead runs out of usage mid-task', () => {
  withScriptedAgent();

  it('withdraws the open card when the limit resets', { timeout: 60000 }, async () => {
    const pane = await startPane();
    const queue = pane.queue();
    const stop = startUsageHandoffs({
      sessions: pane.sessions, queue, settings: () => ({ chatTabsEnabled: true, sessionProfilesEnabled: true }),
      available: async () => ['claude', 'codex'], blocked: () => false, replying: id => pane.chat.replying(id), toChat: vi.fn(), alwaysSwitch: vi.fn(),
    });
    try {
      await pane.sessions.notifyLiveActivity(pane.panelId, 'working');
      await pane.sessions.notifyLiveActivity(pane.panelId, 'idle', {
        agentType: 'claude', turnEndedWithText: false, quota: { resetsAt: new Date(Date.now() + 3000).toISOString() },
      });
      const card = () => queue.snapshot().items.find(item => item.title.includes('hit its usage limit'));
      await expect.poll(() => card()?.state, POLL).toBe('waiting');
      await expect.poll(() => card()?.state, POLL).toBe('expired');
      expect((await pane.record()).agent).toBe('claude');
    } finally { stop(); }
  });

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
      available: async () => ['claude', 'codex'], blocked: () => false, replying: id => pane.chat.replying(id), toChat: vi.fn(), alwaysSwitch: vi.fn(),
    });
    try {
      pane.say('quota check the release');
      const cards = () => queue.snapshot().items.filter(item => item.title.includes('hit its usage limit'));
      await expect.poll(() => cards().length, POLL).toBe(1);
      expect((await pane.record()).agent).toBe('claude');
      await queue.run({ type: 'answer', id: cards()[0].id, answer: { picks: ['Switch to Codex'] } });
      await expect.poll(async () => (await pane.record()).agent, POLL).toBe('codex');
      const record = await pane.record();
      expect(record.usageLimits).toMatchObject([{ agent: 'claude', previous: 'pane/claude', fallback: 'pane/codex', resetAt: Date.parse('2099-01-02T23:00:00Z') }]);
      await expect.poll(() => JSON.stringify(pane.chat.view(record.panelIds.codex).transcript), POLL)
        .toMatch(/Claude hit its usage limit.*Take over the interrupted request.*transcripts/);
      await expect.poll(() => pane.chat.view(record.panelIds.codex).status, POLL).toBe('idle');
      await pane.chat.clear(record.panelIds.codex);
      await expect.poll(async () => (await pane.record()).usageLimits, POLL).toEqual([]);
    } finally { stop(); }
  });
});

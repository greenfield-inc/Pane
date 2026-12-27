import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../../../shared/types/config';
import type { OrchestrationSessionRecord } from '../../../../shared/types/orchestrationSession';
import type { NotifyQueue } from '../notify/notifyQueue';
import { startUsageHandoffs } from './usageHandoffs';

function setup(config: AppConfig = {}, available = ['claude', 'codex']) {
  const session: OrchestrationSessionRecord = {
    id: 's', name: 'Release', agent: 'claude', internalSessionId: 'own', panelIds: { claude: 'c', codex: 'x', cursor: 'u', opencode: 'o', pi: 'p', agy: 'a' },
    goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [], associations: [], activity: [],
    revision: 5, createdAt: '', updatedAt: '',
    usageLimits: [{ agent: 'claude', panelId: 'c', detectedAt: 1000, resetAt: 5000, pending: true }],
  };
  let publish: () => void = () => undefined;
  let answer: (label: string) => void = () => undefined;
  const find = vi.fn<NotifyQueue['find']>();
  const ask = vi.fn<NotifyQueue['ask']>(() => new Promise(resolve => { answer = label => resolve({ answer: label }); }));
  const leadConversation = vi.fn(() => 'conversation-A');
  const switchProfile = vi.fn();
  const settleUsageLimit = vi.fn();
  const alwaysSwitch = vi.fn();
  const blocked = vi.fn(() => false);
  const replying = vi.fn(() => false);
  const toChat = vi.fn(async () => {
    session.panelIds.claude = 'chat';
    session.terminalLead = undefined;
    return 'chat';
  });
  const stop = startUsageHandoffs({
    sessions: {
      get: async () => session, leadConversation, switchProfile, settleUsageLimit,
      watchUsageLimits: listener => { publish = () => listener(session); return vi.fn(); },
    },
    queue: { ask, find, withdraw: vi.fn() }, available: async () => available, alwaysSwitch, blocked, replying, toChat,
    settings: () => ({ chatTabsEnabled: true, sessionProfilesEnabled: true, ...config }),
  });
  return {
    session, leadConversation, switchProfile, settleUsageLimit, ask, find, alwaysSwitch, blocked, replying, toChat, stop,
    publish: () => { publish(); return vi.advanceTimersByTimeAsync(0); },
    pick: (label: string) => { answer(label); return vi.advanceTimersByTimeAsync(0); },
  };
}

describe('Session handoffs', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1000); });
  afterEach(() => { vi.useRealTimers(); });

  it.each(['Switch to Codex', 'Wait for reset', 'Always switch automatically'])('posts one card and honors %s', async choice => {
    const host = setup();
    await host.publish();
    await host.publish();
    expect(host.ask).toHaveBeenCalledTimes(1);
    expect(host.ask.mock.calls[0][0].question?.choices).toMatchObject([
      { label: 'Switch to Codex', recommended: true }, { label: 'Wait for reset' }, { label: 'Always switch automatically' },
    ]);
    expect(host.switchProfile).not.toHaveBeenCalled();
    await host.pick(choice);
    if (choice === 'Wait for reset') {
      expect(host.switchProfile).not.toHaveBeenCalled();
      expect(host.settleUsageLimit).toHaveBeenCalledWith('s', expect.objectContaining({ agent: 'claude' }));
    } else {
      expect(host.switchProfile).toHaveBeenCalledWith({ sessionId: 's' },
        { ref: 'pane/codex', agent: 'codex', newConversation: true, expectedRevision: 5 }, 'user', { limit: expect.objectContaining({ resetAt: 5000 }), conversationId: 'conversation-A' });
    }
    expect(host.alwaysSwitch).toHaveBeenCalledTimes(choice === 'Always switch automatically' ? 1 : 0);
    host.stop();
  });

  it('hands a terminal lead to chat first in automatic mode', async () => {
    const host = setup({ usageLimitMode: 'auto' });
    host.session.terminalLead = {};
    host.blocked.mockReturnValue(true);
    await host.publish();
    expect(host.toChat).not.toHaveBeenCalled();
    host.blocked.mockReturnValue(false);
    await host.publish();
    expect(host.ask).not.toHaveBeenCalled();
    expect(host.toChat).toHaveBeenCalledWith('c', 'conversation-A');
    expect(host.switchProfile).toHaveBeenCalledOnce();
    host.stop();
  });

  it('requires a decision for an unconfirmed notice even in automatic mode', async () => {
    const host = setup({ usageLimitMode: 'auto' });
    host.session.usageLimits![0].advisory = true;
    await host.publish();
    expect(host.ask).toHaveBeenCalledOnce();
    expect(host.switchProfile).not.toHaveBeenCalled();
    host.stop();
  });

  it.each(['conversation', 'availability', 'settings'])('rejects stale approval after a change in %s', async change => {
    const config: AppConfig = {};
    const host = setup(config);
    await host.publish();
    if (change === 'conversation') host.leadConversation.mockReturnValue('conversation-B');
    if (change === 'settings') config.usageLimitFallbacks = ['claude'];
    if (change === 'availability') host.session.usageLimits!.push({ agent: 'codex', panelId: 'worker', detectedAt: 1100 });
    await host.pick('Switch to Codex');
    expect(host.switchProfile).not.toHaveBeenCalled();
    host.stop();
  });

  it('reopens an interrupted decision if Approvals expired it during shutdown', async () => {
    const host = setup();
    host.find.mockReturnValue({ id: 'old', ui: 'options', title: 'Switch?', source: { name: 'Session', agent: 'Pane' }, state: 'expired', createdAt: 1 });
    await host.publish();
    expect(host.ask.mock.calls[0][0].resume).toBeUndefined();
    await host.pick('Switch to Codex');
    expect(host.switchProfile).toHaveBeenCalledOnce();
    host.stop();
  });

  it('withdraws an unanswered card at reset and ignores a late pick', async () => {
    const host = setup();
    await host.publish();
    await vi.advanceTimersByTimeAsync(4000);
    expect(host.ask.mock.calls[0][1]?.aborted).toBe(true);
    await host.pick('Switch to Codex');
    expect(host.switchProfile).not.toHaveBeenCalled();
    host.stop();
  });

  it.each(['ask', 'auto', 'off'] as const)('restores a saved handoff and honors switch-back mode %s after the turn ends', async usageLimitReturn => {
    const host = setup({ usageLimitReturn });
    host.session.agent = 'codex';
    host.session.agentProfile = { ref: 'pane/codex', hash: 'h' };
    host.session.usageLimits = [{ agent: 'claude', panelId: 'c', previous: 'team/reviewer', fallback: 'pane/codex', detectedAt: 1000, resetAt: 5000 }];
    await host.publish();
    host.replying.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(4000);
    expect(host.switchProfile).not.toHaveBeenCalled();
    expect(host.ask).not.toHaveBeenCalled();
    host.replying.mockReturnValue(false);
    await host.publish();
    if (usageLimitReturn === 'ask') {
      expect(host.ask.mock.calls[0][0].question?.title).toContain('limit has reset');
      await host.pick('Switch back to Claude');
    } else expect(host.ask).not.toHaveBeenCalled();
    if (usageLimitReturn === 'off') expect(host.switchProfile).not.toHaveBeenCalled();
    else expect(host.switchProfile.mock.calls[0][1]).toMatchObject({ ref: 'team/reviewer', agent: 'claude', newConversation: true });
    host.stop();
  });

  it('skips unavailable or excluded agents, workers and disabled handoffs', async () => {
    const worker = setup();
    worker.session.usageLimits = [{ agent: 'codex', panelId: 'worker', detectedAt: 1000 }];
    for (const host of [worker, setup({}, ['claude']), setup({ usageLimitFallbacks: ['claude'] }), setup({ usageLimitMode: 'off' })]) {
      await host.publish();
      expect(host.ask).not.toHaveBeenCalled();
      expect(host.switchProfile).not.toHaveBeenCalled();
      host.stop();
    }
  });
});

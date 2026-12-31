import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentMessageRecord } from '../../../shared/types/agentMessages';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { AgentMessageService } from '../services/agentMessages/agentMessageService';
import { AgentMessageStore } from '../services/agentMessages/agentMessageStore';
import { createDefaultRemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import type { AppConfig } from '../types/config';
import { registerAgentMessageHandlers } from './agentMessages';

const dbs: Database.Database[] = [];
afterEach(() => { for (const db of dbs.splice(0)) db.close(); });

function setup(count: number, typed: 'delivered' | 'unsupported' | 'unconfirmed' | 'gone' = 'delivered'): PaneCommandRegistry {
  const db = new Database(':memory:');
  dbs.push(db);
  const panel = (panelId: string) => ({ panelId, paneId: `pane-${panelId}`, sessionId: null, name: panelId, orchestrator: false, agent: true });
  const service = new AgentMessageService(new AgentMessageStore(db), {
    panel, orchestratorPanel: () => null, isPanelDown: async () => false, resumePanel: async () => true,
    isMidTurn: () => false, hasUnsentText: async () => false, typeIntoTab: async () => typed, typedAtPrompt: async (_panel, pid) => pid === 7, log: () => undefined,
  });
  for (let index = 0; index < count; index++) service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: `Q${index}` });
  const registry = new PaneCommandRegistry();
  registerAgentMessageHandlers({ handle: () => undefined }, { agentMessageService: service, configManager: { getConfig } }, registry);
  return registry;
}

// SAFETY: the handlers read only remoteDaemon.
const getConfig = () => ({ remoteDaemon: createDefaultRemoteDaemonConfig() }) as AppConfig;

async function page(registry: PaneCommandRegistry, ...args: Array<string | { before?: string | number; limit?: number }>): Promise<string[]> {
  // SAFETY: agent-messages:for-panel answers { success, data: AgentMessageRecord[] }.
  const response = await registry.invoke('agent-messages:for-panel', args) as { success: boolean; data?: AgentMessageRecord[]; error?: string };
  if (!response.success) throw new Error(response.error);
  return (response.data ?? []).map(record => record.ref);
}

it('says who a tab is only on its own computer', async () => {
  await expect(setup(0).invokeRemote('runpane:messages:sender', [{ name: 'studio' }], { caller: { panelId: 'a' } })).rejects.toMatchObject({ code: 'ERR_MESSAGES_LOCAL_ONLY' });
});

it("counts a command typed at a tab's prompt as the person's, though an agent ran there", async () => {
  const registry = setup(0);
  const sender = (pid?: number) => registry.invokeConnected('runpane:messages:sender', [{ name: 'studio', ...(pid && { pid }) }], new AbortController().signal, { panelId: 'a' });
  expect(await sender(7)).toEqual({ agent: false });
  expect(await sender(8)).toMatchObject({ agent: true });
  expect(await sender()).toMatchObject({ agent: true });
});

describe('runpane:reply that Pane could not type', () => {
  const reply = (registry: PaneCommandRegistry) => registry.invoke<{ delivery: string; next?: string }>('runpane:reply', [{ message: 'M-1', text: 'Use the id.', callerPanelId: 'b' }]);

  it('says the reply is recorded and how to type it there, where Pane cannot see what runs in the tab', async () => {
    const result = await reply(setup(1, 'unsupported'));
    expect(result.delivery).toBe('undelivered');
    expect(result.next).toContain('The reply is recorded, and a reads it with runpane messages show M-1');
    expect(result.next).toContain('runpane panels submit --panel a --text "<your reply>" --yes');
  });

  it('says to look at the tab first when the reply was typed and not seen to arrive', async () => {
    const result = await reply(setup(1, 'unconfirmed'));
    expect(result.delivery).toBe('undelivered');
    expect(result.next).toContain('Look at the tab before you send it again: runpane panels screen --panel a');
  });

  it('says to pass it on another way when the tab is gone', async () => {
    const result = await reply(setup(1, 'gone'));
    expect(result).toMatchObject({ delivery: 'undelivered', next: "It can't reach a: its tab closed. Pass it on another way, such as runpane notify." });
  });
});

describe('agent-messages:for-panel (T-105 reads a tab\'s messages)', () => {
  it('returns at most 200, newest first, and pages back with before', async () => {
    const registry = setup(203);
    const first = await page(registry, 'a');
    expect(first).toHaveLength(200);
    expect(first[0]).toBe('M-203');
    expect(await page(registry, 'a', { before: first.at(-1) ?? '' })).toEqual(['M-3', 'M-2', 'M-1']);
    expect(await page(registry, 'a', { before: 3, limit: 1 })).toEqual(['M-2']);
  });

  it('refuses a cursor that is not a message id, and a page size that is not a whole number', async () => {
    const registry = setup(1);
    await expect(page(registry, 'a', { before: 'yesterday' })).rejects.toThrow(/not a message id/);
    await expect(page(registry, 'a', { limit: 1.5 })).rejects.toThrow(/not a whole number/);
    await expect(page(registry, 'a', { limit: 0 })).rejects.toThrow(/not a whole number/);
  });
});

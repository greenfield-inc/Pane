import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ToolPanel } from '../../../../shared/types/panels';
import { PaneCommandRegistry } from '../../daemon/commandRegistry';
import type { AppServices } from '../../ipc/types';
import { panelManager } from '../panelManager';
import { terminalPanelManager } from '../terminalPanelManager';
import { createAgentMessageHost } from './agentMessageHost';
import { AgentMessageService } from './agentMessageService';
import { AgentMessageStore } from './agentMessageStore';

function partial<Contract>(value: Partial<Contract>): Contract {
  // SAFETY: the tests supply every member the host reads.
  return value as Contract;
}

let db: Database.Database;
let service: AgentMessageService;
let typed: string[];
let resumed: string[];
/** What `runpane panels screen` answers for the sender's tab. */
let composer: () => { hasUndeliveredText: boolean };
/** Whether `runpane panels submit` refuses to type. */
let blocked: boolean;
let readBack: 'delivered' | 'in-composer';

beforeEach(() => {
  typed = [];
  resumed = [];
  composer = () => ({ hasUndeliveredText: false });
  blocked = false;
  readBack = 'delivered';
  vi.spyOn(panelManager, 'getPanel').mockImplementation(id => partial<ToolPanel>({
    id, sessionId: `pane-${id}`, type: 'terminal', title: id, state: { isActive: true, customState: { agentType: 'claude' } },
  }));
  vi.spyOn(terminalPanelManager, 'isTerminalInitialized').mockReturnValue(true);
  vi.spyOn(terminalPanelManager, 'hasLaunchCommandExited').mockResolvedValue(false);
  vi.spyOn(terminalPanelManager, 'isMidTurn').mockReturnValue(false);
  vi.spyOn(terminalPanelManager, 'getAgentStatus').mockReturnValue('idle');
  vi.spyOn(terminalPanelManager, 'readForegroundAgent').mockResolvedValue(true);
  const commands = new PaneCommandRegistry();
  commands.register('runpane:panels:screen', async () => ({ composer: composer() }));
  commands.register('runpane:panels:resume', async () => { resumed.push('sender'); return { action: 'resumed' }; });
  commands.register('runpane:panels:submit', async request => {
    // SAFETY: typeIntoLocalTab submits one request with the text as `input`.
    const { input } = request as { input: string };
    if (blocked) return { ok: false };
    typed.push(input);
    if (readBack === 'in-composer') {
      return { ok: false, inputBytes: Buffer.byteLength(input), delivery: { state: 'in-composer', evidence: 'screen' } };
    }
    return { ok: true };
  });
  const services = partial<AppServices>({ sessionManager: partial<AppServices['sessionManager']>({ getSession: () => undefined }) });
  db = new Database(':memory:');
  service = new AgentMessageService(new AgentMessageStore(db), createAgentMessageHost(services, commands));
  service.beginMessage({ callerPanelId: 'sender', receiverPanelId: 'worker', body: 'Is the API frozen?' });
});
afterEach(() => { vi.restoreAllMocks(); db.close(); });

const reply = () => service.reply({ to: 1, body: 'Yes', callerPanelId: 'worker' });

it("holds a reply while it can't read what is in the sender's composer, so it never types over the person", async () => {
  composer = () => { throw new Error('the screen could not be read'); };
  expect((await reply()).delivery).toBe('queued');
  expect(typed).toEqual([]);
  composer = () => ({ hasUndeliveredText: false });
  await service.flush();
  expect(typed).toEqual([expect.stringContaining('reply: M-1 → "Yes"')]);
});

it('keeps a reply the tab would not take, and types it on a later try', async () => {
  blocked = true;
  expect((await reply()).delivery).toBe('queued');
  blocked = false;
  await service.flush();
  expect(typed).toEqual([expect.stringContaining('reply: M-1 → "Yes"')]);
});

it("resumes a sender's tab whose agent exited to its shell before it types the reply", async () => {
  vi.mocked(terminalPanelManager.hasLaunchCommandExited).mockImplementation(async () => resumed.length === 0);
  expect((await reply()).delivery).toBe('queued');
  expect(resumed).toEqual(['sender']);
  expect(typed).toEqual([]);
  await service.flush();
  expect(typed).toHaveLength(1);
});

it('does not type a reply again after the composer it was staged in empties (#1967)', async () => {
  readBack = 'in-composer';
  vi.spyOn(terminalPanelManager, 'getTerminalSnapshot').mockReturnValue({
    initialized: true, scrollbackBuffer: '', alternateScreenBuffer: '', isAlternateScreen: true,
    agentType: 'claude', activityStatus: 'idle', lastActivityTime: '',
    screenText: '────\n❯ \n────\n  ? for shortcuts',
  });
  expect((await reply()).delivery).toBe('queued');
  expect(typed).toHaveLength(1);

  await service.flush();
  expect(typed).toHaveLength(1);
  expect(service.show(1).replies[0]).toMatchObject({ state: 'delivered', deliveredVia: 'tab' });
});

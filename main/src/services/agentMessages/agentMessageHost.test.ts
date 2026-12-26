import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ToolPanel } from '../../../../shared/types/panels';
import type { SessionMoveMark } from '../../../../shared/types/sessionMove';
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
/** The move that took the sender's Session to another computer, once it did. */
let moved: SessionMoveMark | undefined;

beforeEach(() => {
  typed = [];
  resumed = [];
  composer = () => ({ hasUndeliveredText: false });
  blocked = false;
  moved = undefined;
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
    if (!blocked) typed.push(input);
    return { ok: !blocked };
  });
  const services = partial<AppServices>({
    orchestrationSessionManager: partial<NonNullable<AppServices['orchestrationSessionManager']>>({
      todoSessionOfPanel: () => undefined, movedAway: panelId => (panelId === 'sender' ? moved : undefined),
    }),
    sessionManager: partial<AppServices['sessionManager']>({ getSession: () => undefined }),
  });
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

it("takes no message from the copy of a tab whose Session moved to another computer, so it arrives as an unknown sender's does", () => {
  moved = { state: 'moved', machine: 'studio-b', moveId: 'm', at: '2026-11-01T00:00:00.000Z' };
  const message = { callerPanelId: 'sender', receiverPanelId: 'worker', body: 'Is the API frozen?' };
  expect(service.isAgentMessage(message)).toBe(false);
  expect(service.beginMessage(message)).toBeUndefined();
});

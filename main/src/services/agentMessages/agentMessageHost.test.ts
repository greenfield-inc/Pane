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

type TerminalSnapshot = NonNullable<ReturnType<typeof terminalPanelManager.getTerminalSnapshot>>;

let db: Database.Database;
let host: ReturnType<typeof createAgentMessageHost>;
let service: AgentMessageService;
let typed: string[];
let resumed: string[];
/** What `runpane panels screen` answers for the sender's tab. */
let composer: () => { hasUndeliveredText: boolean };
/** Whether `runpane panels submit` refuses to type. */
let blocked: boolean;
/** The move that took the sender's Session to another computer, once it did. */
let moved: SessionMoveMark | undefined;
/** The agent in the sender's tab. */
let agentType: string;
interface SubmitAnswer { ok: boolean; inputBytes?: number; verifiedSubmitted?: boolean; delivery?: { state: string } }
/** What `runpane panels submit` says of text it typed. */
let submitted: SubmitAnswer;

beforeEach(() => {
  typed = [];
  resumed = [];
  composer = () => ({ hasUndeliveredText: false });
  blocked = false;
  moved = undefined;
  agentType = 'claude';
  submitted = { ok: true };
  vi.spyOn(panelManager, 'getPanel').mockImplementation(id => partial<ToolPanel>({
    id, sessionId: `pane-${id}`, type: 'terminal', title: id, state: { isActive: true, customState: { agentType: 'claude' } },
  }));
  vi.spyOn(terminalPanelManager, 'getTerminalSnapshot').mockImplementation(() => partial<TerminalSnapshot>({ agentType }));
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
    return submitted;
  });
  const services = partial<AppServices>({
    orchestrationSessionManager: partial<NonNullable<AppServices['orchestrationSessionManager']>>({
      todoSessionOfPanel: () => undefined, movedAway: panelId => (panelId === 'sender' ? moved : undefined),
    }),
    sessionManager: partial<AppServices['sessionManager']>({ getSession: () => undefined }),
  });
  db = new Database(':memory:');
  host = createAgentMessageHost(services, commands);
  service = new AgentMessageService(new AgentMessageStore(db), host);
  service.beginMessage({ callerPanelId: 'sender', receiverPanelId: 'worker', body: 'Is the API frozen?' });
});
afterEach(() => { vi.restoreAllMocks(); db.close(); });

it('checks the destination again after reading the foreground agent', async () => {
  let wanted = true;
  vi.mocked(terminalPanelManager.readForegroundAgent).mockImplementationOnce(async () => {
    wanted = false;
    return true;
  });
  expect(await host.typeIntoTab('sender', 'reply', () => wanted, false)).toBe('busy');
  expect(typed).toEqual([]);
});

it('keeps the prompt and the rest of the inbox readable with damaged attachment data', () => {
  db.exec("UPDATE agent_messages SET prompt_file = 'work.md', prompt_attachments = '[' WHERE number = 1");
  service.beginMessage({ callerPanelId: 'sender', receiverPanelId: 'worker', body: 'Follow up' });
  expect(new AgentMessageStore(db).list()).toMatchObject([
    { body: 'Follow up' }, { pointer: { promptFile: 'work.md', attachments: [] } },
  ]);
});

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

it.each([true, undefined])('records a late take without typing the queued reply again (foreground %s)', async foreground => {
  vi.mocked(terminalPanelManager.readForegroundAgent).mockResolvedValue(foreground);
  vi.spyOn(terminalPanelManager, 'seemsAtAgentPrompt').mockResolvedValue(true);
  vi.spyOn(terminalPanelManager, 'readAgentInputBox').mockReturnValue('ready');
  submitted = { ok: false, inputBytes: 100, delivery: { state: 'in-composer' } };
  expect((await reply()).delivery).toBe('queued');
  // A missing prompt proves nothing. Only the empty composer confirms delivery.
  await service.flush();
  expect(service.show(2).message.state).toBe('queued');
  vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('working');
  vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(partial<TerminalSnapshot>({
    agentType: 'claude', screenText: '────\n❯ \n────',
  }));
  await service.flush();
  expect(service.show(2).message.state).toBe('delivered');
  expect(typed).toHaveLength(1);
});

it('keeps delivery unconfirmed if the agent exits with a staged reply', async () => {
  submitted = { ok: false, inputBytes: 100, delivery: { state: 'in-composer' } };
  expect((await reply()).delivery).toBe('queued');
  vi.mocked(terminalPanelManager.hasLaunchCommandExited).mockResolvedValue(true);
  await service.flush();
  expect(service.show(2).message).toMatchObject({ state: 'undelivered', undeliveredReason: 'Pane typed it but could not see the agent take it' });
  expect(resumed).toEqual([]);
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

// Windows, WSL and the PTY host: Pane can't see which program has the terminal.
it.each([
  { when: 'the agent shows its input box and takes it', atPrompt: true, took: { ok: true, inputBytes: 4, verifiedSubmitted: true }, delivery: 'delivered', times: 1, why: null },
  { when: 'no agent is at its prompt yet', atPrompt: false, took: { ok: true }, delivery: 'queued', times: 0, why: null },
  { when: 'the agent is not seen to take it', atPrompt: true, took: { ok: false, inputBytes: 4, verifiedSubmitted: false }, delivery: 'undelivered', times: 1, why: 'Pane typed it but could not see the agent take it' },
])("types a reply at most once where it can't see what runs in the tab: $delivery when $when", async ({ atPrompt, took, delivery, times, why }) => {
  vi.mocked(terminalPanelManager.readForegroundAgent).mockResolvedValue(undefined);
  vi.spyOn(terminalPanelManager, 'seemsAtAgentPrompt').mockResolvedValue(atPrompt);
  vi.spyOn(terminalPanelManager, 'readAgentInputBox').mockReturnValue(atPrompt ? 'ready' : 'none');
  submitted = took;
  expect(await reply()).toMatchObject({ delivery, reply: { undeliveredReason: why } });
  await service.flush();
  expect(typed).toHaveLength(times);
});

it.each(['cursor', 'pi', 'opencode'])("types nothing for %s where it can't see what runs in the tab: its prompt can't be read either", async agent => {
  agentType = agent;
  vi.mocked(terminalPanelManager.readForegroundAgent).mockResolvedValue(undefined);
  vi.spyOn(terminalPanelManager, 'seemsAtAgentPrompt').mockResolvedValue(true);
  expect(await reply()).toMatchObject({ delivery: 'undelivered', reply: { undeliveredReason: "Pane can't read this agent's prompt there" } });
  expect(typed).toEqual([]);
});

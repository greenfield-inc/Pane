import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolPanel } from '../../../shared/types/panels';
import { PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import { getChatTabManager } from './chatTabs';
import { typeIntoLocalTab } from '../ipc/notify';
import type { OrchestrationSessionManager, TodoSessionRecord } from './orchestrationSessionManager';
import { panelManager } from './panelManager';
import { createTriggerHost } from './sessionTriggerHost';
import { terminalPanelManager } from './terminalPanelManager';

function partial<Contract>(value: Partial<Contract>): Contract {
  // SAFETY: the test supplies every member the trigger host reads.
  return value as Contract;
}

afterEach(() => { vi.restoreAllMocks(); });

it('starts the agent of a chat whose saved status still says starting', async () => {
  vi.spyOn(panelManager, 'getPanel').mockReturnValue(partial<ToolPanel>({
    id: 'chat-1', sessionId: 'pane-1', type: 'chat', title: 'Claude',
    state: { isActive: true, customState: { agent: 'claude', launch: { kind: 'agent' }, cwd: '/tmp', status: 'starting' } },
  }));
  const resumePanel = vi.fn(async () => true);
  const sessions = partial<OrchestrationSessionManager>({ todoSessionInfo: () => partial<TodoSessionRecord>({ orchestratorPanelId: 'chat-1' }), isMoving: () => false });
  const host = createTriggerHost(sessions, { isPanelDown: async id => !getChatTabManager().isRunning(id), resumePanel }, new PaneCommandRegistry(), () => 0, 'Studio Mac', () => undefined);
  expect(getChatTabManager().view('chat-1', 0, false).status).toBe('starting');
  expect(await host.send('s1', 'Go.', 'run-1', () => true)).toEqual({ state: 'starting' });
  expect(resumePanel).toHaveBeenCalledWith('chat-1');
});

describe('in a terminal where Pane cannot see what is running (Windows, WSL, the PTY host)', () => {
  const taken = { ok: true, inputBytes: 4, verifiedSubmitted: true };
  const setup = ({ ready = true, atPrompt = true, submit = taken, working = false, resting = false } = {}) => {
    vi.useFakeTimers();
    vi.spyOn(panelManager, 'getPanel').mockReturnValue(partial<ToolPanel>({ id: 'tab-1', sessionId: 'pane-1', type: 'terminal', title: 'Terminal', state: { isActive: true, customState: {} } }));
    const status = vi.spyOn(terminalPanelManager, 'getAgentStatus').mockReturnValue(resting ? 'working' : 'idle');
    vi.spyOn(terminalPanelManager, 'restsWithBackgroundWork').mockReturnValue(resting);
    vi.spyOn(terminalPanelManager, 'readForegroundAgent').mockResolvedValue(undefined);
    vi.spyOn(terminalPanelManager, 'seemsAtAgentPrompt').mockResolvedValue(atPrompt);
    vi.spyOn(terminalPanelManager, 'readAgentInputBox').mockReturnValue(atPrompt ? 'ready' : 'none');
    vi.spyOn(terminalPanelManager, 'isMidTurn').mockReturnValue(working);
    const typed: PaneCommandValue[] = [];
    let wanted = true;
    const registry = new PaneCommandRegistry();
    const wait = vi.fn((): PaneCommandValue => ({ ok: ready }));
    registry.register('runpane:panels:wait', wait);
    registry.register('runpane:panels:submit', (request) => { typed.push(request); return submit; });
    const sessions = partial<OrchestrationSessionManager>({ todoSessionInfo: () => partial<TodoSessionRecord>({ orchestratorPanelId: 'tab-1' }), isMoving: () => false });
    const resumePanel = vi.fn(async () => true);
    const host = createTriggerHost(sessions, { isPanelDown: async () => false, resumePanel }, registry, () => 0, 'Studio PC', () => undefined);
    const send = async () => {
      const result = host.send('s1', 'Go.', 'run-1', () => wanted);
      await vi.advanceTimersByTimeAsync(60_000);
      return result;
    };
    return { typed, registry, send, resumePanel, status, whileWaiting: (then: () => void) => wait.mockImplementation(() => { then(); return { ok: ready }; }), cancel: () => { wanted = false; } };
  };
  afterEach(() => { vi.useRealTimers(); });

  it('sends a run and an approval answer to an agent that is ready at its prompt', async () => {
    const { send, registry, typed, resumePanel } = setup();
    expect(await send()).toEqual({ state: 'sent' });
    // A resume would undo a pause the person made meanwhile.
    expect(resumePanel).not.toHaveBeenCalled();
    expect(typed).toMatchObject([{ panelId: 'tab-1', input: 'Go.' }]);
    expect(await typeIntoLocalTab(registry, 'tab-1', 'answer: Q-5 → Yes (by you)')).toBe('delivered');
    expect(typed).toHaveLength(2);
  });

  it.each([
    ['the agent never became ready', { ready: false }],
    // Cursor's prompt reads as gone while it holds the person's unsent text.
    ['the agent quit back to its shell, or its prompt holds text', { atPrompt: false }],
  ])('types nothing and says so when %s', async (_why, left) => {
    const { send, typed } = setup(left);
    expect(await send()).toEqual({ state: 'failed', reason: expect.stringMatching(/typed nothing.*if it quit, or clear the text in its prompt/) });
    expect(typed).toEqual([]);
  });

  it('keeps the run waiting when the agent starts a turn before it is ready', async () => {
    const { send, typed, status, whileWaiting } = setup({ ready: false });
    whileWaiting(() => { status.mockReturnValue('working'); });
    expect(await send()).toEqual({ state: 'busy' });
    expect(typed).toEqual([]);
  });

  it('keeps the run waiting when the prompt holds the person\'s unsent text', async () => {
    const { send } = setup({ submit: { ok: false, inputBytes: 0, verifiedSubmitted: false } });
    expect(await send()).toEqual({ state: 'busy' });
  });

  it.each([
    ['its prompt still holds the text', { submit: { ok: false, inputBytes: 4, verifiedSubmitted: false } }],
    ['its prompt still holds the text and it works on something else', { submit: { ok: false, inputBytes: 4, verifiedSubmitted: false }, working: true }],
    ['its prompt can\'t be read and it never starts working', { submit: { ok: true, inputBytes: 4, verifiedSubmitted: false } }],
    ['its prompt can\'t be read and background work already showed as working', { submit: { ok: true, inputBytes: 4, verifiedSubmitted: false }, working: true, resting: true }],
  ])('fails the run rather than typing it again when %s', async (_why, options) => {
    const { send, typed } = setup(options);
    expect(await send()).toEqual({ state: 'failed', reason: expect.stringContaining('will not type it again') });
    expect(typed).toHaveLength(1);
  });

  it('counts a run as sent once an agent whose prompt can\'t be read starts working', async () => {
    const { send } = setup({ submit: { ok: true, inputBytes: 4, verifiedSubmitted: false }, working: true });
    expect(await send()).toEqual({ state: 'sent' });
  });

  it('types nothing when the trigger is paused or deleted while Pane waits for the agent', async () => {
    const { send, typed, whileWaiting, cancel } = setup();
    whileWaiting(cancel);
    expect(await send()).toEqual({ state: 'busy' });
    expect(typed).toEqual([]);
  });
});

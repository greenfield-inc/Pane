import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotifyItem } from '../../../shared/types/notify';
import type { ToolPanel } from '../../../shared/types/panels';
import { notifyFixture } from '../../../tests/fixtures/notifySnapshot';
import { useNotifyStore } from '../stores/notifyStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { runPauseAction, usePauseConfirmStore } from './pause';

const session = { id: 'release', name: 'Release', paneId: 'release-pane' };
const tab = (id: string, type: ToolPanel['type']): ToolPanel => ({ id, sessionId: session.paneId, type, title: id, state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } });
const question = (panelId: string): NotifyItem => ({
  id: `q-${panelId}`, ui: 'approve', title: 'Merge the docs fix?', state: 'waiting', createdAt: 1,
  source: { name: 'Release', agent: 'Claude', paneId: session.paneId, panelId, session },
});
const pauseSession = () => runPauseAction({ kind: 'session', id: session.id }, true);
const invoke = vi.fn();

describe('pausing a Session with a question waiting in Approvals', () => {
  beforeEach(() => {
    invoke.mockReset().mockResolvedValue({ ok: true });
    vi.stubGlobal('window', { electronAPI: { invoke, panels: { getSessionPanels: async () => ({ success: true, data: [tab('terminal', 'terminal'), tab('chat', 'chat')] }) } } });
    useOrchestrationSessionStore.setState({ sessions: [] });
  });
  afterEach(() => {
    usePauseConfirmStore.setState({ request: null });
    useNotifyStore.setState({ snapshot: null });
    vi.unstubAllGlobals();
  });

  it('asks first, and pauses once confirmed', async () => {
    useNotifyStore.setState({ snapshot: { ...notifyFixture(), items: [question('terminal')] } });

    await pauseSession();
    expect(usePauseConfirmStore.getState().request).toMatchObject({ questions: 1 });
    expect(invoke).not.toHaveBeenCalled();

    await runPauseAction({ kind: 'session', id: session.id }, true, true);
    expect(invoke).toHaveBeenCalledWith('runpane:sessions:pause', { sessionId: 'release' });
  });

  it('pauses at once when the question stays: a chat tab asked it, or a repeating trigger reads its answer', async () => {
    useNotifyStore.setState({ snapshot: { ...notifyFixture(), items: [question('chat')] } });
    await pauseSession();
    expect(invoke).toHaveBeenCalledTimes(1);

    useNotifyStore.setState({ snapshot: { ...notifyFixture(), items: [question('terminal')] } });
    // SAFETY: the pause only reads a Session's id and its triggers' switch and schedule.
    useOrchestrationSessionStore.setState({ sessions: [{ id: session.id, triggers: [{ enabled: true, cron: '0 9 * * *' }] } as never] });
    await pauseSession();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(usePauseConfirmStore.getState().request).toBeNull();
  });
});

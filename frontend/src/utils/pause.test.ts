import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotifyItem } from '../../../shared/types/notify';
import type { ToolPanel } from '../../../shared/types/panels';
import { notifyFixture } from '../../../tests/fixtures/notifySnapshot';
import { useNotifyStore } from '../stores/notifyStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { useConfigStore } from '../stores/configStore';
import { pausedNote, resumeIfOpenResumes, runPauseAction, usePauseConfirmStore } from './pause';

const session = { id: 'release', name: 'Release', paneId: 'release-pane' };
const tab = (id: string, type: ToolPanel['type']): ToolPanel => ({ id, sessionId: session.paneId, type, title: id, state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } });
const question = (panelId: string): NotifyItem => ({
  id: `q-${panelId}`, ui: 'approve', title: 'Merge the docs fix?', state: 'waiting', createdAt: 1,
  source: { name: 'Release', agent: 'Claude', paneId: session.paneId, panelId, session },
});
interface RecordParts { associations?: { paneId: string; panelIds: string[] }[]; triggers?: { enabled: boolean; cron: string }[] }
// SAFETY: the pause only reads a Session's id, its Panes, and its triggers' switch and schedule.
const record = (more: RecordParts = {}) => ({ id: session.id, internalSessionId: session.paneId, associations: [], ...more }) as never;
const pauseSession = () => runPauseAction({ kind: 'session', id: session.id }, true);
const invoke = vi.fn();

describe('pausing a Session with a question waiting in Approvals', () => {
  beforeEach(() => {
    invoke.mockReset().mockResolvedValue({ ok: true });
    vi.stubGlobal('window', { electronAPI: { invoke, panels: { getSessionPanels: async () => ({ success: true, data: [tab('terminal', 'terminal'), tab('worker', 'terminal'), tab('chat', 'chat')] }) } } });
    useOrchestrationSessionStore.setState({ sessions: [record()] });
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

  it('counts a question nobody answered for days, and one asked before its Pane joined the Session', async () => {
    const stale = { ...question('terminal'), staleSince: 2 };
    useNotifyStore.setState({ snapshot: { ...notifyFixture(), items: [stale] } });
    await pauseSession();
    expect(usePauseConfirmStore.getState().request).toMatchObject({ questions: 1 });

    const early = { ...question('worker'), source: { name: 'Docs', agent: 'Claude', paneId: 'docs-pane', panelId: 'worker' } };
    useNotifyStore.setState({ snapshot: { ...notifyFixture(), items: [stale, early] } });
    useOrchestrationSessionStore.setState({ sessions: [record({ associations: [{ paneId: 'docs-pane', panelIds: [] }] })] });
    await pauseSession();
    expect(usePauseConfirmStore.getState().request).toMatchObject({ questions: 2 });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('pauses at once when the question stays: a chat tab asked it, or a repeating trigger reads its answer', async () => {
    useNotifyStore.setState({ snapshot: { ...notifyFixture(), items: [question('chat')] } });
    await pauseSession();
    expect(invoke).toHaveBeenCalledTimes(1);

    useNotifyStore.setState({ snapshot: { ...notifyFixture(), items: [question('terminal')] } });
    useOrchestrationSessionStore.setState({ sessions: [record({ triggers: [{ enabled: true, cron: '0 9 * * *' }] })] });
    await pauseSession();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(usePauseConfirmStore.getState().request).toBeNull();
  });
});

describe('opening something paused', () => {
  const pane = { kind: 'pane', id: 'p' } as const;
  const paused = { at: new Date(Date.now() - 86_400_000).toISOString(), by: 'manual' } as const;
  // SAFETY: opening reads only this setting and whether the host's settings have arrived.
  const settings = (config: { resumePausedOnOpen?: boolean; hostSettingsError?: string }) => useConfigStore.setState({ config: config as never });

  beforeEach(() => {
    invoke.mockReset().mockResolvedValue({ ok: true });
    vi.stubGlobal('window', { electronAPI: { invoke } });
  });
  afterEach(() => {
    useConfigStore.setState({ config: null });
    vi.unstubAllGlobals();
  });

  it('starts it unless the person turned that off', () => {
    settings({});
    resumeIfOpenResumes(pane, paused);
    expect(invoke).toHaveBeenCalledWith('runpane:panes:resume', { paneId: 'p' });

    invoke.mockClear();
    settings({ resumePausedOnOpen: false });
    resumeIfOpenResumes(pane, paused);
    // Another computer's settings that have not arrived may say no.
    settings({ hostSettingsError: 'Waiting for host settings.' });
    resumeIfOpenResumes(pane, paused);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('leaves alone what a move stopped, which only the move starts', () => {
    settings({});
    resumeIfOpenResumes(pane, { ...paused, by: 'move', machine: 'build-box' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('says so on the row, but not where opening starts nothing', () => {
    expect(pausedNote(paused, true)).toBe('Paused 1 day ago. Open it to start it again.');
    expect(pausedNote(paused, false)).toBe('Paused 1 day ago.');
  });
});

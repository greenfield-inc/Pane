import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MachineSelectOutcome } from '../hooks/useMachines';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}

async function setup(switchMachine: (machineId: string) => Promise<MachineSelectOutcome>, machines = {}) {
  vi.resetModules();
  vi.stubGlobal('window', { dispatchEvent: () => true, electronAPI: { machines, uiState: { saveNavigationMemory: vi.fn(async () => ({ success: true })) } } });
  const { useAllMachinesStore } = await import('../stores/allMachinesStore');
  const { useOrchestrationSessionStore } = await import('../stores/orchestrationSessionStore');
  const { openOnMachine } = await import('./machineRowActions');
  const { useErrorStore } = await import('../stores/errorStore');
  const { machineSwitchInFlight } = await import('../services/switchCursorHold');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  useAllMachinesStore.setState({
    entries: [
      { id: 'local', name: 'studio', os: 'macOS', slot: 0, letters: 'S', active: true },
      { id: 'build', name: 'build-box', os: 'Linux', slot: 1, letters: 'B', active: false },
      { id: 'mini', name: 'mac-mini', os: 'macOS', slot: 2, letters: 'M', active: false },
    ],
    machines: [],
    switchMachine,
  });
  const landOn = vi.spyOn(useOrchestrationSessionStore.getState(), 'landOn');
  const shownError = () => useErrorStore.getState().currentError;
  return { openOnMachine, useAllMachinesStore, landOn, shownError, machineSwitchInFlight };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('openOnMachine (T-128)', () => {
  it('drops a cancelled Session landing without opening an error over the workspace', async () => {
    const { openOnMachine, landOn, shownError } = await setup(async () => ({ ok: false, cancelled: true, error: 'Cancelled' }));
    expect(await openOnMachine('build', { kind: 'session', id: 'release', name: 'Release' })).toEqual({ kind: 'failed', reason: 'Cancelled' });
    expect(landOn).toHaveBeenLastCalledWith(undefined);
    expect(shownError()).toBeNull();
  });

  it('asks the switch to land on the pressed Session', async () => {
    const { openOnMachine, landOn } = await setup(async () => ({ ok: true }));

    await openOnMachine('build', { kind: 'session', id: 'release', name: 'Release' });

    expect(landOn).toHaveBeenCalledWith('release', { quiet: false });
    expect(landOn).not.toHaveBeenCalledWith(undefined);
  });

  it('drops the landing and says so when the switch fails', async () => {
    const { openOnMachine, landOn, shownError } = await setup(async () => ({ ok: false, error: 'build-box did not answer.' }));

    await openOnMachine('build', { kind: 'session', id: 'release', name: 'Release' });

    expect(landOn).toHaveBeenLastCalledWith(undefined);
    expect(shownError()).toMatchObject({ title: 'Could not open Release on build-box', error: 'build-box did not answer.' });
  });

  it('keeps a newer press\'s landing, and stays quiet, when the press it replaced fails', async () => {
    const first = deferred<MachineSelectOutcome>();
    const { openOnMachine, landOn, shownError } = await setup(machineId => (machineId === 'build' ? first.promise : Promise.resolve({ ok: true })));

    const older = openOnMachine('build', { kind: 'session', id: 'release', name: 'Release' });
    await openOnMachine('mini', { kind: 'session', id: 'notes', name: 'Notes' });
    first.resolve({ ok: false, error: 'superseded mid-way' });
    await older;

    expect(landOn).toHaveBeenLastCalledWith('notes', { quiet: false });
    expect(shownError()).toBeNull();
  });

  it('marks its switch in flight from the press, before any await, until the switch ends, so Enter can keep the cursor in the list', async () => {
    const switched = deferred<MachineSelectOutcome>();
    const { openOnMachine, machineSwitchInFlight } = await setup(() => switched.promise);

    const opening = openOnMachine('build', { kind: 'session', id: 'release', name: 'Release' });
    expect(machineSwitchInFlight()).not.toBeNull();
    switched.resolve({ ok: true });
    await opening;
    expect(machineSwitchInFlight()).toBeNull();
  });
});

describe('opening something paused from its row in All machines', () => {
  const mark = { at: '2026-12-01T09:00:00Z', by: 'manual' };
  async function paused(resumePausedOnOpen: boolean | undefined, active = 'local') {
    const read = vi.fn(async () => ({ machineId: 'build', data: { resumePausedOnOpen } }));
    const run = vi.fn(async () => ({ machineId: 'build', data: { ok: true } }));
    const opened = await setup(async () => ({ ok: true }), { read, run });
    const { useAllMachinesStore } = opened;
    const snapshot = {
      projects: [{ sessions: [{ id: 'cart', paused: mark }, { id: 'docs' }, { id: 'held', paused: { ...mark, by: 'move' } }] }],
      sessions: [
        { id: 'release', internalSessionId: 'release-pane', agent: 'claude', panelIds: { claude: 'release-chat' }, paused: mark, chatPaused: true },
        // Its chat runs beside a tab paused by hand; an older Pane doesn't say either way.
        { id: 'running', internalSessionId: 'running-pane', agent: 'claude', panelIds: { claude: 'running-chat' }, paused: mark },
      ],
    };
    useAllMachinesStore.setState(state => ({
      entries: state.entries.map(entry => ({ ...entry, active: entry.id === active })),
      // SAFETY: opening a row reads only these fields of the lists.
      snapshots: { build: snapshot } as never,
    }));
    return { ...opened, read, run };
  }
  const pane = (id: string) => ({ kind: 'pane', id, name: id }) as const;
  const settled = () => new Promise(resolve => setTimeout(resolve, 0));

  it.each(['local', 'build'])('starts a paused Pane on its own machine, with the window on %s', async active => {
    const { openOnMachine, run } = await paused(true, active);
    await openOnMachine('build', pane('cart'));
    await settled();
    expect(run).toHaveBeenCalledExactlyOnceWith('build', { type: 'resume', target: { kind: 'pane', id: 'cart' } });
  });

  it('starts only the paused chat of a Session, never its Panes or the tabs beside the chat', async () => {
    const { openOnMachine, run } = await paused(true);
    await openOnMachine('build', { kind: 'session', id: 'release', name: 'Release' });
    await settled();
    expect(run).toHaveBeenCalledExactlyOnceWith('build', { type: 'resume', target: { kind: 'panel', id: 'release-chat' } });
  });

  it('starts nothing where that machine\'s setting is off, or its Pane is too old to say', async () => {
    for (const setting of [false, undefined]) {
      const { openOnMachine, run } = await paused(setting);
      await openOnMachine('build', pane('cart'));
      await settled();
      expect(run).not.toHaveBeenCalled();
    }
  });

  it('starts nothing for a cursor resting on a row, a Pane or a Session\'s chat that runs, or one a move stopped', async () => {
    const { openOnMachine, run } = await paused(true);
    await openOnMachine('build', { kind: 'session', id: 'release', name: 'Release' }, { quiet: true });
    await openOnMachine('build', pane('docs'));
    await openOnMachine('build', pane('held'));
    await openOnMachine('build', { kind: 'session', id: 'running', name: 'Running' });
    await settled();
    expect(run).not.toHaveBeenCalled();
  });
});

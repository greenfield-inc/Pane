import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComputerScreenAnswer, ComputerScreenEvent, ComputerScreensApi } from '../../../shared/types/computerScreen';
import type { MachineState } from '../../../shared/types/machineConnections';
import type { ToolPanel } from '../../../shared/types/panels';
import { createSingleGroupLayout } from '../utils/panelLayout';
import { createComputerScreens, HIDDEN_FOR_MS } from './computerScreens';

const STUDIO = { installId: 'install-studio', name: 'studio-mac' };
const machine = (change: Partial<MachineState> = {}): MachineState => ({ id: 'studio', label: 'studio-mac', kind: 'remote', status: 'online', offlineSince: null, installId: STUDIO.installId, mine: true, ...change });
const permissions = { screenRecording: true, accessibility: true };
const OPEN: ComputerScreenAnswer = { state: 'open', permissions };

function setup(answers: ComputerScreenAnswer[] = [], stopped: string[] = [], known = [machine()]) {
  let hear: (event: ComputerScreenEvent) => void = () => undefined;
  let machines: (list: MachineState[]) => void = () => undefined;
  let deleted: (panelId: string) => void = () => undefined;
  const api = {
    check: vi.fn(async () => OPEN),
    open: vi.fn(async (_machineId: string, _takeOver: boolean) => answers.shift() ?? OPEN),
    close: vi.fn(), send: vi.fn(), keys: vi.fn(), paste: vi.fn(),
    onEvent: (callback) => { hear = callback; return () => undefined; },
  } satisfies ComputerScreensApi;
  const screens = createComputerScreens({
    api: () => api,
    // SAFETY: the store only hands the canvas on.
    createPlayer: () => ({ canvas: {} as HTMLCanvasElement, show: () => undefined, close: () => undefined }),
    stopped: { read: () => stopped, write: (ids) => { stopped = ids; } },
    watch: (onMachines, onDeleted) => { machines = onMachines; deleted = onDeleted; onMachines(known); },
  });
  return {
    api, screens, stopped: () => stopped,
    hear: (event: Omit<Extract<ComputerScreenEvent, { t: 'line' }>, 'machineId'> | { t: 'closed' } | { t: 'picture'; data: ArrayBuffer }) => hear({ machineId: 'studio', ...event }),
    picture: () => hear({ machineId: 'studio', t: 'picture', data: new ArrayBuffer(0) }),
    machines: (list: MachineState[]) => machines(list),
    deleted: (panelId: string) => deleted(panelId),
    studio: () => screens.store.getState().screens[STUDIO.installId],
  };
}
const flush = () => vi.advanceTimersByTimeAsync(0);
const SALE = { panelId: 'sale-tab', sessionId: 'sale' };
const SPEED = { panelId: 'speed-tab', sessionId: 'speed' };

describe('one live picture per computer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('gives the picture to the tab shown or clicked last, over one connection', async () => {
    const t = setup();
    t.screens.show(STUDIO, SALE);
    await flush();
    t.picture();
    t.screens.show(STUDIO, SPEED);
    await flush();
    expect(t.studio()).toMatchObject({ phase: { kind: 'live' }, live: SPEED });
    t.screens.claim(STUDIO.installId, SALE.panelId);
    expect(t.studio().live).toEqual(SALE);
    expect(t.api.open).toHaveBeenCalledTimes(1);
  });

  it('carries on with the same connection in the next Session, and ends it when nothing shows it for a while', async () => {
    const t = setup();
    const leave = t.screens.show(STUDIO, SALE);
    await flush();
    t.picture();
    leave();
    expect(t.studio().live).toBeNull();
    await vi.advanceTimersByTimeAsync(HIDDEN_FOR_MS - 1);
    const leaveSpeed = t.screens.show(STUDIO, SPEED);
    await vi.advanceTimersByTimeAsync(HIDDEN_FOR_MS);
    expect(t.api.close).not.toHaveBeenCalled();
    expect(t.api.open).toHaveBeenCalledTimes(1);
    leaveSpeed();
    await vi.advanceTimersByTimeAsync(HIDDEN_FOR_MS);
    expect(t.api.close).toHaveBeenCalledWith('studio');
    expect(t.studio().phase).toEqual({ kind: 'idle' });
  });

  it('keeps running minimized, and ends at once when its last tab closes', async () => {
    const t = setup();
    const leave = t.screens.show(STUDIO, SALE);
    await flush();
    t.picture();
    // SAFETY: the store reads only the panel's id.
    t.screens.minimize(STUDIO.installId, { panel: { id: SALE.panelId } as ToolPanel, hostId: 'local', session: { id: 'sale', name: 'Spring sale launch' }, layout: createSingleGroupLayout([SALE.panelId], SALE.panelId) });
    leave();
    await vi.advanceTimersByTimeAsync(10 * HIDDEN_FOR_MS);
    expect(t.api.close).not.toHaveBeenCalled();
    t.deleted(SALE.panelId);
    expect(t.api.close).toHaveBeenCalledWith('studio');
    expect(t.screens.store.getState().minimized).toEqual({});
  });

  it('leaves the screen with the device that has it until "Use it here"', async () => {
    const t = setup([{ state: 'used', by: 'iPhone Duo' }]);
    t.screens.show(STUDIO, SALE);
    await flush();
    expect(t.studio().phase).toEqual({ kind: 'used', by: 'iPhone Duo' });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(t.api.open.mock.calls).toEqual([['studio', false]]);
    t.screens.takeOver(STUDIO.installId);
    await flush();
    expect(t.api.open).toHaveBeenLastCalledWith('studio', true);
    t.picture();
    t.hear({ t: 'line', line: { t: 'ended', reason: 'replaced', by: 'iPhone Duo' } });
    t.hear({ t: 'closed' });
    await vi.advanceTimersByTimeAsync(120_000);
    // The phone took it back: it isn't fought over.
    expect(t.studio().phase).toEqual({ kind: 'used', by: 'iPhone Duo' });
    expect(t.api.open).toHaveBeenCalledTimes(2);
  });

  it('stays stopped after Stop on the other computer, in every tab and over a restart, until the person opens it', async () => {
    const t = setup();
    const leave = t.screens.show(STUDIO, SALE);
    await flush();
    t.hear({ t: 'line', line: { t: 'ended', reason: 'stopped' } });
    leave();
    await vi.advanceTimersByTimeAsync(2 * HIDDEN_FOR_MS);
    t.screens.show(STUDIO, SPEED);
    t.machines([machine({ status: 'offline' })]);
    t.machines([machine()]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(t.studio().phase).toMatchObject({ kind: 'stopped', title: 'Stopped on studio-mac' });
    expect(t.api.open).toHaveBeenCalledTimes(1);

    const restarted = setup([], t.stopped());
    restarted.screens.show(STUDIO, SALE);
    await flush();
    expect(restarted.studio().phase).toMatchObject({ kind: 'stopped' });
    expect(restarted.api.open).not.toHaveBeenCalled();
    restarted.screens.retry(STUDIO.installId);
    await flush();
    expect(restarted.api.open).toHaveBeenCalledTimes(1);
    expect(restarted.stopped()).toEqual([]);
  });

  it.each([
    { saved: 'opens by itself', stopped: [], opens: 1, phase: { kind: 'live' } },
    { saved: 'stays stopped after Stop', stopped: [STUDIO.installId], opens: 0, phase: { kind: 'stopped', title: 'Stopped on studio-mac' } },
  ])('a saved tab $saved after a restart, once Pane has learned its computer', async ({ stopped, opens, phase }) => {
    const t = setup([], stopped, []);
    t.screens.show(STUDIO, SALE);
    await flush();
    t.machines([machine({ status: 'connecting', installId: undefined })]);
    await flush();
    expect(t.api.open).not.toHaveBeenCalled();
    t.machines([machine()]);
    await flush();
    t.machines([machine()]);
    await flush();
    expect(t.api.open).toHaveBeenCalledTimes(opens);
    if (opens) t.picture();
    expect(t.studio().phase).toMatchObject(phase);
  });

  it('opens a stopped one again when it is picked in the plus menu', async () => {
    const t = setup([], [STUDIO.installId]);
    t.screens.show(STUDIO, SALE);
    t.screens.picked(STUDIO.installId);
    await flush();
    expect(t.api.open).toHaveBeenCalledTimes(1);
  });

  it('opens by itself once the computer is set up', async () => {
    const t = setup([{ state: 'refused', code: 'ERR_REMOTE_SCREEN_OFF', message: '' }]);
    t.screens.show(STUDIO, SALE);
    await flush();
    expect(t.studio().phase).toEqual({ kind: 'setup', need: 'switch', permissions: null });
    await vi.advanceTimersByTimeAsync(5_000);
    t.picture();
    expect(t.studio().phase).toEqual({ kind: 'live' });
  });

  it('tries again after a drop, for a minute, and when an offline computer is back', async () => {
    const t = setup();
    t.screens.show(STUDIO, SALE);
    await flush();
    t.picture();
    t.hear({ t: 'closed' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.api.open).toHaveBeenCalledTimes(2);
    t.machines([machine({ status: 'offline' })]);
    expect(t.studio().phase).toEqual({ kind: 'offline' });
    t.machines([machine()]);
    await flush();
    expect(t.api.open).toHaveBeenCalledTimes(3);
  });

  it('opens nothing for a computer that isn’t linked here, or for this computer itself', async () => {
    const t = setup();
    t.screens.show({ installId: 'someone-elses', name: 'garage-mini' }, SALE);
    t.machines([machine(), machine({ id: 'local', kind: 'local', installId: 'here' })]);
    t.screens.show({ installId: 'here', name: 'travel-laptop' }, SPEED);
    await flush();
    expect(t.api.open).not.toHaveBeenCalled();
    expect(t.screens.store.getState().screens['someone-elses'].phase).toMatchObject({ kind: 'stopped', retry: false });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { tabLink } from '../../../../shared/types/notify';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { streamChoices } from '../../../../shared/utils/streamChoice';
import { usePanelStore } from '../../stores/panelStore';
import type { MachineOpenOutcome } from '../../utils/machineRowActions';
import { openTabInPane, openTabOnMachine, tabLinkPlace } from './tabLinkOpen';

const link = tabLink('Open Stripe sign-in', 'worker', 'signin-tab', true);

describe("where a card's tab link opens (#1975)", () => {
  afterEach(() => {
    streamChoices.dispatch(link.panel, { kind: 'back' }, () => ({ stream: false, agent: false, typed: false, live: false }));
    usePanelStore.getState().clearActivationRequest('worker');
    usePanelStore.setState((state) => ({ panels: { ...state.panels, worker: [] } }));
  });

  it('is shown here for a card of the machine the app is on, and opened there for any other', () => {
    expect(tabLinkPlace({}, LOCAL_MACHINE_ID)).toEqual({ kind: 'here' });
    expect(tabLinkPlace({ machineId: 'studio', machine: 'mac-studio' }, 'studio')).toEqual({ kind: 'here' });
    expect(tabLinkPlace({ machineId: 'studio', machine: 'mac-studio' }, LOCAL_MACHINE_ID)).toEqual({ kind: 'machine', machineId: 'studio', machine: 'mac-studio' });
    // This computer's card, read while the app is on another machine, is a tab back on this computer.
    expect(tabLinkPlace({}, 'studio')).toEqual({ kind: 'machine', machineId: LOCAL_MACHINE_ID, machine: 'another machine' });
  });

  it('opens the tab in its own Pane on this machine', async () => {
    const open = vi.fn(() => Promise.resolve());
    await openTabInPane(link, open);
    expect(open).toHaveBeenCalledWith({ paneId: 'worker', panelId: 'signin-tab' });
  });

  it("opens another machine's tab the way View live does: that machine's Pane, on that tab, showing its live page", async () => {
    const outcome: MachineOpenOutcome = { kind: 'opened' };
    const open = vi.fn(() => Promise.resolve(outcome));
    await expect(openTabOnMachine('studio', link, 'api-fix', open)).resolves.toBe(outcome);
    expect(open).toHaveBeenCalledWith('studio', { kind: 'pane', id: 'worker', name: 'api-fix' });
    expect(streamChoices.all().get(link.panel)).toMatchObject({ stream: true, live: true });
    // The switch restores the new host with no tabs and no activation requests; the tab comes forward once its Pane's tabs load.
    expect(usePanelStore.getState().activationRequests.worker).toBeUndefined();
    usePanelStore.getState().setPanels('worker', [{ id: 'signin-tab', sessionId: 'worker', type: 'browser', title: 'Stripe sign-in', state: { isActive: false }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } }]);
    expect(usePanelStore.getState().activationRequests.worker).toMatchObject({ sessionId: 'worker', panelId: 'signin-tab' });
  });

  it('brings nothing forward when the switch fails', async () => {
    await openTabOnMachine('studio', link, 'api-fix', () => Promise.resolve({ kind: 'failed', reason: 'offline' }));
    usePanelStore.getState().setPanels('worker', [{ id: 'signin-tab', sessionId: 'worker', type: 'browser', title: 'Stripe sign-in', state: { isActive: false }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } }]);
    expect(usePanelStore.getState().activationRequests.worker).toBeUndefined();
  });
});

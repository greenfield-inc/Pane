import { afterEach, describe, expect, it, vi } from 'vitest';
import { tabLink } from '../../../../shared/types/notify';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { streamChoices } from '../../../../shared/utils/streamChoice';
import { usePanelStore } from '../../stores/panelStore';
import type { MachineOpenOutcome } from '../../utils/machineRowActions';
import { openApprovalPlace, openTabInPane, openTabOnMachine, tabLinkPlace, tabLinkTarget } from './tabLinkOpen';

const link = tabLink('Open Stripe sign-in', 'worker', 'signin-tab', true);

describe("where a card's tab link opens (#1975)", () => {
  const target = { kind: 'pane', id: 'worker', name: 'api-fix' } as const;
  afterEach(() => {
    streamChoices.dispatch(link.panel, { kind: 'back' }, () => ({ stream: false, agent: false, typed: false, live: false }));
    usePanelStore.getState().clearActivationRequest('worker');
    usePanelStore.setState((state) => ({ panels: { ...state.panels, worker: [] } }));
  });

  it('is shown here for a card of the machine the app is on, and opened there for any other', () => {
    expect(tabLinkPlace({}, link, LOCAL_MACHINE_ID, {})).toEqual({ kind: 'here' });
    expect(tabLinkPlace({ machineId: 'studio' }, link, 'studio', {})).toEqual({ kind: 'here' });
    expect(tabLinkPlace({ machineId: 'studio' }, link, LOCAL_MACHINE_ID, {})).toEqual({ kind: 'machine', machineId: 'studio' });
    // This computer's card, read while the app is on another machine, is a tab back on this computer.
    expect(tabLinkPlace({}, link, 'studio', {})).toEqual({ kind: 'machine', machineId: LOCAL_MACHINE_ID });
  });

  // SAFETY: only a Session's id, name and hidden Pane id are read.
  const holds = (paneId: string) => ({ projects: [], sessions: [{ id: 's-1', name: 'Release work', internalSessionId: paneId } as OrchestrationSessionSummary] });
  const nothing = { projects: [], sessions: [] };

  it("is on another machine only when that machine's own lists have its Pane and the asker's don't", () => {
    expect(tabLinkPlace({}, link, LOCAL_MACHINE_ID, { local: nothing, studio: holds('worker') })).toEqual({ kind: 'machine', machineId: 'studio' });
    expect(tabLinkPlace({}, link, LOCAL_MACHINE_ID, { local: holds('worker'), studio: holds('worker') })).toEqual({ kind: 'here' });
    expect(tabLinkPlace({}, link, LOCAL_MACHINE_ID, { local: nothing, studio: nothing })).toEqual({ kind: 'here' });
  });

  it("opens a Session's own tab as the Session, from the machine's lists or the card when those aren't read", () => {
    const source = { name: 'api-fix', agent: 'Claude' };
    expect(tabLinkTarget({ source }, link, holds('worker'))).toEqual({ kind: 'session', id: 's-1', name: 'Release work' });
    expect(tabLinkTarget({ source: { ...source, session: { id: 's-2', name: 'Plans', paneId: 'worker' } } }, link, undefined)).toEqual({ kind: 'session', id: 's-2', name: 'Plans' });
    expect(tabLinkTarget({ source: { ...source, session: { id: 's-2', name: 'Plans', paneId: 'plans-pane' } } }, link, nothing)).toEqual({ kind: 'pane', id: 'worker', name: 'api-fix' });
  });

  it('opens the tab in its own Pane on this machine', async () => {
    const open = vi.fn(() => Promise.resolve());
    await openTabInPane(link, open);
    expect(open).toHaveBeenCalledWith({ paneId: 'worker', panelId: 'signin-tab' });
  });

  it("opens another machine's tab the way View live does: that machine's Pane, on that tab, showing its live page", async () => {
    const outcome: MachineOpenOutcome = { kind: 'opened' };
    const open = vi.fn(() => Promise.resolve(outcome));
    await expect(openTabOnMachine('studio', link, target, open)).resolves.toBe(outcome);
    expect(open).toHaveBeenCalledWith('studio', { kind: 'pane', id: 'worker', name: 'api-fix' });
    expect(streamChoices.all().get(link.panel)).toMatchObject({ stream: true, live: true });
    // The switch restores the new host with no tabs and no activation requests; the tab comes forward once its Pane's tabs load.
    expect(usePanelStore.getState().activationRequests.worker).toBeUndefined();
    usePanelStore.getState().setPanels('worker', [{ id: 'signin-tab', sessionId: 'worker', type: 'browser', title: 'Stripe sign-in', state: { isActive: false }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } }]);
    expect(usePanelStore.getState().activationRequests.worker).toMatchObject({ sessionId: 'worker', panelId: 'signin-tab' });
  });

  it("goes to another machine's Session or Pane on that machine, then to the tab that asked", async () => {
    const open = vi.fn(() => Promise.resolve<MachineOpenOutcome>({ kind: 'opened' }));
    await openApprovalPlace({ ...target, paneId: 'worker', panelId: 'signin-tab' }, 'studio', LOCAL_MACHINE_ID, open);
    expect(open).toHaveBeenCalledWith('studio', target);
    expect(usePanelStore.getState().activationRequests.worker).toBeUndefined();
    usePanelStore.getState().setPanels('worker', [{ id: 'signin-tab', sessionId: 'worker', type: 'browser', title: 'Stripe sign-in', state: { isActive: false }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } }]);
    expect(usePanelStore.getState().activationRequests.worker).toMatchObject({ panelId: 'signin-tab' });
  });

  it('brings nothing forward when the switch fails', async () => {
    await openTabOnMachine('studio', link, target, () => Promise.resolve({ kind: 'failed', reason: 'offline' }));
    usePanelStore.getState().setPanels('worker', [{ id: 'signin-tab', sessionId: 'worker', type: 'browser', title: 'Stripe sign-in', state: { isActive: false }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } }]);
    expect(usePanelStore.getState().activationRequests.worker).toBeUndefined();
  });
});

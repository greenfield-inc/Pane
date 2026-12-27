import { create } from 'zustand';
import { organizationName, type PaneCloudAsk, type PaneCloudChange, type PaneCloudState } from '../../../shared/types/paneCloud';
import type { SessionGroup } from '../../../shared/types/sessionGroups';
import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import { AskToSave, refusalError } from '../utils/askToSave';
import { showActionError } from './errorStore';
import { useSessionGroupsStore } from './sessionGroupsStore';
import type { IPCResponse } from '../utils/api';

/** A Session that was saved to `organization` until just now. */
export interface StoppedSession { id: string; name: string; machineId?: string; organization: string }

export type PaneCloudQuestion =
  | { kind: 'save'; ask: PaneCloudAsk; what: SaveAction; answer: (yes: boolean) => void }
  | { kind: 'stopped'; sessions: StoppedSession[] };

/** What starts the saving, for the dialog's words. */
export type SaveAction = { is: 'move' } | { is: 'rule'; group: string } | { is: 'project' } | { is: 'start' };

interface PaneCloudStore {
  /** Null until read, and on a computer whose Pane has no Pane Cloud. */
  cloud: PaneCloudState | null;
  question: PaneCloudQuestion | null;
  load: (refresh?: boolean) => Promise<void>;
}

export const usePaneCloudStore = create<PaneCloudStore>((set, get) => ({
  cloud: null,
  question: null,
  load: async refresh => {
    const response = await window.electronAPI?.paneCloud?.state(refresh).catch(() => undefined);
    const cloud = response?.success && response.data ? response.data : null;
    set({ cloud });
    if (get().question) return;
    const ask = cloud?.asks?.find(one => one.fresh);
    if (ask) void askToStart(ask);
    else if (cloud?.stopped?.length) offerToDelete(cloud.stopped);
  },
}));

/**
 * Runs `change`; when a computer says it would start saving Sessions, asks the person and runs it again
 * with the questions they said yes to. It asks again for another organization, or when the list changed
 * meanwhile. False when they said no.
 */
export async function askingFirst(change: (yes: PaneCloudAsk[]) => Promise<void>, what: SaveAction, yes: PaneCloudAsk[] = []): Promise<boolean> {
  try {
    await change(yes);
    return true;
  } catch (error) {
    if (!(error instanceof AskToSave)) throw error;
    const { ask } = error;
    return await askToSave(ask, what) && askingFirst(change, what, [...yes.filter(item => item.organization !== ask.organization), ask]);
  }
}

/** Sets where a group's Sessions are saved, asking first. False when the person said no. */
export const setSaveRule = (group: { id: string; name: string }, to: string | null): Promise<boolean> =>
  askingFirst(async yes => { await changeCloud({ kind: 'rule', group: group.id, to }, yes); }, { is: 'rule', group: group.name });

export function askToSave(ask: PaneCloudAsk, what: SaveAction): Promise<boolean> {
  return new Promise(resolve => {
    usePaneCloudStore.setState({ question: { kind: 'save', ask, what, answer: yes => { usePaneCloudStore.setState({ question: null }); resolve(yes); } } });
  });
}

/** Lists the Sessions here that the rules save and nobody said yes to yet; none is sent before. */
export async function askToStart(ask: PaneCloudAsk): Promise<void> {
  const yes = await askToSave(ask, { is: 'start' });
  try {
    await changeCloud({ kind: 'answer', organization: ask.organization, sessions: ask.sessions.map(session => session.id), yes });
  } catch (error) {
    // The list changed while it was open.
    if (error instanceof AskToSave) void askToStart(error.ask);
    else showActionError('Your answer wasn’t kept', error);
  }
}

/** Offers to delete what was saved of Sessions that just stopped being saved. */
export function offerToDelete(sessions: StoppedSession[]): void {
  if (sessions.length > 0) usePaneCloudStore.setState({ question: { kind: 'stopped', sessions } });
}

/** Of `sessions`, those saved until now to anywhere but `to`. */
export function stoppedBy(sessions: ReadonlyArray<{ session: Pick<OrchestrationSessionSummary, 'id' | 'name' | 'cloud'>; machineId?: string }>, to: string | null): StoppedSession[] {
  return sessions.flatMap(({ session, machineId }) => session.cloud && session.cloud.state !== 'off' && session.cloud.organization !== to
    ? [{ id: session.id, name: session.name, machineId, organization: session.cloud.organization }] : []);
}

/** Of `sessions`, those that moving to `groupId` (null: to no group) stops saving where they are saved now. */
export function stoppedByMove(sessions: Parameters<typeof stoppedBy>[0], groupId: string | null): StoppedSession[] {
  return stoppedBy(sessions, useSessionGroupsStore.getState().groups.find(group => group.id === groupId)?.save?.to ?? null);
}

export async function cloudAnswer<Data>(request: Promise<IPCResponse<Data>> | undefined): Promise<Data> {
  const response = await request;
  if (!response?.success || response.data === undefined) throw refusalError(response ?? {}, 'Pane Cloud needs a newer Pane on this computer.');
  return response.data;
}

export const changeCloud = (change: PaneCloudChange, yes?: PaneCloudAsk[]): Promise<string[]> => cloudAnswer(window.electronAPI?.paneCloud?.change(change, yes));

/** An organization's name by its key, for anything on screen. */
export function useOrganizationName(): (key: string) => string {
  const names = usePaneCloudStore(state => state.cloud?.names);
  return key => organizationName(names, key);
}

/** Where Sessions in this group are saved; null where Pane can’t save. */
export function useSavedTo(groups: readonly SessionGroup[], groupId: string | null): string | null {
  return usePaneCloudStore(state => state.cloud?.available ? groups.find(group => group.id === groupId)?.save?.to ?? null : null);
}

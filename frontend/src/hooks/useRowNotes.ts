import { usePaneRowState } from './useAgentStatus';
import { readyCount, isBeingRead } from '../components/approvals/approvalCard';
import { useSessionApprovals } from '../components/approvals/useSessionApprovals';
import { useConfigStore } from '../stores/configStore';
import { paneWaitingCount, sessionWaitingCount, useNotifyStore } from '../stores/notifyStore';
import { useReadOnlyHost } from '../stores/readOnlyHostStore';
import { useSessionTodoScope, useShownHostId } from '../stores/todosStore';
import { usePanelStore } from '../stores/panelStore';
import type { Session } from '../types/session';
import { openResumes } from '../utils/pause';
import { paneRowNotes, sessionRowNotes, type RowNote, type SessionRowFacts } from '../utils/rowNotes';

/** Whether opening something paused on a computer is known to start it. Only the shown computer's setting is known here, so a row of another one doesn't promise it. */
export function useOpensResuming(machineId?: string): boolean {
  const shown = useShownHostId();
  const resumes = useConfigStore(state => openResumes(state.config));
  const readOnly = useReadOnlyHost();
  return (machineId === undefined || machineId === shown) && resumes && !readOnly;
}

/** A Session row's notes, with its approvals read from this computer or `machineId`. */
export function useSessionRowNotes({ machineId, ...facts }: Omit<SessionRowFacts, 'session' | 'waiting' | 'withAgent' | 'readyAgain'> & {
  session: SessionRowFacts['session'] & { id: string };
  machineId?: string;
}): RowNote[] {
  const { id } = facts.session;
  const todos = useSessionTodoScope(id, machineId);
  const waiting = useNotifyStore(state => sessionWaitingCount(state.snapshot, id, todos));
  const approvals = useSessionApprovals(id, machineId);
  return sessionRowNotes({ ...facts, waiting, withAgent: approvals.filter(isBeingRead).length, readyAgain: readyCount(approvals) });
}

/**
 * What a Pane of the computer this window shows says on its row, and its count of approvals waiting. One on
 * screen is looked at. The browser version passes `opensResuming`, which its host tells it.
 */
export function useLocalPaneNotes(pane: Pick<Session, 'id' | 'paused'>, onScreen: boolean, opensResuming?: boolean) {
  const machine = useShownHostId();
  const state = usePaneRowState(pane.id);
  const waiting = useNotifyStore(store => paneWaitingCount(store.snapshot, pane.id, machine));
  const unseen = usePanelStore(store => store.unviewedCompletedActivity[pane.id] !== undefined);
  const desktopResumes = useOpensResuming();
  const finished = unseen && !onScreen && state.activity === 'idle';
  return { waiting, notes: paneRowNotes({ state, waiting, finished, paused: pane.paused, opensResuming: opensResuming ?? desktopResumes }) };
}

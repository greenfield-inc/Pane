import { create } from 'zustand';
import { agentCompactsWithMessage, type SessionTrigger, type SessionTriggerInput, type SessionTriggerRunStatus, type SessionTriggerSent } from '../../../../shared/types/sessionTrigger';
import { sessionWhenPast } from '../../../../shared/utils/sessionWhen';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { LOCAL_MACHINE_ID, type SessionTimerAction } from '../../../../shared/types/machineConnections';
import { useAllMachinesStore } from '../../stores/allMachinesStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { commandOnMachine } from '../../utils/machineRowActions';

/** A Session, on this computer or another one in All machines. */
export interface TriggerPlace {
  sessionId: string;
  /** Absent or LOCAL_MACHINE_ID: this computer. */
  machineId?: string;
}

/** The trigger dialog: a new trigger (`triggerId: null`), or one shown or edited. */
interface TriggerSheetRequest extends TriggerPlace {
  triggerId: string | null;
  editing: boolean;
}

export const useTriggerSheet = create<{ request: TriggerSheetRequest | null; open: (request: TriggerSheetRequest) => void; close: () => void }>(set => ({
  request: null,
  open: request => set({ request }),
  close: () => set({ request: null }),
}));

const isHere = (place: TriggerPlace) => !place.machineId || place.machineId === LOCAL_MACHINE_ID;

/** The Session as its own computer lists it, for the dialog and the bolt's card. */
export function usePlacedSession(place: TriggerPlace | null): OrchestrationSessionSummary | undefined {
  const here = useOrchestrationSessionStore(state => place && isHere(place) ? state.sessions.find(item => item.id === place.sessionId) : undefined);
  const there = useAllMachinesStore(state => place && !isHere(place) ? state.snapshots[place.machineId!]?.sessions.find(item => item.id === place.sessionId) : undefined);
  return here ?? there;
}

/**
 * Runs one snooze or trigger call on the Session's computer and returns null, or why it didn't happen. Another
 * computer takes it through All machines' `session-timer` command, as its own menu would.
 */
export async function sessionTimerCall(place: TriggerPlace, action: SessionTimerAction, request: object): Promise<string | null> {
  try {
    if (!isHere(place)) {
      await commandOnMachine(place.machineId!, { type: 'session-timer', action, sessionId: place.sessionId, request });
      return null;
    }
    const api = window.electronAPI?.orchestrationSessions;
    const selector = { sessionId: place.sessionId };
    const id = 'id' in request && typeof request.id === 'string' ? request.id : '';
    const call = {
      snooze: () => api?.snooze?.(selector, request as { until: number; message?: string }),
      wake: () => api?.wake?.(selector),
      'save-trigger': () => api?.saveTrigger?.(selector, request as SessionTriggerInput & { id?: string }),
      'delete-trigger': () => api?.deleteTrigger?.(selector, id),
      'run-trigger': () => api?.runTrigger?.(selector, id),
      'see-trigger': () => api?.seeTrigger?.(selector, id),
    }[action]();
    if (!call) return 'This Pane is too old for triggers. Update Pane on the computer that runs this Session.';
    const response = await call;
    return response.success ? null : response.error ?? 'The host did not answer.';
  } catch (cause) {
    return ipcErrorMessage(cause, 'The host did not answer.');
  }
}

export const saveTrigger = (place: TriggerPlace, input: SessionTriggerInput & { id?: string }) => sessionTimerCall(place, 'save-trigger', input);
export const deleteTrigger = (place: TriggerPlace, id: string) => sessionTimerCall(place, 'delete-trigger', { id });
export const runTrigger = (place: TriggerPlace, id: string) => sessionTimerCall(place, 'run-trigger', { id });
export const seeTrigger = (place: TriggerPlace, id: string) => sessionTimerCall(place, 'see-trigger', { id });
export const setTriggerOn = (place: TriggerPlace, trigger: SessionTrigger, enabled: boolean) => saveTrigger(place, {
  id: trigger.id, name: trigger.name, prompt: trigger.prompt, cron: trigger.cron, at: trigger.at, compact: trigger.compact === true, compactMessage: trigger.compactMessage, enabled,
});

export const RUN_CLASS = {
  ok: 'bg-status-success',
  waited: 'bg-status-warning',
  skipped: 'bg-text-muted',
  failed: 'bg-status-error',
} satisfies Record<SessionTriggerRunStatus, string>;

/** What a run that came due is waiting for, or null. */
export function waitingText(trigger: SessionTrigger): string | null {
  if (!trigger.waiting) return null;
  if (trigger.waiting.compactedAt) return 'Compacting the conversation, then sending';
  return trigger.waiting.late === 'busy' ? 'Due now, waiting for its agent to finish' : 'Sending now';
}

/** "Compacts the conversation first", with what it's told to keep, or null. */
export function compactText(trigger: SessionTrigger, session: Pick<OrchestrationSessionSummary, 'agent'>): string | null {
  if (!trigger.compact) return null;
  return trigger.compactMessage && agentCompactsWithMessage(session.agent) ? `Compacts the conversation first: “${trigger.compactMessage}”` : 'Compacts the conversation first';
}

/** The line under each chat message a trigger sent: "Trigger, scheduled by you on Wednesday", or "Trigger weekly-notes". */
export function triggerLines(sent: readonly SessionTriggerSent[] | undefined): ((text: string) => string | undefined) | undefined {
  if (!sent?.length) return undefined;
  const byText = new Map(sent.map(note => [note.text.trim(), note]));
  return text => {
    const note = byText.get(text.trim());
    if (!note) return undefined;
    if (note.name) return `Trigger ${note.name}`;
    return `Trigger, scheduled by ${note.setBy === 'agent' ? note.agent ?? 'the agent' : 'you'} ${sessionWhenPast(Date.parse(note.setAt), Date.now())}`;
  };
}

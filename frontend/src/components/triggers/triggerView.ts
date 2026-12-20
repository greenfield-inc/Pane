import { create } from 'zustand';
import { agentCompactsWithMessage, type SessionTrigger, type SessionTriggerInput, type SessionTriggerRunStatus } from '../../../../shared/types/sessionTrigger';
import type { OrchestrationSessionRecord, OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import type { IPCResponse } from '../../utils/api';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';

/** The trigger sheet: a new trigger (`triggerId: null`), or one shown or edited. */
interface TriggerSheetRequest {
  sessionId: string;
  triggerId: string | null;
  editing: boolean;
}

export const useTriggerSheet = create<{ request: TriggerSheetRequest | null; open: (request: TriggerSheetRequest) => void; close: () => void }>(set => ({
  request: null,
  open: request => set({ request }),
  close: () => set({ request: null }),
}));

/** Runs a change on the host and returns null, or why it didn't happen. */
async function change(call: Promise<IPCResponse<OrchestrationSessionRecord>> | undefined): Promise<string | null> {
  if (!call) return 'This Pane is too old for triggers. Update Pane on the computer that runs this Session.';
  try {
    const response = await call;
    return response.success ? null : response.error ?? 'The host did not answer.';
  } catch (cause) {
    return ipcErrorMessage(cause, 'The host did not answer.');
  }
}

const sessions = () => window.electronAPI?.orchestrationSessions;

export const saveTrigger = (sessionId: string, input: SessionTriggerInput & { id?: string }) => change(sessions()?.saveTrigger?.({ sessionId }, input));
export const deleteTrigger = (sessionId: string, id: string) => change(sessions()?.deleteTrigger?.({ sessionId }, id));
export const runTrigger = (sessionId: string, id: string) => change(sessions()?.runTrigger?.({ sessionId }, id));
export const setTriggerOn = (sessionId: string, trigger: SessionTrigger, enabled: boolean) => saveTrigger(sessionId, {
  id: trigger.id, name: trigger.name, prompt: trigger.prompt, cron: trigger.cron, compact: trigger.compact === true, compactMessage: trigger.compactMessage, enabled,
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

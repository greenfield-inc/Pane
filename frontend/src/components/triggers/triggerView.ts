import { useMemo } from 'react';
import { create } from 'zustand';
import { agentCompactsWithMessage, type SessionTrigger, type SessionTriggerInput, type SessionTriggerRunStatus, type SessionTriggerSent } from '../../../../shared/types/sessionTrigger';
import { sessionWhenPast } from '../../../../shared/utils/sessionWhen';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { LOCAL_MACHINE_ID, type SessionTimerCall } from '../../../../shared/types/machineConnections';
import { useAllMachinesStore } from '../../stores/allMachinesStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { windowMachineId } from '../../services/sessionCursor';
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

/** A trigger form's unsaved message. It is also the `draftOwner` of the references picked in it. */
interface TriggerDraft {
  prompt: string;
  /** The trigger's own message when the edit began; '' for a new one. */
  saved: string;
}

/** One for each trigger being edited, and each Session's New Trigger. */
const drafts = new Map<string, TriggerDraft>();
const draftKey = (place: TriggerPlace, trigger: SessionTrigger | undefined) => `${place.machineId ?? windowMachineId()}:${place.sessionId}:${trigger?.id ?? ''}`;

export function triggerDraft(place: TriggerPlace, trigger?: SessionTrigger): TriggerDraft {
  const key = draftKey(place, trigger);
  const saved = trigger?.prompt ?? '';
  const kept = drafts.get(key);
  // A message saved elsewhere since then is never hidden behind an old edit.
  const draft = kept?.saved === saved ? kept : { prompt: saved, saved };
  drafts.set(key, draft);
  return draft;
}

export function forgetTriggerDraft(place: TriggerPlace, trigger?: SessionTrigger): void {
  drafts.delete(draftKey(place, trigger));
}

const isHere = (place: TriggerPlace) => !place.machineId || place.machineId === LOCAL_MACHINE_ID;

/** The Session as its own computer lists it, for the dialog and the bolt's card. */
export function usePlacedSession(place: TriggerPlace | null): OrchestrationSessionSummary | undefined {
  const here = useOrchestrationSessionStore(state => place && isHere(place) ? state.sessions.find(item => item.id === place.sessionId) : undefined);
  // While All machines shows, its copy of this computer's Sessions is the one that follows each change.
  const mirrored = useAllMachinesStore(state => place ? state.snapshots[isHere(place) ? LOCAL_MACHINE_ID : place.machineId!]?.sessions.find(item => item.id === place.sessionId) : undefined);
  if (!here || !mirrored) return here ?? mirrored;
  return mirrored.revision > here.revision ? mirrored : here;
}

/**
 * Runs one snooze or trigger call on the Session's computer and returns null, or why it didn't happen. Another
 * computer takes it through All machines' `session-timer` command, as its own menu would.
 */
export async function sessionTimerCall(place: TriggerPlace, call: SessionTimerCall): Promise<string | null> {
  try {
    if (!isHere(place)) {
      await commandOnMachine(place.machineId!, { type: 'session-timer', sessionId: place.sessionId, ...call });
      return null;
    }
    const api = window.electronAPI?.orchestrationSessions;
    const selector = { sessionId: place.sessionId };
    const sent = localTimerCall(api, selector, call);
    if (!sent) return 'This Pane is too old for triggers. Update Pane on the computer that runs this Session.';
    const response = await sent;
    return response.success ? null : response.error ?? 'The host did not answer.';
  } catch (cause) {
    return ipcErrorMessage(cause, 'The host did not answer.');
  }
}

function localTimerCall(api: Window['electronAPI']['orchestrationSessions'] | undefined, selector: { sessionId: string }, call: SessionTimerCall) {
  switch (call.action) {
    case 'snooze': return api?.snooze?.(selector, call.request);
    case 'wake': return api?.wake?.(selector);
    case 'save-trigger': return api?.saveTrigger?.(selector, call.request);
    case 'delete-trigger': return api?.deleteTrigger?.(selector, call.request.id);
    case 'run-trigger': return api?.runTrigger?.(selector, call.request.id);
    case 'see-trigger': return api?.seeTrigger?.(selector, call.request.id);
  }
}

export const saveTrigger = (place: TriggerPlace, input: SessionTriggerInput & { id?: string }) => sessionTimerCall(place, { action: 'save-trigger', request: input });
export const deleteTrigger = (place: TriggerPlace, id: string) => sessionTimerCall(place, { action: 'delete-trigger', request: { id } });
export const runTrigger = (place: TriggerPlace, id: string) => sessionTimerCall(place, { action: 'run-trigger', request: { id } });
export const seeTrigger = (place: TriggerPlace, id: string) => sessionTimerCall(place, { action: 'see-trigger', request: { id } });
export const setTriggerOn = (place: TriggerPlace, trigger: SessionTrigger, enabled: boolean) => saveTrigger(place, {
  id: trigger.id, name: trigger.name, prompt: trigger.prompt, cron: trigger.cron, at: trigger.at, compact: trigger.compact === true, compactMessage: trigger.compactMessage, enabled,
});

/** The Session's triggers with a run to come: the ones archiving it stops. */
export function scheduledTriggers(session: Pick<OrchestrationSessionSummary, 'triggers'> | undefined): SessionTrigger[] {
  return (session?.triggers ?? []).filter(trigger => trigger.enabled && (trigger.nextRunAt || trigger.waiting));
}

/** What archiving does to those triggers, for its dialog; '' for none. */
export function archivePausesText(triggers: readonly SessionTrigger[]): string {
  if (triggers.length === 0) return '';
  const names = nameList(triggers.map(trigger => `“${trigger.name}”`));
  const warning = triggers.length === 1
    ? `Its trigger ${names} will be paused, and stays paused if you restore the Session later.`
    : `Its triggers ${names} will be paused, and stay paused if you restore the Session later.`;
  return triggers.some(trigger => trigger.cron && trigger.enabled)
    ? `${warning} To keep repeating triggers running, use the bolt next to Sessions to hide them instead.`
    : warning;
}

/** "api-fix, web-fix and docs", or the first three and how many more. */
export function nameList(all: readonly string[]): string {
  const names = all.slice(0, 3);
  const more = all.length - names.length;
  if (more > 0) return `${names.join(', ')} and ${more} more`;
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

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

/** How far a chat turn's start may be from when its trigger sent it: the agent may have been busy. */
const SENT_MATCH_MS = 30 * 60_000;

/**
 * The line under each chat message a trigger sent: "Trigger, scheduled by you on Wednesday", or "Trigger weekly-notes".
 * A message matches a note with its text sent nearest its turn's start, so the same text typed or sent another time keeps its own.
 */
export function triggerLines(sent: readonly SessionTriggerSent[] | undefined): TriggerLineOf | undefined {
  if (!sent?.length) return undefined;
  return (text, startedAt) => {
    const started = Date.parse(startedAt ?? '');
    const candidates = sent.filter(note => note.text.trim() === text.trim());
    const note = Number.isFinite(started)
      ? candidates.map(item => ({ item, gap: Math.abs(started - Date.parse(item.at)) })).filter(({ gap }) => gap <= SENT_MATCH_MS).sort((first, second) => first.gap - second.gap)[0]?.item
      : candidates.at(-1);
    if (!note) return undefined;
    if (note.name) return `Trigger ${note.name}`;
    return `Trigger, scheduled by ${note.setBy === 'agent' ? note.agent ?? 'the agent' : 'you'} ${sessionWhenPast(Date.parse(note.setAt), Date.now())}`;
  };
}

type TriggerLineOf = (text: string, startedAt?: string) => string | undefined;

/** triggerLines, kept the same while the notes are, so a Session's other changes don't redraw its chat. */
export function useTriggerLines(sent: readonly SessionTriggerSent[] | undefined): TriggerLineOf | undefined {
  const key = JSON.stringify(sent ?? []);
  // oxlint-disable-next-line react/exhaustive-deps -- `key` is `sent`'s content.
  return useMemo(() => triggerLines(sent), [key]);
}

const timeFormat: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

/** "Oct 27 03:00", or "Mon Oct 27 03:00" with the weekday. */
export function formatRunTime(ms: number, withWeekday = false): string {
  const date = new Date(ms);
  const dayFormat: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
  if (withWeekday) dayFormat.weekday = 'short';
  const day = date.toLocaleDateString(undefined, dayFormat);
  return `${day.replace(/,/g, '')} ${date.toLocaleTimeString(undefined, timeFormat)}`;
}

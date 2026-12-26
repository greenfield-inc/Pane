import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import type { LoopSchedulePreview } from '../../../../shared/types/loop';
import { triggerNameFrom, type SessionTrigger, type SessionTriggerInput, type SessionTriggerRunStatus, type SessionTriggerSent, type SessionTriggerStopped } from '../../../../shared/types/sessionTrigger';
import { describeCron } from '../../../../shared/utils/loopSchedule';
import { sessionWhenExact, sessionWhenPast } from '../../../../shared/utils/sessionWhen';
import { triggerStoppedText } from '../../../../shared/utils/triggerStops';
import type { TriggerWhen } from '../../../../shared/utils/triggerWhen';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { LOCAL_MACHINE_ID, type SessionTimerCall } from '../../../../shared/types/machineConnections';
import { useAllMachinesStore } from '../../stores/allMachinesStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { useReadOnlyHost } from '../../stores/readOnlyHostStore';
import { API } from '../../utils/api';
import { windowMachineId } from '../../services/sessionCursor';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { commandOnMachine } from '../../utils/machineRowActions';

/** A Session, on this computer or another one in All machines. */
export interface TriggerPlace {
  sessionId: string;
  /** Absent or LOCAL_MACHINE_ID: this computer. */
  machineId?: string;
}

/** In place of a trigger's id: the form for a new one. */
export const NEW_TRIGGER = 'new';
/** One trigger, among what can fill the main area (stores/expandedTabStore.ts). */
export const TRIGGER_EXPAND_ID = 'trigger';

/** The trigger dialog: the Session's list (`triggerId: null`), a new trigger, or one opened to change. */
interface TriggerSheetRequest extends TriggerPlace {
  triggerId: string | null;
}

interface TriggerSheetState {
  request: TriggerSheetRequest | null;
  /** Where the person was going when Pane asked whether to discard what they typed; null when it isn't asking. */
  leaving: (() => void) | null;
  open: (request: TriggerSheetRequest) => void;
  close: () => void;
  /** Leaves the trigger that is open, with `then`. Asks first when something in it isn't saved. */
  leave: (then: () => void) => void;
  keepEditing: () => void;
}

export const useTriggerSheet = create<TriggerSheetState>((set, get) => ({
  request: null,
  leaving: null,
  open: request => set({ request, leaving: null }),
  close: () => set({ request: null, leaving: null }),
  leave: then => {
    const { request, leaving } = get();
    const go = () => {
      if (request?.triggerId) forgetTriggerDraft(request, request.triggerId);
      then();
    };
    // One click can leave twice, as a sidebar row and as a move: the first is asked about.
    if (!request?.triggerId || !triggerDraftChanged(request, request.triggerId)) go();
    else if (!leaving) set({ leaving: go });
  },
  keepEditing: () => set({ leaving: null }),
}));

/** The rows in a Session's list: its triggers, and its Claude checking back. */
export function triggerCount(session: Pick<OrchestrationSessionSummary, 'triggers' | 'checkBack'>): number {
  return (session.triggers?.length ?? 0) + (session.checkBack ? 1 : 0);
}

/** Opens a Session's list, or straight on a new trigger when the list would be empty. */
export function openTriggers(session: OrchestrationSessionSummary, machineId?: string): void {
  const { open, leave } = useTriggerSheet.getState();
  leave(() => open({ sessionId: session.id, machineId, triggerId: triggerCount(session) > 0 ? null : NEW_TRIGGER }));
}

/** What is typed for a trigger and not saved. */
export interface TriggerDraft {
  name: string;
  prompt: string;
  /** The When box, once typed in, and which reading of it was picked. */
  when: string | null;
  alternate: number;
  compact: boolean;
  compactMessage: string;
  /** What to keep is shown in the form's place. */
  keeping: boolean;
}

/**
 * Drafts by Session and trigger, each with what it started from, kept outside the form so expanding loses
 * nothing. One stays until it is saved or discarded. Each is also the `draftOwner` of the references picked in it.
 */
const drafts = new Map<string, { draft: TriggerDraft; start: TriggerDraft }>();
const draftKey = (place: TriggerPlace, triggerId: string) => `${place.machineId ?? windowMachineId()}:${place.sessionId}:${triggerId}`;

export function triggerDraft(place: TriggerPlace, trigger: SessionTrigger | undefined): TriggerDraft {
  const key = draftKey(place, trigger?.id ?? NEW_TRIGGER);
  // A once trigger named from its message shows no name of its own.
  const named = trigger && (trigger.cron !== undefined || trigger.name !== triggerNameFrom(trigger.prompt));
  const kept = drafts.get(key);
  if (kept) return kept.draft;
  const start: TriggerDraft = {
    name: named ? trigger.name : '', prompt: trigger?.prompt ?? '', when: null, alternate: 0,
    compact: trigger?.compact === true, compactMessage: trigger?.compactMessage ?? '', keeping: false,
  };
  const draft = { ...start };
  drafts.set(key, { draft, start });
  return draft;
}

function triggerDraftChanged(place: TriggerPlace, triggerId: string): boolean {
  const kept = drafts.get(draftKey(place, triggerId));
  if (!kept) return false;
  const { draft, start } = kept;
  return (['name', 'prompt', 'when', 'alternate', 'compact', 'compactMessage'] as const).some(field => draft[field] !== start[field]);
}

export function forgetTriggerDraft(place: TriggerPlace, triggerId: string): void {
  drafts.delete(draftKey(place, triggerId));
}

const isHere = (place: TriggerPlace) => !place.machineId || place.machineId === LOCAL_MACHINE_ID;

/** The Session as its own computer lists it, for the dialog. */
export function usePlacedSession(place: TriggerPlace | null): OrchestrationSessionSummary | undefined {
  const here = useOrchestrationSessionStore(state => place && isHere(place) ? state.sessions.find(item => item.id === place.sessionId) : undefined);
  // While All machines shows, its copy of this computer's Sessions is the one that follows each change.
  const mirrored = useAllMachinesStore(state => place ? state.snapshots[isHere(place) ? LOCAL_MACHINE_ID : place.machineId!]?.sessions.find(item => item.id === place.sessionId) : undefined);
  if (!here || !mirrored) return here ?? mirrored;
  return mirrored.revision > here.revision ? mirrored : here;
}

/** Whether the Session's computer gives read-only access: the one this window shows, or a linked one. */
export function usePlaceReadOnly(place: TriggerPlace | null): boolean {
  const shown = useReadOnlyHost();
  const linked = useAllMachinesStore(state => place !== null && !isHere(place) && state.machines.find(machine => machine.id === place.machineId)?.access === 'read');
  return shown || linked;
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
/** Pauses or resumes a trigger. Turning on one that stopped by itself starts it again, from no runs. */
export const setTriggerOn = (place: TriggerPlace, trigger: SessionTrigger, enabled: boolean) => saveTrigger(place, {
  id: trigger.id, name: trigger.name, prompt: trigger.prompt, cron: trigger.cron, at: trigger.at, compact: trigger.compact === true, compactMessage: trigger.compactMessage, enabled,
});

/** "Stopped yesterday at 5:01 PM, after 3 runs. Claude said it’s done: the chart is live." */
export function stoppedText(trigger: SessionTrigger & { stopped: SessionTriggerStopped }, agent: string, now: number, zone?: string): string {
  const at = Date.parse(trigger.stopped.at);
  const past = sessionWhenPast(at, now, zone);
  const clock = new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone });
  return `Stopped ${past.startsWith('at ') ? past : `${past} at ${clock}`}, ${triggerStoppedText(trigger, agent)}`;
}

export function isStopped(trigger: SessionTrigger): trigger is SessionTrigger & { stopped: SessionTriggerStopped } {
  return trigger.stopped !== undefined;
}

/** The Session's triggers with a run to come: the ones archiving it stops. */
export function scheduledTriggers(session: Pick<OrchestrationSessionSummary, 'triggers'> | undefined): SessionTrigger[] {
  return (session?.triggers ?? []).filter(trigger => trigger.enabled && (trigger.nextRunAt || trigger.waiting));
}

/** What archiving does to those triggers, for its dialog; '' for none. */
export function archivePausesText(triggers: readonly SessionTrigger[]): string {
  if (triggers.length === 0) return '';
  const names = nameList(triggers.map(trigger => `“${trigger.name}”`));
  return triggers.length === 1
    ? `Its trigger ${names} will be paused, and stays paused if you restore the Session later.`
    : `Its triggers ${names} will be paused, and stay paused if you restore the Session later.`;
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

const zoneHere = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A cron the words can't say; the app shows no cron. */
export const CUSTOM_SCHEDULE = 'Custom schedule';

/** "Every weekday at 9:00 AM", "Once, Wednesday, December 23 at 2:00 PM", in the time zone of the Session's computer. */
export function triggerWhenText(when: TriggerWhen | Pick<SessionTrigger, 'cron' | 'at'>, zone?: string): string {
  if (when.cron !== undefined) {
    const words = describeCron(when.cron).replace(' (Monday to Friday)', '');
    return words.startsWith('Cron ') ? CUSTOM_SCHEDULE : words;
  }
  const date = new Date(when.at ?? '').toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone });
  return `Once, ${date.replace(/, (\d{1,2}:\d{2})/, ' at $1')}`;
}

const DAY_MS = 24 * 60 * 60_000;

/** "Didn’t run Mon 8:00 AM. Claude needs you to sign in again." */
export function didNotRunText(trigger: Pick<SessionTrigger, 'runs'>, now: number, zone?: string): string {
  const [run] = trigger.runs;
  const at = Date.parse(run.at);
  const when = now - at < 6 * DAY_MS ? sessionWhenExact(at, now, zone).replace(/^Today/, 'today')
    : new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone });
  return `Didn’t run ${when}. ${run.detail}`;
}

/** The time, twice a minute. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** A cron's next runs, and the time zone they are in, from the computer that runs the Session. Null when it can't be asked: an older Pane, or offline. */
async function previewSchedule(place: TriggerPlace, cron: string): Promise<LoopSchedulePreview | null> {
  try {
    const response = isHere(place) ? await API.orchestrationSessions.previewSchedule(cron)
      : (await window.electronAPI.machines.read(place.machineId!, 'orchestration-sessions:preview-schedule', [cron])).data;
    return response.success ? response.data ?? null : null;
  } catch {
    return null;
  }
}

const PREVIEW_DEBOUNCE_MS = 250;

/** What the Session's computer says of a schedule, asked a moment after it changes; null until it answers, when it can't, and for none. */
export function useSchedulePreview({ sessionId, machineId }: TriggerPlace, cron: string | null): LoopSchedulePreview | null {
  const [answer, setAnswer] = useState<{ cron: string; preview: LoopSchedulePreview | null } | null>(null);
  useEffect(() => {
    if (cron === null) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const preview = await previewSchedule({ sessionId, machineId }, cron);
      if (!cancelled) setAnswer({ cron, preview });
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sessionId, machineId, cron]);
  return answer?.cron === cron ? answer.preview : null;
}

/** The computer that runs the Session: its time zone, undefined when it doesn't say (an older Pane, or offline), and whether its triggers can stop by themselves. Null until it answers. */
export interface TriggerHostFacts { zone?: string; stops: boolean }

export function useTriggerHost({ sessionId, machineId }: TriggerPlace): TriggerHostFacts | null {
  const [host, setHost] = useState<TriggerHostFacts | null>(null);
  useEffect(() => {
    let cancelled = false;
    void previewSchedule({ sessionId, machineId }, '0 9 * * *').then(preview => { if (!cancelled) setHost({ zone: preview?.zone, stops: preview?.stops === true }); });
    return () => { cancelled = true; };
  }, [sessionId, machineId]);
  return host;
}

/** Says whose clock the times are on when it isn't this computer's, or null. */
export function zoneNote(place: TriggerPlace, zone: string | null | undefined, now = Date.now()): string | null {
  if (zone === null) return null;
  if (zone === undefined) return isHere(place) ? null : 'Repeating times are on the clock of the computer that runs this Session.';
  // Two names for one clock, such as New York and Detroit, are the same; half a year on catches different clock changes.
  const clock = (timeZone: string) => [now, now + 182 * DAY_MS].map(at => new Date(at).toLocaleString('en-US', { timeZone })).join();
  if (clock(zone) === clock(zoneHere())) return null;
  return `Times are in ${zone.split('/').at(-1)?.replace(/_/g, ' ')} time, where this Session runs.`;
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

/** "Mon Oct 27 03:00". */
export function formatRunTime(ms: number, zone?: string): string {
  const date = new Date(ms);
  const day = date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: zone });
  return `${day.replace(/,/g, '')} ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone })}`;
}

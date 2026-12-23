import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { AlertTriangle, CalendarClock, ChevronDown, ChevronRight } from 'lucide-react';
import { agentLabel } from '../../../../shared/agents';
import { TRIGGER_NAME_MAX_LENGTH, agentCompacts, agentCompactsWithMessage, triggerFailed, triggerNameFrom, triggerScheduleError, type SessionTrigger } from '../../../../shared/types/sessionTrigger';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import type { ChatTabView } from '../../../../shared/types/chatTab';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { DEFAULT_MORNING_MINUTES, sessionWhenExact, sessionWhenIn } from '../../../../shared/utils/sessionWhen';
import { readTriggerWhen, triggerWhenWords, type TriggerWhen, type TriggerWhenProblem } from '../../../../shared/utils/triggerWhen';
import { useConfigStore } from '../../stores/configStore';
import { cn } from '../../utils/cn';
import { isImeComposing } from '../../utils/ime';
import { DialogComposerMenu } from '../chatTab/ChatComposerMenu';
import { ComposerHighlight } from '../chatTab/ComposerHighlight';
import { menuCommands } from '../chatTab/chatCommands';
import { useComposerMenu } from '../chatTab/useComposerMenu';
import { Button } from '../ui/Button';
import { Checkbox, Input } from '../ui/Input';
import { ModalBody } from '../ui/Modal';
import { Textarea } from '../ui/Textarea';
import { SetByAgent, TriggerHeader } from './TriggerParts';
import { RUN_CLASS, deleteTrigger, didNotRunText, forgetNewTriggerDraft, formatRunTime, newTriggerDraft, runTrigger, saveTrigger, triggerWhenText, useNow, usePlaceReadOnly, useSchedulePreview, zoneNote, type TriggerPlace } from './triggerView';

/** The message box grows with the text up to this, then scrolls. */
const MESSAGE_MAX_HEIGHT = 240;

const EXAMPLES = ['weekdays at 9', 'mondays at 8', 'tomorrow 2pm'];
/** Why the words can't be scheduled, and what to type instead. */
const PROBLEMS = {
  unread: ['Pane can’t read that as a time.', 'weekdays at 9', 'tomorrow 2pm'],
  often: ['Triggers run at most once an hour.', 'hourly'],
  skips: ['Pane can’t skip weeks or days.', 'mondays at 9', 'daily at 9'],
  hours: ['Pane can repeat every 2, 3, 4, 6, 8 or 12 hours.', 'every 6 hours'],
  day: ['Say which day too.', 'mondays at 9', '1st of the month'],
  time: ['Say what time too.', 'every evening at 6', 'tomorrow 2pm'],
  past: ['That time has passed.', 'tomorrow 2pm'],
} satisfies Record<TriggerWhenProblem, [string, ...string[]]>;

/** The Session's chat, for the message box's @ files and / skills, read once without starting its agent. */
function useSessionChat(session: OrchestrationSessionSummary, place: TriggerPlace) {
  const panelId = session.panelIds[session.agent];
  // Another computer's chat isn't read from here: its Sessions still come up under @.
  const client = !place.machineId || place.machineId === LOCAL_MACHINE_ID ? window.electronAPI?.chatTab : undefined;
  const [view, setView] = useState<ChatTabView>();
  useEffect(() => {
    let current = true;
    client?.get(panelId, 1, { start: false }).then(read => { if (current) setView(read); }, () => undefined);
    return () => { current = false; };
  }, [client, panelId]);
  return { client, panelId, view };
}

/** A new trigger, or one changed. `zone` is the time zone of the Session's computer: null until it answers, undefined when it doesn't say. */
export function TriggerForm({ session, place, trigger, zone, onBack, onDone, onClose }: {
  session: OrchestrationSessionSummary; place: TriggerPlace; trigger: SessionTrigger | undefined; zone: string | null | undefined; onBack?: () => void; onDone: () => void; onClose: () => void;
}) {
  // A new trigger's message stays when the dialog closes or goes back to the list, until it is scheduled.
  const [draft] = useState(() => trigger ? undefined : newTriggerDraft(place));
  const [prompt, setShownPrompt] = useState(trigger?.prompt ?? draft?.prompt ?? '');
  const setPrompt = (text: string) => { if (draft) draft.prompt = text; setShownPrompt(text); };
  const [name, setName] = useState(trigger?.cron !== undefined || trigger?.name !== triggerNameFrom(trigger?.prompt ?? '') ? trigger?.name ?? '' : '');
  const [compact, setCompact] = useState(trigger?.compact === true);
  const [compactMessage, setCompactMessage] = useState(trigger?.compactMessage ?? '');
  const [options, setOptions] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const now = useNow();
  const when = useWhen(trigger, zone, now);
  const preview = useSchedulePreview(place, when.reading?.cron ?? null);
  const canCompact = agentCompacts(session.agent);
  const readOnly = usePlaceReadOnly(place);
  const blocked = readOnly || busy || !prompt.trim() || !when.reading || zone === null || preview?.ok === false;

  const whenRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const chat = useSessionChat(session, place);
  const commands = useMemo(() => menuCommands(chat.view?.commands ?? [], false).filter(command => command.source !== 'pane'), [chat.view?.commands]);
  const composer = useComposerMenu({ ...chat, draft: prompt, commands, input: messageRef, setText: setPrompt, sessions: true, hostId: place.machineId, draftOwner: draft });
  // Grows with the text, then scrolls.
  useLayoutEffect(() => {
    const box = messageRef.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight + 2, MESSAGE_MAX_HEIGHT)}px`;
  }, [prompt]);

  const save = async () => {
    if (blocked || !when.reading) {
      if (!prompt.trim()) messageRef.current?.focus();
      else if (!when.reading) whenRef.current?.focus();
      return;
    }
    setBusy(true);
    const { cron, at } = when.reading;
    const failure = await saveTrigger(place, {
      ...(trigger && { id: trigger.id }),
      name: name.trim() || (cron !== undefined ? triggerNameFrom(prompt) : undefined),
      prompt: composer.prompt(prompt),
      ...(cron !== undefined ? { cron } : { at: new Date(at).toISOString() }),
      enabled: trigger?.enabled ?? true,
      compact: compact && canCompact,
      ...(compactMessage.trim() && { compactMessage }),
    });
    setBusy(false);
    setError(failure);
    if (!failure) {
      if (draft) forgetNewTriggerDraft(place);
      onDone();
    }
    // Two triggers can't share a name: show the box that changes it.
    else if (/\bname/i.test(failure)) setOptions(true);
  };

  const onWhenKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || isImeComposing(event)) return;
    event.preventDefault();
    void save();
  };
  const onMessageKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(event) || composer.keyDown(event)) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void save();
    }
  };
  const type = (words: string) => { when.type(words); setError(null); whenRef.current?.focus(); };
  const note = zoneNote(place, zone);
  const runs = trigger?.runs ?? [];

  return (
    <>
      <TriggerHeader title={trigger?.name ?? 'New trigger'} session={session} onBack={onBack} onClose={onClose} />
      <ModalBody className="flex flex-col gap-4 pb-1 pt-2" data-testid="trigger-form">
        {trigger && triggerFailed(trigger) && (
          <div role="note" className="flex items-start gap-2 text-[13px] leading-5 text-text-primary">
            <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0 text-status-warning" aria-hidden="true" />
            <span className="min-w-0 flex-1">{didNotRunText(trigger, now, zone ?? undefined)}</span>
            <button type="button" className="needs-full-access flex-shrink-0 text-text-secondary hover:text-text-primary hover:underline" onClick={() => void runTrigger(place, trigger.id).then(setError)}>Run again</button>
          </div>
        )}
        {trigger?.setBy?.by === 'agent' && <p className="-mt-1 text-[13px]"><SetByAgent trigger={trigger} now={now} zone={zone ?? undefined} /></p>}

        <div className="flex flex-col gap-1.5">
          <label htmlFor="trigger-message" className="text-label font-medium text-text-primary">Message</label>
          <div className="session-goal relative">
            <ComposerHighlight input={messageRef} text={prompt} marks={composer.marks} className="session-goal-text w-full rounded-input border px-input-x py-input-y text-sm" />
            <Textarea ref={messageRef} id="trigger-message" data-testid="trigger-message" className="session-goal-text resize-none overflow-y-auto text-sm" {...composer.inputProps} value={prompt} rows={3} fullWidth autoFocus
              placeholder={`What to tell ${agentLabel(session.agent)}. @ for files and Sessions, / for skills.`}
              style={{ maxHeight: MESSAGE_MAX_HEIGHT }}
              onChange={event => { composer.changed(event.currentTarget, 'inputType' in event.nativeEvent && event.nativeEvent.inputType === 'insertFromPaste'); setPrompt(event.currentTarget.value); setError(null); }}
              onSelect={event => composer.caretMoved(event.currentTarget)}
              onBlur={() => composer.dismiss()}
              onKeyDown={onMessageKey} />
            {composer.menu && <DialogComposerMenu input={messageRef} id={composer.listId} menu={composer.menu} active={composer.active} onHover={composer.hover} onPick={composer.pick} />}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <label htmlFor="trigger-when" className="text-label font-medium text-text-primary">When</label>
          <Input ref={whenRef} id="trigger-when" value={when.text} fullWidth className="h-9 text-sm" autoComplete="off" spellCheck={false} aria-describedby="trigger-when-reading"
            placeholder={when.reading ? 'Type here to change it' : 'Say it in plain words'}
            onChange={event => { when.type(event.target.value); setError(null); }} onKeyDown={onWhenKey} />
          {/* At least one line, so the dialog doesn't jump as words turn into a time. */}
          <div id="trigger-when-reading" className="min-h-6 text-sm text-text-secondary" aria-live="polite" data-testid="trigger-when-reading">
            {when.reading ? (
              <p className="flex items-start gap-2">
                <CalendarClock className="mt-0.5 h-4 w-4 flex-shrink-0 text-text-tertiary" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="text-text-primary">{triggerWhenText(when.reading, zone ?? undefined)}</span>
                  {trigger && !trigger.enabled ? ' · paused' : when.reading.at !== undefined
                    ? when.reading.at > now && ` · ${sessionWhenIn(when.reading.at, now)}`
                    : preview?.ok && nextText(preview.nextRunsAtMs, now, zone ?? undefined, when.other !== undefined)}
                </span>
                {when.other && <button type="button" className="flex-shrink-0 hover:text-text-primary hover:underline" onClick={when.takeOther}>or {otherText(when.other, now, zone ?? undefined)}</button>}
              </p>
            ) : when.problem ? (
              <p>{PROBLEMS[when.problem][0]} Try {PROBLEMS[when.problem].slice(1).map((words, index) => (
                <span key={words}>{index > 0 && ' or '}<button type="button" className="font-medium text-text-primary hover:underline" onClick={() => type(words)}>{words}</button></span>
              ))}.</p>
            ) : (
              <p className="flex flex-wrap gap-1.5">
                {EXAMPLES.map(words => (
                  <button key={words} type="button" onClick={() => type(words)} className="rounded-md border border-border-primary px-2 py-0.5 text-[13px] hover:bg-surface-hover hover:text-text-primary">{words}</button>
                ))}
              </p>
            )}
            {preview?.ok === false && <p className="text-status-error">{triggerScheduleError(preview.error)}</p>}
            {note && <p className="mt-1">{note}</p>}
          </div>
        </div>

        <Fold label={canCompact ? 'Name and compacting' : 'Name'} open={options} onToggle={() => setOptions(!options)}>
          <Input label="Name" value={name} onChange={event => { setName(event.target.value); setError(null); }} placeholder={prompt.trim() ? triggerNameFrom(prompt) : 'Named from the message'} maxLength={TRIGGER_NAME_MAX_LENGTH} fullWidth className="h-9 text-sm" />
          {canCompact && <div className="text-sm"><Checkbox label="Compact the conversation first" checked={compact} onChange={event => setCompact(event.target.checked)} /></div>}
          {canCompact && compact && agentCompactsWithMessage(session.agent) && (
            <Input aria-label="What to keep (optional)" value={compactMessage} onChange={event => setCompactMessage(event.target.value)} placeholder="What to keep (optional)" fullWidth className="h-9 text-sm" />
          )}
        </Fold>
        {runs.length > 0 && (
          <RunsFold runs={runs} zone={zone ?? undefined} />
        )}
        {error && <p role="alert" className="text-sm text-status-error">{error}</p>}
      </ModalBody>
      <div className="needs-full-access flex flex-shrink-0 items-center justify-between gap-3 px-6 pb-5 pt-3">
        {confirmingDelete && trigger ? (
          <div className="flex items-center gap-2">
            <span className="text-sm text-text-secondary">Delete this trigger{runs.length ? ' and its runs' : ''}?</span>
            <Button size="sm" variant="danger" autoFocus disabled={busy} onClick={() => void deleteTrigger(place, trigger.id).then(failure => { setError(failure); if (!failure) onDone(); })}>Delete</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmingDelete(false)}>Keep</Button>
          </div>
        ) : (
          <>
            {trigger ? <Button size="sm" variant="ghost" className="-ml-button-x-sm text-status-error" onClick={() => setConfirmingDelete(true)}>Delete</Button> : <span />}
            <Button size="sm" disabled={blocked} onClick={() => void save()}>{trigger ? 'Save' : 'Schedule'}</Button>
          </>
        )}
      </div>
    </>
  );
}

/**
 * The When box: its text, and what Pane understood. A saved trigger opens with the words for its own
 * time or schedule and keeps it exactly until the words change; one the words can't say opens empty.
 */
function useWhen(trigger: SessionTrigger | undefined, zone: string | null | undefined, now: number) {
  const morningMinutes = useConfigStore(state => state.config?.snoozeMorningMinutes) ?? DEFAULT_MORNING_MINUTES;
  const [typed, setTyped] = useState<string | null>(null);
  const [alternate, setAlternate] = useState(0);
  const saved: TriggerWhen | null = !trigger ? null : trigger.cron !== undefined ? { cron: trigger.cron } : trigger.at !== undefined ? { at: Date.parse(trigger.at) } : null;
  const savedWords = (saved && triggerWhenWords(saved, zone ?? undefined)) ?? '';
  const text = typed ?? savedWords;
  const type = (words: string) => { setTyped(words); setAlternate(0); };
  if (saved && text === savedWords) return { text, type, reading: saved };
  if (!text.trim()) return { text, type, reading: null };
  const result = readTriggerWhen(text, { now, zone: zone ?? undefined, morningMinutes });
  if ('problem' in result) return { text, type, reading: null, problem: result.problem };
  const { readings } = result;
  const count = readings.length;
  return {
    text, type, reading: readings[alternate % count] ?? readings[0],
    other: count > 1 ? readings[(alternate + 1) % count] : undefined, takeOther: () => setAlternate((alternate + 1) % count),
  };
}

/** " · next today 5:00 PM, then Wed 5:00 PM": the second only when it is within days, and the line has room for it. */
function nextText([next, second]: number[], now: number, zone: string | undefined, short: boolean): string {
  if (next === undefined) return '';
  const exact = (at: number) => sessionWhenExact(at, now, zone).replace(/^Today/, 'today');
  return ` · next ${exact(next)}${!short && second !== undefined && second - now < 6 * 24 * 60 * 60_000 ? `, then ${exact(second)}` : ''}`;
}

/** The other reading, in as few words as tell it apart: "at 9:00 PM", "Thu 4:12 PM". */
function otherText(other: TriggerWhen, now: number, zone: string | undefined): string {
  return other.at !== undefined ? sessionWhenExact(other.at, now, zone) : triggerWhenText(other, zone).replace(/^.* (?=at )/, '');
}

function Fold({ label, open, onToggle, children }: { label: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="flex flex-col gap-3">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex items-center gap-1.5 self-start rounded text-sm text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
        <Chevron className="h-3.5 w-3.5 text-text-tertiary" aria-hidden="true" />{label}
      </button>
      {open && children}
    </div>
  );
}

function RunsFold({ runs, zone }: { runs: SessionTrigger['runs']; zone: string | undefined }) {
  const [open, setOpen] = useState(false);
  return (
    <Fold label={runs.length === 1 ? 'Last run' : `Last ${runs.length} runs`} open={open} onToggle={() => setOpen(!open)}>
      <ul className="flex flex-col gap-1 text-sm">
        {runs.map(run => (
          <li key={`${run.at}-${run.status}`} className="grid grid-cols-[0.5rem_8.5rem_1fr] items-baseline gap-x-2.5">
            <span className={cn('h-2 w-2 self-center rounded-full', RUN_CLASS[run.status])} aria-hidden="true" />
            <span className="tabular-nums text-text-primary">{formatRunTime(Date.parse(run.at), zone)}</span>
            <span className="text-text-secondary">{run.detail}</span>
          </li>
        ))}
      </ul>
    </Fold>
  );
}

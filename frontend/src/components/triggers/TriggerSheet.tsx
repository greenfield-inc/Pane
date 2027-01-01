import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { AlertTriangle, CalendarClock, SlidersHorizontal } from 'lucide-react';
import { TRIGGER_NAME_MAX_LENGTH, agentCompacts, agentCompactsWithMessage, triggerFailed, triggerNameFrom, type SessionTrigger } from '../../../../shared/types/sessionTrigger';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import type { ChatTabView } from '../../../../shared/types/chatTab';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { cronFromSchedule, scheduleFromCron } from '../../../../shared/utils/loopSchedule';
import { DEFAULT_MORNING_MINUTES, SESSION_WHEN_HINT, readSessionWhen, sessionWhenExact, sessionWhenIn, sessionWhenPast, sessionWhenSuggestions } from '../../../../shared/utils/sessionWhen';
import { useConfigStore } from '../../stores/configStore';
import { cn } from '../../utils/cn';
import { isImeComposing } from '../../utils/ime';
import { ChatComposerMenu } from '../chatTab/ChatComposerMenu';
import { ComposerHighlight } from '../chatTab/ComposerHighlight';
import { menuCommands } from '../../../../shared/chatCommands';
import { preventComposerMenuEscape, useComposerMenu } from '../chatTab/useComposerMenu';
import { SegmentedControl } from '../settings/SettingsControls';
import { Button } from '../ui/Button';
import { Checkbox, Input } from '../ui/Input';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../ui/Modal';
import { Textarea } from '../ui/Textarea';
import { RepeatPicker, useSchedulePreview } from './RepeatPicker';
import { TriggerNext } from './TriggerMark';
import { RUN_CLASS, deleteTrigger, forgetTriggerDraft, formatRunTime, runTrigger, saveTrigger, setTriggerOn, triggerDraft, usePlacedSession, useTriggerSheet, type TriggerPlace } from './triggerView';

/** The message box grows with the text up to this, then scrolls. */
const MESSAGE_MAX_HEIGHT = 240;
const LAST_RUNS_SHOWN = 4;
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const fullDate = (at: number) => new Date(at).toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(/, (\d{1,2}:\d{2})/, ' at $1');

/** New Trigger, and a trigger shown or changed: Pane's standard dialog (D-751, direction A). */
export function TriggerSheet() {
  const request = useTriggerSheet(state => state.request);
  const { open, close } = useTriggerSheet.getState();
  const session = usePlacedSession(request);
  const trigger = session?.triggers?.find(item => item.id === request?.triggerId);
  // Deleted (or sent) here or on another device while open.
  const gone = request !== null && (!session || (request.triggerId !== null && !trigger));
  useEffect(() => { if (gone) close(); }, [gone, close]);
  const place: TriggerPlace | null = request && { sessionId: request.sessionId, machineId: request.machineId };
  return (
    <Modal isOpen={request !== null && !gone} onClose={close} showCloseButton={false} onEscapeKeyDown={preventComposerMenuEscape}>
      {request && place && session && !gone && (trigger && !request.editing
        ? <TriggerView key={trigger.id} session={session} place={place} trigger={trigger} onEdit={() => open({ ...request, editing: true })} onClose={close} />
        : <TriggerForm key={request.triggerId ?? 'new'} session={session} place={place} trigger={trigger} onDone={() => trigger?.cron !== undefined ? open({ ...request, editing: false }) : close()} onClose={close} />)}
    </Modal>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-3 text-sm">
      <dt className="text-text-secondary">{label}</dt>
      <dd className="text-text-primary">{children}</dd>
    </div>
  );
}

/** A repeating trigger: its message, what it does and when, and its last runs. */
function TriggerView({ session, place, trigger, onEdit, onClose }: { session: OrchestrationSessionSummary; place: TriggerPlace; trigger: SessionTrigger; onEdit: () => void; onClose: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [allRuns, setAllRuns] = useState(false);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const failed = triggerFailed(trigger);
  const runs = allRuns ? trigger.runs : trigger.runs.slice(0, LAST_RUNS_SHOWN);
  return (
    <>
      <ModalHeader title={trigger.name} description={`Repeats in ${session.name}`} onClose={onClose} />
      <ModalBody className="flex flex-col gap-5" data-testid="trigger-view">
        {failed && <Note>Did not run {formatRunTime(Date.parse(trigger.runs[0].at), true)}. {trigger.runs[0].detail}</Note>}
        <p className="select-text whitespace-pre-wrap break-words rounded-md bg-surface-secondary px-3 py-2.5 text-sm text-text-primary">{trigger.prompt}</p>
        <dl className="flex flex-col gap-2">
          <Row label="Schedule">{trigger.scheduleText}</Row>
          <Row label="Next run"><TriggerNext trigger={trigger} now={now} /></Row>
          <Row label="Compact first">{trigger.compact ? (trigger.compactMessage && agentCompactsWithMessage(session.agent) ? `Yes: “${trigger.compactMessage}”` : 'Yes') : 'No'}</Row>
          {trigger.setBy?.by === 'agent' && (
            <Row label="Set by">{trigger.setBy.agent ?? 'The agent'}, {sessionWhenPast(Date.parse(trigger.setBy.at), now)}{trigger.setBy.why ? `. ${trigger.setBy.why}` : ''}</Row>
          )}
        </dl>
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium text-text-primary">Last runs</h3>
          {trigger.runs.length === 0 ? <p className="text-sm text-text-tertiary">No runs yet</p> : (
            <ul className="divide-y divide-border-primary overflow-hidden rounded-md border border-border-primary text-sm">
              {runs.map(run => (
                <li key={`${run.at}-${run.status}`} className="grid grid-cols-[0.5rem_10.5rem_1fr] items-baseline gap-x-3 px-3 py-2">
                  <span className={cn('h-2 w-2 self-center rounded-full', RUN_CLASS[run.status])} aria-hidden="true" />
                  <span className="tabular-nums text-text-primary">{formatRunTime(Date.parse(run.at), true)}</span>
                  <span className="text-text-secondary">{run.detail}</span>
                </li>
              ))}
            </ul>
          )}
          {trigger.runs.length > LAST_RUNS_SHOWN && !allRuns && (
            <button type="button" className="self-start text-sm text-text-secondary hover:text-text-primary hover:underline" onClick={() => setAllRuns(true)}>Show all {trigger.runs.length}</button>
          )}
        </section>
        {error && <p role="alert" className="text-sm text-status-error">{error}</p>}
      </ModalBody>
      <ModalFooter className="needs-full-access justify-between">
        <Button size="sm" variant="ghost" onClick={() => void setTriggerOn(place, trigger, !trigger.enabled).then(setError)}>{trigger.enabled ? 'Pause' : 'Resume'}</Button>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" disabled={trigger.waiting !== undefined} onClick={() => void runTrigger(place, trigger.id).then(setError)}>{failed ? 'Run again' : 'Run now'}</Button>
          <Button size="sm" onClick={onEdit}>Edit</Button>
        </div>
      </ModalFooter>
    </>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <div role="note" className="flex gap-2 rounded-md border border-status-warning/30 bg-status-warning/10 px-3 py-2 text-xs text-text-primary">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-status-warning" aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

type Mode = 'once' | 'repeats';
const MODES = [{ id: 'once' as const, label: 'Once' }, { id: 'repeats' as const, label: 'Repeats' }];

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

function TriggerForm({ session, place, trigger, onDone, onClose }: { session: OrchestrationSessionSummary; place: TriggerPlace; trigger: SessionTrigger | undefined; onDone: () => void; onClose: () => void }) {
  const morningMinutes = useConfigStore(state => state.config?.snoozeMorningMinutes) ?? DEFAULT_MORNING_MINUTES;
  const [mode, setMode] = useState<Mode>(trigger?.cron !== undefined ? 'repeats' : 'once');
  const [typed, setTyped] = useState('');
  /** The reading picked from the suggestions, or the trigger's own time until something is typed. */
  const [picked, setPicked] = useState<number | null>(trigger?.at ? Date.parse(trigger.at) : null);
  const [alternate, setAlternate] = useState(0);
  // The message stays when Esc or a click outside closes the sheet. Cancel drops it.
  const [draft] = useState(() => triggerDraft(place, trigger));
  /** The form opened on a rewrite that was left unsaved, not on the message the trigger sends. */
  const [leftUnsaved] = useState(trigger !== undefined && draft.prompt !== draft.saved);
  const [prompt, setShownPrompt] = useState(draft.prompt);
  const setPrompt = (text: string) => { draft.prompt = text; setShownPrompt(text); };
  const [name, setName] = useState(trigger?.cron !== undefined || trigger?.name !== triggerNameFrom(trigger?.prompt ?? '') ? trigger?.name ?? '' : '');
  const [schedule, setSchedule] = useState(() => scheduleFromCron(trigger?.cron ?? '0 9 * * 1-5'));
  const [compact, setCompact] = useState(trigger?.compact === true);
  const [compactMessage, setCompactMessage] = useState(trigger?.compactMessage ?? '');
  const [options, setOptions] = useState(Boolean(trigger?.compact) || (trigger !== undefined && trigger.cron === undefined && name !== ''));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const whenOptions = useMemo(() => ({ now, zone: zone(), morningMinutes }), [now, morningMinutes]);
  const readings = useMemo(() => typed.trim() ? readSessionWhen(typed, whenOptions) : [], [typed, whenOptions]);
  const suggestions = useMemo(() => sessionWhenSuggestions(whenOptions), [whenOptions]);
  const reading = readings[Math.min(alternate, readings.length - 1)];
  // A time that has passed sends nothing, so it has to be picked again; a run still waiting for its agent keeps its time.
  const kept = picked !== null && (picked > now || trigger?.waiting) ? picked : null;
  const at = typed.trim() ? reading?.at ?? null : kept;

  const cron = cronFromSchedule(schedule);
  const preview = useSchedulePreview(mode === 'repeats' ? cron : '0 9 * * *');
  const canCompact = agentCompacts(session.agent);
  const repeats = mode === 'repeats';
  const missing = !prompt.trim() ? 'Write the message to send.' : !repeats && at === null ? 'Pick when to send it.' : null;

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
  }, [prompt, mode]);

  const save = async () => {
    if (missing || busy) {
      setError(missing);
      return;
    }
    setBusy(true);
    const message = composer.prompt(prompt);
    const failure = await saveTrigger(place, {
      ...(trigger && { id: trigger.id }),
      name: name.trim() || (repeats ? triggerNameFrom(prompt) : undefined),
      prompt: message,
      ...(repeats ? { cron } : { at: new Date(at!).toISOString() }),
      enabled: trigger?.enabled ?? true,
      compact: compact && canCompact,
      ...(compactMessage.trim() && { compactMessage }),
    });
    setBusy(false);
    setError(failure);
    if (failure) return;
    forgetTriggerDraft(place, trigger);
    onDone();
  };

  const onWhenKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || isImeComposing(event)) return;
    event.preventDefault();
    if (!prompt.trim()) messageRef.current?.focus();
    else void save();
  };
  const onMessageKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(event) || composer.keyDown(event)) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void save();
    }
  };

  const whenField = (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="trigger-when" className="text-label font-medium text-text-primary">When</label>
      <Input ref={whenRef} id="trigger-when" value={typed} autoFocus={!trigger} fullWidth className="h-9"
        placeholder={kept !== null ? sessionWhenExact(kept, now, zone()) : 'tomorrow, 4h, fri 2pm'}
        onChange={event => { setTyped(event.target.value); setAlternate(0); setError(null); }} onKeyDown={onWhenKey} />
      <div className="min-h-6 text-sm" aria-live="polite" data-testid="trigger-when-reading">
        {at !== null ? (
          <p className="flex items-center gap-2 text-text-primary">
            <CalendarClock className="h-4 w-4 flex-shrink-0 text-text-tertiary" aria-hidden="true" />
            {fullDate(at)}<span className="text-text-tertiary">· {sessionWhenIn(at, now)}</span>
            {readings.length > 1 && (
              <button type="button" className="ml-auto text-text-secondary hover:text-text-primary hover:underline" onClick={() => setAlternate((alternate + 1) % readings.length)}>
                or {readings[(alternate + 1) % readings.length].label.toLowerCase()}
              </button>
            )}
          </p>
        ) : typed.trim() ? <p className="text-text-tertiary">{SESSION_WHEN_HINT}</p> : (
          <p className="flex flex-wrap gap-2">
            {suggestions.map(suggestion => (
              <button key={suggestion.label} type="button" onClick={() => { setPicked(suggestion.at); setError(null); messageRef.current?.focus(); }}
                className="rounded-md border border-border-primary px-2 py-0.5 text-text-secondary hover:bg-surface-hover hover:text-text-primary">
                {suggestion.label} <span className="text-text-tertiary">{sessionWhenExact(suggestion.at, now, zone())}</span>
              </button>
            ))}
          </p>
        )}
      </div>
    </div>
  );

  const messageField = (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="trigger-message" className="text-label font-medium text-text-primary">Message</label>
      <div className="session-goal relative">
        <ComposerHighlight input={messageRef} text={prompt} marks={composer.marks} className="session-goal-text w-full rounded-input border px-input-x py-input-y text-sm" />
        <Textarea ref={messageRef} id="trigger-message" data-testid="trigger-message" className="session-goal-text resize-none overflow-y-auto text-sm" {...composer.inputProps} value={prompt} rows={3} fullWidth
          autoFocus={trigger !== undefined || repeats}
          placeholder="What to tell the agent. @ for files and Sessions, / for skills."
          style={{ maxHeight: MESSAGE_MAX_HEIGHT }}
          onChange={event => { composer.changed(event.currentTarget, 'inputType' in event.nativeEvent && event.nativeEvent.inputType === 'insertFromPaste'); setPrompt(event.currentTarget.value); setError(null); }}
          onSelect={event => composer.caretMoved(event.currentTarget)}
          onBlur={() => composer.dismiss()}
          onKeyDown={onMessageKey} />
        {composer.menu && <ChatComposerMenu id={composer.listId} menu={composer.menu} active={composer.active} onHover={composer.hover} onPick={composer.pick} />}
      </div>
      {leftUnsaved && prompt !== draft.saved && (
        <p className="flex gap-2 text-xs text-text-secondary">
          Unsaved message from before.
          <button type="button" className="text-text-primary hover:underline" onClick={() => { setPrompt(draft.saved); messageRef.current?.focus(); }}>Use the saved one</button>
        </p>
      )}
    </div>
  );

  const optionFields = (
    <>
      <Input label="Name" value={name} onChange={event => setName(event.target.value)} placeholder={triggerNameFrom(prompt) || 'Named from the message'} maxLength={TRIGGER_NAME_MAX_LENGTH} fullWidth className="h-9" />
      {canCompact && (
        <div className="flex flex-col gap-1">
          <Checkbox label="Compact the conversation first" checked={compact} onChange={event => setCompact(event.target.checked)} />
          <p className="pl-6 text-xs text-text-secondary">Sends /compact before the message, so {repeats ? 'each run starts' : 'it starts'} from a summary.</p>
          {compact && agentCompactsWithMessage(session.agent) && (
            <Textarea label="What to keep (optional)" value={compactMessage} onChange={event => setCompactMessage(event.target.value)}
              placeholder="Keep the open decisions and this week's numbers" rows={2} className="text-sm" fullWidth />
          )}
        </div>
      )}
    </>
  );

  return (
    <>
      <ModalHeader title={trigger ? 'Edit Trigger' : 'New Trigger'} description={`In ${session.name}`} onClose={onClose} />
      <ModalBody className="flex flex-col gap-4" data-testid="trigger-form" data-mode={mode}>
        {!trigger && <SegmentedControl label="How often" value={mode} options={MODES} onChange={next => { setMode(next); setError(null); }} />}
        {repeats ? (
          <>
            {messageField}
            <RepeatPicker schedule={schedule} preview={preview} customText={trigger?.scheduleText} onChange={setSchedule} />
            {optionFields}
          </>
        ) : (
          <>
            {whenField}
            {messageField}
            {options && optionFields}
          </>
        )}
        {error && <p role="alert" className="text-sm text-status-error">{error}</p>}
      </ModalBody>
      <ModalFooter className="justify-between">
        {confirmingDelete && trigger ? (
          <div className="flex items-center gap-2">
            <span className="text-sm text-text-secondary">Delete this trigger{trigger.runs.length ? ' and its runs' : ''}?</span>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void deleteTrigger(place, trigger.id).then(failure => { setError(failure); if (!failure) onClose(); })}>Delete</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmingDelete(false)}>Keep</Button>
          </div>
        ) : trigger ? (
          <Button size="sm" variant="ghost" className="text-status-error" onClick={() => setConfirmingDelete(true)}>Delete</Button>
        ) : repeats ? (
          <span className="text-xs text-text-tertiary">Runs at most once an hour</span>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setOptions(!options)}>
            <SlidersHorizontal className="mr-1.5 h-4 w-4" aria-hidden="true" />{options ? 'Fewer options' : 'Options'}
          </Button>
        )}
        {!confirmingDelete && (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => { forgetTriggerDraft(place, trigger); if (trigger?.cron !== undefined) onDone(); else onClose(); }}>Cancel</Button>
            <Button size="sm" disabled={busy || (repeats && preview?.ok === false)} title={missing ?? undefined} onClick={() => void save()}>{trigger ? 'Save' : 'Schedule'}</Button>
          </div>
        )}
      </ModalFooter>
    </>
  );
}

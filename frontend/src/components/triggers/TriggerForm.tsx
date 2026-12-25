import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AlertTriangle, CalendarClock, ChevronRight, CircleStop } from 'lucide-react';
import { agentLabel } from '../../../../shared/agents';
import { TRIGGER_NAME_MAX_LENGTH, agentCompacts, agentCompactsWithMessage, triggerFailed, triggerNameFrom, triggerScheduleError, type SessionTrigger } from '../../../../shared/types/sessionTrigger';
import { CI_RECIPE, webhookProblem, type SessionWebhookLink, type SessionWebhookSaved } from '../../../../shared/types/sessionWebhook';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import type { ChatTabView } from '../../../../shared/types/chatTab';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { DEFAULT_MORNING_MINUTES, sessionWhenExact, sessionWhenIn } from '../../../../shared/utils/sessionWhen';
import { TRIGGER_DONE, TRIGGER_LIMIT_MAX, readTriggerStops, triggerProgressText, triggerStopsText, triggerStopsWords, type TriggerStops } from '../../../../shared/utils/triggerStops';
import { readTriggerWhen, triggerWhenWords, type TriggerWhen, type TriggerWhenProblem } from '../../../../shared/utils/triggerWhen';
import { useConfigStore } from '../../stores/configStore';
import { toggleExpandedTab } from '../../stores/expandedTabStore';
import { chordForEvent, effectiveCatalogChord } from '../../stores/hotkeyStore';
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
import { Fold, FoldLine, SetByAgent, TriggerHeader } from './TriggerParts';
import { CallsFold, SavedAddress, WebhookBox } from './WebhookParts';
import {
  NEW_TRIGGER, NEW_WEBHOOK, RUN_CLASS, TRIGGER_EXPAND_ID, WEBHOOKS_ELSEWHERE, deleteTrigger, didNotRunText, forgetTriggerDraft, isProposal, isStopped, runTrigger, saveTrigger, saveWebhook, secretTooShort, stoppedText, triggerDraft, triggerWhenText, typedWebhook,
  useNow, usePlaceReadOnly, useSchedulePreview, useSetsUpWebhooks, useTriggerSheet, useWebhookStatus, zoneNote, type TriggerDraft, type TriggerHostFacts, type TriggerOnce, type TriggerPlace,
} from './triggerView';

/** In the dialog the message box grows with the text up to this, then scrolls. */
const MESSAGE_MAX_HEIGHT = 320;

const EXAMPLES = ['weekdays at 9', 'mondays at 8', 'tomorrow 2pm'];
const WEBHOOK_EXAMPLES = [['when CI breaks', 'github'], ['when another app calls', 'signed']] as const;
/** Why the words can't be scheduled, and what to type instead. */
const TIME_PROBLEMS = {
  unread: ['Pane can’t read that as a time.', 'weekdays at 9', 'tomorrow 2pm'],
  often: ['Triggers run at most once an hour.', 'hourly'],
  skips: ['Pane can’t skip weeks or days.', 'mondays at 9', 'daily at 9'],
  hours: ['Pane can repeat every 2, 3, 4, 6, 8 or 12 hours.', 'every 6 hours'],
  day: ['Say which day too.', 'mondays at 9', '1st of the month'],
  time: ['Say what time too.', 'every evening at 6', 'tomorrow 2pm'],
  past: ['That time has passed.', 'tomorrow 2pm'],
} satisfies Record<TriggerWhenProblem, [string, ...string[]]>;
/** The same for when it stops. */
const STOP_PROBLEMS = {
  until: ['Say until what.', { until: TRIGGER_DONE }],
  date: ['Pane can’t read a date to stop at.', { limit: 4 }, { until: TRIGGER_DONE }],
  limit: [`A trigger can run 1 to ${TRIGGER_LIMIT_MAX} times.`, { limit: 4 }],
} satisfies Record<NonNullable<ReturnType<typeof readTriggerStops>['problem']>, [string, ...TriggerStops[]]>;

const CHIP = 'needs-full-access rounded-md border border-border-primary px-2 py-0.5 text-[13px] text-text-secondary hover:bg-surface-hover hover:text-text-primary';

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

/** A new trigger, or one changed. `host` is null until the Session's computer answers. `expanded`: over the main area, in two columns. */
export function TriggerForm({ session, place, trigger, host, expanded, secret, onOnce, onBack, onDone, onClose }: {
  session: OrchestrationSessionSummary; place: TriggerPlace; trigger: SessionTrigger | undefined; host: TriggerHostFacts | null; expanded: boolean; secret: string; onOnce: (fields: Partial<TriggerOnce>) => void; onBack?: () => void; onDone: () => void; onClose: () => void;
}) {
  // The draft outlives this form, which expanding draws again elsewhere.
  const [draft] = useState(() => triggerDraft(place, trigger));
  const [typed, setTyped] = useState<TriggerDraft>(() => ({ ...draft }));
  const change = (fields: Partial<TriggerDraft>) => { Object.assign(draft, fields); setTyped(current => ({ ...current, ...fields })); };
  const { name, prompt, compact, compactMessage } = typed;
  const setPrompt = (text: string) => change({ prompt: text });
  const agent = agentLabel(session.agent);
  const zone = host ? host.zone : null;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const now = useNow();
  const when = useWhen(typed, change, trigger, zone, now);
  const preview = useSchedulePreview(place, when.reading?.cron ?? null);
  const canCompact = agentCompacts(session.agent);
  const readOnly = usePlaceReadOnly(place);
  // An older Pane would drop the limit and run it forever.
  const hostTooOld = host?.stops === false && (when.limit !== undefined || when.until !== undefined);
  const setsUpWebhooks = useSetsUpWebhooks(place);
  const webhook = typed.webhook && typedWebhook(typed.webhook);
  // A webhook opened where webhooks can't be set up: only to read and delete.
  const locked = trigger?.webhook !== undefined && !setsUpWebhooks;
  const proposal = trigger !== undefined && isProposal(trigger);
  const status = useWebhookStatus(place, trigger?.webhook && setsUpWebhooks ? trigger.id : undefined);
  // One never on has no address yet: turning it on makes it.
  const hasAddress = trigger?.webhook !== undefined && setsUpWebhooks && (!proposal || status?.ready === true);
  const typesSecret = webhook?.from === 'signed' && (!trigger || (proposal && !hasAddress));
  const wrongWhen = webhook ? !setsUpWebhooks || webhookProblem(webhook) !== null || secretTooShort(secret) : !when.reading;
  const blocked = readOnly || busy || !prompt.trim() || wrongWhen || (!webhook && (host === null || hostTooOld || preview?.ok === false));

  const whenRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const chat = useSessionChat(session, place);
  const commands = useMemo(() => menuCommands(chat.view?.commands ?? [], false).filter(command => command.source !== 'pane'), [chat.view?.commands]);
  const composer = useComposerMenu({ ...chat, draft: prompt, commands, input: messageRef, setText: setPrompt, sessions: true, hostId: place.machineId, draftOwner: draft });
  // Grows with the text, then scrolls.
  useLayoutEffect(() => {
    const box = messageRef.current;
    if (!box) return;
    if (expanded) { box.style.height = ''; return; }
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight + 2, MESSAGE_MAX_HEIGHT)}px`;
  }, [prompt, expanded, typed.keeping]);

  const send = async (enabled: boolean): Promise<{ error: string | null; saved?: SessionWebhookSaved }> => {
    const input = {
      ...(trigger && { id: trigger.id }),
      prompt: composer.prompt(prompt),
      enabled,
      compact: compact && canCompact,
      ...(compactMessage.trim() && { compactMessage }),
    };
    const nameOrFirst = name.trim() || triggerNameFrom(prompt);
    if (webhook) return saveWebhook(place, { ...input, name: nameOrFirst, webhook }, webhook.from === 'signed' ? secret.trim() || undefined : undefined);
    const { cron, at } = when.reading!;
    return { error: await saveTrigger(place, {
      ...input,
      name: cron !== undefined ? nameOrFirst : name.trim() || undefined,
      ...(cron !== undefined ? { cron } : { at: new Date(at).toISOString() }),
      // Only what changed: a host keeps the rest, and an older one never sees either.
      ...(cron !== undefined && when.limit !== trigger?.limit && { limit: when.limit ?? null }),
      ...(cron !== undefined && when.until !== trigger?.until && { until: when.until ?? null }),
    }) };
  };
  const save = async (enabled = proposal || (trigger?.enabled ?? true)) => {
    if (blocked) {
      if (!prompt.trim()) messageRef.current?.focus();
      else if (wrongWhen) whenRef.current?.focus();
      return;
    }
    setBusy(true);
    const { error: failure, saved } = await send(enabled);
    setBusy(false);
    setError(failure);
    if (failure) return;
    forgetTriggerDraft(place, trigger?.id ?? NEW_TRIGGER);
    if (saved?.link) showLink(saved.link, enabled);
    else onDone();
  };
  const showLink = (link: SessionWebhookLink, on: boolean) => { if (webhook) onOnce({ secret: '', connect: { from: webhook.from, name: name.trim() || triggerNameFrom(prompt), link, paused: !on } }); };

  /** The When box and the webhook box take each other's place, and the new one the focus. */
  const [swapped, setSwapped] = useState(false);
  const pickWebhook = (from: 'github' | 'signed') => {
    setSwapped(true);
    change({ webhook: NEW_WEBHOOK[from], ...(from === 'github' && !name.trim() && { name: CI_RECIPE.name }), ...(from === 'github' && !prompt.trim() && { prompt: CI_RECIPE.prompt }) });
  };
  const pickTime = () => {
    onOnce({ secret: '' });
    change({ webhook: null, ...(name === CI_RECIPE.name && { name: '' }), ...(prompt === CI_RECIPE.prompt && { prompt: '' }) });
  };

  const onEnterSaves = (event: KeyboardEvent) => {
    // With another key held it is a new line, or a shortcut such as Expand's. What an agent set is turned on only by its button.
    if (proposal || event.key !== 'Enter' || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || isImeComposing(event)) return;
    event.preventDefault();
    void save();
  };
  const onMessageKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(event) || composer.keyDown(event)) return;
    onEnterSaves(event);
  };
  // On What to keep, Esc is Back. Read before the dialog, which would close on it.
  useEffect(() => {
    if (!typed.keeping) return;
    const back = (event: globalThis.KeyboardEvent) => {
      // While Pane asks about leaving, Esc answers that.
      if (event.key !== 'Escape' || event.defaultPrevented || useTriggerSheet.getState().leaving) return;
      event.stopPropagation();
      if (isImeComposing({ nativeEvent: event, keyCode: event.keyCode })) return;
      event.preventDefault();
      draft.keeping = false;
      setTyped(current => ({ ...current, keeping: false }));
    };
    window.addEventListener('keydown', back, true);
    return () => window.removeEventListener('keydown', back, true);
  }, [typed.keeping, draft]);
  const type = (words: string) => { when.type(words); setError(null); whenRef.current?.focus(); };
  const suggest = ({ label, words }: Suggestion) => <button key={label} type="button" className="needs-full-access font-medium text-text-primary hover:underline" onClick={() => type(words)}>{label}</button>;
  /** Adds a way to stop to what is typed. */
  const addStop = (label: string, words: string) => <button key={label} type="button" className={CHIP} onClick={() => type(`${when.text.trim()}${words}`.replace(/^[, ]+/, ''))}>{label}</button>;
  // In the dialog these keys are the dialog's own; over the main area Pane's shortcut takes them.
  const onExpandKey = (event: KeyboardEvent) => {
    const toggle = effectiveCatalogChord('toggle-expand-tab');
    if (expanded || !toggle || chordForEvent(event.nativeEvent) !== toggle) return;
    event.preventDefault();
    event.stopPropagation();
    void toggleExpandedTab(TRIGGER_EXPAND_ID);
  };
  const note = zoneNote(place, zone);
  const runs = trigger?.runs ?? [];

  if (typed.keeping) {
    return (
      <>
        <TriggerHeader title="What to keep" of={name.trim() || triggerNameFrom(prompt)} backLabel="Back to the trigger" expanded={expanded} onBack={() => change({ keeping: false })} onClose={onClose} />
        <ModalBody className="flex flex-col gap-4 pb-1 pt-1" data-testid="trigger-keep">
          <p id="trigger-keep-help" className="text-sm text-text-secondary">Before each run, {agent} shortens the conversation so far. Say what it must not lose. Leave it empty and {agent} decides.</p>
          <Textarea aria-label="What to keep" aria-describedby="trigger-keep-help" className="h-[min(26rem,50vh)] resize-none text-sm" value={compactMessage} readOnly={locked} fullWidth autoFocus onChange={event => change({ compactMessage: event.target.value })} />
        </ModalBody>
        <div className="flex flex-shrink-0 justify-end px-6 pb-5 pt-3"><Button size="sm" onClick={() => change({ keeping: false })}>Done</Button></div>
      </>
    );
  }

  const repeats = when.reading?.cron !== undefined;
  // The webhook box doesn't change when it stops, only an agent or `runpane` does.
  const { limit, until }: TriggerStops = webhook ? trigger ?? {} : when;
  const progress = trigger?.sentRuns && limit !== undefined ? triggerProgressText({ limit, sentRuns: trigger.sentRuns }, agent) : '';
  const actions = (
    <div className={cn('needs-full-access flex flex-shrink-0 items-center justify-between gap-3', expanded ? 'mt-auto' : 'px-6 pb-5 pt-3')}>
      {confirmingDelete && trigger ? (
        <div className="flex items-center gap-2">
          <span className="text-sm text-text-secondary">Delete this trigger{runs.length ? ' and its runs' : ''}?</span>
          <Button size="sm" variant="danger" autoFocus disabled={busy} onClick={() => void deleteTrigger(place, trigger.id).then(failure => { setError(failure); if (!failure) { forgetTriggerDraft(place, trigger.id); onDone(); } })}>Delete</Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmingDelete(false)}>Keep</Button>
        </div>
      ) : (
        <>
          {trigger ? <Button size="sm" variant="ghost" className="-ml-button-x-sm text-status-error" onClick={() => setConfirmingDelete(true)}>Delete</Button> : <span />}
          {!locked && <Button size="sm" disabled={blocked} onClick={() => void save()}>{proposal ? 'Turn on' : trigger ? 'Save' : webhook ? 'Create address' : 'Schedule'}</Button>}
        </>
      )}
    </div>
  );

  return (
    <div className="contents" onKeyDownCapture={onExpandKey}>
      <TriggerHeader title={trigger ? 'Edit trigger' : 'New trigger'} of={session.name} expandable expanded={expanded} onBack={onBack} onClose={onClose} />
      <ModalBody className={expanded ? 'grid content-start gap-x-12 gap-y-4 pt-2 min-[1100px]:grid-cols-[minmax(0,1fr)_21.5rem] min-[1100px]:content-stretch' : 'flex flex-col gap-4 pb-1 pt-2'} data-testid="trigger-form">
        <div className={expanded ? 'flex flex-col gap-4' : 'contents'}>
          {trigger && isStopped(trigger) ? (
            <div className="flex items-start gap-2 text-[13px] leading-5 text-text-primary" data-testid="trigger-stopped">
              <CircleStop className="mt-0.5 h-4 w-4 flex-shrink-0 text-text-tertiary" aria-hidden="true" />
              <span className="min-w-0 flex-1">{stoppedText(trigger, agent, now, zone ?? undefined)}</span>
              <button type="button" disabled={blocked} className="needs-full-access flex-shrink-0 text-text-secondary enabled:hover:text-text-primary enabled:hover:underline disabled:opacity-50" onClick={() => void save(true)}>Start again</button>
            </div>
          ) : trigger && triggerFailed(trigger) && (
            <div role="note" className="flex items-start gap-2 text-[13px] leading-5 text-text-primary">
              <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0 text-status-warning" aria-hidden="true" />
              <span className="min-w-0 flex-1">{didNotRunText(trigger, now, zone ?? undefined)}</span>
              <button type="button" className="needs-full-access flex-shrink-0 text-text-secondary hover:text-text-primary hover:underline" onClick={() => void runTrigger(place, trigger.id).then(setError)}>Run again</button>
            </div>
          )}
          {trigger?.setBy?.by === 'agent' && <p className="-mt-1 text-[13px]"><SetByAgent trigger={trigger} now={now} zone={zone ?? undefined} /></p>}

          {locked && <p role="note" className="-mt-1 text-[13px] text-text-secondary">{WEBHOOKS_ELSEWHERE}</p>}

          <Input label="Name" value={name} readOnly={locked} onChange={event => { change({ name: event.target.value }); setError(null); }} onKeyDown={onEnterSaves} placeholder={prompt.trim() ? triggerNameFrom(prompt) : 'Named from the message'} maxLength={TRIGGER_NAME_MAX_LENGTH} fullWidth autoFocus={!trigger} className="h-9 text-sm" />

          <div className={cn('flex flex-col gap-1.5', expanded && 'min-h-64 flex-1')}>
            <label htmlFor="trigger-message" className="text-label font-medium text-text-primary">Message</label>
            <div className={cn('session-goal relative', expanded && 'flex-1 [&>div:has(>textarea)]:h-full')}>
              <ComposerHighlight input={messageRef} text={prompt} marks={composer.marks} className="session-goal-text w-full rounded-input border px-input-x py-input-y text-sm" />
              <Textarea ref={messageRef} id="trigger-message" data-testid="trigger-message" className={cn('session-goal-text resize-none overflow-y-auto text-sm', expanded && 'h-full')} {...composer.inputProps} value={prompt} readOnly={locked} rows={6} fullWidth autoFocus={trigger !== undefined}
                placeholder={`What to tell ${agent}. @ for files and Sessions, / for skills.`}
                style={expanded ? undefined : { maxHeight: MESSAGE_MAX_HEIGHT }}
                onChange={event => { composer.changed(event.currentTarget, 'inputType' in event.nativeEvent && event.nativeEvent.inputType === 'insertFromPaste'); setPrompt(event.currentTarget.value); setError(null); }}
                onSelect={event => composer.caretMoved(event.currentTarget)}
                onBlur={() => composer.dismiss()}
                onKeyDown={onMessageKey} />
              {composer.menu && <DialogComposerMenu input={messageRef} id={composer.listId} menu={composer.menu} active={composer.active} onHover={composer.hover} onPick={composer.pick} />}
            </div>
          </div>
        </div>

        <div className={expanded ? 'flex flex-col gap-4' : 'contents'}>
          {typed.webhook ? (
            <WebhookBox draft={typed.webhook} agent={agent} secret={typesSecret ? secret : undefined} readOnly={locked} autoFocus={swapped} inputRef={whenRef} onKeyDown={onEnterSaves}
              onChange={next => { change({ webhook: next }); setError(null); }} onSecret={next => { onOnce({ secret: next }); setError(null); }} onUseTime={trigger ? undefined : pickTime} />
          ) : <div className="flex flex-col gap-2">
            <label htmlFor="trigger-when" className="text-label font-medium text-text-primary">When</label>
            <Input ref={whenRef} id="trigger-when" value={when.text} autoFocus={swapped} fullWidth className="h-9 text-sm" autoComplete="off" spellCheck={false} aria-describedby="trigger-when-reading"
              placeholder={when.reading ? 'Type here to change it' : 'Say it in plain words'}
              onChange={event => { when.type(event.target.value); setError(null); }} onKeyDown={onEnterSaves} />
            {/* At least one line, so the dialog doesn't jump as words turn into a time. */}
            <div id="trigger-when-reading" className="flex min-h-6 flex-col gap-1.5 text-sm text-text-secondary" aria-live="polite" data-testid="trigger-when-reading">
              {when.reading ? (
                <p className="flex items-start gap-2">
                  <CalendarClock className="mt-0.5 h-4 w-4 flex-shrink-0 text-text-tertiary" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="text-text-primary">{triggerWhenText(when.reading, zone ?? undefined)}</span>
                    {trigger && !trigger.enabled ? !trigger.stopped && ' · paused' : when.reading.at !== undefined
                      ? when.reading.at > now && ` · ${sessionWhenIn(when.reading.at, now)}`
                      : preview?.ok && nextText(preview.nextRunsAtMs, now, zone ?? undefined, when.other !== undefined)}
                  </span>
                  {when.other && <button type="button" className="flex-shrink-0 hover:text-text-primary hover:underline" onClick={when.takeOther}>or {otherText(when.other, now, zone ?? undefined)}</button>}
                </p>
              ) : when.problem ? (
                <p>{when.problem} Try {when.suggestions?.map((suggestion, index) => <span key={suggestion.label}>{index > 0 && ' or '}{suggest(suggestion)}</span>)}.</p>
              ) : (
                <p className="flex flex-wrap gap-1.5">
                  {EXAMPLES.map(words => <button key={words} type="button" onClick={() => type(words)} className={CHIP}>{words}</button>)}
                  {!trigger && setsUpWebhooks && WEBHOOK_EXAMPLES.map(([words, from]) => <button key={words} type="button" onClick={() => pickWebhook(from)} className={CHIP}>{words}</button>)}
                </p>
              )}
              {repeats && (
                <p className="flex items-start gap-2" data-testid="trigger-stops">
                  <CircleStop className={cn('h-4 w-4 flex-shrink-0 text-text-tertiary', when.until === undefined ? 'mt-[5px]' : 'mt-0.5')} aria-hidden="true" />
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                    <span><span className="text-text-primary">{triggerStopsText(when, agent)}</span>{progress && ` · ${progress}`}</span>
                    {when.until === undefined && (when.limit === undefined
                      ? <>{addStop('4 times', ', 4 times')}{addStop('until it’s done', ` until ${TRIGGER_DONE}`)}</>
                      : addStop('or until it’s done', `, until ${TRIGGER_DONE}`))}
                  </span>
                </p>
              )}
              {hostTooOld && <p role="alert" className="text-status-error">The computer that runs this Session has an older Pane, which can’t stop a trigger by itself. Update Pane there first.</p>}
              {preview?.ok === false && <p className="text-status-error">{triggerScheduleError(preview.error)}</p>}
              {note && <p>{note}</p>}
            </div>
          </div>}
          {webhook && (limit !== undefined || until !== undefined) && (
            <p className="flex items-start gap-2 text-sm" data-testid="trigger-stops">
              <CircleStop className="mt-0.5 h-4 w-4 flex-shrink-0 text-text-tertiary" aria-hidden="true" />
              <span className="text-text-secondary"><span className="text-text-primary">{triggerStopsText({ limit, until }, agent)}</span>{progress && ` · ${progress}`}</span>
            </p>
          )}
          {hasAddress && trigger?.webhook && (
            <SavedAddress place={place} id={trigger.id} from={trigger.webhook.from} on={trigger.enabled} status={status} secret={secret} blocked={blocked} onSecret={next => onOnce({ secret: next })} onError={setError} onLink={link => showLink(link, trigger.enabled)} onTurnOn={() => void save(true)} />
          )}

          {canCompact && (
            <div className="flex items-center justify-between gap-3 text-sm">
              <Checkbox label="Compact the conversation first" checked={compact} disabled={locked} onChange={event => change({ compact: event.target.checked })} />
              {compact && agentCompactsWithMessage(session.agent) && (
                <button type="button" onClick={() => change({ keeping: true })} className="flex flex-shrink-0 items-center gap-1 rounded text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
                  What to keep<ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          {runs.length > 0 && <RunsFold runs={runs} zone={zone ?? undefined} />}
          {hasAddress && <CallsFold calls={status?.calls} zone={zone ?? undefined} />}
          {error && <p role="alert" className="text-sm text-status-error">{error}</p>}
          {expanded && actions}
        </div>
      </ModalBody>
      {!expanded && actions}
    </div>
  );
}

/** Words to type instead, and what its button says. */
interface Suggestion { label: string; words: string }

interface WhenBox extends TriggerStops {
  text: string;
  type: (words: string) => void;
  reading: TriggerWhen | null;
  /** Another way to read the time, and the button that takes it. */
  other?: TriggerWhen;
  takeOther?: () => void;
  /** Why there is no reading, and what to type instead. */
  problem?: string;
  suggestions?: Suggestion[];
}

/**
 * The When box: its text, and what Pane understood of when it runs and when it stops. A saved trigger opens
 * with the words for its own time or schedule and keeps it exactly until those words change; one the words
 * can't say opens with only when it stops.
 */
function useWhen({ when: typed, alternate }: TriggerDraft, change: (fields: Partial<TriggerDraft>) => void, trigger: SessionTrigger | undefined, zone: string | null | undefined, now: number): WhenBox {
  const morningMinutes = useConfigStore(state => state.config?.snoozeMorningMinutes) ?? DEFAULT_MORNING_MINUTES;
  const saved: TriggerWhen | null = !trigger ? null : trigger.cron !== undefined ? { cron: trigger.cron } : trigger.at !== undefined ? { at: Date.parse(trigger.at) } : null;
  const savedWords = (saved && triggerWhenWords(saved, zone ?? undefined)) ?? '';
  const untouched = withStops(savedWords, trigger ?? {});
  const text = typed ?? untouched;
  // Typed back to what it was, nothing changed.
  const box = { text, type: (words: string) => change({ when: words === untouched ? null : words, alternate: 0 }) };
  if (!text.trim()) return { ...box, reading: savedWords ? null : saved };
  const { when, problem: stopProblem, ...stops } = readTriggerStops(text);
  const refused = (problem: string, suggestions: Suggestion[]) => ({ ...box, reading: null, problem, suggestions });
  if (stopProblem) {
    const [problem, ...ways] = STOP_PROBLEMS[stopProblem];
    return refused(problem, ways.map((way: TriggerStops) => ({ label: withStops('', way).replace("'", '’'), words: withStops(when, { limit: stops.limit, ...way }) })));
  }
  if (saved && (!when || when === savedWords)) return saved.at !== undefined && triggerStopsWords(stops) ? once() : { ...box, ...stops, reading: saved };
  const result = readTriggerWhen(when, { now, zone: zone ?? undefined, morningMinutes });
  if ('problem' in result) {
    const [problem, ...times] = TIME_PROBLEMS[result.problem];
    return refused(problem, times.map(words => ({ label: words, words })));
  }
  const { readings } = result;
  const count = readings.length;
  const reading = readings[alternate % count] ?? readings[0];
  if (reading.at !== undefined && triggerStopsWords(stops)) return once();
  return {
    ...box, ...stops, reading,
    other: count > 1 ? readings[(alternate + 1) % count] : undefined, takeOther: () => change({ alternate: (alternate + 1) % count }),
  };

  function once() {
    return refused('That runs once, so it stops by itself.', [{ label: when, words: when }, { label: 'daily at 9', words: withStops('daily at 9', stops) }]);
  }
}

/** The words for a time and when it stops, as they are typed. */
function withStops(when: string, stops: TriggerStops): string {
  return `${when}${triggerStopsWords(stops)}`.replace(/^[, ]+/, '');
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

function RunsFold({ runs, zone }: { runs: SessionTrigger['runs']; zone: string | undefined }) {
  const [open, setOpen] = useState(false);
  return (
    <Fold label={runs.length === 1 ? 'Last run' : `Last ${runs.length} runs`} open={open} onToggle={() => setOpen(!open)}>
      <ul className="flex flex-col gap-1 text-sm">
        {runs.map(run => <FoldLine key={`${run.at}-${run.status}`} dot={RUN_CLASS[run.status]} at={run.at} zone={zone}>{run.detail}</FoldLine>)}
      </ul>
    </Fold>
  );
}

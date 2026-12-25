import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { agentLabel } from '../../../../shared/agents';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { activeTriggers, triggerFailed, triggerUnseen, type SessionTrigger, type SessionTriggerStopped } from '../../../../shared/types/sessionTrigger';
import type { SessionWebhookLink } from '../../../../shared/types/sessionWebhook';
import { sessionWhenExact, sessionWhenIn } from '../../../../shared/utils/sessionWhen';
import { triggerProgressText } from '../../../../shared/utils/triggerStops';
import { useCoveredMainArea, useLeaveMainAreaPage } from '../../hooks/useMainAreaPage';
import { collapseExpandedTab, isExpandedTab, useIsExpanded } from '../../stores/expandedTabStore';
import { cn } from '../../utils/cn';
import { preventComposerMenuEscape } from '../chatTab/useComposerMenu';
import { ConfirmDialog } from '../ConfirmDialog';
import { Button } from '../ui/Button';
import { Modal, ModalBody } from '../ui/Modal';
import { Toggle } from '../ui/Toggle';
import { TriggerForm } from './TriggerForm';
import { SetByAgent, TriggerHeader } from './TriggerParts';
import { ConnectWebhook } from './WebhookParts';
import {
  CUSTOM_SCHEDULE, NEW_TRIGGER, TRIGGER_EXPAND_ID, WEBHOOKS_ELSEWHERE, didNotRunText, isProposal, isStopped, offText, runTrigger, seeTrigger, setTriggerOn, stoppedText, triggerCount, triggerWhenText,
  useNow, usePlaceReadOnly, usePlacedSession, useSetsUpWebhooks, useTriggerHost, useTriggerSheet, waitingText, zoneNote, type TriggerOnce, type TriggerPlace,
} from './triggerView';

/** A Session's triggers: the list, and one of them, new or changed, in its place. One trigger can expand over the main area. */
export function TriggerSheet() {
  const request = useTriggerSheet(state => state.request);
  const leaving = useTriggerSheet(state => state.leaving);
  const { open, close, leave, keepEditing } = useTriggerSheet.getState();
  const session = usePlacedSession(request);
  const readOnly = usePlaceReadOnly(request);
  // Archived or deleted, here or on another device, while open.
  const gone = request !== null && !session;
  useEffect(() => { if (gone) close(); }, [gone, close]);
  // Only one trigger expands: with the list back, or the dialog closed, nothing is left expanded.
  const onForm = !gone && request !== null && (request.triggerId === NEW_TRIGGER || session?.triggers?.some(trigger => trigger.id === request.triggerId) === true);
  const expanded = useIsExpanded(TRIGGER_EXPAND_ID) && onForm;
  useEffect(() => { if (!onForm && isExpandedTab(TRIGGER_EXPAND_ID)) collapseExpandedTab(); }, [onForm]);
  const shut = () => leave(close);
  // Kept while the dialog and the main area swap; leaving what is open, or a call answered after that, drops it.
  const [once, setOnce] = useState<TriggerOnce & { of: typeof request }>({ of: request, secret: '', connect: null });
  if (once.of !== request) setOnce({ of: request, secret: '', connect: null });
  // The question takes focus just before Radix hands it Esc, so one pressed at once still comes here.
  const onEscapeKeyDown = (event: KeyboardEvent) => {
    if (useTriggerSheet.getState().leaving) { event.preventDefault(); keepEditing(); }
    else preventComposerMenuEscape(event);
  };
  const content = request && session && <div className="contents" data-host-access={readOnly ? 'read' : undefined}><Triggers key={`${request.machineId ?? ''} ${request.sessionId}`} session={session} place={{ sessionId: request.sessionId, machineId: request.machineId }}
    shown={request.triggerId} expanded={expanded} once={once} onOnce={fields => setOnce(current => current.of === request ? { ...current, ...fields } : current)} onShow={triggerId => open({ ...request, triggerId })} onBack={() => leave(() => open({ ...request, triggerId: null }))} onClose={shut} /></div>;
  return (
    <>
      <Modal isOpen={request !== null && !gone && !expanded} onClose={shut} size="lg" showCloseButton={false} onEscapeKeyDown={onEscapeKeyDown}>
        {!expanded && content}
      </Modal>
      {expanded && <ExpandedTrigger onLeave={shut}>{content}</ExpandedTrigger>}
      <ConfirmDialog isOpen={leaving !== null} onClose={keepEditing} onConfirm={() => leaving?.()} focusCancel
        title={request?.triggerId === NEW_TRIGGER ? 'Discard this trigger?' : 'Discard your changes?'}
        message="What you typed here isn’t saved."
        cancelText="Keep editing" confirmText="Discard" />
    </>
  );
}

/** One trigger over the main area, beside the sidebar. Going somewhere else closes it, once nothing typed would be lost. */
function ExpandedTrigger({ onLeave, children }: { onLeave: () => void; children: ReactNode }) {
  const host = useCoveredMainArea();
  useLeaveMainAreaPage({ onClose: onLeave });
  return host && createPortal(<div role="region" aria-label="Trigger, expanded" data-testid="trigger-expanded" className="absolute inset-0 z-20 flex flex-col bg-bg-primary">{children}</div>, host);
}

function Triggers({ session, place, shown, expanded, once, onOnce, onShow, onBack, onClose }: { session: OrchestrationSessionSummary; place: TriggerPlace; shown: string | null; expanded: boolean; once: TriggerOnce; onOnce: (fields: Partial<TriggerOnce>) => void; onShow: (triggerId: string | null) => void; onBack: () => void; onClose: () => void }) {
  const host = useTriggerHost(place);
  /** Where focus lands when the list is back: the row that was open. */
  const [last, setLast] = useState<string | null>(null);
  const trigger = session.triggers?.find(item => item.id === shown);
  const show = (triggerId: string) => { setLast(triggerId); onShow(triggerId); };
  if (once.connect) return <ConnectWebhook connect={once.connect} expanded={expanded} onDone={() => onShow(null)} onClose={onClose} />;
  // One that was sent or deleted while it was open leaves the list in its place.
  if (trigger || shown === NEW_TRIGGER) {
    return <TriggerForm key={shown} session={session} place={place} trigger={trigger} host={host} expanded={expanded} secret={once.secret} onOnce={onOnce} onBack={!expanded && triggerCount(session) > 0 ? onBack : undefined} onDone={() => onShow(null)} onClose={onClose} />;
  }
  return <TriggerList session={session} place={place} zone={host?.zone} last={last} onOnce={onOnce} onShow={show} onClose={onClose} />;
}

function TriggerList({ session, place, zone, last, onOnce, onShow, onClose }: { session: OrchestrationSessionSummary; place: TriggerPlace; zone: string | undefined; last: string | null; onOnce: (fields: Partial<TriggerOnce>) => void; onShow: (triggerId: string) => void; onClose: () => void }) {
  const now = useNow();
  const [error, setError] = useState<string | null>(null);
  const triggers = session.triggers ?? [];
  const active = activeTriggers(triggers);
  const stopped = triggers.filter(isStopped);
  const agent = agentLabel(session.agent);
  const [unfolded, setUnfolded] = useState(() => stopped.some(trigger => trigger.id === last));
  const FoldChevron = unfolded ? ChevronDown : ChevronRight;
  const note = zoneNote(place, zone);
  const focused = last === NEW_TRIGGER || triggers.some(trigger => trigger.id === last) ? last : active[0]?.id ?? NEW_TRIGGER;
  // A webhook whose Session moved here gets a new address and secret as it is turned on.
  const onLink = (trigger: SessionTrigger, link: SessionWebhookLink) => { if (trigger.webhook) onOnce({ connect: { from: trigger.webhook.from, name: trigger.name, link } }); };
  // Opening the list is seeing what the agent set: the bolt turns gray.
  const unseenIds = triggers.filter(trigger => triggerUnseen(trigger, session.openedAt)).map(trigger => trigger.id).join(',');
  useEffect(() => {
    if (!unseenIds) return;
    for (const id of unseenIds.split(',')) void seeTrigger(place, id);
  }, [unseenIds, place.sessionId, place.machineId]); // oxlint-disable-line react-hooks/exhaustive-deps -- `place` is rebuilt each render.
  return (
    <>
      <TriggerHeader title="Triggers" of={session.name} onClose={onClose} />
      <ModalBody className="px-0 py-0" data-testid="trigger-list">
        {note && <p className="px-6 pb-2.5 text-sm text-text-secondary">{note}</p>}
        <ul className="divide-y divide-border-primary">
          {active.map(trigger => (
            <TriggerRow key={trigger.id} place={place} trigger={trigger} agent={agent} now={now} zone={zone} autoFocus={trigger.id === focused} onOpen={() => onShow(trigger.id)} onLink={link => onLink(trigger, link)} onError={setError} />
          ))}
          {session.checkBack && (
            <li className="px-6 py-3 text-[13px] leading-[19px] text-text-secondary" data-testid="trigger-check-back">
              <p className="text-sm font-medium text-text-primary">Claude checks back by itself</p>
              <p>{sessionWhenExact(Date.parse(session.checkBack.at), now, zone)} · {sessionWhenIn(Date.parse(session.checkBack.at), now)}</p>
              {session.checkBack.reason && <p>{session.checkBack.reason}</p>}
              <p className="text-text-tertiary">Pane can’t cancel it. Ask Claude in the chat if you don’t want it.</p>
            </li>
          )}
          {stopped.length > 0 && (
            <li>
              <button type="button" aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)} className="flex w-full items-center gap-1.5 px-6 py-3 text-left text-sm text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive">
                <FoldChevron className="h-3.5 w-3.5 text-text-tertiary" aria-hidden="true" />{stopped.length} stopped
              </button>
            </li>
          )}
          {unfolded && stopped.map(trigger => (
            <StoppedRow key={trigger.id} place={place} trigger={trigger} agent={agent} now={now} zone={zone} autoFocus={trigger.id === focused} onOpen={() => onShow(trigger.id)} onLink={link => onLink(trigger, link)} onError={setError} />
          ))}
        </ul>
      </ModalBody>
      {error && <p role="alert" className="border-t border-border-primary px-6 py-3 text-sm text-status-error">{error}</p>}
      <button type="button" autoFocus={focused === NEW_TRIGGER} onClick={() => onShow(NEW_TRIGGER)}
        className={cn(
          'needs-full-access flex w-full flex-shrink-0 items-center gap-2 border-border-primary px-6 py-3 text-left text-sm text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive',
          triggerCount(session) > 0 && 'border-t',
        )}>
        <Plus className="h-4 w-4" aria-hidden="true" />New trigger
      </button>
    </>
  );
}

const ROW_BUTTON = 'block w-full px-6 py-3 text-left text-[13px] leading-[19px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive';

/** One that stopped by itself: why, and Start again. */
function StoppedRow({ place, trigger, agent, now, zone, autoFocus, onOpen, onLink, onError }: { place: TriggerPlace; trigger: SessionTrigger & { stopped: SessionTriggerStopped }; agent: string; now: number; zone: string | undefined; autoFocus: boolean; onOpen: () => void; onLink: (link: SessionWebhookLink) => void; onError: (error: string | null) => void }) {
  // What an agent proposed is turned on from its form, also after the agent stopped it.
  const review = isProposal(trigger);
  return (
    <li className="relative transition-colors hover:bg-surface-hover" data-testid="trigger-stopped-row">
      <button type="button" autoFocus={autoFocus} onClick={onOpen} className={ROW_BUTTON}>
        <span className="block truncate pr-32 text-sm font-medium text-text-tertiary">{trigger.name}</span>
        <span className="block pr-32 text-text-secondary">{stoppedText(trigger, agent, now, zone)}</span>
      </button>
      <button type="button" aria-label={`${review ? 'Review' : 'Start again'}: ${trigger.name}`} onClick={review ? onOpen : () => void setTriggerOn(place, trigger, true, onLink).then(onError)}
        className="needs-full-access absolute right-6 top-3 rounded text-[13px] leading-5 text-text-secondary hover:text-text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive">{review ? 'Review' : 'Start again'}</button>
    </li>
  );
}

function TriggerRow({ place, trigger, agent, now, zone, autoFocus, onOpen, onLink, onError }: { place: TriggerPlace; trigger: SessionTrigger; agent: string; now: number; zone: string | undefined; autoFocus: boolean; onOpen: () => void; onLink: (link: SessionWebhookLink) => void; onError: (error: string | null) => void }) {
  const failed = triggerFailed(trigger);
  const waiting = waitingText(trigger, now, zone);
  const words = triggerWhenText(trigger, zone);
  const progress = triggerProgressText(trigger, agent);
  // One time that has come and gone leaves nothing to pause; turning it back on would send it.
  const pausable = trigger.at === undefined || Date.parse(trigger.at) > now;
  // From elsewhere a webhook can only be paused.
  const setsUpWebhooks = useSetsUpWebhooks(place);
  const stuck = trigger.webhook !== undefined && !trigger.enabled && !setsUpWebhooks;
  // A run that waits for more calls can go at once.
  const onItsWay = trigger.waiting !== undefined && !(Date.parse(trigger.waiting.after ?? '') > now);
  return (
    <li className="group relative transition-colors hover:bg-surface-hover" data-testid="trigger-row">
      <button type="button" autoFocus={autoFocus} onClick={onOpen} className={ROW_BUTTON}>
        <span className={cn('block truncate pr-32 text-sm font-medium', trigger.enabled ? 'text-text-primary' : 'text-text-tertiary')}>{trigger.name}</span>
        <span className={cn('block pr-32', trigger.enabled ? 'text-text-secondary' : 'text-text-tertiary')}>
          {words}{progress && ` · ${progress}`}{waiting ? ` · ${waiting}` : !trigger.enabled ? ` · ${offText(trigger)}` : words === CUSTOM_SCHEDULE && trigger.nextRunAt ? `, next ${sessionWhenExact(Date.parse(trigger.nextRunAt), now, zone)}` : ''}
        </span>
        {failed && <span className="mt-0.5 block text-status-warning-on-tint">{didNotRunText(trigger, now, zone)}</span>}
        <SetByAgent trigger={trigger} now={now} zone={zone} />
      </button>
      <span className="needs-full-access absolute right-6 top-3 flex h-5 items-center gap-3">
        <button type="button" disabled={onItsWay} aria-label={`${failed ? 'Run again' : 'Run now'}: ${trigger.name}`} onClick={() => void runTrigger(place, trigger.id).then(onError)}
          className={cn(
            'rounded text-[13px] text-text-secondary transition-opacity enabled:hover:text-text-primary enabled:hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive disabled:opacity-50',
            !failed && 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 disabled:group-hover:opacity-50 [@media(hover:none)]:opacity-100',
          )}>
          {failed ? 'Run again' : 'Run now'}
        </button>
        {isProposal(trigger) ? <Button size="sm" variant="secondary" className="py-0.5 text-[13px] group-hover:bg-bg-primary" aria-label={`Review: ${trigger.name}`} onClick={onOpen}>Review</Button>
          : pausable && <Toggle size="sm" checked={trigger.enabled} disabled={stuck} title={stuck ? WEBHOOKS_ELSEWHERE : undefined} aria-label={`${trigger.name} is on`} className="focus:ring-0 focus:ring-offset-0 focus-visible:ring-2" onChange={enabled => void setTriggerOn(place, trigger, enabled, onLink).then(onError)} />}
      </span>
    </li>
  );
}

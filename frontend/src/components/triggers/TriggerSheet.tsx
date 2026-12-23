import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { triggerFailed, triggerUnseen, type SessionTrigger } from '../../../../shared/types/sessionTrigger';
import { sessionWhenExact, sessionWhenIn } from '../../../../shared/utils/sessionWhen';
import { cn } from '../../utils/cn';
import { preventComposerMenuEscape } from '../chatTab/useComposerMenu';
import { Modal, ModalBody } from '../ui/Modal';
import { Toggle } from '../ui/Toggle';
import { TriggerForm } from './TriggerForm';
import { SetByAgent, TriggerHeader } from './TriggerParts';
import {
  CUSTOM_SCHEDULE, NEW_TRIGGER, didNotRunText, runTrigger, seeTrigger, setTriggerOn, triggerCount, triggerWhenText, useHostZone, useNow, usePlaceReadOnly, usePlacedSession, useTriggerSheet, waitingText, zoneNote,
  type TriggerPlace,
} from './triggerView';

/** A Session's triggers: the list, and one of them, new or changed, in its place. */
export function TriggerSheet() {
  const request = useTriggerSheet(state => state.request);
  const { open, close } = useTriggerSheet.getState();
  const session = usePlacedSession(request);
  const readOnly = usePlaceReadOnly(request);
  // Archived or deleted, here or on another device, while open.
  const gone = request !== null && !session;
  useEffect(() => { if (gone) close(); }, [gone, close]);
  return (
    <Modal isOpen={request !== null && !gone} onClose={close} showCloseButton={false} onEscapeKeyDown={preventComposerMenuEscape}>
      {request && session && <div className="contents" data-host-access={readOnly ? 'read' : undefined}><Triggers key={`${request.machineId ?? ''} ${request.sessionId}`} session={session} place={{ sessionId: request.sessionId, machineId: request.machineId }}
        shown={request.triggerId} onShow={triggerId => open({ ...request, triggerId })} onClose={close} /></div>}
    </Modal>
  );
}

function Triggers({ session, place, shown, onShow, onClose }: { session: OrchestrationSessionSummary; place: TriggerPlace; shown: string | null; onShow: (triggerId: string | null) => void; onClose: () => void }) {
  const zone = useHostZone(place);
  /** Where focus lands when the list is back: the row that was open. */
  const [last, setLast] = useState<string | null>(null);
  const trigger = session.triggers?.find(item => item.id === shown);
  const show = (triggerId: string) => { setLast(triggerId); onShow(triggerId); };
  // One that was sent or deleted while it was open leaves the list in its place.
  if (trigger || shown === NEW_TRIGGER) {
    return <TriggerForm key={shown} session={session} place={place} trigger={trigger} zone={zone} onBack={triggerCount(session) > 0 ? () => onShow(null) : undefined} onDone={() => onShow(null)} onClose={onClose} />;
  }
  return <TriggerList session={session} place={place} zone={zone ?? undefined} last={last} onShow={show} onClose={onClose} />;
}

function TriggerList({ session, place, zone, last, onShow, onClose }: { session: OrchestrationSessionSummary; place: TriggerPlace; zone: string | undefined; last: string | null; onShow: (triggerId: string) => void; onClose: () => void }) {
  const now = useNow();
  const [error, setError] = useState<string | null>(null);
  const triggers = session.triggers ?? [];
  const note = zoneNote(place, zone);
  const focused = last === NEW_TRIGGER || triggers.some(trigger => trigger.id === last) ? last : triggers[0]?.id ?? NEW_TRIGGER;
  // Opening the list is seeing what the agent set: the bolt turns gray.
  const unseenIds = triggers.filter(trigger => triggerUnseen(trigger, session.openedAt)).map(trigger => trigger.id).join(',');
  useEffect(() => {
    if (!unseenIds) return;
    for (const id of unseenIds.split(',')) void seeTrigger(place, id);
  }, [unseenIds, place.sessionId, place.machineId]); // oxlint-disable-line react-hooks/exhaustive-deps -- `place` is rebuilt each render.
  return (
    <>
      <TriggerHeader title="Triggers" session={session} onClose={onClose} />
      <ModalBody className="px-0 py-0" data-testid="trigger-list">
        {note && <p className="px-6 pb-2.5 text-sm text-text-secondary">{note}</p>}
        <ul className="divide-y divide-border-primary">
          {triggers.map(trigger => (
            <TriggerRow key={trigger.id} place={place} trigger={trigger} now={now} zone={zone} autoFocus={trigger.id === focused} onOpen={() => onShow(trigger.id)} onError={setError} />
          ))}
          {session.checkBack && (
            <li className="px-6 py-3 text-[13px] leading-[19px] text-text-secondary" data-testid="trigger-check-back">
              <p className="text-sm font-medium text-text-primary">Claude checks back by itself</p>
              <p>{sessionWhenExact(Date.parse(session.checkBack.at), now, zone)} · {sessionWhenIn(Date.parse(session.checkBack.at), now)}</p>
              {session.checkBack.reason && <p>{session.checkBack.reason}</p>}
              <p className="text-text-tertiary">Pane can’t cancel it. Ask Claude in the chat if you don’t want it.</p>
            </li>
          )}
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

function TriggerRow({ place, trigger, now, zone, autoFocus, onOpen, onError }: { place: TriggerPlace; trigger: SessionTrigger; now: number; zone: string | undefined; autoFocus: boolean; onOpen: () => void; onError: (error: string | null) => void }) {
  const failed = triggerFailed(trigger);
  const waiting = waitingText(trigger);
  const words = triggerWhenText(trigger, zone);
  // One time that has come and gone leaves nothing to pause; turning it back on would send it.
  const pausable = trigger.at === undefined || Date.parse(trigger.at) > now;
  return (
    <li className="group relative transition-colors hover:bg-surface-hover" data-testid="trigger-row">
      <button type="button" autoFocus={autoFocus} onClick={onOpen} className="block w-full px-6 py-3 text-left text-[13px] leading-[19px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive">
        <span className={cn('block truncate pr-32 text-sm font-medium', trigger.enabled ? 'text-text-primary' : 'text-text-tertiary')}>{trigger.name}</span>
        <span className={cn('block pr-32', trigger.enabled ? 'text-text-secondary' : 'text-text-tertiary')}>
          {words}{waiting ? ` · ${waiting}` : !trigger.enabled ? ' · paused' : words === CUSTOM_SCHEDULE && trigger.nextRunAt ? `, next ${sessionWhenExact(Date.parse(trigger.nextRunAt), now, zone)}` : ''}
        </span>
        {failed && <span className="mt-0.5 block text-status-warning-on-tint">{didNotRunText(trigger, now, zone)}</span>}
        <SetByAgent trigger={trigger} now={now} zone={zone} />
      </button>
      <span className="needs-full-access absolute right-6 top-3 flex h-5 items-center gap-3">
        <button type="button" disabled={trigger.waiting !== undefined} aria-label={`${failed ? 'Run again' : 'Run now'}: ${trigger.name}`} onClick={() => void runTrigger(place, trigger.id).then(onError)}
          className={cn(
            'rounded text-[13px] text-text-secondary transition-opacity enabled:hover:text-text-primary enabled:hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive disabled:opacity-50',
            !failed && 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 disabled:group-hover:opacity-50 [@media(hover:none)]:opacity-100',
          )}>
          {failed ? 'Run again' : 'Run now'}
        </button>
        {pausable && <Toggle size="sm" checked={trigger.enabled} aria-label={`${trigger.name} is on`} className="focus:ring-0 focus:ring-offset-0 focus-visible:ring-2" onChange={enabled => void setTriggerOn(place, trigger, enabled).then(onError)} />}
      </span>
    </li>
  );
}

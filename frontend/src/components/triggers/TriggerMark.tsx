import { useEffect, useState } from 'react';
import { Zap, ZapOff } from 'lucide-react';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { TRIGGER_KEPT_RUNS, triggerFailed, triggerUnseen, triggersPaused, type SessionTrigger } from '../../../../shared/types/sessionTrigger';
import { sessionWhenExact, sessionWhenIn, sessionWhenPast } from '../../../../shared/utils/sessionWhen';
import { cn } from '../../utils/cn';
import { PopoverButton } from '../terminal/TerminalPopover';
import { Tooltip } from '../ui/Tooltip';
import { RUN_CLASS, compactText, deleteTrigger, runTrigger, seeTrigger, setTriggerOn, useTriggerSheet, waitingText, type TriggerPlace } from './triggerView';

/** One line of the bolt's card: a trigger, or the Session's Claude checking back. */
type BoltItem =
  | { kind: 'trigger'; at: number; trigger: SessionTrigger }
  | { kind: 'check-back'; at: number; reason?: string };

/** What the bolt speaks for: triggers that didn't run first, then the soonest. */
function boltItems(session: OrchestrationSessionSummary): BoltItem[] {
  const items: BoltItem[] = (session.triggers ?? []).map(trigger => ({
    kind: 'trigger' as const, trigger,
    at: triggerFailed(trigger) ? -Infinity : Date.parse(trigger.waiting?.at ?? trigger.nextRunAt ?? '') || Infinity,
  }));
  if (session.checkBack) items.push({ kind: 'check-back', at: Date.parse(session.checkBack.at), reason: session.checkBack.reason });
  return items.sort((first, second) => first.at - second.at);
}

/** What a click on the bolt opens: its lead trigger. A one-time one has nothing more to show than its card, so the click changes it. */
function openLead(place: TriggerPlace, lead: BoltItem) {
  if (lead.kind === 'trigger') useTriggerSheet.getState().open({ ...place, triggerId: lead.trigger.id, editing: lead.trigger.at !== undefined });
}

/**
 * The one bolt on a Session's row while something will reach it at a time: its triggers, its Claude
 * checking back. Gray while waiting, slashed while every trigger is paused, amber when a trigger didn't run, solid blue for one an
 * agent set until the person points at it. Hover for the card; click to open the lead trigger. Where
 * the row's "…" takes its place, TriggerMenuItem has the same card. `machineId` names the Session's computer in All machines.
 */
export function TriggerMark({ session, machineId, className }: { session: OrchestrationSessionSummary; machineId?: string; className?: string }) {
  const items = boltItems(session);
  const lead = items[0];
  if (!lead) return null;
  const place: TriggerPlace = { sessionId: session.id, machineId };
  const triggers = session.triggers ?? [];
  const failed = triggers.some(triggerFailed);
  const unseen = triggers.some(trigger => triggerUnseen(trigger, session.openedAt));
  const paused = triggersPaused(session);
  const Bolt = paused ? ZapOff : Zap;
  const leadTrigger = lead.kind === 'trigger' ? lead.trigger : undefined;
  const label = !leadTrigger ? 'Claude checks back'
    : triggerFailed(leadTrigger) ? `Trigger ${leadTrigger.name} did not run`
      : `Trigger ${leadTrigger.name}: ${leadTrigger.nextRunAt ? sessionWhenExact(Date.parse(leadTrigger.nextRunAt), Date.now()) : 'paused'}`;
  return (
    <Tooltip content={<BoltCard session={session} place={place} items={items} />} side="bottom" interactive>
      {/* A span: the row around it is a button. Its Enter and Space stay here too. */}
      <span
        role="button"
        tabIndex={0}
        data-testid="session-trigger"
        data-state={failed ? 'failed' : unseen ? 'new' : 'waiting'}
        data-paused={paused || undefined}
        aria-label={unseen ? `${label}, set by the agent` : label}
        onClick={event => { event.stopPropagation(); openLead(place, lead); }}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          openLead(place, lead);
        }}
        className={cn(
          'inline-flex h-4 w-4 flex-shrink-0 cursor-pointer items-center justify-center rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive',
          failed ? 'text-status-warning' : unseen ? 'text-interactive' : 'text-text-tertiary hover:text-text-primary',
          className,
        )}
      >
        <Bolt className={cn('h-3.5 w-3.5', unseen && !failed && 'fill-current')} aria-hidden="true" />
      </span>
    </Tooltip>
  );
}

/** The bolt in the row's menu, while the row has one: its card beside the item, and its click. */
export function TriggerMenuItem({ session, machineId, onClose }: { session: OrchestrationSessionSummary; machineId?: string; onClose: () => void }) {
  const place: TriggerPlace = { sessionId: session.id, machineId };
  const items = boltItems(session);
  // Edit… and Change… in the card open the dialog, which takes over from the menu.
  useEffect(() => useTriggerSheet.subscribe(state => { if (state.request) onClose(); }), [onClose]);
  if (items.length === 0) return null;
  const Bolt = triggersPaused(session) ? ZapOff : Zap;
  return (
    <Tooltip content={<BoltCard session={session} place={place} items={items} />} side="right" interactive>
      <PopoverButton role="menuitem" onClick={() => openLead(place, items[0])}>
        <span className="flex items-center gap-2"><Bolt className="h-4 w-4" />Triggers</span>
      </PopoverButton>
    </Tooltip>
  );
}

function BoltCard({ session, place, items }: { session: OrchestrationSessionSummary; place: TriggerPlace; items: BoltItem[] }) {
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  // Pointing at the bolt is seeing what the agent set: its bolt turns gray.
  const unseenIds = (session.triggers ?? []).filter(trigger => triggerUnseen(trigger, session.openedAt)).map(trigger => trigger.id).join(',');
  useEffect(() => {
    if (!unseenIds) return;
    for (const id of unseenIds.split(',')) void seeTrigger(place, id);
  }, [unseenIds, place.sessionId, place.machineId]); // oxlint-disable-line react-hooks/exhaustive-deps -- `place` is rebuilt each render.
  return (
    <div className="flex max-h-[70vh] w-[280px] flex-col gap-3 overflow-y-auto py-1 text-left" data-testid="session-trigger-card" data-terminal-popover-submenu role="presentation" onClick={event => event.stopPropagation()}>
      {items.map((item, position) => (
        <div key={item.kind === 'trigger' ? item.trigger.id : item.kind} className={position > 0 ? 'border-t border-border-primary pt-3' : undefined}>
          {item.kind === 'trigger'
            ? item.trigger.at !== undefined
              ? <OnceItem session={session} place={place} trigger={item.trigger} now={now} onError={setError} />
              : <RepeatsItem session={session} place={place} trigger={item.trigger} now={now} onError={setError} />
            : (
              <>
                <Heading>Checks back</Heading>
                <When at={item.at} now={now} />
                <p className="mt-1.5 text-[13px] text-text-primary">Claude checks back by itself{item.reason ? <span className="block text-text-tertiary">{item.reason}</span> : null}</p>
                <p className="mt-1 text-[12px] text-text-tertiary">Pane can’t cancel it. Ask Claude in the chat if you don’t want it.</p>
              </>
            )}
        </div>
      ))}
      {error && <p role="alert" className="text-[12px] text-status-error">{error}</p>}
    </div>
  );
}

function Heading({ children, failed = false, agent = false }: { children: React.ReactNode; failed?: boolean; agent?: boolean }) {
  return (
    <p className={cn('flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em]', failed ? 'text-status-warning-on-tint' : 'text-text-tertiary')}>
      <Zap className={cn('h-3.5 w-3.5', agent && 'fill-current text-interactive')} aria-hidden="true" />{children}
    </p>
  );
}

function When({ at, now }: { at: number; now: number }) {
  return <p className="mt-1 text-[14px]"><span className="font-semibold text-text-primary">{sessionWhenExact(at, now)}</span> <span className="text-text-tertiary">{sessionWhenIn(at, now)}</span></p>;
}

/** "Claude scheduled this at 10:04 AM. The supplier said the file comes by 1 PM." */
function SetByAgent({ trigger, now }: { trigger: SessionTrigger; now: number }) {
  const setBy = trigger.setBy;
  if (setBy?.by !== 'agent') return null;
  return (
    <p className="mt-1.5 text-[13px] text-text-secondary" data-testid="trigger-set-by">
      <span className="font-semibold text-text-primary">{setBy.agent ?? 'The agent'} scheduled this</span> {sessionWhenPast(Date.parse(setBy.at), now)}.{setBy.why ? ` ${setBy.why}` : ''}
    </p>
  );
}

type ItemProps = { session: OrchestrationSessionSummary; place: TriggerPlace; trigger: SessionTrigger; now: number; onError: (error: string | null) => void };

function OnceItem({ place, trigger, now, onError }: ItemProps) {
  const failed = triggerFailed(trigger);
  const change = () => useTriggerSheet.getState().open({ ...place, triggerId: trigger.id, editing: true });
  return (
    <>
      <Heading failed={failed} agent={trigger.setBy?.by === 'agent'}>{failed ? 'Once · did not run' : 'Once'}</Heading>
      {trigger.waiting ? <p className="mt-1 text-[14px] font-semibold text-text-primary">{waitingText(trigger)}</p>
        : <When at={Date.parse(trigger.at!)} now={now} />}
      {failed && <p className="mt-1 text-[13px] text-text-primary">{trigger.runs[0].detail}</p>}
      <p className="mt-1.5 line-clamp-3 whitespace-pre-wrap text-[13px] text-text-secondary">“{trigger.prompt}”</p>
      <SetByAgent trigger={trigger} now={now} />
      <span className="needs-full-access mt-2 flex gap-4 text-[13px]">
        <button type="button" className="text-interactive hover:underline disabled:opacity-50" disabled={trigger.waiting !== undefined} onClick={() => void runTrigger(place, trigger.id).then(onError)}>{failed ? 'Send again' : 'Send now'}</button>
        <button type="button" className="text-interactive hover:underline" onClick={change}>Change…</button>
        <button type="button" className="text-text-secondary hover:text-status-error hover:underline" onClick={() => void deleteTrigger(place, trigger.id).then(onError)}>{failed ? 'Delete' : 'Cancel'}</button>
      </span>
    </>
  );
}

function RepeatsItem({ session, place, trigger, now, onError }: ItemProps) {
  const failed = triggerFailed(trigger);
  const compacts = compactText(trigger, session);
  const open = (editing: boolean) => useTriggerSheet.getState().open({ ...place, triggerId: trigger.id, editing });
  return (
    <>
      <Heading failed={failed} agent={trigger.setBy?.by === 'agent'}>{failed ? 'Repeats · did not run' : 'Repeats'}</Heading>
      <button type="button" onClick={() => open(false)} className="mt-1 block max-w-full truncate text-left text-[14px] font-semibold text-text-primary hover:underline">{trigger.name}</button>
      <p className="text-[13px] text-text-tertiary">{trigger.scheduleText}</p>
      {failed && <p className="mt-1.5 text-[13px] text-text-primary">{sessionWhenExact(Date.parse(trigger.runs[0].at), now)}: {trigger.runs[0].detail}</p>}
      <TriggerNext trigger={trigger} now={now} className="mt-1.5 text-[13px]" />
      <p className="mt-1.5 line-clamp-2 whitespace-pre-wrap text-[13px] text-text-secondary">“{trigger.prompt}”</p>
      {compacts && <p className="mt-1 line-clamp-2 text-[12px] text-text-tertiary">{compacts}</p>}
      <SetByAgent trigger={trigger} now={now} />
      <RunStrip trigger={trigger} />
      <span className="needs-full-access mt-2 flex gap-4 text-[13px] text-interactive">
        <button type="button" className="hover:underline disabled:opacity-50" disabled={trigger.waiting !== undefined} onClick={() => void runTrigger(place, trigger.id).then(onError)}>{failed ? 'Run again' : 'Run now'}</button>
        <button type="button" className="hover:underline" onClick={() => void setTriggerOn(place, trigger, !trigger.enabled).then(onError)}>{trigger.enabled ? 'Pause' : 'Resume'}</button>
        <button type="button" className="hover:underline" onClick={() => open(true)}>Edit…</button>
      </span>
    </>
  );
}

/** "Next Mon 8:00 AM in 4 d", what a due run waits for, or that it's paused. */
export function TriggerNext({ trigger, now, className }: { trigger: SessionTrigger; now: number; className?: string }) {
  const waiting = waitingText(trigger);
  const next = trigger.nextRunAt ? Date.parse(trigger.nextRunAt) : null;
  return (
    <p className={cn('text-text-tertiary', className)}>
      {waiting ? <span className="text-text-primary">{waiting}</span>
        : next === null ? 'Paused'
          : <>Next <span className="font-semibold text-text-primary">{sessionWhenExact(next, now)}</span> {sessionWhenIn(next, now)}</>}
    </p>
  );
}

/** The last ten runs as squares, newest on the right. */
function RunStrip({ trigger }: { trigger: SessionTrigger }) {
  const oldestFirst = [...trigger.runs].reverse();
  const summary = oldestFirst.length === 0 ? 'No runs yet' : `Last runs, oldest first: ${oldestFirst.map(run => run.status).join(', ')}`;
  return (
    <div className="mt-2 flex items-center gap-1" role="img" aria-label={summary}>
      {Array.from({ length: TRIGGER_KEPT_RUNS }, (_, index) => {
        const run = oldestFirst[index - (TRIGGER_KEPT_RUNS - oldestFirst.length)];
        return <span key={index} className={cn('h-3.5 w-3.5 rounded-sm', run ? RUN_CLASS[run.status] : 'border border-border-primary')} />;
      })}
      <span className="ml-1 text-[12px] text-text-tertiary">last 10 runs</span>
    </div>
  );
}

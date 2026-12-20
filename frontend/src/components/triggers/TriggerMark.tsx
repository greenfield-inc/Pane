import { useEffect, useState } from 'react';
import { Zap } from 'lucide-react';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { TRIGGER_KEPT_RUNS, leadTrigger, triggerFailed, type SessionTrigger } from '../../../../shared/types/sessionTrigger';
import { sessionWhenExact, sessionWhenIn } from '../../../../shared/utils/sessionWhen';
import { cn } from '../../utils/cn';
import { Tooltip } from '../ui/Tooltip';
import { RUN_CLASS, compactText, runTrigger, setTriggerOn, useTriggerSheet, waitingText } from './triggerView';

/** The bolt after a Session's name while it has triggers: hover for what and when, click to open one. `covered` is the copy
 *  a Session row's hover buttons hide once the row has focus, so Tab skips it for the one that shows. */
export function TriggerMark({ session, className, covered = false }: { session: OrchestrationSessionSummary; className?: string; covered?: boolean }) {
  const lead = leadTrigger(session.triggers ?? []);
  if (!session.triggers || !lead) return null;
  const failed = triggerFailed(lead);
  const when = failed ? 'did not run' : lead.nextRunAt ? `next run ${sessionWhenExact(Date.parse(lead.nextRunAt), Date.now())}` : 'paused';
  const open = () => useTriggerSheet.getState().open({ sessionId: session.id, triggerId: lead.id, editing: false });
  return (
    <Tooltip content={<TriggerCard session={session} triggers={session.triggers} />} side="bottom" interactive>
      {/* A span: the row around it is a button. Its Enter and Space stay here too. */}
      <span
        role="button"
        tabIndex={covered ? -1 : 0}
        data-testid="session-trigger"
        aria-label={`Trigger ${lead.name}: ${when}`}
        onClick={event => { event.stopPropagation(); open(); }}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          open();
        }}
        className={cn(
          'inline-flex h-4 w-4 flex-shrink-0 cursor-pointer items-center justify-center rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive',
          failed ? 'text-status-warning' : lead.nextRunAt || lead.waiting ? 'text-text-tertiary hover:text-text-primary' : 'text-text-muted opacity-60',
          className,
        )}
      >
        <Zap className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    </Tooltip>
  );
}

function TriggerCard({ session, triggers }: { session: OrchestrationSessionSummary; triggers: SessionTrigger[] }) {
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const open = (trigger: SessionTrigger, editing: boolean) => useTriggerSheet.getState().open({ sessionId: session.id, triggerId: trigger.id, editing });
  return (
    <div className="flex max-h-[70vh] w-[280px] flex-col gap-3 overflow-y-auto py-1 text-left" data-testid="session-trigger-card" role="presentation" onClick={event => event.stopPropagation()}>
      {triggers.map((trigger, position) => {
        const failed = triggerFailed(trigger);
        const compacts = compactText(trigger, session);
        return (
          <div key={trigger.id} className={position > 0 ? 'border-t border-border-primary pt-3' : undefined}>
            <p className={cn('flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em]', failed ? 'text-status-warning-on-tint' : 'text-text-tertiary')}>
              <Zap className="h-3.5 w-3.5" aria-hidden="true" />{failed ? 'Trigger · did not run' : 'Trigger'}
            </p>
            <button type="button" onClick={() => open(trigger, false)} className="mt-1 block max-w-full truncate text-left text-[14px] font-semibold text-text-primary hover:underline">{trigger.name}</button>
            <p className="text-[13px] text-text-tertiary">{trigger.scheduleText}</p>
            {failed && <p className="mt-1.5 text-[13px] text-text-primary">{sessionWhenExact(Date.parse(trigger.runs[0].at), now)}: {trigger.runs[0].detail}</p>}
            <TriggerNext trigger={trigger} now={now} className="mt-1.5 text-[13px]" />
            <p className="mt-1.5 line-clamp-2 whitespace-pre-wrap text-[13px] text-text-secondary">“{trigger.prompt}”</p>
            {compacts && <p className="mt-1 line-clamp-2 text-[12px] text-text-tertiary">{compacts}</p>}
            <RunStrip trigger={trigger} />
            <span className="mt-2 flex gap-4 text-[13px] text-interactive">
              <button type="button" className="needs-full-access hover:underline disabled:opacity-50" disabled={trigger.waiting !== undefined} onClick={() => void runTrigger(session.id, trigger.id).then(setError)}>{failed ? 'Run again' : 'Run now'}</button>
              <button type="button" className="needs-full-access hover:underline" onClick={() => void setTriggerOn(session.id, trigger, !trigger.enabled).then(setError)}>{trigger.enabled ? 'Pause' : 'Resume'}</button>
              <button type="button" className="needs-full-access hover:underline" onClick={() => open(trigger, true)}>Edit…</button>
            </span>
          </div>
        );
      })}
      {error && <p role="alert" className="text-[12px] text-status-error">{error}</p>}
    </div>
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

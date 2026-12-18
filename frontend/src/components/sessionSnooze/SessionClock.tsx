import { useEffect, useState } from 'react';
import { AlarmClock, MessageSquare, Repeat, Timer } from 'lucide-react';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import type { Loop } from '../../../../shared/types/loop';
import { sessionWhenExact, sessionWhenIn } from '../../../../shared/utils/sessionWhen';
import { navigateToLoops } from '../../stores/loopsStore';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { Tooltip } from '../ui/Tooltip';
import { cn } from '../../utils/cn';
import { useSnoozeBox } from './SnoozeBox';

/** Something that will reach the Session at a time: its loop, a message sent later, or its Claude agent checking back. */
export type SessionTimer =
  | { kind: 'loop'; at: number; loop: Loop }
  | { kind: 'later'; at: number; id: string; message: string; due: boolean }
  | { kind: 'check-back'; at: number; reason?: string };

/** The Session's timers, soonest first. */
function sessionTimers(session: OrchestrationSessionSummary, loop: Loop | undefined): SessionTimer[] {
  const timers: SessionTimer[] = [];
  if (loop?.nextRunAtMs != null) timers.push({ kind: 'loop', at: loop.nextRunAtMs, loop });
  for (const item of session.later ?? []) timers.push({ kind: 'later', at: Date.parse(item.at), id: item.id, message: item.message, due: item.due === true });
  if (session.checkBack) timers.push({ kind: 'check-back', at: Date.parse(session.checkBack.at), reason: session.checkBack.reason });
  return timers.sort((a, b) => a.at - b.at);
}

/** The grey alarm clock after a Session's name while something will reach it at a time; hover for what and when. */
export function SessionClock({ session, loop, className }: { session: OrchestrationSessionSummary; loop: Loop | undefined; className?: string }) {
  const timers = sessionTimers(session, loop);
  if (timers.length === 0) return null;
  return (
    <Tooltip content={<ClockCard session={session} timers={timers} />} side="bottom" interactive>
      <span className={cn('inline-flex h-4 w-4 flex-shrink-0 items-center justify-center text-text-tertiary', className)} data-testid="session-clock" aria-label={`Next: ${timers[0].kind === 'loop' ? 'loop run' : timers[0].kind === 'later' ? 'message' : 'check-back'} ${sessionWhenExact(timers[0].at, Date.now())}`}>
        <AlarmClock className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    </Tooltip>
  );
}

function ClockCard({ session, timers }: { session: OrchestrationSessionSummary; timers: SessionTimer[] }) {
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const cancel = async (id: string) => {
    try {
      const response = await window.electronAPI?.orchestrationSessions.cancelLater?.({ sessionId: session.id }, id);
      if (response && !response.success) throw new Error(response.error);
    } catch (cause) {
      setError(`The message was not cancelled. ${ipcErrorMessage(cause, 'The host did not answer.')}`);
    }
  };
  return (
    <div className="flex w-[280px] flex-col gap-3 py-1 text-left" data-testid="session-clock-card">
      {timers.map((timer, position) => (
        <div key={timer.kind === 'later' ? timer.id : timer.kind} className={position > 0 ? 'border-t border-border-primary pt-3' : undefined}>
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">
            <AlarmClock className="h-3.5 w-3.5" aria-hidden="true" />{timer.kind === 'loop' ? 'Next run' : timer.kind === 'later' ? 'Message' : 'Checks back'}
          </p>
          <p className="mt-1 text-[14px]">
            <span className="font-semibold text-text-primary">{timer.kind === 'later' && timer.due ? 'Due now' : sessionWhenExact(timer.at, now)}</span>
            {!(timer.kind === 'later' && timer.due) && <span className="text-text-tertiary"> {sessionWhenIn(timer.at, now)}</span>}
          </p>
          {timer.kind === 'loop' && (
            <>
              <p className="mt-1.5 flex items-start gap-2 text-[13px] text-text-primary">
                <Repeat className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-text-tertiary" aria-hidden="true" />
                <span>Loop · {timer.loop.name}<span className="block text-text-tertiary">{timer.loop.scheduleText}</span></span>
              </p>
              <button type="button" onClick={() => navigateToLoops(timer.loop.id)} className="mt-2 text-[13px] text-interactive hover:underline">Open in Loops</button>
            </>
          )}
          {timer.kind === 'later' && (
            <>
              <p className="mt-1.5 flex items-start gap-2 text-[13px] text-text-primary">
                <MessageSquare className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-text-tertiary" aria-hidden="true" />
                <span className="line-clamp-3 whitespace-pre-wrap">{timer.message}</span>
              </p>
              {timer.due && <p className="mt-1 text-[12px] text-text-tertiary">Its agent is busy or down; Pane keeps trying.</p>}
              <span className="mt-2 flex gap-4 text-[13px]">
                <button type="button" className="text-interactive hover:underline" onClick={() => useSnoozeBox.getState().open({ mode: 'later', sessionId: session.id, sessionName: session.name, replaces: timer.id, message: timer.message })}>Change time</button>
                <button type="button" className="text-text-secondary hover:text-status-error hover:underline" onClick={() => void cancel(timer.id)}>Cancel</button>
              </span>
            </>
          )}
          {timer.kind === 'check-back' && (
            <p className="mt-1.5 flex items-start gap-2 text-[13px] text-text-primary">
              <Timer className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-text-tertiary" aria-hidden="true" />
              <span>Claude checks back by itself{timer.reason ? <span className="block text-text-tertiary">{timer.reason}</span> : null}</span>
            </p>
          )}
        </div>
      ))}
      {error && <p role="alert" className="text-[12px] text-status-error">{error}</p>}
    </div>
  );
}

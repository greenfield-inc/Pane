import { Zap, ZapOff } from 'lucide-react';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { activeTriggers, triggerFailed, triggerUnseen, triggersPaused, type SessionTrigger } from '../../../../shared/types/sessionTrigger';
import { sessionWhenExact } from '../../../../shared/utils/sessionWhen';
import { cn } from '../../utils/cn';
import { PopoverButton } from '../terminal/TerminalPopover';
import { Tooltip } from '../ui/Tooltip';
import { offText, openTriggers, triggerCount } from './triggerView';

/** What the bolt says: the trigger that didn't run first, then the soonest, or its Claude checking back. */
function boltLabel(session: OrchestrationSessionSummary): string {
  const dueAt = (at: string | undefined) => Date.parse(at ?? '') || Infinity;
  // One that waits for a call has no time: after those that do, before the paused.
  const waitsAt = (trigger: SessionTrigger) => trigger.webhook && trigger.enabled ? Number.MAX_VALUE : Infinity;
  const [lead] = activeTriggers(session.triggers)
    .map(trigger => ({ trigger, at: triggerFailed(trigger) ? -Infinity : Math.min(dueAt(trigger.waiting?.at ?? trigger.nextRunAt), waitsAt(trigger)) }))
    .sort((first, second) => first.at - second.at);
  if (!lead || (session.checkBack && dueAt(session.checkBack.at) < lead.at)) return 'Claude checks back';
  const { trigger } = lead;
  if (triggerFailed(trigger)) return `Trigger ${trigger.name} did not run`;
  return `Trigger ${trigger.name}: ${trigger.nextRunAt ? sessionWhenExact(Date.parse(trigger.nextRunAt), Date.now()) : trigger.webhook && trigger.enabled ? 'waits for a call' : offText(trigger)}`;
}

/**
 * The one bolt on a Session's row while something will reach it at a time: its triggers, its Claude
 * checking back, or a webhook's call. Gray while waiting, slashed while every trigger is paused, amber when a trigger didn't run, solid blue for one an
 * agent set until the person opens the list. A click opens the list, as Triggers… does in the row's
 * menu. A trigger that stopped by itself doesn't light it. `machineId` names the Session's computer in All machines.
 */
export function TriggerMark({ session, machineId, className }: { session: OrchestrationSessionSummary; machineId?: string; className?: string }) {
  const triggers = activeTriggers(session.triggers);
  if (triggers.length === 0 && !session.checkBack) return null;
  const failed = triggers.some(triggerFailed);
  const unseen = triggers.some(trigger => triggerUnseen(trigger, session.openedAt));
  const paused = triggersPaused({ triggers, checkBack: session.checkBack });
  const Bolt = paused ? ZapOff : Zap;
  const label = unseen ? `${boltLabel(session)}, set by the agent` : boltLabel(session);
  return (
    <Tooltip content={label} side="bottom">
      {/* A span: the row around it is a button. Its Enter and Space stay here too. */}
      <span
        role="button"
        tabIndex={0}
        data-testid="session-trigger"
        data-state={failed ? 'failed' : unseen ? 'new' : 'waiting'}
        data-paused={paused || undefined}
        aria-label={label}
        onClick={event => { event.stopPropagation(); openTriggers(session, machineId); }}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          openTriggers(session, machineId);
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

/** Triggers… in a Session's menu, with how many it has. `onClose` closes the menu and gives focus back to the row, where the dialog returns it. */
export function TriggerMenuItem({ session, machineId, onClose }: { session: OrchestrationSessionSummary; machineId?: string; onClose: () => void }) {
  const count = triggerCount(session);
  return (
    <PopoverButton role="menuitem" onClick={() => { onClose(); openTriggers(session, machineId); }}>
      <span className="flex w-full items-center gap-2"><Zap className="h-4 w-4" />Triggers…{count > 0 && <span className="ml-auto text-[11px] tabular-nums text-text-tertiary">{count}</span>}</span>
    </PopoverButton>
  );
}

import { useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { ChevronDown, ChevronRight, MessageSquare, Moon, Sun } from 'lucide-react';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import { sessionWhenExact, sessionWhenShort } from '../../../../shared/utils/sessionWhen';
import { shownHostId, useConfigStore } from '../../stores/configStore';
import { useReadOnlyHost } from '../../stores/readOnlyHostStore';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { cn } from '../../utils/cn';
import { SessionName } from '../SessionName';
import { TriggerMark } from '../triggers/TriggerMark';
import { Tooltip } from '../ui/Tooltip';

interface SnoozedSectionProps {
  sessions: OrchestrationSessionSummary[];
  /** Profiles on: the Session rows start at their mark, with no chevron column. */
  profiles: boolean;
  onOpen: (sessionId: string) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>, session: OrchestrationSessionSummary) => void;
}

/** SNOOZED n at the bottom of the chosen group: each Session with when it wakes, folded until opened. */
export function SnoozedSection({ sessions, profiles, onOpen, onContextMenu }: SnoozedSectionProps) {
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const readOnly = useReadOnlyHost();
  // The host that runs these Sessions wakes them; a window showing another computer names it when it is late.
  const hostName = useConfigStore(state => {
    const id = shownHostId(state.config);
    return id ? state.config?.remoteDaemon?.client.computers.find(computer => computer.id === id)?.label ?? 'its computer' : 'this computer';
  });
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  if (sessions.length === 0) return null;

  const wake = async (session: OrchestrationSessionSummary) => {
    try {
      const response = await window.electronAPI?.orchestrationSessions.wake?.({ sessionId: session.id });
      if (response && !response.success) throw new Error(response.error);
      setError(null);
    } catch (cause) {
      setError(`${session.name} is still snoozed. ${ipcErrorMessage(cause, 'The host did not answer.')}`);
    }
  };

  return (
    <div role="group" aria-label="Snoozed" data-testid="snoozed-section" className="mt-3">
      <button
        type="button"
        data-sidebar-item
        aria-expanded={expanded}
        aria-controls="orchestration-snoozed-list"
        onClick={() => setExpanded(value => !value)}
        className="flex h-8 w-full items-center gap-1.5 pl-4 pr-3 text-left text-[10px] font-semibold uppercase leading-4 tracking-wider text-text-tertiary transition-colors hover:text-text-primary focus:outline-none focus-visible:text-text-primary"
      >
        {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        <span>Snoozed</span>
        <span className="tabular-nums">{sessions.length}</span>
      </button>
      {error && <p role="alert" className="mx-3 mb-1 text-[11px] text-status-error">{error}</p>}
      <div id="orchestration-snoozed-list" hidden={!expanded}>
        {sessions.map(session => {
          const until = Date.parse(session.snooze?.until ?? '');
          const overdue = until <= now;
          const when = overdue ? `Due ${sessionWhenShort(until, now)}, waiting for ${hostName}` : sessionWhenShort(until, now);
          const hasMessage = Boolean(session.snooze?.message);
          return (
            <div key={session.id} className="group/snoozed relative mx-2 flex h-7 items-center rounded-md text-[13px] text-text-muted hover:bg-surface-hover" data-testid={`snoozed-session-${session.id}`}>
              <button
                type="button"
                data-sidebar-item
                aria-label={`Open Session ${session.name}, snoozed until ${sessionWhenExact(until, now)}`}
                onClick={() => onOpen(session.id)}
                onContextMenu={event => onContextMenu(event, session)}
                className={cn('flex min-w-0 flex-1 items-center gap-2 rounded py-1 pr-2 text-left focus:outline-none', profiles ? 'pl-2' : 'pl-1')}
              >
                {/* Lines up with the Session rows above: the mark in a 16px box, or after the chevron column. */}
                {!profiles && <span className="w-4 flex-shrink-0" aria-hidden="true" />}
                <span className={cn('flex flex-shrink-0 justify-center', profiles && 'w-4')}>
                  <Moon className="h-3 w-3 text-text-tertiary" aria-hidden="true" />
                </span>
                <SessionName name={session.name} session={session} />
                <TriggerMark session={session} />
                <span className="ml-auto flex flex-shrink-0 items-center gap-1 text-[12px] tabular-nums text-text-tertiary">
                  {hasMessage && (
                    <Tooltip content={session.snooze?.message} side="bottom">
                      <MessageSquare className="h-3 w-3" aria-label="Sends a message when it wakes" />
                    </Tooltip>
                  )}
                  <span className={cn(!readOnly && 'group-hover/snoozed:invisible group-has-[[data-wake]:focus]/snoozed:invisible')}>{when}</span>
                </span>
              </button>
              <button
                type="button"
                data-wake
                aria-label={`Wake ${session.name} now`}
                title="Wake now"
                onClick={() => void wake(session)}
                className="needs-full-access absolute right-1 hidden h-6 w-6 items-center justify-center rounded bg-surface-hover text-text-tertiary hover:text-text-primary focus:flex focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive group-hover/snoozed:flex"
              >
                <Sun className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

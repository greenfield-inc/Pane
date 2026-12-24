import { useState } from 'react';
import { Bot, ChevronLeft, ChevronRight } from 'lucide-react';
import { openSessionApproval } from '../stores/approvalColumnStore';
import { quoteForDay } from '../utils/dailyQuote';
import { firstToOpen } from './approvals/approvalCard';
import { useSessionApprovals } from './approvals/useSessionApprovals';
import { useNow } from './notify/useNow';
import { toolLabel, useSessionTools, type SessionToolSpec } from './SessionAddToolMenu';
import { Dropdown } from './ui/Dropdown';
import { Tooltip } from './ui/Tooltip';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus';
const ICON_BUTTON = `inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border-primary text-text-secondary hover:border-border-hover hover:bg-surface-hover hover:text-text-primary aria-expanded:bg-surface-hover aria-expanded:text-text-primary [&_svg]:h-4 [&_svg]:w-4 ${FOCUS}`;
const STEP_BUTTON = `inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-text-tertiary hover:bg-surface-hover hover:text-text-primary ${FOCUS}`;

/** A Session's empty right side: the day's quote (and the others, a step at a time), or its waiting approvals, over buttons that open something here. */
export function SessionEmptySide({ sessionId, onAdd }: {
  sessionId: string;
  onAdd: (tool: SessionToolSpec) => Promise<void>;
}) {
  const tools = useSessionTools();
  const waiting = useSessionApprovals(sessionId);
  const first = firstToOpen(waiting);
  const [steps, setSteps] = useState(0);
  const quote = quoteForDay(useNow(), steps);
  // The buttons stay until the tab arrives; a double click opens one, not two.
  const [opening, setOpening] = useState(false);
  const open = (spec: SessionToolSpec) => {
    setOpening(true);
    void onAdd(spec).finally(() => setOpening(false));
  };
  return (
    <div data-testid="held-split-placeholder" className="h-full overflow-y-auto">
      <div className="flex min-h-full flex-col items-center justify-center gap-5 px-6 py-6">
        {first ? (
          <button type="button" onClick={() => openSessionApproval(sessionId, first.id)}
            className={`inline-flex min-h-10 items-center gap-2 rounded-lg border border-status-warning bg-status-warning/10 px-3 py-1.5 text-sm font-medium text-text-primary hover:bg-status-warning/20 ${FOCUS}`}>
            <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-status-warning px-[5px] text-[11px] font-semibold tabular-nums text-text-on-status-warning">{waiting.length}</span>
            {waiting.length === 1 ? 'approval waiting' : 'approvals waiting'}
            <ChevronRight className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
          </button>
        ) : (
          <figure className="flex w-full max-w-[20rem] flex-grow basis-0 flex-col justify-end gap-1.5 text-center" aria-live="polite">
            <blockquote className="text-balance break-words text-base leading-relaxed text-text-primary">{quote.text}</blockquote>
            <figcaption className="flex items-center justify-between gap-1 text-[13px] text-text-tertiary" data-link-pane={sessionId}>
              <button type="button" aria-label="Previous quote" onClick={() => setSteps(current => current - 1)} className={STEP_BUTTON}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></button>
              <a href={`https://x.com/${quote.handle}`} aria-label={`${quote.who} on X`}
                className={`inline-flex min-w-0 items-center gap-1.5 rounded hover:text-text-primary hover:underline ${FOCUS}`}>
                <span className="truncate">{quote.who}</span>
                <svg viewBox="0 0 24 24" fill="currentColor" className="h-3 w-3 flex-shrink-0" aria-hidden="true">
                  <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                </svg>
              </a>
              <button type="button" aria-label="Next quote" onClick={() => setSteps(current => current + 1)} className={STEP_BUTTON}><ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
            </figcaption>
          </figure>
        )}
        {/* As tall as the quote's half, so a longer quote grows upward and nothing below it moves. */}
        <div className={first ? undefined : 'flex-grow basis-0'}>
          <div className="needs-full-access flex gap-2.5">
            {['browser', 'terminal'].map(id => tools.find(tool => tool.id === id)).map(tool => tool && (
              <Tooltip key={tool.id} content={tool.name} side="bottom">
                <button type="button" aria-label={tool.name} disabled={opening} onClick={() => open(tool.spec)} className={ICON_BUTTON}>{tool.icon}</button>
              </Tooltip>
            ))}
            <Dropdown
              trigger={(
                <Tooltip content="Agent" side="bottom">
                  <button type="button" aria-label="Agent" disabled={opening} className={ICON_BUTTON}><Bot aria-hidden="true" /></button>
                </Tooltip>
              )}
              items={tools.filter(tool => tool.isAgent).map(tool => ({ id: tool.id, label: toolLabel(tool), onClick: () => open(tool.spec) }))}
              position="bottom-left"
              width="sm"
            />
          </div>
        </div>
      </div>
    </div>
  );
}

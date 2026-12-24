import { useState } from 'react';
import { Bot, ChevronRight } from 'lucide-react';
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

/** A Session's empty right side: the day's quote, or its waiting approvals, over buttons that open something here. */
export function SessionEmptySide({ sessionId, onAdd }: {
  sessionId: string;
  onAdd: (tool: SessionToolSpec) => Promise<void>;
}) {
  const tools = useSessionTools();
  const waiting = useSessionApprovals(sessionId);
  const first = firstToOpen(waiting);
  const quote = quoteForDay(useNow());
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
          <figure className="max-w-[20rem] text-center">
            <blockquote className="text-balance text-base leading-relaxed text-text-primary">{quote.text}</blockquote>
            <figcaption className="mt-1.5 text-balance text-[13px] text-text-tertiary">{quote.who}</figcaption>
          </figure>
        )}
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
  );
}

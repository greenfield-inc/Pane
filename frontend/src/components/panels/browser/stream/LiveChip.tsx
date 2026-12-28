import { Radio } from 'lucide-react';

/**
 * The line under a streamed tab's address bar: the page shown is the host's own, live, and Back to my
 * copy loads the page's current URL in this screen's own copy.
 */
export function LiveChip({ host, onBack }: { host: string; onBack(): void }) {
  return (
    <div className="flex min-h-7 flex-shrink-0 flex-wrap items-center justify-between gap-x-1.5 border-b border-border-primary bg-bg-chrome px-3 py-1 text-xs text-text-secondary" data-testid="browser-live-chip">
      <span className="min-w-0 break-words" title={`This tab shows the page on ${host}, where the agent works.`}>
        <Radio className="mr-1.5 inline h-3.5 w-3.5 text-interactive" />Live from {host}
      </span>
      <button type="button" className="flex-shrink-0 text-interactive hover:text-interactive-hover" onClick={onBack}>Back to my copy</button>
    </div>
  );
}

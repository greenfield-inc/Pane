import { useCallback, useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { notifyItem, runNotify, useNotifyStore } from '../../stores/notifyStore';
import { useApprovalSentToastStore } from '../../stores/approvalSentToastStore';
import { usePausableDismiss } from '../../hooks/usePausableDismiss';
import { cn } from '../../utils/cn';
import { withoutPaths } from '../../../../shared/attachedFiles';

/** How long the toast shows before it fades, paused while hovered or focused. */
const SHOWN_MS = 4000;
/** The fade itself. */
const FADE_MS = 300;

/**
 * "Sent “Ship it” to docs-changelog" (T-156), once the last waiting approval is answered and the
 * person is back where they were. Undo shows while the answer's hold lasts; then it fades out.
 */
export function ApprovalSentToast() {
  const toast = useApprovalSentToastStore((state) => state.toast);
  if (!toast) return null;
  return <SentToast key={toast.key} itemId={toast.itemId} reopen={toast.reopen} />;
}

function SentToast({ itemId, reopen }: { itemId: string; reopen: () => void }) {
  const item = useNotifyStore((state) => notifyItem(state.snapshot, itemId));
  const clear = useApprovalSentToastStore((state) => state.clear);
  const [fading, setFading] = useState(false);
  const fade = useCallback(() => setFading(true), []);
  // The clear belongs to this toast: one that a newer answer replaced mid-fade must not clear the newer one.
  useEffect(() => {
    if (!fading) return;
    const timer = window.setTimeout(clear, FADE_MS);
    return () => window.clearTimeout(timer);
  }, [fading, clear]);
  const pause = usePausableDismiss(fade, SHOWN_MS);
  if (!item) return null;
  const summary = item.answerSummary ? `“${withoutPaths(item.answerSummary)}”` : 'your answer';
  return (
    <div
      role="status"
      {...pause}
      className={cn(
        'fixed bottom-4 left-1/2 z-50 flex max-w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 items-center gap-2.5 rounded-md border border-border-primary bg-surface-primary px-3 py-2 text-[13px] text-text-primary shadow-dropdown transition-opacity duration-300',
        fading ? 'opacity-0' : 'opacity-100',
      )}
      data-testid="approval-sent-toast"
    >
      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center" aria-hidden="true"><Check className="h-3.5 w-3.5 text-status-success" /></span>
      <span className="min-w-0 truncate">Sent {summary} to {item.source.name}</span>
      {item.state === 'sent' && (
        <button
          type="button"
          onClick={() => { runNotify({ type: 'undo', id: item.id }); clear(); reopen(); }}
          className="shrink-0 rounded px-1 font-medium text-interactive hover:underline focus:outline-none focus:ring-2 focus:ring-interactive"
          data-testid="approval-sent-toast-undo"
        >
          Undo
        </button>
      )}
    </div>
  );
}

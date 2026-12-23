import type React from 'react';
import { usePausableDismiss } from '../../hooks/usePausableDismiss';
import { cn } from '../../utils/cn';

interface UndoToastProps {
  message: string;
  /** A second line, shown whole. */
  detail?: string;
  /** Shown before the message, such as the avatar of the profile a Session now runs. */
  lead?: React.ReactNode;
  onUndo: () => void;
  onDismiss: () => void;
  durationMs?: number;
  /** Places it elsewhere than the window's bottom centre. */
  className?: string;
}

/**
 * A transient "done · Undo" notice. Its timer pauses while hovered or focused.
 * Remount it (change its key) to restart the timer.
 */
export function UndoToast({ message, detail, lead, onUndo, onDismiss, durationMs = 6000, className }: UndoToastProps) {
  const pauseHandlers = usePausableDismiss(onDismiss, durationMs);

  return (
    <div
      role="status"
      {...pauseHandlers}
      className={cn('fixed bottom-4 left-1/2 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 pane-glass px-3 py-2 text-[13px] text-text-primary', className)}
    >
      {lead && <span className="flex flex-shrink-0 items-center">{lead}</span>}
      <span className="min-w-0">
        <span className="block truncate">{message}</span>
        {detail && <span className="block text-xs text-text-secondary">{detail}</span>}
      </span>
      <button
        type="button"
        onClick={onUndo}
        className="min-h-11 flex-shrink-0 rounded px-1 font-medium md:min-h-0 text-interactive hover:underline focus:outline-none focus:ring-2 focus:ring-interactive"
      >
        Undo
      </button>
    </div>
  );
}

import type { ReactNode } from 'react';
import { X } from 'lucide-react';

/** What a row on a group's page opens, beside the page. */
export function BesidePanel({ title, testId, onClose, children }: { title: string; testId: string; onClose: () => void; children: ReactNode }) {
  return (
    <aside aria-label={title} data-testid={testId} className="m-2 ml-0 w-[360px] shrink-0 overflow-y-auto rounded-lg bg-surface-secondary px-[18px] pb-6 pt-4 max-[1100px]:absolute max-[1100px]:inset-y-0 max-[1100px]:right-0 max-[1100px]:z-20 max-[1100px]:shadow-lg">
      <div className="flex items-center justify-between">
        <h2 className="text-[15px] font-semibold text-text-primary">{title}</h2>
        <button type="button" autoFocus aria-label={`Close ${title.toLowerCase()}`} onClick={onClose} className="-mr-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive"><X className="h-4 w-4" aria-hidden="true" /></button>
      </div>
      {children}
    </aside>
  );
}

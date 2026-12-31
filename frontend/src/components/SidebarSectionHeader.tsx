import type { ReactNode } from 'react';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { cn } from '../utils/cn';

interface SidebarSectionHeaderProps {
  label: string;
  count?: number;
  /** Beside the label: the section is loading. */
  status?: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  /** The id of the list it folds. */
  controls?: string;
  /** Its caret shows while it is folded, at the row's end where a + would be: the section is easy to miss otherwise. */
  caretWhenFolded?: boolean;
  /** The section's +, shown on hover and keyboard focus. Without one its place stays empty, so every caret is in one column. */
  add?: { label: string; testId: string; onClick: () => void };
  /** Where it sticks, for a header that stays in view. */
  className?: string;
  testId?: string;
}

/** Every sidebar section's header, with one computer or All machines: the label and its count, then the caret and the +. */
export function SidebarSectionHeader({ label, count, status, expanded, onToggle, controls, caretWhenFolded = false, add, className, testId }: SidebarSectionHeaderProps) {
  const Caret = expanded ? ChevronDown : ChevronRight;
  return (
    <div data-testid={testId} className={cn('group/header mt-3 flex h-9 w-full shrink-0 items-center gap-2 bg-surface-secondary pl-4 pr-3', className)}>
      <button
        type="button"
        data-sidebar-item
        aria-expanded={expanded}
        aria-controls={controls}
        onClick={onToggle}
        className="group/section flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11px] font-semibold uppercase leading-4 tracking-wider text-text-tertiary transition-colors hover:text-text-primary focus-visible:text-text-primary"
      >
        <span className="truncate">{label}</span>
        {count !== undefined && <span className="tabular-nums">{count}</span>}
        {status}
        <Caret data-section-caret className={cn('ml-auto h-3.5 w-3.5 flex-shrink-0 transition-opacity group-hover/section:opacity-100 group-focus-visible/section:opacity-100', !(caretWhenFolded && !expanded) && 'opacity-0')} />
      </button>
      {add ? (
        <button
          type="button"
          data-testid={add.testId}
          aria-label={add.label}
          title={add.label}
          onClick={add.onClick}
          className="needs-full-access inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-text-tertiary opacity-0 transition-opacity hover:bg-surface-hover hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-interactive focus-visible:opacity-100 group-hover/header:opacity-100"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      ) : !caretWhenFolded && <span className="w-6 flex-shrink-0" aria-hidden="true" />}
    </div>
  );
}

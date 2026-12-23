import { cn } from '../utils/cn';

/**
 * The inspector's tab row and its tabs, shared with a Session's sidebar
 * (SessionWorkspacePanels). No line under the row (glass D2): the selected tab
 * is a raised chip on the column's tone.
 */
export const INSPECTOR_TAB_ROW = 'flex h-8 flex-shrink-0 items-stretch gap-1 border-b border-border-primary px-1 py-1';
export const inspectorTabClass = (selected: boolean): string => cn(
  'flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-2 text-[12px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus',
  selected ? 'bg-surface-primary text-text-primary shadow-sm' : 'text-text-tertiary hover:text-text-primary hover:bg-surface-hover',
);

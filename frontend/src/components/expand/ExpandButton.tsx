import { Maximize2, Minimize2 } from 'lucide-react';
import { useHotkeyStore } from '../../stores/hotkeyStore';
import { toggleExpandedTab, useIsExpanded } from '../../stores/expandedTabStore';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import { cn } from '../../utils/cn';

function useExpandKeys(): string {
  const keys = useHotkeyStore((state) => state.hotkeys.get('toggle-expand-tab')?.keys ?? '');
  return keys ? formatKeyDisplay(keys) : '';
}

/**
 * Expand a tab to fill Pane's main content, or Collapse it back (T-161). Collapsed, a quiet icon beside
 * the tab's other tools; expanded, a labelled Collapse that stays in view over the page's edge.
 */
export function ExpandButton({ id, className }: { id: string; className?: string }) {
  const expanded = useIsExpanded(id);
  const keys = useExpandKeys();
  const label = expanded ? 'Collapse' : 'Expand to fill the main content';
  const title = keys ? `${label} (${keys})` : label;
  return (
    <button
      type="button"
      onClick={() => { void toggleExpandedTab(id); }}
      aria-pressed={expanded}
      aria-label={title}
      title={title}
      data-testid="expand-tab"
      data-expanded={expanded}
      className={cn(
        'flex flex-shrink-0 items-center gap-1 rounded text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle',
        expanded ? 'border border-border-primary bg-surface-hover px-2 py-1 text-xs text-text-primary' : 'p-1',
        className,
      )}
    >
      {expanded ? <Minimize2 className="h-3 w-3" aria-hidden="true" /> : <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
      {expanded && 'Collapse'}
    </button>
  );
}

import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { collapseExpandedTab, isExpandedTab, useIsExpanded } from '../../stores/expandedTabStore';
import { cn } from '../../utils/cn';
import { ExpandButton } from './ExpandButton';
import { EXPANDED_Z_INDEX, expandedArea, registerExpandTarget } from './expandTargets';
import { ExpandIdContext } from './expandContext';

/** Marks each ancestor of an expanded region, so CSS lifts it above its siblings (index.css). */
const ANCESTOR_ATTRIBUTE = 'data-expand-ancestor';

/**
 * Something in a tab that can expand to fill Pane's window (T-161): a page or file shown in an
 * approval, a to-do's attachment, or the Autopilot stack. Expanded, this same element turns `position: fixed` over the window, with a bar naming
 * it and a Collapse button; collapsed, it fills its place again. Its children are never moved or
 * remounted, so a <webview> inside keeps its page, sign-ins and scroll.
 *
 * Collapsed it is `absolute inset-0`: the caller gives it a positioned parent.
 */
export function ExpandableRegion({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  const expanded = useIsExpanded(id);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => registerExpandTarget(id, { root: () => ref.current }), [id]);
  // Gone (another tab picked, the approval closed): nothing is left expanded over the window.
  useEffect(() => () => { if (isExpandedTab(id)) collapseExpandedTab(); }, [id]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!expanded || !element) return;
    const marked: Element[] = [];
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      parent.setAttribute(ANCESTOR_ATTRIBUTE, '');
      marked.push(parent);
    }
    const place = () => {
      const area = expandedArea();
      element.style.left = `${area.left}px`;
      element.style.top = `${area.top}px`;
      element.style.width = `${area.width}px`;
      element.style.height = `${area.height}px`;
      // A transformed ancestor makes `fixed` relative to itself: shift by however far off it lands.
      const placed = element.getBoundingClientRect();
      const dx = placed.left - area.left;
      const dy = placed.top - area.top;
      if (dx !== 0 || dy !== 0) {
        element.style.left = `${area.left - dx}px`;
        element.style.top = `${area.top - dy}px`;
      }
    };
    place();
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      for (const parent of marked) parent.removeAttribute(ANCESTOR_ATTRIBUTE);
      element.style.left = '';
      element.style.top = '';
      element.style.width = '';
      element.style.height = '';
    };
  }, [expanded]);

  return (
    <div
      ref={ref}
      className={cn('flex flex-col', expanded ? 'fixed bg-bg-primary shadow-modal' : 'absolute inset-0')}
      style={expanded ? { zIndex: EXPANDED_Z_INDEX } : undefined}
      data-expand-id={id}
      data-expanded={expanded}
      data-testid="expandable-region"
    >
      {/* Always rendered, so the content below never moves in the DOM; shown only while expanded. */}
      <div className={cn('h-9 shrink-0 items-center gap-2 border-b border-border-primary bg-surface-secondary px-3 text-[12.5px]', expanded ? 'flex' : 'hidden')} data-testid="expanded-bar">
        <span className="min-w-0 truncate font-medium text-text-secondary">{label}</span>
        {expanded && <ExpandButton id={id} className="ml-auto" />}
      </div>
      <div className="relative min-h-0 flex-1"><ExpandIdContext.Provider value={id}>{children}</ExpandIdContext.Provider></div>
    </div>
  );
}

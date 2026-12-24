import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { collapseExpandedTab, isExpandedTab, registerExpandPreparer, useIsExpanded } from '../../stores/expandedTabStore';
import { inertBackground, noteGrown, relayFrameKeys, restoreScroll, saveScroll, type SavedScroll } from './expandDom';
import { cn } from '../../utils/cn';
import { ExpandButton } from './ExpandButton';
import { EXPANDED_Z_INDEX, expandStage, expandedArea, keptBeside, registerExpandTarget, watchExpandedArea } from './expandTargets';
import { ExpandIdContext } from './expandContext';

/** Marks each ancestor of an expanded region, so CSS lifts it above its siblings (index.css). */
const ANCESTOR_ATTRIBUTE = 'data-expand-ancestor';
/** Marks a right sidebar kept beside it, lifted above those ancestors so none paints over it. */
const KEPT_ATTRIBUTE = 'data-expand-kept';

/**
 * Something in a tab that can expand to fill Pane's main content (T-161): a page or file shown in an
 * approval, or a to-do's attachment. Expanded, this same element turns
 * `position: fixed` over its view's main content (expandedArea: the sidebars stay), with a bar naming
 * it and a Collapse button; collapsed, it fills its place again. Its children are never moved or
 * remounted, so a <webview> inside keeps its page, sign-ins and scroll.
 *
 * Collapsed it is `absolute inset-0`: the caller gives it a positioned parent.
 */
export function ExpandableRegion({ id, label, tools, children }: { id: string; label: string; /** Beside Collapse while expanded. */ tools?: ReactNode; children: ReactNode }) {
  const expanded = useIsExpanded(id);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => registerExpandTarget(id, { root: () => ref.current }), [id]);
  // Scroll in Pane's own DOM (a text file, the Explainer's frame, an image at actual size): noted
  // while still in place, put back after collapsing when the bigger size moved it (F-3).
  const saved = useRef<SavedScroll[]>([]);
  useEffect(() => registerExpandPreparer(id, async () => {
    saved.current = ref.current ? saveScroll(ref.current) : [];
  }), [id]);
  // The Explainer's frame keeps Pane's Expand key and Esc (F-4).
  useEffect(() => (ref.current ? relayFrameKeys(ref.current) : undefined), []);
  // Gone (another tab picked, the approval closed): nothing is left expanded.
  useEffect(() => () => { if (isExpandedTab(id)) collapseExpandedTab(); }, [id]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!expanded || !element) return;
    const marked: Element[] = [];
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      parent.setAttribute(ANCESTOR_ATTRIBUTE, '');
      marked.push(parent);
    }
    const lifted = new Set<Element>();
    const place = () => {
      const stage = expandStage(element);
      for (const keep of stage ? keptBeside(stage) : []) {
        keep.setAttribute(KEPT_ATTRIBUTE, '');
        lifted.add(keep);
      }
      const area = expandedArea(element);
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
    // A sidebar dragged, collapsed or shown while expanded: it keeps filling the main content.
    const stopWatching = watchExpandedArea(element, place);
    const grown = requestAnimationFrame(() => noteGrown(saved.current));
    const giveBack = inertBackground(element);
    return () => {
      cancelAnimationFrame(grown);
      giveBack();
      stopWatching();
      for (const parent of marked) parent.removeAttribute(ANCESTOR_ATTRIBUTE);
      for (const keep of lifted) keep.removeAttribute(KEPT_ATTRIBUTE);
      element.style.left = '';
      element.style.top = '';
      element.style.width = '';
      element.style.height = '';
      // Laid out at its own size again before the browser paints: put back what expanding moved.
      restoreScroll(saved.current);
      saved.current = [];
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
      role={expanded ? 'region' : undefined}
      aria-label={expanded ? `${label}, expanded` : undefined}
    >
      {/* Always rendered, so the content below never moves in the DOM; shown only while expanded. */}
      <div className={cn('h-9 shrink-0 items-center gap-2 border-b border-border-primary bg-surface-secondary px-3 text-[12.5px]', expanded ? 'flex' : 'hidden')} data-testid="expanded-bar">
        <span className="min-w-0 truncate font-medium text-text-secondary">{label}</span>
        {expanded && <div className="ml-auto flex items-center gap-1.5">{tools}<ExpandButton id={id} /></div>}
      </div>
      <div className="relative min-h-0 flex-1"><ExpandIdContext.Provider value={id}>{children}</ExpandIdContext.Provider></div>
    </div>
  );
}

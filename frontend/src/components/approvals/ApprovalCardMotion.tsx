import { useLayoutEffect, useRef, type ReactNode } from 'react';
import type { ApprovalSurface } from '../../stores/approvalColumnStore';
import { playSwitch, snapshotCard, switchIntent, type CardSnapshot } from './approvalMotion';

/**
 * The approval column's body: when the column switches approvals, the card leaving is copied
 * while React renders the switch (the DOM still shows the old card then) and the Deck motion plays
 * once the new card is in. The header, tabs and reply box are outside what moves.
 */
export function ApprovalCardMotion({ surface, itemId, order, className, children }: {
  surface: ApprovalSurface; itemId: string; order: readonly string[]; className?: string; children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef(itemId);
  const leaving = useRef<{ from: string; to: string; snapshot: CardSnapshot } | null>(null);
  // Read during render on purpose: it is the last moment the old card is still in the DOM. A
  // render React throws away only leaves a copy nobody plays.
  if (shown.current !== itemId && leaving.current?.to !== itemId && root.current) {
    const snapshot = snapshotCard(root.current);
    leaving.current = snapshot ? { from: shown.current, to: itemId, snapshot } : null;
  }
  useLayoutEffect(() => {
    const from = shown.current;
    shown.current = itemId;
    const pending = leaving.current;
    leaving.current = null;
    if (from === itemId || !pending || pending.to !== itemId || !root.current) return;
    playSwitch(root.current, pending.snapshot, switchIntent(surface, from, itemId, order));
  }, [surface, itemId, order]);
  return <div ref={root} className={className}>{children}</div>;
}

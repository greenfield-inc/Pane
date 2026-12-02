import { useLayoutEffect, useRef, type ReactNode } from 'react';
import type { ApprovalSurface } from '../../stores/approvalColumnStore';
import { approvalMotionOption, playSwitch, rollCount, snapshotCard, switchIntent, type CardSnapshot } from './approvalMotion';

const OPTION = approvalMotionOption();

/**
 * The approval column's body: when the column switches approvals, the card leaving is copied
 * while React renders the switch (the DOM still shows the old card then) and the switch plays once
 * the new card is in. The header, tabs and reply box are outside what moves.
 */
export function ApprovalCardMotion({ surface, itemId, order, className, children }: {
  surface: ApprovalSurface; itemId: string; order: readonly string[]; className?: string; children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef(itemId);
  const leaving = useRef<{ from: string; to: string; snapshot: CardSnapshot } | null>(null);
  // Read during render on purpose: it is the last moment the old card is still in the DOM. A
  // render React throws away only leaves a copy nobody plays.
  if (OPTION !== 0 && shown.current !== itemId && leaving.current?.to !== itemId && root.current) {
    const snapshot = snapshotCard(root.current);
    leaving.current = snapshot ? { from: shown.current, to: itemId, snapshot } : null;
  }
  useLayoutEffect(() => {
    const from = shown.current;
    shown.current = itemId;
    const pending = leaving.current;
    leaving.current = null;
    if (OPTION === 0 || from === itemId || !pending || pending.to !== itemId || !root.current) return;
    playSwitch(root.current, pending.snapshot, switchIntent(surface, from, itemId, order), OPTION);
  }, [surface, itemId, order]);
  return <div ref={root} className={className}>{children}</div>;
}

/** "3 of 7": with option 3 the number rolls up for a later card and down for an earlier one. */
export function RollingCount({ surface, itemId, order, text }: { surface: ApprovalSurface; itemId: string; order: readonly string[]; text: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const last = useRef({ itemId, text });
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { itemId, text };
    if (OPTION !== 3 || before.itemId === itemId || before.text === text || !box.current) return;
    rollCount(box.current, before.text, switchIntent(surface, before.itemId, itemId, order).dir);
  }, [surface, itemId, order, text]);
  return (
    // A fixed box that clips: the numbers roll inside it, and nothing beside it moves.
    <span ref={box} className="relative inline-flex overflow-hidden">
      <span className="inline-block">{text}</span>
    </span>
  );
}

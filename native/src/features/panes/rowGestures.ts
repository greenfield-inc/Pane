import type { ActionMenu, MenuAction } from '@/ui/toast';

/** What a home-list row's swipes do. */
export interface SwipeRowActions {
  /** Pin or Unpin on a right swipe; rows that can't pin (approvals) leave it out. */
  pinned?: boolean;
  onTogglePinned?: () => void;
  onArchive: () => void;
  /** Pause or Resume beside Archive; rows that can't pause leave it out. */
  pause?: { paused: boolean; onToggle: () => void };
  /** Snooze until… (or Wake now) beside Pause; only Session rows have it. */
  snooze?: { snoozed: boolean; onPress: () => void };
}

/**
 * A row's long-press menu: Open, then everything its swipes do, so nothing hides behind a gesture.
 * Null for a row that only opens.
 */
export function rowMenu(title: string, onOpen: () => void, actions: SwipeRowActions | undefined): ActionMenu | null {
  if (!actions) return null;
  const { pinned, onTogglePinned, onArchive, pause, snooze } = actions;
  const items: MenuAction[] = [{ label: 'Open', icon: { ios: 'arrow.up.forward.square', android: 'open_in_new' }, onPress: onOpen }];
  if (onTogglePinned) items.push({ label: pinned ? 'Unpin' : 'Pin', icon: pinned ? { ios: 'pin.slash', android: 'keep_off' } : { ios: 'pin', android: 'keep' }, onPress: onTogglePinned });
  if (pause) items.push({ label: pause.paused ? 'Resume' : 'Pause', icon: pause.paused ? { ios: 'play', android: 'play_arrow' } : { ios: 'pause', android: 'pause' }, onPress: pause.onToggle });
  if (snooze) items.push({ label: snooze.snoozed ? 'Wake now' : 'Snooze until…', icon: snooze.snoozed ? { ios: 'sun.max', android: 'wb_sunny' } : { ios: 'moon.zzz', android: 'snooze' }, onPress: snooze.onPress });
  items.push({ label: 'Archive', icon: { ios: 'archivebox', android: 'archive' }, destructive: true, onPress: onArchive });
  return { title, actions: items };
}

/** How much of the row's width the finger must cross for a swipe to act instead of only revealing. */
const FULL_SWIPE = 0.6;

/**
 * Whether a swipe has gone far enough to act when the finger lifts: `start` for the action on the
 * row's leading side (Pin, on a right swipe), `end` for the outermost one on its trailing side
 * (Archive). `translation` is how far the row has moved, which is less than the finger: the row
 * moves 1/`friction` as far, and 1/`overshootFriction` of that past its actions' width.
 */
export function fullSwipe({ translation, actionsWidth, rowWidth, friction, overshootFriction }: {
  translation: number;
  actionsWidth: number;
  rowWidth: number;
  friction: number;
  overshootFriction: number;
}): 'start' | 'end' | null {
  'worklet';
  if (rowWidth <= 0 || translation === 0) return null;
  const moved = Math.abs(translation);
  const finger = (moved <= actionsWidth ? moved : actionsWidth + (moved - actionsWidth) * overshootFriction) * friction;
  if (finger < rowWidth * FULL_SWIPE) return null;
  return translation > 0 ? 'start' : 'end';
}

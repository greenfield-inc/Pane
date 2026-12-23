import { NativeMenu, type NativeMenuItem } from '../../modules/pane-menu';
import type { ReactNode } from 'react';
import { Pressable, type StyleProp, type ViewStyle } from 'react-native';

import { showActionMenu } from './FeedbackHost';
import type { ActionMenu as ActionMenuConfig } from './toast';

/**
 * The menu as the iPhone's pull-down menu takes it: one row per action with its SF Symbol, and
 * Cancel left out (a tap outside closes it). Destructive actions sit in their own section under
 * the others, as UIKit draws them. A row's id is its index in `menu.actions`.
 */
function nativeMenuItems(menu: ActionMenuConfig): NativeMenuItem[] {
  const row = (action: ActionMenuConfig['actions'][number], index: number): NativeMenuItem => ({
    id: String(index),
    title: action.label,
    symbol: action.icon?.ios,
    destructive: action.destructive === true,
  });
  const safe = menu.actions.flatMap((action, index) => (action.destructive ? [] : [row(action, index)]));
  const destructive = menu.actions.flatMap((action, index) => (action.destructive ? [row(action, index)] : []));
  if (safe.length === 0 || destructive.length === 0) return [...safe, ...destructive];
  return [...safe, { id: 'destructive', title: '', inline: true, children: destructive }];
}

export interface ActionMenuProps {
  menu: ActionMenuConfig;
  /**
   * `tap`: a tap opens the menu (a "…" button). `hold`: a tap is `onPress` and a hold opens it
   * (a chip or row that also does something on a tap).
   */
  trigger?: 'tap' | 'hold';
  /** A tap, with `trigger="hold"`. */
  onPress?: () => void;
  /** What VoiceOver and TalkBack read. */
  label: string;
  hint?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  hitSlop?: number;
  children: ReactNode;
}

/**
 * Opens `menu` from its child: the system's menu, attached to the child, on an iPhone build that
 * has it, and `showActionMenu` (the action sheet, or Android's sheet) everywhere else.
 *
 * The native menu covers the child with its own button, so the child gets no touches: use it only
 * for a plain button or chip, never a row that swipes or holds controls of its own. The child is
 * drawn, not a Pressable.
 */
export function ActionMenu({ menu, trigger = 'tap', onPress, label, hint, testID, style, hitSlop, children }: ActionMenuProps) {
  const hold = trigger === 'hold';
  if (NativeMenu && menu.actions.length > 0) {
    return (
      <NativeMenu
        testID={testID}
        style={style}
        hold={hold}
        label={label}
        title={menu.title}
        items={nativeMenuItems(menu)}
        onPress={onPress}
        onSelect={event => menu.actions[Number(event.nativeEvent.id)]?.onPress()}
      >
        {children}
      </NativeMenu>
    );
  }
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      hitSlop={hitSlop}
      onPress={hold ? onPress : () => showActionMenu(menu)}
      onLongPress={hold ? () => showActionMenu(menu) : undefined}
      style={style}
    >
      {children}
    </Pressable>
  );
}

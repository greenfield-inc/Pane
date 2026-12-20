import * as Haptics from 'expo-haptics';
import { useIsFocused } from 'expo-router';
import { createContext, use, useEffect, useId, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react';
import { Keyboard, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { NativeMenu } from '../../../modules/pane-menu';
import { symbolOn, useTheme, withAlpha } from '@/theme';
import { Glass, Icon, pressedOpacity, Text, useKeyboardHeight } from '@/ui';

import { ReachesColumn, StatusColumnWidth } from './BesideColumn';
import { InColumn } from './wideLayout';
import { useKeyboardEnd } from './useKeyboardEnd';
import { StripMenuLayer, type StripMenuItem } from './StripMenuLayer';
import { nativeMenuItems } from './stripNativeMenu';
import { bottomSlots, fitsAboveKeyboard, slotSource, STRIP_BOTTOM, STRIP_BUTTON, STRIP_GAP, STRIP_TOP, STRIP_TOP_INNER, STRIP_TRAILING, stripActionsBottom, type StripSlot } from './statusColumn';

/** What a screen puts in the strip. */
interface StripContent {
  /** Under the status column: Back or Close, or a screen's one main control. */
  top: ReactNode;
  /** At the bottom, above the group and apart from it: the "…" button, or a screen's one standout control. */
  more: ReactNode;
  /** At the bottom: the screen's actions, drawn as one capsule. */
  group: readonly ReactNode[];
}

/**
 * Where the strip is drawn in a window whose sides are padded as a whole (the unfolded iPhone Duo):
 * a screen there stops short of the status column, and a view outside its parent takes no taps. So
 * `WideFrame` holds the strip over the padding (`StripHost`) and the open screen hands it its
 * buttons. The strip draws its buttons' menus, so there they cover the whole window.
 */
interface StripStore {
  show(id: string, content: StripContent | null): void;
  subscribe(listener: () => void): () => void;
  content(): StripContent | null;
}

function createStripStore(): StripStore {
  const shown = new Map<string, StripContent>();
  const listeners = new Set<() => void>();
  let content: StripContent | null = null;
  const changed = () => {
    for (const listener of listeners) listener();
  };
  return {
    show(id, next) {
      // The screen that showed its buttons last is the one on top.
      shown.delete(id);
      if (next !== null) shown.set(id, next);
      content = [...shown.values()].at(-1) ?? null;
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    content: () => content,
  };
}

const StripStoreContext = createContext<StripStore | null>(null);

/**
 * Whether this window stacks a screen's controls in the sidebar under the status column (the iPhone
 * Duo, folded or unfolded). A bar asks before it draws Back or a symbol button in its row: where
 * this is true, the button goes in the screen's `ControlStrip`.
 */
export function useControlStrip(): boolean {
  const reaches = use(ReachesColumn);
  const beside = use(StatusColumnWidth) > 0;
  const hosted = use(StripStoreContext) !== null;
  return reaches && (beside || hosted);
}

/**
 * A screen's controls on the iPhone Duo, in the sidebar where iOS puts its own (HIG, Designing for
 * iPhone Duo: vertical controls), laid out as apps built for the Duo lay theirs: Back or Close at the
 * top, under the status column (`children`); at the bottom, within a thumb's reach, the "…" button
 * (`more`) and under it the screen's actions as one capsule (`group`). While the keyboard is up the
 * group gives way to one button that puts the keyboard away, just above it, with the "…" above that
 * where both fit. A button with words, and one that belongs to a row (the
 * + of a strip of tabs), stays in its row. Render it as a direct child of the screen's root view,
 * which fills the window. On every other window it draws nothing.
 */
export function ControlStrip({ children, more, group }: { children?: ReactNode; more?: ReactNode; group?: readonly ReactNode[] }) {
  // The system's own Back button sits higher on the inner display, whichever way the strip is drawn there.
  const window = useWindowDimensions();
  const wide = window.width > window.height;
  const store = use(StripStoreContext);
  if (!useControlStrip()) return null;
  const content: StripContent = { top: children, more, group: group ?? [] };
  if (store) return <Hosted store={store} content={content} />;
  return <Zones content={content} top={wide ? STRIP_TOP_INNER : STRIP_TOP} />;
}

/** Hands the focused screen's buttons to the window's strip. Docked Home is no screen of the stack: it has the strip whenever it asks. */
function Hosted({ store, content }: { store: StripStore; content: StripContent }) {
  return use(InColumn) ? <HostedContent store={store} content={content} focused /> : <HostedScreen store={store} content={content} />;
}

function HostedScreen({ store, content }: { store: StripStore; content: StripContent }) {
  return <HostedContent store={store} content={content} focused={useIsFocused()} />;
}

function HostedContent({ store, content, focused }: { store: StripStore; content: StripContent; focused: boolean }) {
  const id = useId();
  useEffect(() => {
    store.show(id, focused ? content : null);
  });
  useEffect(() => () => store.show(id, null), [store, id]);
  return null;
}

/**
 * The window's own strip, for `WideFrame`: drawn over the padding beside the screens in `children`,
 * with the buttons of the one that has focus. With `enabled` off it only renders `children`; the tree
 * keeps its shape either way, so folding remounts nothing.
 */
export function StripHost({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [store] = useState(createStripStore);
  return (
    <StripStoreContext value={enabled ? store : null}>
      {children}
      {enabled ? <HostedStrip store={store} /> : null}
    </StripStoreContext>
  );
}

function HostedStrip({ store }: { store: StripStore }) {
  const content = useSyncExternalStore(store.subscribe, store.content);
  return content === null ? null : <Zones content={content} top={STRIP_TOP_INNER} />;
}

const InGroup = createContext(false);
/** Where the button rests in the strip: its menu opens from there. */
const Slot = createContext<StripSlot>({ edge: 'bottom', offset: STRIP_BOTTOM });
/** A button's menu, and where the button is. */
interface OpenMenu {
  items: readonly StripMenuItem[];
  slot: StripSlot;
  testID?: string;
}
/** Opens a button's menu: the strip draws it, over the screen. */
const OpensMenu = createContext<(menu: OpenMenu) => void>(() => undefined);

/** The strip's two ends: `top` under the status column, the actions at the bottom, above the keyboard. */
function Zones({ content, top }: { content: StripContent; top: number }) {
  const keyboardEnd = useKeyboardEnd();
  const keyboardUp = keyboardEnd > 0;
  const keyboard = useKeyboardHeight();
  const window = useWindowDimensions();
  // The keyboard's own frames where iOS gives them; where it gives none (the unfolded Duo's split keyboard has
  // lifted a screen while this read 0), the height it said it was going to, eased as the keyboard moves.
  const announced = useSharedValue(keyboardEnd);
  useEffect(() => {
    announced.value = withTiming(keyboardEnd, { duration: 250, easing: Easing.out(Easing.cubic) });
  }, [announced, keyboardEnd]);
  const bottom = useAnimatedStyle(() => ({ bottom: stripActionsBottom(Math.max(keyboard.value, announced.value)) }));
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const group = content.group.filter(node => node !== null && node !== undefined && node !== false);
  // While the keyboard is up, the button resting on it puts it away, and the "…" button sits above that one. A tall
  // keyboard on a short display leaves little room under the top control: "…" goes first, then both, instead of one over Back.
  const hide = keyboardUp && fitsAboveKeyboard(window.height, keyboardEnd, top);
  const more = fitsAboveKeyboard(window.height, keyboardEnd, top, keyboardUp ? 2 : 1) ? content.more : null;
  // Where each button rests with the keyboard down: the drawn menu (not the system's) takes the keyboard down as it opens.
  const slots = bottomSlots(group.length);
  return (
    <OpensMenu value={setMenu}>
      <View testID="control-strip" pointerEvents="box-none" style={[styles.zone, { top }]}>
        <Slot value={{ edge: 'top', offset: top }}>{content.top}</Slot>
      </View>
      <Animated.View testID="control-strip-actions" pointerEvents="box-none" style={[styles.zone, bottom]}>
        <Slot value={slots.more}>{more}</Slot>
        {hide ? <Slot value={{ edge: 'bottom', offset: stripActionsBottom(keyboardEnd) }}><HideKeyboard /></Slot> : null}
        {keyboardUp ? null : group.length > 1 ? <Group slots={slots.group}>{group}</Group> : <Slot value={slots.group[0] ?? slots.more}>{group[0]}</Slot>}
      </Animated.View>
      {menu ? <StripMenuLayer testID={menu.testID} items={menu.items} source={slotSource(window.height, menu.slot)} onClose={() => setMenu(null)} /> : null}
    </OpensMenu>
  );
}

/**
 * Puts the keyboard away. Dragging or tapping the screen behind does too, but nothing on screen says
 * so: this is the key an iPad's keyboard carries for it, where a thumb already is.
 */
function HideKeyboard() {
  return <StripButton testID="strip-hide-keyboard" ios="keyboard.chevron.compact.down" android="keyboard_hide" label="Hide keyboard" onPress={() => Keyboard.dismiss()} />;
}

/** Related actions as one glass capsule, the way the system groups a toolbar's buttons. */
function Group({ children, slots }: { children: readonly ReactNode[]; slots: readonly StripSlot[] }) {
  const { colors } = useTheme();
  return (
    <View style={styles.group}>
      {/* The glass clips what it holds, so it sits behind the buttons: a badge on the top one shows whole. */}
      <Glass pointerEvents="none" style={[styles.backdrop, SHADOW, { shadowColor: colors.text }]} />
      <InGroup value>{children.map((node, index) => <Slot key={index} value={slots[index] ?? slots[0]}>{node}</Slot>)}</InGroup>
    </View>
  );
}

/**
 * One of the strip's buttons: a glass circle the size of the system's Back button, with a symbol. In
 * the bottom group it is a plain symbol on the group's capsule.
 */
export function StripButton({ ios, android, label, onPress, onLongPress, testID, disabled = false, checked, tint, hint, fill, badge, on = false, dot = false, pulse, held, menu, menuTestID }: {
  ios: ComponentProps<typeof Icon>['ios'];
  android: ComponentProps<typeof Icon>['android'];
  /** What VoiceOver reads: the strip shows symbols only. */
  label: string;
  hint?: string;
  /** What a tap does. Left out for a button whose tap opens `menu`. */
  onPress?: () => void;
  onLongPress?: () => void;
  testID?: string;
  disabled?: boolean;
  /** For a button that turns something on and off: its state. VoiceOver reads it as a switch. */
  checked?: boolean;
  /** The symbol's colour while it is on, or to mark the button's main action. */
  tint?: string;
  /** A solid colour for a button that stands for a feature of its own (Autopilot): the symbol is drawn in white. */
  fill?: string;
  /** A short count or state at the button's corner. VoiceOver reads it from `label`. */
  badge?: string;
  /** The view on screen, among the group's views. */
  on?: boolean;
  /** Something is at work there. VoiceOver reads it from `label`. */
  dot?: boolean;
  /** A ring in the fill's colour that breathes while the feature is at work (`calm`) or beats while it waits for the person (`urgent`). Still with Reduce Motion on. */
  pulse?: 'calm' | 'urgent';
  /**
   * More about the button, as a menu that opens out of it when it is held. VoiceOver, Switch Control
   * and Voice Control get the same rows as the button's actions.
   */
  held?: readonly StripMenuItem[];
  /** For the "…" button: the menu a tap opens out of it. */
  menu?: readonly StripMenuItem[];
  /** The opened menu's `testID`; its rows are `<menuTestID>-<id>`. */
  menuTestID?: string;
}) {
  const { colors } = useTheme();
  const grouped = use(InGroup);
  const openMenu = use(OpensMenu);
  const slot = use(Slot);
  const more = held && held.length > 0 ? held : undefined;
  const rows = menu && menu.length > 0 ? menu : more;
  // A button of its own is the system's glass (a flat fill where there is none); a filled one is its colour.
  const looks = [styles.button, grouped ? null : [styles.round, { shadowColor: colors.text }, fill ? { backgroundColor: fill } : null], on ? [styles.round, { backgroundColor: withAlpha(colors.accent, 0.15), shadowOpacity: 0 }] : null];
  const face = (
    <>
      {grouped || fill ? null : <Glass interactive pointerEvents="none" style={styles.backdrop} />}
      {pulse && !grouped ? <Pulse key={pulse} color={fill ?? tint ?? colors.text} urgent={pulse === 'urgent'} /> : null}
      <Icon ios={ios} android={android} size={20} color={fill ? symbolOn(fill) : tint ?? colors.text} />
      {dot ? <View style={[styles.dot, { backgroundColor: colors.accent }]} /> : null}
      {badge ? (
        <View style={[styles.badge, grouped ? styles.groupedBadge : null, { backgroundColor: colors.card, borderColor: fill ?? colors.glassEdge }]}>
          <Text maxScale={1.2} numberOfLines={1} style={[styles.badgeText, { color: colors.text }]}>{badge}</Text>
        </View>
      ) : null}
    </>
  );
  if (NativeMenu && rows) {
    // The system presents the menu: the native view lays over the drawn button and takes its touches
    // (a tap, or a hold when the button has its own action), so nothing here is wired to them. The
    // native button is the one element VoiceOver sees (it carries the label, hint, state and the menu,
    // and the system opens the menu as it does for any menu button); the drawn button is hidden from
    // it, so the button is read once. The menu is a snapshot of the rows as drawn, and the system lets
    // the keyboard stay up under it.
    const byId = new Map(rows.map(item => [item.id, item]));
    return (
      <NativeMenu
        testID={testID}
        items={nativeMenuItems(rows)}
        hold={!menu}
        label={label}
        hint={hint}
        checked={checked}
        enabled={!disabled}
        onPress={onPress}
        onSelect={event => byId.get(event.nativeEvent.id)?.onPress()}
        style={styles.native}
      >
        <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={[looks, { opacity: disabled ? 0.5 : 1 }]}>
          {face}
        </View>
      </NativeMenu>
    );
  }
  const hold = more ? () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    openMenu({ items: more, slot, testID: menuTestID ?? 'strip-hold-menu' });
  } : onLongPress;
  const press = menu ? () => openMenu({ items: menu, slot, testID: menuTestID }) : onPress;
  return (
    <Pressable
      testID={testID}
      accessibilityRole={checked === undefined ? 'button' : 'switch'}
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={checked === undefined ? { disabled, selected: on } : { checked, disabled }}
      // What holding the button offers is, for VoiceOver, Switch Control and Voice Control, the button's
      // own actions: they are read as "actions available" and picked without a hold.
      accessibilityActions={more?.map(item => ({ name: item.id, label: item.title }))}
      onAccessibilityAction={more ? event => more.find(item => item.id === event.nativeEvent.actionName)?.onPress() : undefined}
      disabled={disabled}
      onPress={press}
      onLongPress={hold}
      style={({ pressed }) => [looks, { opacity: disabled ? 0.5 : pressedOpacity(pressed) }]}
    >
      {face}
    </Pressable>
  );
}

/** The ring around a button whose feature is at work or waiting: it spreads from the button and fades, over and over. */
function Pulse({ color, urgent }: { color: string; urgent: boolean }) {
  const still = useReducedMotion();
  const beat = useSharedValue(0);
  useEffect(() => {
    if (still) return;
    beat.value = withRepeat(withTiming(1, { duration: urgent ? 1100 : 2600, easing: Easing.out(Easing.quad) }), -1, false);
    return () => cancelAnimation(beat);
  }, [beat, still, urgent]);
  const ring = useAnimatedStyle(() => ({
    opacity: still ? 0.5 : (urgent ? 0.7 : 0.45) * (1 - beat.value),
    transform: [{ scale: still ? 1.12 : 1 + (urgent ? 0.5 : 0.3) * beat.value }],
  }));
  return <Animated.View pointerEvents="none" style={[styles.pulse, { borderColor: color }, ring]} />;
}

/** The strip's Back button. `label` says where it goes when that isn't plain "Back". */
export function StripBack({ onPress, label = 'Back', testID }: { onPress: () => void; label?: string; testID?: string }) {
  return <StripButton testID={testID} ios="chevron.left" android="arrow_back" label={label} onPress={onPress} />;
}

const SHADOW = { shadowOpacity: 0.1, shadowRadius: 10, shadowOffset: { width: 0, height: 3 } };

const styles = StyleSheet.create({
  // In the sidebar, on the status column's axis. Over the screen's rows, which keep clear of it.
  zone: { position: 'absolute', right: STRIP_TRAILING, width: STRIP_BUTTON, gap: STRIP_GAP, zIndex: 10 },
  group: { width: STRIP_BUTTON },
  // The native wrapper lays out as the button it covers, in a column with `gap` and in the capsule.
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: STRIP_BUTTON / 2 },
  native: { width: STRIP_BUTTON, height: STRIP_BUTTON },
  button: { width: STRIP_BUTTON, height: STRIP_BUTTON, alignItems: 'center', justifyContent: 'center' },
  round: { borderRadius: STRIP_BUTTON / 2, ...SHADOW },
  badge: { position: 'absolute', top: -4, right: -6, minWidth: 20, height: 20, borderRadius: 10, borderWidth: 1.5, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  // Within the capsule's side edge.
  groupedBadge: { right: 2 },
  pulse: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: STRIP_BUTTON / 2, borderWidth: 3 },
  dot: { position: 'absolute', top: 8, right: 8, width: 8, height: 8, borderRadius: 4 },
  badgeText: { fontSize: 11, lineHeight: 14, fontWeight: '700' },
});

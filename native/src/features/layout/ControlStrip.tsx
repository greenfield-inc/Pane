import * as Haptics from 'expo-haptics';
import { useIsFocused } from 'expo-router';
import { createContext, Fragment, use, useEffect, useId, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react';
import { Keyboard, Pressable, StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { useTheme } from '@/theme';
import { Icon, pressedOpacity, Text, useGlass, useKeyboardHeight } from '@/ui';

import { ReachesColumn, StatusColumnWidth } from './BesideColumn';
import { StripMenuLayer, type StripMenuItem } from './StripMenuLayer';
import { STRIP_BOTTOM, STRIP_BUTTON, STRIP_GAP, STRIP_TOP, STRIP_TOP_INNER, STRIP_TRAILING } from './statusColumn';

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
 * buttons, and a menu to draw over the whole window.
 */
interface StripStore {
  show(id: string, content: StripContent | null): void;
  cover(id: string, overlay: ReactNode | null): void;
  subscribe(listener: () => void): () => void;
  content(): StripContent | null;
  overlay(): ReactNode | null;
}

function createStripStore(): StripStore {
  const shown = new Map<string, StripContent>();
  const covers = new Map<string, ReactNode>();
  const listeners = new Set<() => void>();
  let content: StripContent | null = null;
  let overlay: ReactNode | null = null;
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
    cover(id, next) {
      covers.delete(id);
      if (next !== null) covers.set(id, next);
      overlay = [...covers.values()].at(-1) ?? null;
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    content: () => content,
    overlay: () => overlay,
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
 * (`more`) and under it the screen's actions as one capsule (`group`). While the keyboard is up there
 * is room for one button, the "…", just above the keyboard. A button with words, and one that belongs to a row (the
 * + of a strip of tabs), stays in its row. Render it as a direct child of the screen's root view,
 * which fills the window. On every other window it draws nothing.
 */
export function ControlStrip({ children, more, group }: { children?: ReactNode; more?: ReactNode; group?: readonly ReactNode[] }) {
  const store = use(StripStoreContext);
  if (!useControlStrip()) return null;
  const content: StripContent = { top: children, more, group: group ?? [] };
  if (store) return <Hosted store={store} content={content} />;
  return <Zones content={content} top={STRIP_TOP} />;
}

/** Hands the focused screen's buttons to the window's strip. */
function Hosted({ store, content }: { store: StripStore; content: StripContent }) {
  const id = useId();
  const focused = useIsFocused();
  useEffect(() => {
    store.show(id, focused ? content : null);
  });
  useEffect(() => () => store.show(id, null), [store, id]);
  return null;
}

/**
 * Draws `overlay` over the whole window where the strip is the window's own, and says so: there a
 * screen ends at the sidebar, and its menu covers the sidebar. False where the screen fills the
 * window and draws the overlay itself.
 */
export function useWindowOverlay(overlay: ReactNode | null): boolean {
  const store = use(StripStoreContext);
  const id = useId();
  useEffect(() => {
    store?.cover(id, overlay);
  });
  useEffect(() => () => store?.cover(id, null), [store, id]);
  return store !== null;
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
  const overlay = useSyncExternalStore(store.subscribe, store.overlay);
  return (
    <>
      {content === null ? null : <Zones content={content} top={STRIP_TOP_INNER} />}
      {overlay}
    </>
  );
}

const InGroup = createContext(false);
/** Opens a held button's menu: the strip draws it, over the screen. */
const HoldMenu = createContext<(items: readonly StripMenuItem[]) => void>(() => undefined);

/** The strip's two ends: `top` under the status column, the actions at the bottom, above the keyboard. */
function Zones({ content, top }: { content: StripContent; top: number }) {
  const keyboardUp = useKeyboardUp();
  const keyboard = useKeyboardHeight();
  const bottom = useAnimatedStyle(() => ({ bottom: keyboard.value > 0 ? keyboard.value + STRIP_GAP : STRIP_BOTTOM }));
  const [held, setHeld] = useState<readonly StripMenuItem[] | null>(null);
  const group = content.group.filter(node => node !== null && node !== undefined && node !== false);
  return (
    <HoldMenu value={setHeld}>
      <View testID="control-strip" pointerEvents="box-none" style={[styles.zone, { top }]}>{content.top}</View>
      <Animated.View testID="control-strip-actions" pointerEvents="box-none" style={[styles.zone, bottom]}>
        {content.more}
        {keyboardUp ? null : group.length > 1 ? <Group>{group}</Group> : group[0]}
      </Animated.View>
      {held ? <StripMenuLayer testID="strip-hold-menu" items={held} onClose={() => setHeld(null)} /> : null}
    </HoldMenu>
  );
}

/** Related actions as one glass capsule, the way the system groups a toolbar's buttons. */
function Group({ children }: { children: readonly ReactNode[] }) {
  const { colors } = useTheme();
  const glass = useGlass();
  return (
    <View style={[styles.group, glass.style, { shadowColor: colors.text }]}>
      <InGroup value>{children.map((node, index) => <Fragment key={index}>{node}</Fragment>)}</InGroup>
    </View>
  );
}

function useKeyboardUp(): boolean {
  const [up, setUp] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const show = Keyboard.addListener('keyboardWillShow', () => setUp(true));
    const hide = Keyboard.addListener('keyboardWillHide', () => setUp(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return up;
}

/**
 * One of the strip's buttons: a glass circle the size of the system's Back button, with a symbol. In
 * the bottom group it is a plain symbol on the group's capsule.
 */
export function StripButton({ ios, android, label, onPress, onLongPress, testID, disabled = false, checked, tint, hint, fill, badge, pulse, held }: {
  ios: ComponentProps<typeof Icon>['ios'];
  android: ComponentProps<typeof Icon>['android'];
  /** What VoiceOver reads: the strip shows symbols only. */
  label: string;
  hint?: string;
  onPress: () => void;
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
  /** A ring in the fill's colour that breathes while the feature is at work (`calm`) or beats while it waits for the person (`urgent`). Still with Reduce Motion on. */
  pulse?: 'calm' | 'urgent';
  /** More about the button, as a menu that opens when it is held. */
  held?: readonly StripMenuItem[];
}) {
  const { colors } = useTheme();
  const glass = useGlass();
  const grouped = use(InGroup);
  const openHeld = use(HoldMenu);
  const hold = held && held.length > 0 ? () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    openHeld(held);
  } : onLongPress;
  return (
    <Pressable
      testID={testID}
      accessibilityRole={checked === undefined ? 'button' : 'switch'}
      accessibilityLabel={label}
      accessibilityHint={hint ?? (held && held.length > 0 ? 'Hold for more' : undefined)}
      accessibilityState={checked === undefined ? { disabled } : { checked, disabled }}
      disabled={disabled}
      onPress={onPress}
      onLongPress={hold}
      style={({ pressed }) => [styles.button, grouped ? null : [styles.round, glass.style, { shadowColor: colors.text }, fill ? { backgroundColor: fill } : null], { opacity: disabled ? 0.5 : pressedOpacity(pressed) }]}
    >
      {pulse && !grouped ? <Pulse key={pulse} color={fill ?? tint ?? colors.text} urgent={pulse === 'urgent'} /> : null}
      <Icon ios={ios} android={android} size={20} color={fill ? '#fff' : tint ?? colors.text} />
      {badge ? (
        <View style={[styles.badge, { backgroundColor: colors.card, borderColor: fill ?? colors.glassEdge }]}>
          <Text maxScale={1.2} numberOfLines={1} style={[styles.badgeText, { color: colors.text }]}>{badge}</Text>
        </View>
      ) : null}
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
  group: { width: STRIP_BUTTON, borderRadius: STRIP_BUTTON / 2, ...SHADOW },
  button: { width: STRIP_BUTTON, height: STRIP_BUTTON, alignItems: 'center', justifyContent: 'center' },
  round: { borderRadius: STRIP_BUTTON / 2, ...SHADOW },
  badge: { position: 'absolute', top: -4, right: -6, minWidth: 20, height: 20, borderRadius: 10, borderWidth: 1.5, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  pulse: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: STRIP_BUTTON / 2, borderWidth: 3 },
  badgeText: { fontSize: 11, lineHeight: 14, fontWeight: '700' },
});

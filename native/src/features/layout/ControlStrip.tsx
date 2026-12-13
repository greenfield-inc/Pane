import { useIsFocused } from 'expo-router';
import { createContext, use, useEffect, useId, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';
import { Icon, pressedOpacity, useGlass } from '@/ui';

import { ReachesColumn, StatusColumnWidth } from './BesideColumn';
import { STRIP_BUTTON, STRIP_GAP, STRIP_TOP, STRIP_TRAILING } from './statusColumn';

/**
 * Where the strip is drawn in a window whose sides are padded as a whole (the unfolded iPhone Duo):
 * a screen there stops short of the status column, and a view outside its parent takes no taps. So
 * `WideFrame` holds the strip over the padding (`StripHost`) and the open screen hands it its buttons.
 */
interface StripStore {
  show(id: string, buttons: ReactNode | null): void;
  subscribe(listener: () => void): () => void;
  current(): ReactNode | null;
}

function createStripStore(): StripStore {
  const shown = new Map<string, ReactNode>();
  const listeners = new Set<() => void>();
  let current: ReactNode | null = null;
  return {
    show(id, buttons) {
      // The screen that showed its buttons last is the one on top.
      shown.delete(id);
      if (buttons !== null) shown.set(id, buttons);
      current = [...shown.values()].at(-1) ?? null;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    current: () => current,
  };
}

const StripStoreContext = createContext<StripStore | null>(null);

/**
 * Whether this window stacks a screen's controls under the status column (the iPhone Duo, folded or
 * unfolded). A bar asks before it draws Back or a symbol button in its row: where this is true, the
 * button goes in the screen's `ControlStrip`.
 */
export function useControlStrip(): boolean {
  const reaches = use(ReachesColumn);
  const beside = use(StatusColumnWidth) > 0;
  const hosted = use(StripStoreContext) !== null;
  return reaches && (beside || hosted);
}

/** Whether the strip is the window's own, in its side padding (the unfolded iPhone Duo). */
export function useStripHosted(): boolean {
  return use(StripStoreContext) !== null;
}

/**
 * A screen's controls on the iPhone Duo, stacked under the status column where iOS puts its own
 * toolbar and Back button (HIG, Designing for iPhone Duo: vertical controls). Back or Close comes
 * first, then the screen's main symbol buttons; a button with words, and one that belongs to a row
 * (the + of a strip of tabs), stays in its row. Render it as a direct child of the screen's root view,
 * which starts at the top of the window. On every other window it draws nothing.
 */
export function ControlStrip({ children }: { children: ReactNode }) {
  const store = use(StripStoreContext);
  if (!useControlStrip()) return null;
  if (store) return <Hosted store={store}>{children}</Hosted>;
  return <StripView>{children}</StripView>;
}

/** Hands the focused screen's buttons to the window's strip. */
function Hosted({ store, children }: { store: StripStore; children: ReactNode }) {
  const id = useId();
  const focused = useIsFocused();
  useEffect(() => {
    store.show(id, focused ? children : null);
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
  const buttons = useSyncExternalStore(store.subscribe, store.current);
  return buttons === null ? null : <StripView>{buttons}</StripView>;
}

function StripView({ children }: { children: ReactNode }) {
  return <View testID="control-strip" pointerEvents="box-none" style={styles.strip}>{children}</View>;
}

/** One of the strip's buttons: a glass circle the size of the system's Back button, with a symbol. */
export function StripButton({ ios, android, label, onPress, testID, disabled = false, checked, tint }: {
  ios: ComponentProps<typeof Icon>['ios'];
  android: ComponentProps<typeof Icon>['android'];
  /** What VoiceOver reads: the strip shows symbols only. */
  label: string;
  onPress: () => void;
  testID?: string;
  disabled?: boolean;
  /** For a button that turns something on and off: its state. VoiceOver reads it as a switch. */
  checked?: boolean;
  /** The symbol's colour while it is on, or to mark the button's main action. */
  tint?: string;
}) {
  const { colors } = useTheme();
  const glass = useGlass();
  return (
    <Pressable
      testID={testID}
      accessibilityRole={checked === undefined ? 'button' : 'switch'}
      accessibilityLabel={label}
      accessibilityState={checked === undefined ? { disabled } : { checked, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.button, glass.style, { shadowColor: colors.text, opacity: disabled ? 0.5 : pressedOpacity(pressed) }]}
    >
      <Icon ios={ios} android={android} size={20} color={tint ?? colors.text} />
    </Pressable>
  );
}

/** The strip's Back button. `label` says where it goes when that isn't plain "Back". */
export function StripBack({ onPress, label = 'Back', testID }: { onPress: () => void; label?: string; testID?: string }) {
  return <StripButton testID={testID} ios="chevron.left" android="arrow_back" label={label} onPress={onPress} />;
}

const styles = StyleSheet.create({
  // Over the screen's rows, which keep clear of it (`BesideColumn`); scrolled rows pass under its glass.
  strip: { position: 'absolute', top: STRIP_TOP, right: STRIP_TRAILING, width: STRIP_BUTTON, gap: STRIP_GAP, zIndex: 10 },
  button: {
    width: STRIP_BUTTON,
    height: STRIP_BUTTON,
    borderRadius: STRIP_BUTTON / 2,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOpacity: 0.1,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
  },
});

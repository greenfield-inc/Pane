import { useEffect, useId, type ReactNode } from 'react';
import { AccessibilityInfo, ActionSheetIOS, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { create } from 'zustand';

import { useKeyboardVisible } from '@/features/layout/useKeyboardVisible';
import { useTheme } from '@/theme';

import { failureHaptic } from './feedback';
import { actionSheetOptions, dismissToast, failureMessage, showToast, toastDuration, useActionMenuStore, useToastStore, type ActionMenu, type Toast } from './toast';
import { Icon } from './Icon';
import { SHEET_MAX_WIDTH } from './Sheet';
import { Text } from './Text';

/** A failed action, as a toast with the failure buzz: what failed and why. */
export function toastFailure(what: string, error?: unknown, duration?: number): void {
  failureHaptic();
  showToast({ message: failureMessage(what, error), tone: 'danger', duration });
}

/** A toast's widest, so it stays a readable line on a tablet or an unfolded phone. */
const TOAST_MAX_WIDTH = 520;

/**
 * The toast's card: one to three lines and at most one button. Every toast draws with it,
 * the archive Undo bar included, so they all look alike.
 */
export function ToastCard({ message, tone = 'note', action, onDismiss, waiting = 0, testID, actionTestID, actionLabel }: Toast & {
  /** A tap on the message dismisses it; left out for a toast that must stay (a held Undo). */
  onDismiss?: () => void;
  /** How many more toasts wait behind this one. */
  waiting?: number;
  testID?: string;
  actionTestID?: string;
  /** What a screen reader says for the button, when its label alone doesn't say it. */
  actionLabel?: string;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const icon = tone === 'danger'
    ? <Icon ios="exclamationmark.circle" android="error" size={16} color={colors.danger} />
    : tone === 'success' ? <Icon ios="checkmark.circle" android="check_circle" size={16} color={colors.success} /> : null;
  const line: ReactNode = (
    <>
      {/* One fixed box, so the text starts at the same place with either icon. */}
      {icon ? <View style={styles.icon}>{icon}</View> : null}
      <Text variant="subhead" numberOfLines={3} style={styles.message}>{message}</Text>
    </>
  );
  return (
    <View
      testID={testID}
      accessibilityLiveRegion={tone === 'danger' ? 'assertive' : 'polite'}
      accessibilityRole="alert"
      style={[styles.card, { borderRadius: theme.radius.lg, backgroundColor: colors.surfacePressed, borderColor: colors.border }]}
    >
      {onDismiss ? (
        <Pressable testID={testID ? `${testID}-dismiss` : undefined} accessibilityRole="button" accessibilityLabel={waiting > 0 ? `${message} ${waiting} more` : message} accessibilityHint="Dismiss" onPress={onDismiss} style={styles.line}>
          {line}
          {waiting > 0 ? <Text testID={testID ? `${testID}-waiting` : undefined} variant="footnote" tone="muted" style={styles.waiting}>{`+${waiting}`}</Text> : null}
          {/* A failure stays until it is dismissed: show how. */}
          {tone === 'danger' ? <View style={styles.icon}><Icon ios="xmark" android="close" size={14} color={colors.textSecondary} /></View> : null}
        </Pressable>
      ) : <View style={styles.line}>{line}</View>}
      {action ? (
        <Pressable
          testID={actionTestID}
          accessibilityRole="button"
          accessibilityLabel={actionLabel ?? action.label}
          onPress={action.onPress}
          android_ripple={{ color: colors.border }}
          style={({ pressed }) => [styles.action, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Text variant="subhead" tone="accent" style={styles.actionLabel}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** The toast hosts mounted, the root's first: a sheet drawn over the app mounts one inside itself. */
const useToastHosts = create<{ hosts: readonly string[] }>(() => ({ hosts: [] }));

/**
 * Draws the toast on screen above the bottom of the window. Render it once at the root, and once
 * inside each `Modal` a failure can happen under: a Modal covers the root's, so the host mounted
 * last draws the toast. A failure stays until it is tapped; the next one waiting then shows. Each
 * toast is read aloud (the live region does it on Android, an announcement on the iPhone).
 */
export function ToastHost() {
  const insets = useSafeAreaInsets();
  const host = useId();
  useEffect(() => {
    useToastHosts.setState(state => ({ hosts: [...state.hosts, host] }));
    return () => useToastHosts.setState(state => ({ hosts: state.hosts.filter(mounted => mounted !== host) }));
  }, [host]);
  const onTop = useToastHosts(state => state.hosts.at(-1) === host);
  const shown = useToastStore(state => state.queue[0]);
  const waiting = useToastStore(state => state.queue.length - 1);
  const keyboardVisible = useKeyboardVisible();
  const duration = shown ? toastDuration(shown) : 0;
  const id = shown?.id;
  const message = shown?.message;
  useEffect(() => {
    if (id === undefined || !onTop) return;
    if (Platform.OS === 'ios' && message) AccessibilityInfo.announceForAccessibility(message);
    if (duration === 0) return;
    const timer = setTimeout(() => dismissToast(id), duration);
    return () => clearTimeout(timer);
    // One timer and one announcement per toast, whatever else about it re-renders.
  }, [id, onTop]);
  if (!shown || !onTop) return null;
  const { action } = shown;
  return (
    // Clear of a composer or a pager bar at the bottom of the screen; just above the keyboard while it is up.
    <View pointerEvents="box-none" style={[styles.host, { bottom: keyboardVisible ? 12 : insets.bottom + 96, paddingLeft: 16 + insets.left, paddingRight: 16 + insets.right }]}>
      <View style={styles.width}>
        <ToastCard
          {...shown}
          testID="toast"
          actionTestID="toast-action"
          waiting={Math.max(waiting, 0)}
          onDismiss={() => dismissToast(shown.id)}
          action={action ? { label: action.label, onPress: () => { dismissToast(shown.id); action.onPress(); } } : undefined}
        />
      </View>
    </View>
  );
}

/**
 * Opens a long press's menu: the iPhone's action sheet, or on Android a sheet of rows from the
 * bottom of the screen (`ActionMenuHost`), which Back, Cancel or a tap outside closes.
 */
export function showActionMenu(menu: ActionMenu): void {
  if (menu.actions.length === 0) return;
  if (Platform.OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions(actionSheetOptions(menu), index => menu.actions[index]?.onPress());
    return;
  }
  useActionMenuStore.setState({ menu });
}

/** Android's action menu. Render it once, at the root. */
export function ActionMenuHost() {
  const theme = useTheme();
  const { colors } = theme;
  const insets = useSafeAreaInsets();
  const menu = useActionMenuStore(state => state.menu);
  const close = () => useActionMenuStore.setState({ menu: null });
  if (Platform.OS === 'ios') return null;
  return (
    <Modal visible={menu !== null} transparent animationType="fade" onRequestClose={close} statusBarTranslucent navigationBarTranslucent>
      <Pressable testID="action-menu-scrim" accessibilityRole="button" accessibilityLabel="Cancel" style={[styles.fill, { backgroundColor: colors.scrim }]} onPress={close} />
      {menu ? (
        <View
          testID="action-menu"
          accessibilityViewIsModal
          style={[styles.menu, { backgroundColor: colors.surface, borderColor: colors.border, borderTopLeftRadius: theme.radius.lg + 4, borderTopRightRadius: theme.radius.lg + 4, paddingBottom: Math.max(insets.bottom, 8) }]}
        >
          {menu.title || menu.message ? (
            <View style={[styles.menuHeader, { borderBottomColor: colors.border }]} accessible accessibilityRole="header">
              {menu.title ? <Text variant="callout" numberOfLines={2} style={styles.menuTitle}>{menu.title}</Text> : null}
              {menu.message ? <Text variant="footnote" tone="muted" numberOfLines={2}>{menu.message}</Text> : null}
            </View>
          ) : null}
          <ScrollView bounces={false} accessibilityRole="menu">
            {menu.actions.map((action, index) => (
              <MenuRow
                key={`${index}:${action.label}`}
                testID={`action-menu-${index}`}
                label={action.label}
                icon={action.icon ? <Icon ios={action.icon.ios} android={action.icon.android} size={20} color={action.destructive ? colors.danger : colors.textSecondary} /> : null}
                danger={action.destructive === true}
                onPress={() => { close(); action.onPress(); }}
              />
            ))}
            <View style={[styles.menuDivider, { backgroundColor: colors.border }]} />
            <MenuRow testID="action-menu-cancel" label="Cancel" icon={null} danger={false} muted onPress={close} />
          </ScrollView>
        </View>
      ) : null}
    </Modal>
  );
}

function MenuRow({ label, icon, danger, muted = false, onPress, testID }: { label: string; icon: ReactNode; danger: boolean; muted?: boolean; onPress: () => void; testID: string }) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="menuitem"
      accessibilityLabel={label}
      onPress={onPress}
      android_ripple={{ color: colors.surfacePressed }}
      style={({ pressed }) => [styles.menuRow, Platform.OS !== 'android' && pressed && { backgroundColor: colors.surfacePressed }]}
    >
      {icon ? <View style={styles.menuIcon}>{icon}</View> : null}
      <Text variant="rowTitle" tone={danger ? 'danger' : muted ? 'secondary' : 'primary'} numberOfLines={1} style={styles.message}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  host: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  width: { width: '100%', maxWidth: TOAST_MAX_WIDTH },
  card: { flexDirection: 'row', alignItems: 'center', minHeight: 48, borderWidth: StyleSheet.hairlineWidth },
  line: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 14, paddingRight: 8, paddingVertical: 10 },
  icon: { width: 16, height: 20, alignItems: 'center', justifyContent: 'center' },
  message: { flex: 1, minWidth: 0 },
  waiting: { fontVariant: ['tabular-nums'] },
  action: { minHeight: 48, minWidth: 64, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  actionLabel: { fontWeight: '600' },
  menu: { borderTopWidth: StyleSheet.hairlineWidth, maxHeight: '80%', width: '100%', maxWidth: SHEET_MAX_WIDTH, alignSelf: 'center', overflow: 'hidden' },
  menuHeader: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 12, gap: 2, borderBottomWidth: StyleSheet.hairlineWidth },
  menuTitle: { fontWeight: '600' },
  menuRow: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20 },
  menuIcon: { width: 24, alignItems: 'center' },
  menuDivider: { height: StyleSheet.hairlineWidth },
});

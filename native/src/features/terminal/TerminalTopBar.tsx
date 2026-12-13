import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useDaemon } from '@/daemon';
import { BesideColumn } from '@/features/layout/BesideColumn';
import { ControlStrip, StripBack, StripButton, useControlStrip } from '@/features/layout/ControlStrip';
import type { StripMenuItem } from '@/features/layout/StripMenuLayer';
import { useTheme } from '@/theme';
import { Icon, ListRow, Text } from '@/ui';

import { ComposerSheet, useAfterSheetCloses } from '../composer/ComposerSheet';
import { ReadOnlyChip } from '../hosts/ReadOnlyChip';
import { useShowsBack, useWideLayout } from '../layout/wideLayout';
import { ConnectionBar, presenceLabel } from '../hosts/ConnectionStatus';
import { useConnectionPresence } from '../hosts/useConnectionPresence';
import { MachineMark } from '../machines/MachineMark';
import { useMachines } from '../machines/useMachines';

/**
 * The web app's status bar, drawn below the top safe area: back, the machine
 * dot and name, the pane name, and a "…" menu with host settings and, when a
 * terminal is open, Clear scrollback. Once the grace window passes, the
 * connection bar sits under it. `trailing` draws just left of the "…" menu (a
 * Session's Approvals pill), given the bar's width so it can shrink before the
 * title does.
 */
export function TerminalTopBar({ paneName, onClearScrollback, menu, onModel, onNewTab, trailing }: {
  paneName: string;
  onClearScrollback?: () => void;
  /** Opens the open chat's model and options: a sidebar button on the iPhone Duo. */
  onModel?: () => void;
  /** Opens the new-tab sheet: a sidebar button on the iPhone Duo. */
  onNewTab?: () => void;
  /** What the screen adds to the "…" menu, above Clear scrollback and Settings. */
  menu?: readonly StripMenuItem[];
  trailing?: (barWidth: number | null) => ReactNode;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const insets = useSafeAreaInsets();
  const { profile } = useDaemon();
  const { presence, notice, retry } = useConnectionPresence();
  const current = useMachines().find(machine => machine.current);
  const [menuOpen, setMenuOpen] = useState(false);
  const [barWidth, setBarWidth] = useState<number | null>(null);
  const showsBack = useShowsBack();
  // On the folded iPhone Duo, Back and the "…" menu stack under the status column (ControlStrip).
  const strip = useControlStrip();
  // On a folded phone, a Pane opened from Home shows Home over it (HomeOver) and stays open under it.
  const homeOver = useWideLayout(state => !state.wide && state.depth === 2);
  const setHomeOver = useWideLayout(state => state.setHomeOver);
  const wide = useWideLayout(state => state.wide);
  const { afterClose, onDismiss } = useAfterSheetCloses();
  const choose = (action: () => void) => {
    afterClose(action);
    setMenuOpen(false);
  };
  const items: StripMenuItem[] = [
    ...(menu ?? []),
    ...(onClearScrollback ? [{ id: 'clear', title: 'Clear scrollback', ios: 'clear' as const, android: 'clear_all' as const, destructive: true, onPress: onClearScrollback }] : []),
    { id: 'settings', title: 'Settings', ios: 'gearshape', android: 'settings', onPress: () => router.push('/settings') },
  ];

  return (
    <>
      {/* On the page's wash, with no line under it. */}
      <BesideColumn style={{ paddingTop: insets.top }}>
        <View style={styles.row} onLayout={trailing ? ({ nativeEvent: { layout } }) => setBarWidth(layout.width) : undefined}>
          <View style={styles.leading}>
            {showsBack && !strip ? (
            <Pressable
              testID="terminal-back"
              accessibilityRole="button"
              accessibilityLabel={homeOver ? 'Home' : paneName ? `Back from ${paneName}` : 'Back'}
              hitSlop={6}
              onPress={() => (homeOver ? setHomeOver(true) : router.back())}
              style={({ pressed }) => [
                styles.back,
                { borderRadius: theme.radius.md, backgroundColor: pressed ? colors.surfacePressed : 'transparent' },
              ]}
            >
              <Icon ios="chevron.left" android="arrow_back" size={20} color={colors.textSecondary} />
            </Pressable>
            ) : null}
            {/* The machine's own mark, as on home and in Settings: it pulses and dims with the connection. */}
            <View style={styles.mark}>{current ? <MachineMark os={current.os} slot={current.slot} state={current.state} /> : null}</View>
            <View style={styles.text}>
              <View style={styles.titleRow}>
                <Text
                  variant="subhead"
                  style={[styles.semibold, styles.machine]}
                  numberOfLines={1}
                  accessibilityLabel={presenceLabel(presence, profile.label)}
                >
                  {profile.label}
                </Text>
                {paneName ? (
                  <>
                    <Text variant="subhead" tone="muted" importantForAccessibility="no" accessibilityElementsHidden>›</Text>
                    <Text variant="subhead" tone="secondary" style={styles.pane} numberOfLines={1}>{paneName}</Text>
                  </>
                ) : null}
              </View>
            </View>
          </View>
          {current?.readOnly ? <ReadOnlyChip /> : null}
          {trailing?.(barWidth)}
          {strip ? null : <Pressable
            testID="terminal-more"
            accessibilityRole="button"
            accessibilityLabel="More"
            hitSlop={6}
            onPress={() => setMenuOpen(true)}
            style={({ pressed }) => [
              styles.more,
              { borderRadius: theme.radius.md, backgroundColor: pressed ? colors.surfacePressed : 'transparent' },
            ]}
          >
            <Icon ios="ellipsis" android="more_horiz" size={20} color={colors.textSecondary} />
          </Pressable>}
        </View>
        {/* Everywhere but the iPhone Duo the menu is a sheet; there it opens out of its strip button (`menu` on StripButton). */}
        <ComposerSheet
          visible={menuOpen && !strip}
          onClose={() => setMenuOpen(false)}
          onDismiss={onDismiss}
          testID="terminal-menu"
        >
          {items.map(item => (
            <ListRow
              key={item.id}
              testID={`terminal-menu-${item.id}`}
              title={item.title}
              subtitle={item.id === 'clear' ? "Clears this terminal's history here and on the host" : undefined}
              leading={<Icon ios={item.ios} android={item.android} size={18} color={colors.textSecondary} />}
              onPress={() => choose(item.onPress)}
            />
          ))}
        </ComposerSheet>
      </BesideColumn>
      {/* The iPhone Duo's sidebar: Back under the status column; at the bottom the menu, then the chat's model, a new tab and Home as one group. */}
      <ControlStrip
        more={<StripButton testID="terminal-more" ios="ellipsis" android="more_horiz" label="More" menu={items} menuTestID="terminal-menu" />}
        group={[
          onModel ? <StripButton key="model" testID="terminal-model" ios="slider.horizontal.3" android="tune" label="Model and options" onPress={onModel} /> : null,
          onNewTab ? <StripButton key="new-tab" testID="terminal-new-tab" ios="plus" android="add" label="New tab" onPress={onNewTab} /> : null,
          wide ? null : <StripButton key="home" testID="terminal-home" ios="house" android="home" label="Home" held={HOME_HELD} onPress={() => (homeOver ? setHomeOver(true) : router.dismissTo('/'))} />,
        ]}
      >
        {showsBack ? <StripBack testID="terminal-back" label={homeOver ? 'Home' : paneName ? `Back from ${paneName}` : 'Back'} onPress={() => (homeOver ? setHomeOver(true) : router.back())} /> : null}
      </ControlStrip>
      <ConnectionBar notice={notice} onRetry={retry} />
    </>
  );
}

/** Held, the sidebar's Home button goes straight to Home's two lists. */
const HOME_HELD: readonly StripMenuItem[] = [
  { id: 'recent', title: 'Recent', ios: 'clock', android: 'schedule', onPress: () => router.push('/recent') },
  { id: 'history', title: 'History', ios: 'tray.full', android: 'inventory_2', onPress: () => router.push('/history') },
];

const styles = StyleSheet.create({
  // One fixed box, so the title doesn't shift while the machine list loads.
  mark: { width: 14, height: 14, alignItems: 'center', justifyContent: 'center' },
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 2,
  },
  leading: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  back: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, minWidth: 0 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  semibold: { fontWeight: '600' },
  // The full name, cut short only past half the row, so the Pane's name stays readable.
  machine: { flexShrink: 1, maxWidth: '50%' },
  pane: { flexShrink: 1 },
  more: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
});

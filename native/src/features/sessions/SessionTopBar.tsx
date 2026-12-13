import { LegendList } from '@legendapp/list/react-native';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { pausedMarkOf, type ToolPanel } from '@shared/types/panels';
import type { OrchestrationSessionOverview } from '@shared/types/orchestrationSession';

import { useDaemon, useInvokeQuery, useReadOnlyHost } from '@/daemon';
import { useTheme, withAlpha } from '@/theme';
import { Icon, ListRow, Text } from '@/ui';

import { goBack } from '../app/goBack';
import { sessionWaitingApprovals } from '../approvals/sessionApprovals';
import { useSessionTodoScope } from '../approvals/useSessionTodoScope';
import { ComposerSheet, useAfterSheetCloses } from '../composer/ComposerSheet';
import { Focusable } from '../controller/Focusable';
import { WorkingRing } from '../home/SessionRows';
import { ConnectionBar } from '../hosts/ConnectionStatus';
import { ReadOnlyChip } from '../hosts/ReadOnlyChip';
import { useConnectionPresence } from '../hosts/useConnectionPresence';
import { useShowsBack } from '../layout/wideLayout';
import { useMachines } from '../machines/useMachines';
import { useNotifyShared } from '../notify/hooks';
import { paneDisplayStatus } from '../panes/agentStatus';
import { useAgentStatuses } from '../panes/hooks';
import { usePaneActions } from '../panes/usePaneActions';
import { TAB_TYPES } from '../terminal/PanelTabs';
import { tabView } from '../terminal/panels';
import { useSessionActivity, useSessions } from './hooks';
import { sessionHeaderState, sessionMenuRows, type SessionMenuRow, type SessionSegment } from './sessionHeader';

/** The bar is one height: its text stops growing here. */
const MAX_TEXT_SCALE = 1.3;

export interface SessionTopBarProps {
  sessionId: string;
  /** Null while another of the Session's tabs shows. */
  segment: SessionSegment | null;
  /** Absent until the Session is read: the control then only shows. */
  onSegment?: (segment: SessionSegment) => void;
  /** Every tab but the chat, for the ••• menu. */
  tabs?: readonly ToolPanel[];
  /** The one of them that shows. */
  openTab?: ToolPanel | null;
  onOpenTab?: (panel: ToolPanel) => void;
  /** Offers what a long press on a tab offers: Close, and View live. */
  onTabOptions?: (panel: ToolPanel) => void;
  onAdd?: () => void;
  /** Absent unless the chat shows. */
  onCopyReply?: () => void;
  onClearScrollback?: () => void;
}

/**
 * A Session's header on a phone: back, its name over its machine and what it is doing, the •••
 * menu, then Chat and Approvals with how many wait on you. Files joins them with its own screen.
 * Everything else the Session holds (its Overview, its other tabs, its Panes, a new tab, Pause) is
 * in the menu, and a tab opened from there is named under the control.
 */
export function SessionTopBar({ sessionId, segment, onSegment, tabs, openTab, onOpenTab, onTabOptions, onAdd, onCopyReply, onClearScrollback }: SessionTopBarProps) {
  const theme = useTheme();
  const { colors } = theme;
  const insets = useSafeAreaInsets();
  const { profile } = useDaemon();
  const { live, notice, retry } = useConnectionPresence();
  const machine = useMachines().find(candidate => candidate.current);
  const session = useSessions().data?.sessions.find(candidate => candidate.id === sessionId);
  const activity = useSessionActivity();
  const statuses = useAgentStatuses();
  const shared = useNotifyShared();
  const todos = useSessionTodoScope(sessionId);
  const waiting = sessionWaitingApprovals(shared.data, sessionId, todos).length;
  const [menuOpen, setMenuOpen] = useState(false);
  const showsBack = useShowsBack();
  const name = session?.name ?? '';
  const state = sessionHeaderState({
    live,
    paused: Boolean(session?.paused),
    activity: activity.isError ? undefined : activity.data,
    chatStatus: session && statuses.data ? paneDisplayStatus(statuses.data, session.internalSessionId) : undefined,
    sessionId,
  });

  return (
    <>
      <View style={[styles.bar, { paddingTop: insets.top, borderBottomColor: colors.border }]}>
        <View style={styles.row}>
          <View style={styles.side}>
            {showsBack ? (
              <Pressable
                testID="terminal-back"
                accessibilityRole="button"
                accessibilityLabel={name ? `Back from ${name}` : 'Back'}
                onPress={goBack}
                style={({ pressed }) => [styles.side, { opacity: pressed ? 0.6 : 1 }]}
              >
                <Icon ios="chevron.left" android="arrow_back" size={22} color={colors.accentText} />
              </Pressable>
            ) : null}
          </View>
          <View testID="session-title" style={styles.title} accessible accessibilityRole="header" accessibilityLabel={[name || 'Session', `${profile.label}, ${state}`, machine?.readOnly ? 'Read only' : ''].filter(Boolean).join(', ')}>
            <Text variant="headline" maxScale={MAX_TEXT_SCALE} numberOfLines={1}>{name}</Text>
            <View style={styles.machine}>
              {/* One fixed box, so the name beside it never shifts. */}
              <View style={styles.mark}>
                {state === 'working'
                  ? <WorkingRing size={11} />
                  : <View style={[styles.dot, { backgroundColor: theme.machine[(machine?.slot ?? 0) % theme.machine.length], opacity: state === 'offline' ? 0.5 : 1 }]} />}
              </View>
              <Text testID="session-state" variant="rowDetail" tone="muted" maxScale={MAX_TEXT_SCALE} numberOfLines={1} style={styles.shrink}>{`${profile.label} · ${state}`}</Text>
              {machine?.readOnly ? <ReadOnlyChip /> : null}
            </View>
          </View>
          <Pressable testID="terminal-more" accessibilityRole="button" accessibilityLabel="More" onPress={() => setMenuOpen(true)} style={({ pressed }) => [styles.side, { opacity: pressed ? 0.6 : 1 }]}>
            <Icon ios="ellipsis" android="more_horiz" size={22} color={colors.accentText} />
          </Pressable>
        </View>
        <View accessibilityRole="tablist" style={[styles.segments, { backgroundColor: colors.skeleton }]}>
          <Segment id="chat" title="Chat" selected={segment === 'chat'} onPress={onSegment} />
          <Segment id="approvals" title="Approvals" count={waiting} selected={segment === 'approvals'} onPress={onSegment} />
        </View>
        {openTab ? (
          <View testID="session-open-tab" accessible accessibilityRole="header" accessibilityLabel={`${openTab.title}, ${TAB_TYPES[openTab.type].label}`} style={styles.openTab}>
            <Icon {...tabIcon(openTab)} size={15} color={colors.textSecondary} />
            <Text variant="callout" maxScale={MAX_TEXT_SCALE} numberOfLines={1} style={styles.shrink}>{openTab.title}</Text>
          </View>
        ) : null}
      </View>
      <SessionMenu
        sessionId={sessionId}
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        tabs={tabs ?? []}
        openTab={openTab ?? null}
        paused={session ? Boolean(session.paused) : undefined}
        onOpenTab={onOpenTab}
        onTabOptions={onTabOptions}
        onAdd={onAdd}
        onCopyReply={onCopyReply}
        onClearScrollback={onClearScrollback}
      />
      <ConnectionBar notice={notice} onRetry={retry} />
    </>
  );
}

const tabIcon = (panel: ToolPanel) => {
  const { ios, android } = TAB_TYPES[panel.type];
  return { ios, android };
};

function Segment({ id, title, count = 0, selected, onPress }: { id: SessionSegment; title: string; count?: number; selected: boolean; onPress?: (id: SessionSegment) => void }) {
  const theme = useTheme();
  const { colors } = theme;
  const press = () => {
    if (selected) return;
    void Haptics.selectionAsync();
    onPress?.(id);
  };
  return (
    <Focusable onActivate={press} style={styles.fill}>
      <Pressable
        testID={`session-segment-${id}`}
        accessibilityRole="tab"
        accessibilityLabel={count > 0 ? `${title}, ${count} waiting` : title}
        accessibilityState={{ selected }}
        // 36 drawn, 44 to touch.
        hitSlop={{ top: 4, bottom: 4 }}
        onPress={press}
        style={({ pressed }) => [styles.segment, selected && { backgroundColor: theme.scheme === 'dark' ? withAlpha(colors.text, 0.16) : colors.card, shadowColor: colors.shadow, ...styles.raised }, { opacity: pressed && !selected ? 0.6 : 1 }]}
      >
        <Text variant="callout" maxScale={MAX_TEXT_SCALE} numberOfLines={1} tone={selected ? 'primary' : 'secondary'} style={selected ? styles.bold : undefined}>{title}</Text>
        {count > 0 ? (
          <View style={[styles.badge, { backgroundColor: colors.warning }]}>
            <Text testID="session-approvals-count" variant="caption" maxScale={MAX_TEXT_SCALE} style={[styles.badgeText, { color: colors.onWarning }]}>{count > 99 ? '99+' : String(count)}</Text>
          </View>
        ) : null}
      </Pressable>
    </Focusable>
  );
}

const ACTIONS = {
  'new-tab': { title: 'New tab', ios: 'plus', android: 'add' },
  pause: { title: 'Pause the Session', ios: 'pause', android: 'pause' },
  resume: { title: 'Resume the Session', ios: 'play', android: 'play_arrow' },
  'copy-reply': { title: 'Copy last reply', ios: 'doc.on.doc', android: 'content_copy' },
  clear: { title: 'Clear scrollback', ios: 'clear', android: 'clear_all' },
  settings: { title: 'Settings', ios: 'gearshape', android: 'settings' },
} as const;

const MENU_ROW = 58;
const MENU_LABEL = 34;

function SessionMenu({ sessionId, visible, onClose, tabs, openTab, paused, onOpenTab, onTabOptions, onAdd, onCopyReply, onClearScrollback }: Pick<SessionTopBarProps, 'sessionId' | 'onOpenTab' | 'onTabOptions' | 'onAdd' | 'onCopyReply' | 'onClearScrollback'> & {
  visible: boolean;
  onClose: () => void;
  tabs: readonly ToolPanel[];
  openTab: ToolPanel | null;
  paused: boolean | undefined;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const { height, fontScale } = useWindowDimensions();
  const readOnly = useReadOnlyHost();
  const actions = usePaneActions();
  const overview = useInvokeQuery<OrchestrationSessionOverview>('orchestration-sessions:overview', [{ sessionId }], { enabled: visible });
  const { afterClose, onDismiss } = useAfterSheetCloses();
  const choose = (action: () => void) => {
    afterClose(action);
    onClose();
  };
  const rows = sessionMenuRows({ tabs, panes: overview.data?.panes, canAdd: onAdd !== undefined, paused: readOnly ? undefined : paused, canCopyReply: onCopyReply !== undefined, canClear: onClearScrollback !== undefined });
  const scale = Math.max(1, theme.uiScale * fontScale);
  const full = rows.reduce((sum, row) => sum + (row.kind === 'label' ? MENU_LABEL : MENU_ROW) * scale, 0);
  const icon = (glyph: { ios: Parameters<typeof Icon>[0]['ios']; android: Parameters<typeof Icon>[0]['android'] }): ReactNode => <Icon {...glyph} size={18} color={colors.textSecondary} />;
  const renderRow = (row: SessionMenuRow) => {
    switch (row.kind) {
      case 'label':
        return <Text variant="sectionLabel" tone="muted" accessibilityRole="header" style={styles.menuLabel}>{row.title}</Text>;
      case 'tab': {
        const { panel } = row;
        const view = tabView(panel);
        const options = onTabOptions && view !== 'overview' ? () => choose(() => onTabOptions(panel)) : undefined;
        return (
          <ListRow
            testID={`session-menu-tab-${panel.id}`}
            title={panel.title}
            subtitle={pausedMarkOf(panel) ? 'Paused' : undefined}
            leading={icon(tabIcon(panel))}
            selected={panel.id === openTab?.id}
            value={panel.id === openTab?.id ? 'Open' : undefined}
            onPress={() => choose(() => onOpenTab?.(panel))}
            onLongPress={options}
            accessibilityActions={options ? [{ name: 'options', label: 'Tab options' }] : undefined}
            onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'options') options?.(); }}
            trailing={options ? (
              <Pressable testID={`session-menu-options-${panel.id}`} accessibilityLabel={`Options for ${panel.title}`} hitSlop={12} onPress={options}>
                <Icon ios="ellipsis.circle" android="more_vert" size={20} color={colors.textMuted} />
              </Pressable>
            ) : undefined}
          />
        );
      }
      case 'pane':
        return <ListRow testID={`session-menu-pane-${row.paneId}`} title={row.name} leading={icon({ ios: 'arrow.triangle.branch', android: 'account_tree' })} trailing="chevron" onPress={() => choose(() => router.push({ pathname: '/pane/[paneId]', params: { paneId: row.paneId } }))} />;
      default: {
        const run = {
          'new-tab': () => onAdd?.(),
          pause: () => actions.setSessionPaused(sessionId, true),
          resume: () => actions.setSessionPaused(sessionId, false),
          'copy-reply': () => onCopyReply?.(),
          clear: () => onClearScrollback?.(),
          settings: () => router.push('/settings'),
        }[row.kind];
        return <ListRow testID={row.kind === 'new-tab' ? 'panel-tab-add' : `terminal-menu-${row.kind}`} title={ACTIONS[row.kind].title} leading={icon(ACTIONS[row.kind])} onPress={() => choose(run)} />;
      }
    }
  };
  return (
    <ComposerSheet visible={visible} onClose={onClose} onDismiss={onDismiss} testID="terminal-menu">
      <LegendList
        testID="session-menu-list"
        data={rows}
        keyExtractor={row => row.key}
        getItemType={row => row.kind}
        estimatedItemSize={MENU_ROW}
        extraData={openTab?.id}
        // A list in a sheet needs a set height.
        style={{ height: Math.min(full, height * 0.7) }}
        renderItem={({ item }) => renderRow(item)}
      />
    </ComposerSheet>
  );
}

const styles = StyleSheet.create({
  bar: { borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingHorizontal: 8 },
  side: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, minWidth: 0, alignItems: 'center' },
  machine: { flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '100%' },
  mark: { width: 12, height: 12, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 7, height: 7, borderRadius: 4 },
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  bold: { fontWeight: '600' },
  segments: { flexDirection: 'row', marginHorizontal: 16, marginTop: 4, padding: 3, borderRadius: 22 },
  segment: { minHeight: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 17, paddingHorizontal: 8 },
  raised: { shadowOpacity: 0.12, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } },
  badge: { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  openTab: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 24, marginTop: 8, paddingHorizontal: 16 },
  menuLabel: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
});

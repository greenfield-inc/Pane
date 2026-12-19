import { LegendList } from '@legendapp/list/react-native';
import { router, useIsFocused } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { pausedMarkOf, type ToolPanel } from '@shared/types/panels';
import type { OrchestrationSessionOverview } from '@shared/types/orchestrationSession';

import { useDaemon, useInvokeQuery, useReadOnlyHost } from '@/daemon';
import { useTheme, withAlpha } from '@/theme';
import { Icon, ListRow, pressedOpacity, Segments, Text } from '@/ui';

import { goBack, goHome } from '../app/goBack';
import { useUnheldNotify } from '../approvals/ArchiveUndo';
import { sessionWaitingApprovals } from '../approvals/sessionApprovals';
import { useSessionTodoScope } from '../approvals/useSessionTodoScope';
import { ComposerSheet, useAfterSheetCloses } from '../composer/ComposerSheet';
import { Focusable } from '../controller/Focusable';
import { WorkingRing } from '../home/SessionRows';
import { ConnectionBar } from '../hosts/ConnectionStatus';
import { ReadOnlyChip } from '../hosts/ReadOnlyChip';
import { useConnectionPresence } from '../hosts/useConnectionPresence';
import { useDuo, useSessionThumbs } from '../duo/duoStore';
import { sideShown } from '../duo/duoSteps';
import { badgeText, filled, sessionViews } from '../duo/ThumbRail';
import { useFolded } from '../layout/BesideColumn';
import { ControlStrip, StripBack, StripButton, useControlStrip } from '../layout/ControlStrip';
import { useShowsBack, useWideLayout } from '../layout/wideLayout';
import { useMachines } from '../machines/useMachines';
import { useNotifyShared } from '../notify/hooks';
import { paneDisplayStatus } from '../panes/agentStatus';
import { useAgentStatuses } from '../panes/hooks';
import { useSessionFiles } from '../sessionFiles/hooks';
import { usePaneActions } from '../panes/usePaneActions';
import { TAB_TYPES } from '../terminal/PanelTabs';
import { tabView } from '../terminal/panels';
import { useSessionActivity, useSessions } from './hooks';
import { sessionHeaderState, sessionMenuRows, switcherTabs, type SessionMenuRow, type SessionSegment } from './sessionHeader';

/** The bar is one height: its text stops growing here. */
const MAX_TEXT_SCALE = 1.3;
/** How far down the Duo's show-sidebar button reaches (`DuoLayer`). */
const SIDE_BUTTON = 46;

export interface SessionTopBarProps {
  sessionId: string;
  /** Null while another of the Session's tabs shows. */
  segment: SessionSegment | null;
  onSegment: (segment: SessionSegment) => void;
  /** The Session's chat, first in the tab switcher. */
  chatTab?: ToolPanel;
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
  /** On the Duo: the tabs on each side, and a split icon on each row that opens it on the right. */
  beside?: BesideRows;
}

/** The split on the Duo, for the switcher's and the menu's rows. */
interface BesideRows {
  left: string | null;
  right: string | null;
  onOpen: (panel: ToolPanel) => void;
  onClose: () => void;
}

/**
 * A Session's header on a phone: back, its name over its machine and what it is doing, the tab
 * switcher (with more than one terminal or chat) and the ••• menu, then Chat, Files with how many there are, and Approvals with how many wait on you. Files is
 * left out where the computer has no list of them for this phone.
 * Everything else the Session holds (its Overview, its other tabs, its Panes, a new tab, Pause) is
 * in the menu, and a tab opened from there is named under the control. On the iPhone Duo, Back,
 * the ••• menu, a new tab and Home are in the sidebar (`ControlStrip`); unfolded on its side, the
 * ••• menu and the switcher are thumb buttons on the right edge (`ThumbRail`), and the name and state
 * are left to the Session's row in the sidebar beside it, so the chat runs to the top.
 */
export function SessionTopBar({ sessionId, segment, onSegment, chatTab, tabs, openTab, onOpenTab, onTabOptions, onAdd, onCopyReply, onClearScrollback, beside }: SessionTopBarProps) {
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
  // One dismissed and held for Undo no longer counts.
  const unheld = useUnheldNotify(shared.data);
  const waiting = sessionWaitingApprovals(unheld, sessionId, todos).length;
  const files = useSessionFiles(sessionId);
  const [menuOpen, setMenuOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const switchable = onOpenTab ? switcherTabs(chatTab, tabs ?? []) : [];
  const openTabs = switchable.length > 1 ? () => setSwitcherOpen(true) : null;
  const showsBack = useShowsBack();
  // On the iPhone Duo, Back and the ••• button stack under the status column (ControlStrip).
  const strip = useControlStrip();
  const wide = useWideLayout(layout => layout.wide);
  // On the unfolded Duo on its side, Chat, Files and Approvals are thumb buttons on the right edge.
  const duo = useDuo(state => state.active);
  // With the sidebar away, its button floats over the top left corner: the Session starts under it.
  const underButton = useDuo(state => state.active && !sideShown(state));
  // On the folded Duo they are the buttons at the bottom of the status column instead of the control above, and
  // Back is "‹ Sessions" at the top left.
  const folded = useFolded();
  const fileCount = files.hidden ? null : files.files.length;
  const focused = useIsFocused();
  useEffect(() => {
    if (!duo || !focused) return undefined;
    useSessionThumbs.setState({ shown: { sessionId, segment, waiting, files: fileCount, select: onSegment, openMenu: () => setMenuOpen(true), openTabs } });
    return () => useSessionThumbs.setState(state => (state.shown?.sessionId === sessionId ? { shown: null } : state));
  });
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
      <View style={[styles.bar, { paddingTop: insets.top, borderBottomColor: colors.border }, duo && !openTab && styles.bare, underButton && { paddingTop: insets.top + SIDE_BUTTON }]}>
        {duo ? null : <View style={styles.row}>
          {folded ? (
            <Pressable
              testID="terminal-back"
              accessibilityRole="button"
              accessibilityLabel="Sessions"
              accessibilityHint={name ? `Back from ${name}` : undefined}
              onPress={goBack}
              style={({ pressed }) => [styles.sessions, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Icon ios="chevron.left" android="arrow_back" size={20} color={colors.accentText} />
              <Text variant="callout" tone="accent" maxScale={MAX_TEXT_SCALE}>Sessions</Text>
            </Pressable>
          ) : (
          <View style={[styles.side, openTabs && !strip ? styles.sidePair : null]}>
            {showsBack && !strip ? (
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
          )}
          <View testID="session-title" style={[styles.title, folded && styles.leading]} accessible accessibilityRole="header" accessibilityLabel={[name || 'Session', `${profile.label}, ${state}`, machine?.readOnly ? 'Read only' : ''].filter(Boolean).join(', ')}>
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
          {folded ? null : strip ? <View style={styles.side} /> : (
            <View style={[styles.side, openTabs ? styles.sidePair : null]}>
              {openTabs ? (
                <Pressable testID="session-tabs" accessibilityRole="button" accessibilityLabel="Switch tab" onPress={openTabs} style={({ pressed }) => [styles.side, { opacity: pressed ? 0.6 : 1 }]}>
                  <Icon ios="square.on.square" android="tab" size={20} color={colors.accentText} />
                </Pressable>
              ) : null}
              <Pressable testID="terminal-more" accessibilityRole="button" accessibilityLabel="More" onPress={() => setMenuOpen(true)} style={({ pressed }) => [styles.side, { opacity: pressed ? 0.6 : 1 }]}>
                <Icon ios="ellipsis" android="more_horiz" size={22} color={colors.accentText} />
              </Pressable>
            </View>
          )}
        </View>}
        {duo || folded ? null : (
          <Segments<SessionSegment>
            testIDPrefix="session-segment"
            selected={segment}
            onSelect={onSegment}
            items={[{ id: 'chat', title: 'Chat' }, ...(files.hidden ? [] : [{ id: 'files' as const, title: 'Files', count: files.files.length, counts: files.files.length === 1 ? 'file' : 'files' }]), { id: 'approvals', title: 'Approvals', count: waiting, alert: true }]}
          />
        )}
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
        beside={beside}
      />
      <TabSwitcher
        visible={switcherOpen}
        onClose={() => setSwitcherOpen(false)}
        tabs={switchable}
        current={segment === 'chat' ? chatTab?.id : openTab?.id}
        chatId={chatTab?.id}
        onPick={panel => (panel.id === chatTab?.id ? onSegment('chat') : onOpenTab?.(panel))}
        beside={beside}
      />
      {/* The iPhone Duo's sidebar: Back under the status column; at the bottom the ••• button, which opens the same menu, then a new tab and Home as one group. */}
      <ControlStrip
        more={<StripButton testID="terminal-more" ios="ellipsis" android="more_horiz" label="More" onPress={() => setMenuOpen(true)} />}
        group={folded ? sessionViews({ segment, files: fileCount, waiting, select: onSegment }).map(view => (
          <StripButton key={view.key} testID={`session-thumb-${view.key}`} ios={view.on ? filled(view.ios) : view.ios} android={view.android}
            label={view.badge ? `${view.label}, ${view.counts}` : view.label} tint={view.on ? colors.accentText : undefined}
            badge={view.badge ? badgeText(view.badge) : undefined} onPress={view.onPress} />
        )) : [
          onAdd ? <StripButton key="new-tab" testID="terminal-new-tab" ios="plus" android="add" label="New tab" onPress={onAdd} /> : null,
          wide ? null : <StripButton key="home" testID="terminal-home" ios="house" android="home" label="Home" onPress={goHome} />,
        ]}
      >
        {showsBack && !folded ? <StripBack testID="terminal-back" label={name ? `Back from ${name}` : 'Back'} onPress={goBack} /> : null}
      </ControlStrip>
      <ConnectionBar notice={notice} onRetry={retry} />
    </>
  );
}

const tabIcon = (panel: ToolPanel) => {
  const { ios, android } = TAB_TYPES[panel.type];
  return { ios, android };
};

/**
 * A row's split icon on the Duo: it opens the tab on the right, or, on the tab already there, shows
 * as on and closes the right side. The tab on the left has none. `then` runs it after the sheet closes.
 */
function SplitButton({ panel, title, beside, then }: { panel: ToolPanel; title: string; beside: BesideRows | undefined; then: (action: () => void) => void }) {
  const { colors } = useTheme();
  if (!beside || panel.id === beside.left) return null;
  const on = panel.id === beside.right;
  return (
    <Pressable testID={`split-beside-${panel.id}`} accessibilityRole="button" accessibilityLabel={on ? `Close ${title} on the right` : `Open ${title} on the right`}
      accessibilityState={{ selected: on }} hitSlop={8} onPress={() => then(() => (on ? beside.onClose() : beside.onOpen(panel)))}
      style={({ pressed }) => [styles.split, { borderColor: on ? colors.accent : colors.border, backgroundColor: on ? withAlpha(colors.accent, 0.12) : colors.card, opacity: pressedOpacity(pressed) }]}>
      <Icon ios="rectangle.split.2x1" android="vertical_split" size={16} color={on ? colors.accentText : colors.textSecondary} />
    </Pressable>
  );
}

/** The Session's terminals and chats, the current one marked; a tap switches to it. */
function TabSwitcher({ visible, onClose, tabs, current, chatId, onPick, beside }: {
  visible: boolean;
  onClose: () => void;
  tabs: readonly ToolPanel[];
  current: string | undefined;
  chatId: string | undefined;
  onPick: (panel: ToolPanel) => void;
  beside?: BesideRows;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const { height, fontScale } = useWindowDimensions();
  const { afterClose, onDismiss } = useAfterSheetCloses();
  // As the ••• menu: a list in a sheet needs a set height, and it scrolls past 70% of the window.
  const full = tabs.length * MENU_ROW * Math.max(1, theme.uiScale * fontScale);
  return (
    <ComposerSheet visible={visible} onClose={onClose} onDismiss={onDismiss} testID="session-tabs-sheet">
      <LegendList
        testID="session-tabs-list"
        data={tabs}
        keyExtractor={panel => panel.id}
        estimatedItemSize={MENU_ROW}
        extraData={`${current}|${beside?.left}|${beside?.right}`}
        style={{ height: Math.min(full, height * 0.7) }}
        renderItem={({ item: panel }) => {
          const chat = panel.id === chatId;
          return (
            <ListRow
              testID={`session-tabs-${panel.id}`}
              title={chat ? 'Chat' : panel.title}
              leading={<Icon {...(chat ? CHAT_ICON : tabIcon(panel))} size={18} color={colors.textSecondary} />}
              selected={panel.id === current}
              value={panel.id === current ? 'Open' : undefined}
              onPress={() => {
                afterClose(() => onPick(panel));
                onClose();
              }}
              trailing={<SplitButton panel={panel} title={chat ? 'Chat' : panel.title} beside={beside} then={action => {
                afterClose(action);
                onClose();
              }} />}
            />
          );
        }}
      />
    </ComposerSheet>
  );
}

const CHAT_ICON = { ios: 'bubble.left', android: 'chat_bubble' } as const;

const ACTIONS = {
  'new-tab': { title: 'New tab', ios: 'plus', android: 'add' },
  'new-pane': { title: 'New Pane in this Session', ios: 'arrow.triangle.branch', android: 'call_split' },
  pause: { title: 'Pause the Session', ios: 'pause', android: 'pause' },
  resume: { title: 'Resume the Session', ios: 'play', android: 'play_arrow' },
  'copy-reply': { title: 'Copy last reply', ios: 'doc.on.doc', android: 'content_copy' },
  clear: { title: 'Clear scrollback', ios: 'clear', android: 'clear_all' },
  settings: { title: 'Settings', ios: 'gearshape', android: 'settings' },
} as const;

const MENU_ROW = 58;
const MENU_LABEL = 34;

function SessionMenu({ sessionId, visible, onClose, tabs, openTab, paused, onOpenTab, onTabOptions, onAdd, onCopyReply, onClearScrollback, beside }: Pick<SessionTopBarProps, 'sessionId' | 'onOpenTab' | 'onTabOptions' | 'onAdd' | 'onCopyReply' | 'onClearScrollback' | 'beside'> & {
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
            trailing={(
              <View style={styles.trailing}>
                <SplitButton panel={panel} title={panel.title} beside={beside} then={choose} />
                {options ? (
                  <Pressable testID={`session-menu-options-${panel.id}`} accessibilityLabel={`Options for ${panel.title}`} hitSlop={12} onPress={options}>
                    <Icon ios="ellipsis.circle" android="more_vert" size={20} color={colors.textMuted} />
                  </Pressable>
                ) : null}
              </View>
            )}
          />
        );
      }
      case 'pane':
        return <ListRow testID={`session-menu-pane-${row.paneId}`} title={row.name} leading={icon({ ios: 'arrow.triangle.branch', android: 'account_tree' })} trailing="chevron" onPress={() => choose(() => router.push({ pathname: '/pane/[paneId]', params: { paneId: row.paneId } }))} />;
      default: {
        const run = {
          'new-tab': () => onAdd?.(),
          'new-pane': () => router.push({ pathname: '/new', params: { kind: 'pane', sessionId } }),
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
        extraData={`${openTab?.id}|${beside?.left}|${beside?.right}`}
        // A list in a sheet needs a set height.
        style={{ height: Math.min(full, height * 0.7) }}
        renderItem={({ item }) => renderRow(item)}
      />
    </ComposerSheet>
  );
}

const styles = StyleSheet.create({
  bar: { borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 8 },
  bare: { borderBottomWidth: 0, paddingBottom: 0 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingHorizontal: 8 },
  side: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  /** Two buttons on the right; the left side matches, so the name stays centred. */
  sidePair: { width: 88, flexDirection: 'row', justifyContent: 'flex-start' },
  title: { flex: 1, minWidth: 0, alignItems: 'center' },
  leading: { alignItems: 'flex-start', paddingLeft: 8 },
  sessions: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 44, paddingRight: 4 },
  machine: { flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '100%' },
  mark: { width: 12, height: 12, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 7, height: 7, borderRadius: 4 },
  shrink: { flexShrink: 1 },
  openTab: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 24, marginTop: 8, paddingHorizontal: 16 },
  menuLabel: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  trailing: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  split: { width: 34, height: 34, borderRadius: 17, borderWidth: StyleSheet.hairlineWidth * 2, alignItems: 'center', justifyContent: 'center' },
});

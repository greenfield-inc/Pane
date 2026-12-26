import { LegendList } from '@legendapp/list/react-native';
import { router, useIsFocused } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { Keyboard, Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { pausedMarkOf, type ToolPanel } from '@shared/types/panels';
import type { OrchestrationSessionOverview } from '@shared/types/orchestrationSession';

import { useInvokeQuery, useReadOnlyHost } from '@/daemon';
import { useTheme, withAlpha } from '@/theme';
import { Glass, Icon, KeyboardFloat, ListRow, pressedOpacity, restingGap, Text } from '@/ui';

import { goBack, goHome } from '../app/goBack';
import { openOnce } from '../app/openOnce';
import { useUnheldNotify } from '../approvals/ArchiveUndo';
import { sessionWaitingApprovals } from '../approvals/sessionApprovals';
import { useSessionTodoScope } from '../approvals/useSessionTodoScope';
import { ComposerSheet, useAfterSheetCloses } from '../composer/ComposerSheet';
import { ConnectionBar } from '../hosts/ConnectionStatus';
import { ReadOnlyChip } from '../hosts/ReadOnlyChip';
import { useConnectionPresence } from '../hosts/useConnectionPresence';
import { THUMB, THUMB_BOTTOM } from '../duo/duoLayout';
import { useDuo, useSessionThumbs } from '../duo/duoStore';
import { ABOUT_TOP, sessionViews, StripThumb } from '../duo/ThumbRail';
import { ControlStrip, StripBack, StripButton, useControlStrip } from '../layout/ControlStrip';
import { bottomSlots } from '../layout/statusColumn';
import { FLOAT_BOTTOM, FLOAT_SIDE, FLOAT_SIZE, TOP_ROW } from '../layout/floating';
import { useNotifyShared } from '../notify/hooks';
import { useSessionFiles } from '../sessionFiles/hooks';
import { usePaneActions } from '../panes/usePaneActions';
import { TAB_TYPES } from '../terminal/PanelTabs';
import { tabView } from '../terminal/panels';
import { useSessions } from './hooks';
import { sessionMenuRows, switcherTabs, type SessionMenuRow, type SessionSegment } from './sessionHeader';
import { ProfileButton, ProfileCard, useSessionFace } from './SessionProfile';
import { sessionPages } from './sessionPages';
import { CountBadge, SwitchMenu } from './SwitchMenu';

/** The name in the floating row stops growing here. */
const MAX_TEXT_SCALE = 1.3;

export interface SessionTopBarProps {
  sessionId: string;
  /** What is on screen: one view, or on the unfolded Duo the chat and what shows beside it. Empty while another of the Session's tabs shows. */
  views: readonly SessionSegment[];
  onSegment: (segment: SessionSegment) => void;
  /** The Session's chat, first in the tab switcher. */
  chatTab?: ToolPanel;
  /** Every tab but the chat, for the switch and the ••• menu. Absent until the Session is read. */
  tabs?: readonly ToolPanel[];
  /** The one of them that shows; on the unfolded Duo, on the left. */
  openTab?: ToolPanel | null;
  /** The page on screen, on either side. */
  openPage?: string;
  /** The tab whose name stands at the top: one that is none of the views and has no head of its own. */
  named?: ToolPanel | null;
  /** A row in the tab switcher or the ••• menu: it switches to that tab (on the Duo, its split icon opens it on the right). */
  onOpenTab?: (panel: ToolPanel) => void;
  /** A page picked in the switch: on the Duo it shows beside the chat, as the Page button does. */
  onOpenPage?: (panel: ToolPanel) => void;
  /** Offers what a long press on a tab offers: Close, and View live. */
  onTabOptions?: (panel: ToolPanel) => void;
  onAdd?: () => void;
  /** Opens a new browser page. */
  onNewPage?: () => void;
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
 * Where a Session's views start, with no bar above them: under the status bar and the floating ‹ of a
 * phone, at the window's top on the iPhone Duo. A page has no ‹ over it (the menu leads back). A tab that is
 * none of the Session's views keeps its name in that row. `top` is 0 under the connection bar, which stands clear of both.
 */
export function useSessionTop(views: readonly SessionSegment[], named: ToolPanel | null = null) {
  const insets = useSafeAreaInsets();
  const { notice } = useConnectionPresence();
  const strip = useControlStrip();
  const duo = useDuo(state => state.active);
  const readOnly = useReadOnlyHost();
  const phone = !strip && !duo;
  const onPage = views.includes('page');
  const row = phone ? !onPage : named !== null || readOnly;
  const height = insets.top + (row ? TOP_ROW : 0);
  return {
    /** Not the iPhone Duo: ‹ and the menu button float at the top, or on a page the menu button is at the end of its bar. */
    phone,
    row,
    height,
    top: notice ? 0 : height,
    switchSpace: phone && onPage ? FLOAT_SIZE : 0,
  };
}

/**
 * A Session's controls on a phone, floating over it with no bar: ‹ at the top left, and at the top right
 * the picture of who the Session is with, which opens a menu under it (Chat, the Session's pages, Approvals,
 * Files, More and All Sessions). On a page it stands at the right end of the page's bar, and the menu opens
 * upward. More holds everything else: its Overview, its other tabs, its Panes, a new tab, Pause. On the
 * folded iPhone Duo ‹, ••• and the menu's views are in the sidebar (`ControlStrip`); unfolded on its side
 * they are thumb buttons on the right edge (`ThumbRail`). On both, ••• is that picture. Everywhere a hold
 * on it opens the card about them. Unfolded, the Page button, once lit, lists the pages. Goes before the Session's body in a `KeyboardAvoider`; `useSessionTop` says where that body starts.
 */
export function SessionTopBar({ sessionId, views, onSegment, chatTab, tabs, openTab, openPage, named, onOpenTab, onOpenPage, onTabOptions, onAdd, onNewPage, onCopyReply, onClearScrollback, beside }: SessionTopBarProps) {
  const theme = useTheme();
  const { colors } = theme;
  const insets = useSafeAreaInsets();
  const { notice, retry } = useConnectionPresence();
  const session = useSessions().data?.sessions.find(candidate => candidate.id === sessionId);
  const todos = useSessionTodoScope(sessionId);
  // One dismissed and held for Undo no longer counts.
  const unheld = useUnheldNotify(useNotifyShared().data);
  const waiting = sessionWaitingApprovals(unheld, sessionId, todos).length;
  const files = useSessionFiles(sessionId);
  const readOnly = useReadOnlyHost();
  const [menuOpen, setMenuOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const { phone, row, height } = useSessionTop(views, named);
  const face = useSessionFace(session, tabs !== undefined, views.includes('chat') ? chatTab : undefined);
  // The card and the menu stand where the button rests with the keyboard down.
  const openAbout = () => {
    Keyboard.dismiss();
    setAboutOpen(true);
  };
  const openSwitch = () => {
    Keyboard.dismiss();
    setSwitchOpen(true);
  };
  const switchable = onOpenTab ? switcherTabs(chatTab, tabs ?? []) : [];
  const openTabs = switchable.length > 1 ? () => setSwitcherOpen(true) : null;
  const duo = useDuo(state => state.active);
  const fileCount = files.hidden ? null : files.files.length;
  const pages = sessionPages(tabs ?? []);
  const onPage = views.includes('page');
  // Until the Session is read its pages aren't known: the button waits for them.
  const pressPage = () => {
    if (!tabs) return;
    if (onPage || pages.length === 0) setSwitchOpen(true);
    else onSegment('page');
  };
  const thumbs = { views, waiting, files: fileCount, agentOnPage: readOnly ? null : pages.some(page => page.agent), select: onSegment, pressPage };
  const strip = sessionViews(thumbs);
  const focused = useIsFocused();
  useEffect(() => {
    if (!duo || !focused) return undefined;
    useSessionThumbs.setState({ shown: { sessionId, ...thumbs, face, openMenu: () => setMenuOpen(true), openAbout, openTabs } });
    return () => useSessionThumbs.setState(state => (state.shown?.sessionId === sessionId ? { shown: null } : state));
  });
  const back = session?.name ? `Back from ${session.name}` : 'Back';
  const page = theme.chat.background;
  // Under the menu button, or over it on a page.
  const byButton = { right: insets.right + FLOAT_SIDE, ...(onPage ? { bottom: restingGap(insets, true, Platform.OS) + FLOAT_BOTTOM + FLOAT_SIZE + 8 } : { top: insets.top + TOP_ROW + 6 }) };
  const menuLabel = ['Session menu', waiting > 0 && `${waiting} waiting`].filter(Boolean).join(', ');
  const menuButton = phone ? (
    <View style={styles.switch}>
      {face ? <ProfileButton testID="session-switch" face={face} label={`${face.name}, ${menuLabel}`} onPress={openSwitch} onAbout={openAbout} />
        : <RoundButton testID="session-switch" label={menuLabel} ios="ellipsis" android="more_horiz" bare={onPage} onPress={openSwitch} />}
      {waiting > 0 ? <View pointerEvents="none" style={styles.count}><CountBadge count={waiting} /></View> : null}
    </View>
  ) : null;

  return (
    <>
      {notice ? <View style={{ paddingTop: height }}><ConnectionBar notice={notice} onRetry={retry} /></View> : null}
      {/* What scrolls under ‹ and the status bar fades out there. */}
      {phone && !onPage ? <View pointerEvents="none" style={[styles.fade, { height, experimental_backgroundImage: `linear-gradient(to bottom, ${page} ${Math.round((insets.top / height) * 100)}%, ${withAlpha(page, 0)} 100%)` }]} /> : null}
      {row ? (
        <View pointerEvents="box-none" style={[styles.row, phone && styles.phoneRow, { top: insets.top }]}>
          {phone ? <RoundButton testID="terminal-back" label={back} ios="chevron.left" android="arrow_back" onPress={goBack} /> : null}
          {named ? (
            <View testID="session-open-tab" accessible accessibilityRole="header" accessibilityLabel={`${named.title}, ${TAB_TYPES[named.type].label}`} style={styles.named}>
              <Icon {...tabIcon(named)} size={15} color={colors.textSecondary} />
              <Text variant="callout" maxScale={MAX_TEXT_SCALE} numberOfLines={1} style={styles.shrink}>{named.title}</Text>
            </View>
          ) : null}
          {readOnly ? <ReadOnlyChip /> : null}
          {menuButton}
        </View>
      ) : phone ? <KeyboardFloat above={FLOAT_BOTTOM} pointerEvents="box-none" style={styles.onPage}>{menuButton}</KeyboardFloat> : null}
      <SwitchMenu
        visible={switchOpen}
        onClose={() => setSwitchOpen(false)}
        // By the menu button, or beside the Duo's thumb buttons.
        place={phone ? byButton : { right: insets.right + 4, bottom: THUMB_BOTTOM + 2 * THUMB }}
        pages={pages}
        openPage={onPage ? openPage : undefined}
        onPage={id => {
          const picked = tabs?.find(tab => tab.id === id);
          if (picked) onOpenPage?.(picked);
        }}
        onNewPage={onNewPage}
        session={phone ? { segment: views[0] === 'page' ? null : views[0] ?? null, waiting, files: fileCount, onSegment, onMore: () => setMenuOpen(true), onAllSessions: goHome } : undefined}
      />
      {face && session ? (
        <ProfileCard
          visible={aboutOpen}
          onClose={() => setAboutOpen(false)}
          width={duo ? 300 : 294}
          place={phone ? byButton : { right: insets.right + 4, ...(duo ? { top: ABOUT_TOP } : { bottom: bottomSlots(strip.length).more.offset }) }}
          face={face}
          session={session}
          chat={chatTab}
        />
      ) : null}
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
        current={views.includes('chat') ? chatTab?.id : openTab?.id}
        chatId={chatTab?.id}
        onPick={panel => (panel.id === chatTab?.id ? onSegment('chat') : onOpenTab?.(panel))}
        beside={beside}
      />
      <ControlStrip
        more={face ? <ProfileButton testID="terminal-more" face={face} onPress={() => setMenuOpen(true)} onAbout={openAbout} />
          : <StripButton testID="terminal-more" ios="ellipsis" android="more_horiz" label="More" onPress={() => setMenuOpen(true)} />}
        group={strip.map(view => <StripThumb key={view.key} testID={`session-thumb-${view.key}`} thumb={view} />)}
      >
        <StripBack testID="terminal-back" label={back} onPress={goBack} />
      </ControlStrip>
    </>
  );
}

/** A floating glass circle with a symbol; `bare` where it stands on a bar that has its own glass. */
function RoundButton({ testID, label, ios, android, bare = false, onPress }: { testID: string; label: string; bare?: boolean; onPress: () => void } & Pick<Parameters<typeof Icon>[0], 'ios' | 'android'>) {
  const { colors } = useTheme();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => [styles.round, bare ? null : [styles.raised, { shadowColor: colors.shadow }], { opacity: pressedOpacity(pressed) }]}>
      {bare ? null : <Glass interactive pointerEvents="none" style={styles.glass} />}
      <Icon ios={ios} android={android} size={20} color={colors.text} />
    </Pressable>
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
        return <ListRow testID={`session-menu-pane-${row.paneId}`} title={row.name} leading={icon({ ios: 'arrow.triangle.branch', android: 'account_tree' })} trailing="chevron" onPress={() => choose(() => openOnce({ pathname: '/pane/[paneId]', params: { paneId: row.paneId } }))} />;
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
  fade: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 5 },
  row: { position: 'absolute', left: FLOAT_SIDE, right: 16, height: TOP_ROW, flexDirection: 'row', alignItems: 'center', gap: 10, zIndex: 10 },
  named: { flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  shrink: { flexShrink: 1 },
  phoneRow: { right: FLOAT_SIDE },
  switch: { marginLeft: 'auto' },
  onPage: { right: FLOAT_SIDE, zIndex: 10 },
  count: { position: 'absolute', top: -5, right: -5 },
  round: { width: FLOAT_SIZE, height: FLOAT_SIZE, borderRadius: FLOAT_SIZE / 2, alignItems: 'center', justifyContent: 'center' },
  raised: { shadowOpacity: 0.12, shadowRadius: 10, shadowOffset: { width: 0, height: 3 } },
  glass: { ...StyleSheet.absoluteFill, borderRadius: FLOAT_SIZE / 2 },
  menuLabel: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  trailing: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  split: { width: 34, height: 34, borderRadius: 17, borderWidth: StyleSheet.hairlineWidth * 2, alignItems: 'center', justifyContent: 'center' },
});

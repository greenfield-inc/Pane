import { pausedMarkOf, type ToolPanel, type ToolPanelType } from '@shared/types/panels';
import * as Haptics from 'expo-haptics';
import type { AndroidSymbol, SFSymbol } from 'expo-symbols';
import { useEffect, useRef } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { useDaemon } from '@/daemon';
import { BesideColumn } from '@/features/layout/BesideColumn';
import { useTheme } from '@/theme';
import { Icon, showActionMenu, Text } from '@/ui';

import { PausedBadge } from '../panes/StatusBadge';
import { isOwnTab, tabView } from './panels';
import { Focusable } from '../controller/Focusable';

/** Each tab type's icon and the word VoiceOver reads after its title. */
export const TAB_TYPES: Record<ToolPanelType, { ios: SFSymbol; android: AndroidSymbol; label: string }> = {
  terminal: { ios: 'apple.terminal', android: 'terminal', label: 'terminal' },
  chat: { ios: 'bubble.left', android: 'chat_bubble', label: 'chat' },
  browser: { ios: 'globe', android: 'language', label: 'page' },
  explorer: { ios: 'folder', android: 'folder', label: 'files' },
  diff: { ios: 'plus.forwardslash.minus', android: 'difference', label: 'diff' },
  editor: { ios: 'doc.text', android: 'description', label: 'file' },
  logs: { ios: 'text.alignleft', android: 'notes', label: 'script output' },
  notes: { ios: 'note.text', android: 'sticky_note_2', label: 'notes' },
  dashboard: { ios: 'square.grid.2x2', android: 'dashboard', label: 'dashboard' },
  'setup-tasks': { ios: 'checklist', android: 'checklist', label: 'setup tasks' },
  device: { ios: 'iphone', android: 'smartphone', label: 'device' },
};
/** A Session's Overview, which Pane draws itself. */
const OVERVIEW = { ios: 'square.grid.2x2', android: 'dashboard', label: 'live board' } as const;
/** A Session's Files, which the phone draws itself. */
const FILES = { ios: 'folder', android: 'folder', label: 'files' } as const;
const CHAT = { ios: 'bubble.left', android: 'chat_bubble', label: 'chat' } as const;

/** A long press's menu for tab `title`: View live (a page tab an agent used), Close or Cancel. */
export function offerClose(title: string, close: () => void, viewLive?: () => void, extra?: TabMenuAction) {
  showActionMenu({
    title,
    actions: [
      ...(extra ? [{ ...extra, icon: { ios: 'rectangle.split.2x1', android: 'vertical_split' } as const }] : []),
      ...(viewLive ? [{ label: 'View live', icon: { ios: 'play.circle', android: 'play_circle' } as const, onPress: viewLive }] : []),
      { label: 'Close', icon: { ios: 'xmark', android: 'close' } as const, destructive: true, onPress: close },
    ],
  });
}

/** A tab menu's action beside Close, such as Open beside. */
export interface TabMenuAction {
  label: string;
  onPress: () => void;
}

/** A tab the screen draws itself, ahead of the Pane's tabs (an approval and what it links). */
export interface LeadingTab {
  id: string;
  title: string;
  icon: { ios: SFSymbol; android: AndroidSymbol };
}

export interface PanelTabsProps {
  panels: readonly ToolPanel[];
  selectedId: string | null;
  /** Absent with no Pane tabs to pick. */
  onSelect?: (panel: ToolPanel) => void;
  /** No + without it. */
  onAdd?: () => void;
  /** A long press on a tab, or the VoiceOver and TalkBack action, offers to close it. */
  onClose?: (panel: ToolPanel) => void;
  /** A Session's agent chat, drawn with a chat icon. */
  chatId?: string;
  leading?: LeadingTab;
  onSelectLeading?: () => void;
  /** The side panel's full-screen button, where there is a side panel. */
  sidePanel?: { expanded: boolean; onToggle: () => void };
  /** A trash button before the side panel's button and the +, while the open tab is an approval it dismisses. */
  onDismiss?: () => void;
}

/**
 * The web app's tool tabs: bordered tabs on a raised strip and a square + at
 * the end that adds one. Each tab shows its type's icon; a tab that opens only
 * on the computer is dimmed, and a paused tab is grayed out behind a pause glyph. Ctrl+C lives on the floating controller.
 * A screen's own `leading` tabs come first, in the same style. Where two tabs show side by side, the
 * desktop's Expand button sits before the +: it fills the screen with the side panel, and shrinks it.
 * An open approval adds a trash button before both (`onDismiss`).
 */
export function PanelTabs({ panels, selectedId, onSelect, onAdd, onClose, chatId, leading, onSelectLeading, sidePanel, onDismiss }: PanelTabsProps) {
  const theme = useTheme();
  const { colors } = theme;
  const { profile } = useDaemon();
  // Where each tab sits in the strip, and the strip's visible window, so the open tab can be scrolled into view.
  const strip = useRef<ScrollView>(null);
  const tabFrames = useRef(new Map<string, { x: number; width: number }>());
  const view = useRef({ offset: 0, width: 0 });
  // Noted at once: a fold lays the strip out several times before its scroll event arrives.
  const scrollTo = (x: number) => {
    view.current.offset = x;
    strip.current?.scrollTo({ x, animated: true });
  };
  const revealSelected = () => {
    const frame = selectedId ? tabFrames.current.get(selectedId) : undefined;
    const { offset, width } = view.current;
    if (!frame || width === 0) return;
    // A tab wider than the window shows its start.
    if (frame.x < offset) scrollTo(Math.max(0, frame.x - 8));
    else if (frame.x + frame.width > offset + width) scrollTo(Math.max(0, Math.min(frame.x - 8, frame.x + frame.width - width + 8)));
  };
  // A tab opened from a link, a notification or the computer can sit outside the strip's window.
  useEffect(revealSelected, [selectedId]);
  const onTabLayout = (id: string, frame: { x: number; width: number }) => {
    tabFrames.current.set(id, frame);
    if (id === selectedId) revealSelected();
  };
  return (
    // On the page's wash, with no line under it: the open tab is a raised chip.
    <BesideColumn>
    <View style={styles.bar}>
      <ScrollView
        ref={strip}
        onLayout={event => {
          view.current.width = event.nativeEvent.layout.width;
          // A narrower window (a fold, a turn) can push the open tab out of view.
          revealSelected();
        }}
        onScroll={event => { view.current.offset = event.nativeEvent.contentOffset.x; }}
        scrollEventThrottle={64}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.scroll}
        contentContainerStyle={styles.tabs}
        accessibilityRole="tablist"
        testID="terminal-panel-tabs"
      >
        {leading ? (
          <StripTab
            id={leading.id}
            title={leading.title}
            icon={leading.icon}
            accessibilityLabel={leading.title}
            selected={leading.id === selectedId}
            onLayout={onTabLayout}
            onSelect={() => onSelectLeading?.()}
          />
        ) : null}
        {panels.map(panel => {
          const paused = Boolean(pausedMarkOf(panel));
          const view = tabView(panel);
          const dimmed = view === 'placeholder' || paused;
          const type = panel.id === chatId ? CHAT : view === 'overview' ? OVERVIEW : view === 'files' ? FILES : TAB_TYPES[panel.type];
          return (
            <StripTab
              key={panel.id}
              id={panel.id}
              title={panel.title}
              icon={type}
              accessibilityLabel={`${panel.title}, ${type.label}${paused ? ', paused' : ''}`}
              accessibilityHint={view === 'placeholder' ? `Opens on ${profile.label}` : undefined}
              selected={panel.id === selectedId}
              dimmed={dimmed}
              paused={paused}
              onLayout={onTabLayout}
              onSelect={() => onSelect?.(panel)}
              onClose={onClose && !isOwnTab(panel) ? () => onClose(panel) : undefined}
            />
          );
        })}
      </ScrollView>
      {onDismiss ? <Pressable
        testID="approval-dismiss"
        accessibilityRole="button"
        accessibilityLabel="Dismiss approval"
        // Half the 8 dp gap on the side facing the next button, so the targets never overlap.
        hitSlop={sidePanel || onAdd ? { top: 9, bottom: 9, left: 9, right: 4 } : 9}
        onPress={() => {
          void Haptics.selectionAsync();
          onDismiss();
        }}
        style={({ pressed }) => [styles.add, { borderRadius: theme.radius.md, backgroundColor: pressed ? colors.surfacePressed : colors.card }]}
      >
        <Icon ios="trash" android="delete" size={16} color={colors.textSecondary} />
      </Pressable> : null}
      {sidePanel ? <Pressable
        testID="side-panel-expand"
        accessibilityRole="button"
        accessibilityLabel={sidePanel.expanded ? 'Shrink the side panel' : 'Expand the side panel to full screen'}
        accessibilityState={{ expanded: sidePanel.expanded }}
        // Android's 48 dp tall; on the side facing the +, half the 8 dp gap, so the two targets never overlap.
        hitSlop={{ top: 9, bottom: 9, left: onDismiss ? 4 : 9, right: onAdd ? 4 : 9 }}
        onPress={() => {
          void Haptics.selectionAsync();
          sidePanel.onToggle();
        }}
        style={({ pressed }) => [
          styles.add,
          {
            borderRadius: theme.radius.md,
            // Expanded, it stays pressed in, as the desktop's Collapse does.
            backgroundColor: pressed || sidePanel.expanded ? colors.surfacePressed : colors.card,
          },
        ]}
      >
        {/* The desktop's Maximize and Minimize arrows. */}
        {sidePanel.expanded
          ? <Icon ios="arrow.down.right.and.arrow.up.left" android="close_fullscreen" size={16} color={colors.text} />
          : <Icon ios="arrow.up.left.and.arrow.down.right" android="open_in_full" size={16} color={colors.textSecondary} />}
      </Pressable> : null}
      {onAdd ? <Pressable
        testID="panel-tab-add"
        accessibilityRole="button"
        accessibilityLabel="Add tool"
        // 30 across with 9 around it: Android's 48 dp target. Beside the Expand button, half the gap on that side.
        hitSlop={{ top: 9, bottom: 9, left: sidePanel || onDismiss ? 4 : 9, right: 9 }}
        onPress={onAdd}
        style={({ pressed }) => [
          styles.add,
          {
            borderRadius: theme.radius.md,
            backgroundColor: pressed ? colors.surfacePressed : colors.card,
          },
        ]}
      >
        <Icon ios="plus" android="add" size={16} color={colors.textSecondary} />
      </Pressable> : null}
    </View>
    </BesideColumn>
  );
}

/** One bordered tab: its icon and title; a long press, or the VoiceOver and TalkBack action, offers Close when it can close. */
function StripTab({ id, title, icon, accessibilityLabel, accessibilityHint, selected, dimmed = false, paused = false, onLayout, onSelect, onClose }: {
  id: string;
  title: string;
  icon: { ios: SFSymbol; android: AndroidSymbol };
  accessibilityLabel: string;
  accessibilityHint?: string;
  selected: boolean;
  dimmed?: boolean;
  paused?: boolean;
  onLayout: (id: string, frame: { x: number; width: number }) => void;
  onSelect: () => void;
  onClose?: () => void;
}) {
  const theme = useTheme();
  const { colors } = theme;
  const tint = selected ? colors.text : dimmed ? colors.textMuted : colors.textSecondary;
  return (
    <Focusable onActivate={onSelect}>
    <Pressable
      testID={`panel-tab-${id}`}
      onLayout={event => {
        const { x, width } = event.nativeEvent.layout;
        onLayout(id, { x, width });
      }}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityActions={onClose ? [{ name: 'close', label: 'Close' }] : undefined}
      onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'close') onClose?.(); }}
      onPress={() => {
        if (selected) return;
        void Haptics.selectionAsync();
        onSelect();
      }}
      onLongPress={onClose ? () => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        onClose();
      } : undefined}
      // The touch target is the strip's full 48; the tab drawn in it is 36. Android gives a view
      // no touches outside its parent, so slop around a 36 pt tab in a 36 pt strip added nothing.
      style={styles.target}
    >
      {({ pressed }) => (
        <View
          style={[
            styles.tab,
            {
              borderRadius: theme.radius.md,
              backgroundColor: selected ? colors.card : pressed ? colors.surfacePressed : 'transparent',
            },
          ]}
        >
          {paused ? <PausedBadge /> : null}
          <Icon ios={icon.ios} android={icon.android} size={16} color={tint} />
          <Text variant="callout" style={[styles.label, { color: tint }, dimmed && !selected && styles.dimmed]} numberOfLines={1}>
            {title}
          </Text>
        </View>
      )}
    </Pressable>
    </Focusable>
  );
}

/** A tab's touch target, and so the strip's height: Android's 48 dp. */
const TAB_TARGET = 48;

const styles = StyleSheet.create({
  bar: {
    minHeight: TAB_TARGET,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 8,
  },
  scroll: { flex: 1 },
  tabs: { alignItems: 'flex-end', gap: 4 },
  target: { height: TAB_TARGET, maxWidth: 192, justifyContent: 'flex-end' },
  // A chip, 6 above the terminal.
  tab: {
    height: 36,
    marginBottom: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
  },
  label: { flexShrink: 1 },
  dimmed: { fontWeight: '400' },
  add: { width: 30, height: 30, marginBottom: 9, alignItems: 'center', justifyContent: 'center' },
});

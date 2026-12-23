import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { WaitingCount } from '@/features/approvals/WaitingCount';
import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import type { SidebarItem } from './paneList';
import { IconButton } from './PaneKit';
import { PausedBadge } from './StatusBadge';
import { SwipeRow, useRowMenu, useSwipeRowAccessibility } from './SwipeRow';
import { Focusable } from '@/features/controller/Focusable';

/** The drawer's collapsible section header: chevron, sentence-case label and, for Archived, a count. */
export function SidebarSectionHeader({ item, first, onToggle }: {
  item: Extract<SidebarItem, { type: 'section' }>;
  first: boolean;
  onToggle: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      testID={`sidebar-section-${item.section}`}
      accessibilityRole="button"
      accessibilityLabel={item.title}
      accessibilityState={{ expanded: item.expanded }}
      onPress={onToggle}
      style={({ pressed }) => [styles.section, !first && styles.sectionGap, { borderRadius: theme.radius.md }, pressed && { backgroundColor: theme.colors.surfacePressed }]}
    >
      <Icon ios={item.expanded ? 'chevron.down' : 'chevron.right'} android={item.expanded ? 'expand_more' : 'chevron_right'} size={12} />
      <Text variant="caption" tone="muted" numberOfLines={1} style={styles.sectionTitle}>
        {item.title}
        {item.count ? <Text variant="caption" tone="muted" style={styles.sectionCount}>{`  ${item.count}`}</Text> : null}
      </Text>
    </Pressable>
  );
}

/**
 * A Session row: a chevron showing its panes (or a chat icon when it has none),
 * then the name, pane count and the amber count of what waits on you in it; a paused Session is
 * grayed out behind a pause glyph. Swipe right pins; swipe left pauses or resumes, and archives;
 * a long press offers the same in a menu.
 */
export function SessionRow({ item, waiting, fresh = 0, onOpen, onOpenWaiting, onToggleNested, onTogglePinned, onArchive, onTogglePaused, background }: {
  item: Extract<SidebarItem, { type: 'session' }>;
  /** What waits on you in this Session (`sessionWaiting`); none at zero. */
  waiting: number;
  /** Of those, how many the phone hasn't shown you yet. */
  fresh?: number;
  onOpen: () => void;
  /** A tap on the waiting count itself. */
  onOpenWaiting?: () => void;
  onToggleNested: () => void;
  onTogglePinned: () => void;
  onArchive: () => void;
  onTogglePaused: () => void;
  /** What the row sits on, so its swipe actions stay hidden: the page, or a card. */
  background?: string;
}) {
  const theme = useTheme();
  const [pressed, setPressed] = useState(false);
  const { session, label, paneCount, key: nestedKey, nestedExpanded } = item;
  const paused = Boolean(session.paused);
  const actions = { pinned: Boolean(session.isPinned), onTogglePinned, onArchive, pause: { paused, onToggle: onTogglePaused } };
  const accessibility = useSwipeRowAccessibility(actions);
  const menu = useRowMenu(label, onOpen, actions);
  return (
    <SwipeRow testIDPrefix="session" id={nestedKey} {...actions}>
      <View style={[styles.row, { backgroundColor: pressed ? theme.colors.selected : background ?? theme.colors.background }]}>
        {paneCount > 0 ? (
          <Focusable onActivate={onToggleNested}>
          <IconButton
            testID={`session-nested-${nestedKey}`}
            label={`${nestedExpanded ? 'Hide' : 'Show'} panes in ${label}`}
            expanded={nestedExpanded}
            onPress={onToggleNested}
          >
            <Icon ios={nestedExpanded ? 'chevron.down' : 'chevron.right'} android={nestedExpanded ? 'expand_more' : 'chevron_right'} size={14} />
          </IconButton>
          </Focusable>
        ) : (
          <View style={styles.leadingIcon}>
            <Icon ios="bubble.left" android="chat_bubble" size={14} />
          </View>
        )}
        <Focusable style={styles.open} onActivate={onOpen}>
        <Pressable
          testID={`session-row-${nestedKey}`}
          accessibilityRole="button"
          accessibilityLabel={`Open Session ${label}${paused ? ', Paused' : ''}${waiting > 0 ? `, ${waiting} waiting` : ''}${fresh > 0 ? `, ${fresh} new` : ''}`}
          {...accessibility}
          {...menu}
          onPress={onOpen}
          onPressIn={() => setPressed(true)}
          onPressOut={() => setPressed(false)}
          style={styles.open}
        >
          {paused ? <PausedBadge /> : null}
          <Text variant="rowValue" numberOfLines={1} style={[styles.name, { color: pressed ? theme.colors.text : paused ? theme.colors.textMuted : theme.colors.textSecondary }]}>{label}</Text>
          {paneCount > 0 ? <Text variant="caption" tone="muted" style={styles.count}>{paneCount}</Text> : null}
          <WaitingCount testID={`session-waiting-${nestedKey}`} count={waiting} fresh={fresh} onPress={onOpenWaiting} />
        </Pressable>
        </Focusable>
      </View>
    </SwipeRow>
  );
}

/** An archived Session or pane with Restore, when the phone may; archived panes can also be deleted for good. */
export function ArchivedRow({ item, onRestore, onDelete }: {
  item: Extract<SidebarItem, { type: 'archived' }>;
  onRestore?: () => void;
  onDelete?: () => void;
}) {
  return (
    <View style={styles.archived}>
      <Icon ios={item.kind === 'session' ? 'bubble.left' : 'archivebox'} android={item.kind === 'session' ? 'chat_bubble' : 'archive'} size={14} />
      <Text variant="callout" tone="muted" numberOfLines={1} style={styles.name}>
        {item.label}
        {item.detail ? <Text variant="footnote" tone="muted">{`  ${item.detail}`}</Text> : null}
      </Text>
      <View style={styles.actions}>
        {onRestore ? <IconButton
          testID={`archived-restore-${item.id}`}
          label={item.kind === 'session' ? `Restore Session ${item.label}` : `Restore ${item.label}`}
          onPress={onRestore}
        >
          <Icon ios="arrow.uturn.backward" android="unarchive" size={16} />
        </IconButton> : null}
        {onDelete ? (
          <IconButton testID={`archived-delete-${item.id}`} label={`Delete ${item.label}`} onPress={onDelete}>
            <Icon ios="trash" android="delete" size={16} />
          </IconButton>
        ) : null}
      </View>
    </View>
  );
}

/** The `px-2 py-1 text-xs` hint under a section header. */
export function SidebarNote({ text, testID }: { text: string; testID?: string }) {
  return <Text testID={testID} variant="footnote" tone="muted" style={styles.note}>{text}</Text>;
}

const styles = StyleSheet.create({
  // px-2 py-1.5 text-xs; sections sit space-y-3 apart.
  section: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, minHeight: 32, marginBottom: 4 },
  sectionGap: { marginTop: 12 },
  sectionTitle: { flex: 1, fontSize: 13, lineHeight: 18, letterSpacing: 0.1 },
  sectionCount: { fontWeight: '500' },
  // PaneRow's 44 pt footprint.
  row: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, paddingLeft: 4, paddingRight: 12 },
  leadingIcon: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  open: { flex: 1, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { flex: 1 },
  count: { fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  archived: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingLeft: 12, paddingRight: 12, marginBottom: 4 },
  note: { paddingHorizontal: 8, paddingVertical: 4 },
});

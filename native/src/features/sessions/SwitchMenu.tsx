import { type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme, withAlpha } from '@/theme';
import { Icon, Text } from '@/ui';

import { useAfterSheetCloses } from '../composer/ComposerSheet';
import { FloatingCard, type CardPlace } from '../layout/FloatingCard';
import type { SessionPage } from './sessionPages';
import type { SessionSegment } from './sessionHeader';

interface SwitchMenuProps {
  visible: boolean;
  onClose: () => void;
  place: CardPlace;
  pages: readonly SessionPage[];
  /** The page on screen. */
  openPage: string | undefined;
  onPage: (id: string) => void;
  /** Absent where this phone can't open one. */
  onNewPage?: () => void;
  /** The rest of the Session; without it the card lists its pages only, as the iPhone Duo's rail opens it. */
  session?: {
    segment: SessionSegment | null;
    waiting: number;
    /** Null where the computer lists none for this phone. */
    files: number | null;
    onSegment: (segment: SessionSegment) => void;
    onMore: () => void;
    onAllSessions: () => void;
  };
}

/** What the Session's switch opens, upward from the bottom: its chat, pages, approvals and files, and the way to the other Sessions. */
export function SwitchMenu({ visible, onClose, place, pages, openPage, onPage, onNewPage, session }: SwitchMenuProps) {
  const { colors } = useTheme();
  const { afterClose, onDismiss } = useAfterSheetCloses();
  const choose = (action: () => void) => () => {
    afterClose(action);
    onClose();
  };
  const view = (segment: SessionSegment, title: string, icon: Glyph, end?: ReactNode, says?: string) => (
    <Row testID={`switch-${segment}`} title={title} says={says} icon={icon} selected={session?.segment === segment} end={end} onPress={choose(() => session?.onSegment(segment))} />
  );
  return (
    <FloatingCard visible={visible} place={place} width={286} onClose={onClose} onDismiss={onDismiss} testID="session-switch-menu">
      <View style={styles.rows}>
        {session ? view('chat', 'Chat', { ios: 'bubble.left', android: 'chat_bubble' }) : null}
        {pages.length > 0 || onNewPage ? <Text variant="sectionLabel" tone="muted" accessibilityRole="header" style={styles.label}>{session ? 'Browser' : 'Pages in this Session'}</Text> : null}
        {pages.map(page => (
          <Row key={page.id} testID={`switch-page-${page.id}`} title={page.name} detail={page.agent ? `${page.agent} is here` : undefined} icon={{ ios: 'globe', android: 'language' }} selected={page.id === openPage} onPress={choose(() => onPage(page.id))} />
        ))}
        {onNewPage ? <Row testID="switch-new-page" title="New page" icon={{ ios: 'plus', android: 'add' }} onPress={choose(onNewPage)} /> : null}
        {session ? (
          <>
            <View style={[styles.rule, { backgroundColor: colors.border }]} />
            {view('approvals', 'Approvals', { ios: 'tray', android: 'inbox' }, session.waiting > 0 ? <CountBadge count={session.waiting} /> : null, session.waiting > 0 ? `Approvals, ${session.waiting} waiting` : undefined)}
            {session.files === null ? null : view('files', 'Files', { ios: 'folder', android: 'folder' }, <Text variant="rowDetail" tone="muted">{session.files}</Text>, `Files, ${session.files}`)}
            <Row testID="terminal-more" title="More" icon={{ ios: 'ellipsis', android: 'more_horiz' }} onPress={choose(session.onMore)} />
            <View style={[styles.rule, { backgroundColor: colors.border }]} />
            <Row testID="switch-all-sessions" title="All Sessions" icon={{ ios: 'chevron.left', android: 'arrow_back' }} onPress={choose(session.onAllSessions)} />
          </>
        ) : null}
      </View>
    </FloatingCard>
  );
}

type Glyph = Pick<Parameters<typeof Icon>[0], 'ios' | 'android'>;

function Row({ testID, title, says, detail, icon, selected = false, end, onPress }: { testID: string; title: string; says?: string; detail?: string; icon: Glyph; selected?: boolean; end?: ReactNode; onPress: () => void }) {
  const { colors } = useTheme();
  const ink = selected ? colors.accentText : colors.text;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={says ?? [title, detail].filter(Boolean).join(', ')}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, { backgroundColor: selected ? withAlpha(colors.accent, 0.12) : pressed ? colors.surfacePressed : 'transparent' }]}
    >
      <View style={styles.icon}><Icon {...icon} size={20} color={ink} /></View>
      <View style={styles.words}>
        <Text variant="callout" numberOfLines={1} style={[{ color: ink }, selected && styles.bold]}>{title}</Text>
        {detail ? <Text variant="rowDetail" tone="accent" numberOfLines={1}>{detail}</Text> : null}
      </View>
      {end}
      {selected ? <Icon ios="checkmark" android="check" size={15} color={ink} /> : null}
    </Pressable>
  );
}

/** How many approvals wait, in the amber every waiting count wears. */
export function CountBadge({ count }: { count: number }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.badge, { backgroundColor: colors.warning }]}>
      <Text variant="footnote" maxScale={1} style={[styles.badgeText, { color: colors.onWarning }]}>{count > 99 ? '99+' : count}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  rows: { paddingVertical: 6 },
  row: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 6 },
  icon: { width: 24, alignItems: 'center' },
  words: { flex: 1, minWidth: 0 },
  bold: { fontWeight: '600' },
  label: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 4 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 6 },
  badge: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontSize: 12, lineHeight: 15, fontWeight: '700' },
});

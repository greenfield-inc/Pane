import { router } from 'expo-router';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { duoOpensApproval } from '@/features/duo/duoStore';
import { useNotifyShared } from '@/features/notify/hooks';
import { useTheme, withAlpha } from '@/theme';
import { Icon, Text } from '@/ui';

import { useUnheldNotify } from './ArchiveUndo';
import type { QnTarget } from './sessionApprovals';
import { sessionApprovalsLabel, sessionApprovalToOpen, sessionPillShowsLabel, sessionWaitingApprovals } from './sessionApprovals';
import { useSessionTodoScope } from './useSessionTodoScope';

/** The pill's text stops growing here, so a large text size never makes it crowd the Session's name. */
const MAX_TEXT_SCALE = 1.3;

/**
 * Opens one of a Session's approvals over the Session, so Back returns to it. On Waiting on you the
 * approval screen then steps through that Session's approvals alone, as Next approval does from one the
 * agent holds; that one, or a stale one, opens on the list that holds it. On the Duo on its side it opens beside the chat instead.
 */
export function openSessionApproval(sessionId: string, target: QnTarget): void {
  if (duoOpensApproval(target.id)) return;
  router.push({
    pathname: '/approval/[notifyId]',
    params: { notifyId: target.id, session: sessionId, ...(target.list === 'waiting' ? {} : { list: target.list }) },
  });
}

/**
 * The Session header's "Approvals 3", as on the desktop's Session header: it shows while approvals
 * of this Session, or of the to-dos it requested, wait on you, and opens the newest ready-again
 * one (else the newest), with the pager stepping through those alone. On a bar too narrow for the word (a 360 dp phone,
 * or larger text) it is the icon and the count; it never wraps and never takes the title's room.
 * `barWidth` is the top bar's width, null until it is laid out.
 */
export function SessionApprovalsPill({ sessionId, barWidth }: { sessionId: string; barWidth: number | null }) {
  const theme = useTheme();
  const { colors } = theme;
  const { fontScale } = useWindowDimensions();
  const shared = useUnheldNotify(useNotifyShared().data);
  const todos = useSessionTodoScope(sessionId);
  const count = sessionWaitingApprovals(shared, sessionId, todos).length;
  if (count === 0) return null;
  const labelled = sessionPillShowsLabel({ barWidth, textScale: Math.min(theme.uiScale * fontScale, MAX_TEXT_SCALE) });
  const open = () => {
    const id = sessionApprovalToOpen(shared, sessionId, todos);
    if (id) openSessionApproval(sessionId, { id, list: 'waiting' });
  };
  return (
    <Pressable
      testID="session-approvals-pill"
      accessibilityRole="button"
      accessibilityLabel={sessionApprovalsLabel(count)}
      accessibilityHint="Opens this Session's approvals"
      hitSlop={8}
      onPress={open}
      style={({ pressed }) => [
        styles.pill,
        { borderColor: withAlpha(colors.warning, 0.4), backgroundColor: withAlpha(colors.warning, pressed ? 0.22 : 0.1) },
      ]}
    >
      <Icon ios="tray" android="inbox" size={14} color={colors.warning} />
      {labelled ? <Text testID="session-approvals-pill-label" variant="footnote" numberOfLines={1} maxScale={MAX_TEXT_SCALE} style={[styles.label, { color: colors.text }]}>Approvals</Text> : null}
      <View style={[styles.count, { backgroundColor: colors.warning }]}>
        <Text testID="session-approvals-pill-count" variant="caption" numberOfLines={1} maxScale={MAX_TEXT_SCALE} style={[styles.countText, { color: colors.onWarning }]}>{count > 99 ? '99+' : String(count)}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Never shrinks or wraps: the title beside it gives way instead, and keeps the rest of the row.
  pill: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 5, height: 28, paddingLeft: 9, paddingRight: 4, borderRadius: 14, borderWidth: 1 },
  label: { fontWeight: '600' },
  count: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  countText: { fontWeight: '700', fontVariant: ['tabular-nums'] },
});

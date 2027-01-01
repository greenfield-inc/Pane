import { Pressable, StyleSheet, View } from 'react-native';

import type { OrchestrationSessionRecord } from '@shared/types/orchestrationSession';
import { sessionWhenShort } from '@shared/utils/sessionWhen';

import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { sessionClock } from './sessionGroups';

/** The bolt beside a Session's time: when its next trigger runs or its agent checks back. Blue for one an agent set, until the Session is opened; slashed while every trigger is paused. */
export function SessionClock({ session, now }: { session: Pick<OrchestrationSessionRecord, 'id' | 'triggers' | 'checkBack' | 'openedAt'>; now: number }) {
  const theme = useTheme();
  const mark = sessionClock(session, now);
  if (!mark) return null;
  const when = mark.failed ? 'Didn’t run' : mark.paused ? 'Paused' : sessionWhenShort(mark.at, now);
  const what = mark.failed ? 'Trigger didn’t run' : mark.paused ? 'Triggers paused' : mark.kind === 'trigger' ? `Trigger runs ${when}` : `Claude checks back ${when}`;
  const label = `${mark.agent ? 'Set by the agent. ' : ''}${mark.text ? `${what}: ${mark.text}` : what}`;
  return (
    <View testID={`session-clock-${session.id}`} accessible accessibilityLabel={label} style={styles.clock}>
      <Icon ios={mark.paused ? 'bolt.slash' : mark.agent ? 'bolt.fill' : 'bolt'} android={mark.paused ? 'flash_off' : 'bolt'} size={11} color={mark.failed ? theme.colors.warning : mark.agent ? theme.colors.accentText : theme.colors.textMuted} />
      <Text variant="rowDetail" tone={mark.failed ? 'warning' : 'muted'} maxScale={1.5} numberOfLines={1}>{when}</Text>
    </View>
  );
}

/** Snoozed: a collapsible list under Home's Sessions, each with when it wakes, and Wake now. */
export function SnoozedSection({ sessions, open, onToggle, onOpen, onWake, now }: {
  sessions: ReadonlyArray<Pick<OrchestrationSessionRecord, 'id' | 'name' | 'snooze'>>;
  open: boolean;
  onToggle: () => void;
  onOpen: (sessionId: string) => void;
  onWake?: (sessionId: string) => void;
  now: number;
}) {
  const theme = useTheme();
  const { colors } = theme;
  if (sessions.length === 0) return null;
  return (
    <View testID="snoozed-section" style={styles.section}>
      <Pressable testID="snoozed-toggle" accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={onToggle} style={styles.header}>
        <Icon ios={open ? 'chevron.down' : 'chevron.right'} android={open ? 'expand_more' : 'chevron_right'} size={12} color={colors.textMuted} />
        <Text variant="footnote" tone="muted" style={styles.label}>{`SNOOZED ${sessions.length}`}</Text>
      </Pressable>
      {open ? sessions.map(session => {
        const until = Date.parse(session.snooze?.until ?? '');
        const overdue = until <= now;
        return (
          <Pressable key={session.id} testID={`snoozed-${session.id}`} accessibilityRole="button" onPress={() => onOpen(session.id)} style={({ pressed }) => [styles.item, { backgroundColor: pressed ? colors.surfacePressed : 'transparent' }]}>
            <Icon ios="moon.zzz" android="snooze" size={14} color={colors.textMuted} />
            <Text variant="body" numberOfLines={1} style={styles.name}>{session.name || 'Untitled'}</Text>
            {session.snooze?.message ? <Icon ios="text.bubble" android="chat_bubble" size={12} color={colors.textMuted} /> : null}
            <Text variant="rowDetail" tone={overdue ? 'secondary' : 'muted'} maxScale={1.5}>{overdue ? `Due ${sessionWhenShort(until, now)}` : sessionWhenShort(until, now)}</Text>
            {onWake ? (
              <Pressable testID={`snoozed-wake-${session.id}`} accessibilityRole="button" accessibilityLabel={`Wake ${session.name} now`} hitSlop={10} onPress={() => onWake(session.id)}>
                <Icon ios="sun.max" android="wb_sunny" size={16} color={colors.accentText} />
              </Pressable>
            ) : null}
          </Pressable>
        );
      }) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  clock: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  section: { paddingTop: 12 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 8, minHeight: 44 },
  label: { letterSpacing: 0.6 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, minHeight: 48 },
  name: { flex: 1 },
});

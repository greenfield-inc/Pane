import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';
import type { IconProps } from '@/ui/Icon';

/** The time rows are measured from, moved on every half minute so "now" doesn't stay "now". */
export function useClock(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** "Mac mini is offline. Its Sessions show what it last sent, at 9:14 AM.", with Retry, and an x where it can be dismissed. */
export function OfflineNote({ title, text, detail, retry, onDismiss, testID }: { title?: string; text: string; detail?: string; retry?: { label: string; onPress: () => void }; onDismiss?: () => void; testID: string }) {
  const theme = useTheme();
  return (
    <View testID={testID} accessibilityLiveRegion="polite" style={[styles.offline, { backgroundColor: theme.colors.skeleton }]}>
      <Icon ios="desktopcomputer" android="desktop_windows" size={17} color={theme.colors.textSecondary} />
      <View style={styles.fill}>
        <Text variant="subhead" tone="secondary">
          {title ? <Text variant="subhead" tone="secondary" style={styles.bold}>{`${title} `}</Text> : null}
          {text}
        </Text>
        {detail ? <Text variant="footnote" tone="muted">{detail}</Text> : null}
      </View>
      {retry ? (
        <Pressable testID={`${testID}-retry`} accessibilityRole="button" accessibilityLabel={retry.label} hitSlop={12} onPress={retry.onPress}>
          <Text variant="subhead" tone="accent" style={styles.bold}>Retry</Text>
        </Pressable>
      ) : null}
      {onDismiss ? (
        <Pressable testID={`${testID}-dismiss`} accessibilityRole="button" accessibilityLabel="Dismiss" onPress={onDismiss} style={({ pressed }) => [styles.dismiss, { opacity: pressed ? 0.6 : 1 }]}>
          <Icon ios="xmark" android="close" size={14} color={theme.colors.textSecondary} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** A screen with nothing to list: an icon, what that means, and what to do about it. */
export function Empty({ icon = { ios: 'bubble.left', android: 'chat_bubble' }, title, message, action, testID }: { icon?: Pick<IconProps, 'ios' | 'android'>; title: string; message: string; action?: ReactNode; testID: string }) {
  const theme = useTheme();
  return (
    <View testID={testID} style={styles.empty}>
      <View style={[styles.emptyIcon, { backgroundColor: theme.colors.skeleton }]}><Icon {...icon} size={26} /></View>
      <Text variant="headline" style={[styles.emptyTitle, styles.center]}>{title}</Text>
      <Text variant="subhead" tone="muted" style={styles.center}>{message}</Text>
      {action ? <View style={styles.action}>{action}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bold: { fontWeight: '600' },
  center: { textAlign: 'center' },
  offline: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 2, marginHorizontal: 16, marginBottom: 8, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 10 },
  // A 44 pt button in the note's corner, over its padding, so the note grows no taller.
  dismiss: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginVertical: -10, marginLeft: -6, marginRight: -14 },
  empty: { alignItems: 'center', gap: 6, paddingHorizontal: 44, paddingVertical: 60 },
  emptyIcon: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  emptyTitle: { fontSize: 18 },
  action: { marginTop: 12 },
});

import { router, useIsFocused } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useMarkdown } from 'react-native-marked';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { SessionGroup } from '@shared/types/sessionGroups';

import { useArchiveHold } from '@/features/approvals/ArchiveUndo';
import { useTodosRead } from '@/features/approvals/useSessionTodoScope';
import { Empty } from '@/features/home/HomeNotes';
import { homeSessions } from '@/features/home/homeSessions';
import { useHomeFeeds } from '@/features/home/useHomeData';
import { useSidebarInset } from '@/features/layout/BesideColumn';
import { useLinkRenderer } from '@/features/links/LinkMenu';
import { monoFontFamily, useTheme, withAlpha } from '@/theme';
import { Button, Icon, Text } from '@/ui';

import { GroupIcon } from './GroupIcon';
import { useSessionGroups } from './hooks';
import { groupCounts } from './sessionGroups';

/** A Session Group's page, to read: what it is, how much is in it, and the instructions its agents get. It is edited on a computer. */
export function GroupPage({ groupId }: { groupId: string }) {
  const theme = useTheme();
  const sidebar = useSidebarInset();
  const { groups, loading } = useSessionGroups();
  const group = groups.find(item => item.id === groupId);
  return (
    <View testID="group-page" style={[styles.fill, { backgroundColor: theme.colors.background }, sidebar]}>
      {group ? <Page group={group} /> : loading ? null : <Empty testID="group-gone" title="This group isn’t here" message="It was deleted, or Session Groups was turned off on this computer." />}
    </View>
  );
}

function Page({ group }: { group: SessionGroup }) {
  const theme = useTheme();
  const { colors } = theme;
  const insets = useSafeAreaInsets();
  const { here, all, feeds, current, saved } = useHomeFeeds({ active: useIsFocused() });
  const { rows } = homeSessions(feeds, useArchiveHold().hidden, { machineKey: here.profile.id, read: useTodosRead() });
  const { sessions, waiting } = groupCounts(rows, [group]).get(group.id) ?? { sessions: 0, waiting: 0 };
  const canCreate = all ? saved.some(machine => !machine.readOnly) : !current?.readOnly;
  const instructions = group.instructions?.trim();
  const newSession = () => router.push({ pathname: '/new', params: { kind: 'session', groupId: group.id } });
  return (
    <>
      <ScrollView testID="group-page-scroll" contentInsetAdjustmentBehavior="automatic" contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 88 }]}>
        <View style={styles.icon}><GroupIcon group={group} size={46} /></View>
        <Text variant="largeTitle" accessibilityRole="header" style={styles.name}>{group.name}</Text>
        {group.description ? <Text tone="secondary" style={styles.description}>{group.description}</Text> : null}
        <View style={styles.counts}>
          <Text variant="callout" tone="muted" style={styles.regular}>{sessions === 0 ? 'No Sessions yet' : `${sessions} Session${sessions === 1 ? '' : 's'}`}</Text>
          {waiting > 0 ? (
            <View style={styles.waiting}>
              <View style={[styles.dot, { backgroundColor: colors.warning }]} />
              <Text variant="callout" tone="muted" style={styles.regular}>{`${waiting} waiting on you`}</Text>
            </View>
          ) : null}
        </View>
        <Text variant="callout" accessibilityRole="header" style={styles.heading}>Instructions</Text>
        <Text variant="rowDetail" tone="muted" style={styles.note}>{instructions ? 'Each Session’s agent reads these when it starts.' : 'None yet. Write them on your computer, and each Session’s agent reads them when it starts.'}</Text>
        {instructions ? <Instructions text={instructions} /> : null}
      </ScrollView>
      {canCreate ? (
        <View style={[styles.new, { bottom: Math.max(insets.bottom, 12) }]}>
          <Button testID="group-new-session" pill title="New Session" icon={<Icon ios="plus" android="add" size={16} color={colors.onAccent} />} onPress={newSession} />
        </View>
      ) : null}
    </>
  );
}

function Instructions({ text }: { text: string }) {
  const theme = useTheme();
  const { colors } = theme;
  // An agent may have written them: no picture loads from the network, and only web links open.
  const renderer = useLinkRenderer(undefined, { linked: true, selectable: false });
  const line = { color: colors.text, fontSize: 16 * theme.uiScale, lineHeight: 24 * theme.uiScale };
  const title = (size: number) => ({ color: colors.text, fontSize: size * theme.uiScale, lineHeight: size * 1.35 * theme.uiScale, fontWeight: '700' as const, marginTop: 14, marginBottom: 4, paddingBottom: 0, borderBottomWidth: 0 });
  const codeFill = withAlpha(colors.text, 0.06);
  // The library drops a checklist's boxes.
  const boxed = text.replace(/^(\s*(?:[-*+]|\d+\.)\s+)\[([ xX])\]\s/gm, (_, mark: string, done: string) => `${mark}${done === ' ' ? '☐' : '☑'} `);
  return useMarkdown(boxed, { colorScheme: theme.scheme, renderer, styles: {
    text: line, li: line, strong: line, em: line, strikethrough: line,
    link: { ...line, color: colors.accentText, fontStyle: 'normal' },
    codespan: { color: colors.text, backgroundColor: codeFill, fontFamily: monoFontFamily, fontSize: 14 * theme.uiScale, fontStyle: 'normal', fontWeight: '400' },
    code: { backgroundColor: codeFill, borderRadius: 8, padding: 10, marginVertical: 6 },
    codeText: { color: colors.text, fontSize: 13 * theme.uiScale, lineHeight: 20 * theme.uiScale, fontFamily: monoFontFamily },
    paragraph: { paddingVertical: 5 },
    h1: title(22), h2: title(19.5), h3: title(17), h4: title(16), h5: title(16), h6: title(16),
    table: { borderColor: colors.border },
    hr: { borderBottomColor: colors.border },
  } });
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: 20, paddingTop: 12 },
  icon: { alignSelf: 'flex-start' },
  name: { fontSize: 30, lineHeight: 38, letterSpacing: -0.5, marginTop: 18 },
  description: { marginTop: 4 },
  counts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, marginTop: 10 },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
  regular: { fontWeight: '400' },
  heading: { fontWeight: '600', marginTop: 30 },
  note: { marginBottom: 6 },
  new: { position: 'absolute', right: 16 },
});

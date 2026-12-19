import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { decisionModel } from '@shared/autopilotDecision';

import { ConnectionBar } from '@/features/hosts/ConnectionStatus';
import { useConnectionPresence } from '@/features/hosts/useConnectionPresence';
import { useSidebarInset } from '@/features/layout/BesideColumn';
import { ControlStrip, StripBack, useControlStrip } from '@/features/layout/ControlStrip';
import { useNotifyShared } from '@/features/notify/hooks';
import { FileDoc, UrlDoc } from '@/features/pages/StaticPage';
import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { docBackLabel, fileName, autopilotItems } from './autopilot';
import { useAutopilot } from './hooks';

function backToItem() {
  if (router.canGoBack()) router.back();
  else router.replace('/autopilot');
}

/**
 * A related document full screen (D-76), with nothing to answer here: "‹ Q-14 · file name" on
 * top, the page or text, and "‹ Back to Q-14 to answer" at the bottom. An HTML file is read
 * through the phone's own connection (`autopilot:read-doc`); a page loads as the page tabs do.
 */
export function AutopilotDocScreen({ notifyId, path, url, label }: { notifyId?: string; path?: string; url?: string; label?: string }) {
  const theme = useTheme();
  const { colors } = theme;
  const insets = useSafeAreaInsets();
  const { live, notice, retry } = useConnectionPresence();
  const notify = useNotifyShared();
  const autopilot = useAutopilot();
  const item = autopilotItems(autopilot.data, notify.data?.items).find(candidate => candidate.id === notifyId);
  // A document with no item (Sentinel's away log) opens from the chat and goes back to it.
  const back = notifyId ? docBackLabel(item && decisionModel(item)) : 'Chat';
  const footer = !notifyId ? 'Back to the chat' : back === 'Approval' ? 'Back to the approval' : `Back to ${back} to answer`;
  const name = path ? fileName(path) : label ?? url ?? '';
  // On the folded iPhone Duo, Back sits under the status column (ControlStrip) and the page stops at it.
  const strip = useControlStrip();
  const sidebar = useSidebarInset();
  return (
    <View testID="autopilot-doc-screen" style={[styles.fill, { backgroundColor: colors.surface }, sidebar]}>
      <View style={{ paddingTop: insets.top, borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth }}>
        <View style={styles.bar}>
          {strip ? null : <Pressable testID="autopilot-doc-back" accessibilityRole="button" accessibilityLabel={`Back to ${back}`} hitSlop={6} onPress={backToItem} style={styles.back}>
            <Icon ios="chevron.left" android="arrow_back" size={18} color={colors.text} />
            <Text variant="headline">{back}</Text>
          </Pressable>}
          <Text variant="subhead" tone="muted" numberOfLines={1} style={styles.name}>{name}</Text>
          {url ? (
            <Pressable testID="autopilot-doc-external" accessibilityRole="link" accessibilityLabel="Open in the browser" hitSlop={6} onPress={() => void Linking.openURL(url)} style={styles.square}>
              <Icon ios="arrow.up.right.square" android="open_in_new" size={18} color={colors.textSecondary} />
            </Pressable>
          ) : null}
        </View>
      </View>
      <ControlStrip><StripBack testID="autopilot-doc-back" label={`Back to ${back}`} onPress={backToItem} /></ControlStrip>
      <ConnectionBar notice={notice} onRetry={retry} />
      <View style={styles.fill}>{path ? <FileDoc path={path} offline={!live} /> : url ? <UrlDoc url={url} offline={!live} /> : null}</View>
      <Pressable testID="autopilot-doc-return" accessibilityRole="button" accessibilityLabel={footer} onPress={backToItem}
        style={({ pressed }) => [styles.footer, { paddingBottom: insets.bottom + 12, borderTopColor: colors.border, backgroundColor: pressed ? colors.surfacePressed : colors.surface }]}>
        <Icon ios="chevron.left" android="chevron_left" size={13} color={colors.textMuted} />
        <Text variant="subhead" tone="muted">{footer}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  bar: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12 },
  back: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingRight: 8 },
  name: { flex: 1, textAlign: 'right' },
  square: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
});

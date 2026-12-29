import { use, useRef, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';

import { useTheme, withAlpha } from '@/theme';
import { ActionMenu, Glass, Icon, pressedOpacity, Text } from '@/ui';
import type { MenuAction } from '@/ui/toast';

import { FloatingCard, type CardPlace } from '../layout/FloatingCard';
import { FLOAT_BOTTOM, FLOAT_SIDE, FLOAT_SIZE, SwitchSpace } from '../layout/floating';
import { splitAddress } from './browserPage';
import type { AgentStatus } from './browserStream';
import { usePageFull } from './pageFull';

export interface AgentAction {
  id: string;
  title: string;
  icon?: Pick<Parameters<typeof Icon>[0], 'ios' | 'android'>;
  onPress: () => void;
}

/**
 * A page's one bar, at its bottom: the address, or where the page is live from; the agent, while it has
 * a part in the page; Full screen; and •••. A page that fills the window has none. In a Session on a phone its menu button stands at the right end.
 * A tap on the address edits it; a tap on the agent says what it does here and offers `actions`.
 */
export function BrowserBar({ panelId, address, onGo, liveFrom, agent, actions, menu }: {
  panelId: string;
  address: string;
  /** What was typed, trimmed and not empty. */
  onGo: (text: string) => void;
  /** The computer the page is streamed from. */
  liveFrom?: string;
  agent: AgentStatus | null;
  actions: readonly AgentAction[];
  menu: readonly MenuAction[];
}) {
  const theme = useTheme();
  const { colors } = theme;
  const switchSpace = use(SwitchSpace);
  const window = useWindowDimensions();
  const [draft, setDraft] = useState<string | null>(null);
  const [place, setPlace] = useState<CardPlace | null>(null);
  const bar = useRef<View>(null);
  const [host, path] = splitAddress(address);
  const live = liveFrom !== undefined;
  const full = usePageFull(state => state.panelId === panelId);
  const submit = () => {
    const text = draft?.trim();
    setDraft(null);
    if (text) onGo(text);
  };
  // The card stands on the bar where it rests, so a keyboard goes first.
  const openAgent = () => {
    const open = () => bar.current?.measureInWindow((x, y, width) => setPlace({ right: window.width - x - width, bottom: window.height - y + 8 }));
    if (!Keyboard.isVisible()) return open();
    const hidden = Keyboard.addListener('keyboardDidHide', () => {
      hidden.remove();
      requestAnimationFrame(open);
    });
    Keyboard.dismiss();
  };
  if (full) return null;
  return (
    <View style={styles.dock}>
      <View ref={bar} testID="browser-bar" style={[styles.bar, switchSpace > 0 && { paddingRight: switchSpace }, { shadowColor: colors.shadow }]}>
        <Glass pointerEvents="none" style={styles.glass} />
        {draft === null ? (
          <Pressable
            testID="browser-address"
            accessibilityRole="button"
            accessibilityLabel={live ? `Live from ${liveFrom}, ${address}` : `Address, ${address || 'empty'}`}
            accessibilityHint="Edit the address"
            onPress={() => setDraft(address)}
            style={styles.address}
          >
            {live ? <View style={[styles.liveDot, { backgroundColor: colors.accent, borderColor: withAlpha(colors.accent, 0.2) }]} /> : <Icon ios="globe" android="language" size={15} color={colors.textMuted} />}
            <Text variant="subhead" numberOfLines={1} style={styles.shrink}>
              <Text variant="subhead" tone={live ? 'accent' : 'primary'} style={styles.semibold}>{live ? 'Live' : host || 'Enter an address'}</Text>
              {live || path ? <Text variant="subhead" tone="muted">{` ${live ? liveFrom : path}`}</Text> : null}
            </Text>
          </Pressable>
        ) : (
          <TextInput
            testID="browser-address-input"
            accessibilityLabel="Address"
            autoFocus
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={submit}
            onBlur={() => setDraft(null)}
            selectTextOnFocus
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="go"
            placeholder="Enter an address"
            placeholderTextColor={colors.textMuted}
            style={[theme.typography.subhead, styles.input, { color: colors.text }]}
          />
        )}
        {agent ? (
          <Pressable testID="browser-agent" accessibilityRole="button" accessibilityLabel={agent.title} onPress={openAgent} style={({ pressed }) => [styles.tool, { opacity: pressedOpacity(pressed) }]}>
            <AgentMark size={34} live={live} />
            {agent.dot ? <View style={[styles.dot, { backgroundColor: colors.accent, borderColor: colors.card }]} /> : null}
          </Pressable>
        ) : null}
        <Pressable
          testID="browser-full"
          accessibilityRole="button"
          accessibilityLabel="Full screen"
          onPress={() => {
            Keyboard.dismiss();
            usePageFull.setState({ panelId });
          }}
          style={({ pressed }) => [styles.tool, { opacity: pressedOpacity(pressed) }]}
        >
          <Icon ios="arrow.up.left.and.arrow.down.right" android="open_in_full" size={17} color={colors.text} />
        </Pressable>
        <ActionMenu testID="browser-more" label="Page options" menu={{ actions: menu }} style={styles.tool}>
          <View style={styles.tool}><Icon ios="ellipsis" android="more_horiz" size={20} color={colors.text} /></View>
        </ActionMenu>
      </View>
      <FloatingCard visible={place !== null && agent !== null} place={place ?? { bottom: 0 }} width={330} onClose={() => setPlace(null)} testID="browser-agent-card">
        {agent ? (
          <View style={styles.card}>
            <View style={styles.about}>
              <AgentMark size={30} live={live} />
              <View style={styles.words}>
                <Text variant="callout" accessibilityRole="header" style={styles.semibold}>{agent.title}</Text>
                <Text variant="subhead" tone="secondary">{agent.detail}</Text>
              </View>
            </View>
            {actions.length > 0 ? (
              <View style={styles.actions}>
                {actions.map((action, index) => (
                  <Pressable
                    key={action.id}
                    testID={`browser-${action.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={action.title}
                    onPress={() => {
                      setPlace(null);
                      action.onPress();
                    }}
                    style={({ pressed }) => [styles.action, { backgroundColor: index === 0 ? withAlpha(colors.accent, 0.12) : colors.skeleton, opacity: pressedOpacity(pressed) }]}
                  >
                    {action.icon ? <Icon {...action.icon} size={16} color={index === 0 ? colors.accentText : colors.text} /> : null}
                    <Text variant="subhead" tone={index === 0 ? 'accent' : 'primary'} style={[styles.semibold, styles.shrink, styles.centered]}>{action.title}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
      </FloatingCard>
    </View>
  );
}

/** The agent's mark, solid while its page is shown live. */
function AgentMark({ size, live }: { size: number; live: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.mark, { width: size, height: size, borderRadius: size / 2, backgroundColor: live ? colors.accent : withAlpha(colors.accent, 0.12) }]}>
      <Icon ios="sparkle" android="auto_awesome" size={size / 2} color={live ? colors.onAccent : colors.accentText} />
    </View>
  );
}

const styles = StyleSheet.create({
  dock: { paddingHorizontal: FLOAT_SIDE, paddingVertical: FLOAT_BOTTOM },
  bar: { height: FLOAT_SIZE, borderRadius: FLOAT_SIZE / 2, flexDirection: 'row', alignItems: 'center', paddingLeft: 10, paddingRight: 2, shadowOpacity: 0.12, shadowRadius: 10, shadowOffset: { width: 0, height: 3 } },
  glass: { ...StyleSheet.absoluteFill, borderRadius: FLOAT_SIZE / 2 },
  address: { flex: 1, minWidth: 0, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6 },
  input: { flex: 1, minWidth: 0, alignSelf: 'stretch', paddingVertical: 0, paddingHorizontal: 6 },
  // The ring is the border, so the dot keeps its size.
  liveDot: { width: 14, height: 14, borderRadius: 7, borderWidth: 3 },
  semibold: { fontWeight: '600' },
  shrink: { flexShrink: 1 },
  centered: { textAlign: 'center' },
  tool: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', top: 5, right: 5, width: 10, height: 10, borderRadius: 5, borderWidth: 1.5 },
  mark: { alignItems: 'center', justifyContent: 'center' },
  card: { padding: 14, gap: 12 },
  about: { flexDirection: 'row', gap: 10 },
  words: { flex: 1, minWidth: 0, gap: 2 },
  actions: { flexDirection: 'row', gap: 8 },
  action: { flex: 1, minWidth: 0, minHeight: 44, borderRadius: 22, paddingHorizontal: 12, paddingVertical: 4, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
});

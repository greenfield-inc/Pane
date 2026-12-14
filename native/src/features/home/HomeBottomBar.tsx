import { router } from 'expo-router';
import { use, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, TextInput, View } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useReadOnlyHost } from '@/daemon';
import { useControlStrip } from '@/features/layout/ControlStrip';
import { useKeyboardEnd } from '@/features/layout/useKeyboardEnd';
import { InColumn, screenJustClosed, useWideLayout } from '@/features/layout/wideLayout';
import { IconButton } from '@/features/panes/PaneKit';
import { useTheme } from '@/theme';
import { Glass, Icon, useKeyboardHeight } from '@/ui';
import { Focusable } from '@/features/controller/Focusable';
import { ListeningBar } from '@/features/controller/ListeningBar';
import { useControllerActions } from '@/features/controller/useControllerActions';
import { DictationSheets, useDictationSheets } from '@/features/voice/DictationSheets';
import { useVoiceDictation } from '@/features/voice/useVoiceDictation';
import { VoiceAudio } from '@/features/voice/VoiceAudio';
import { insertAtSelection } from '@/features/composer/insertText';

const CONTROL = 44;
const PADDING_TOP = 10;

/** How much of the list's end the bar covers: lists pad their end by this. */
export function bottomBarHeight(insetBottom: number): number {
  return PADDING_TOP + CONTROL + Math.max(insetBottom, 12) + 8;
}

/**
 * Home's bottom bar, in thumb reach: Search panes, and + for a new Session or Pane
 * (none when no machine takes one, `canCreate`). It rides up with
 * the keyboard. It floats: the list scrolls on under its glass (Layers, muted), and lists pad their
 * end by its height so their last row can rise clear of it. Docked beside an open screen, it rises only for
 * its own keyboard, not one the screen beside it opens.
 */
export function HomeBottomBar({ query, onQuery, canCreate }: { query: string; onQuery: (query: string) => void; canCreate: boolean }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();
  const returns = useReturnsToForeground();
  const inColumn = use(InColumn);
  // On the iPhone Duo, New is a sidebar button.
  const strip = useControlStrip();
  const [typing, setTyping] = useState(false);
  const setSearching = useWideLayout(state => state.setSearching);
  const follows = !inColumn || typing;
  // The open screen's keyboard covers the docked column's bar, and the keyboard's glass would show it through.
  const covered = useKeyboardEnd() > 0 && !follows;
  // A fold that moves Home out of the column takes its keyboard along.
  useEffect(() => () => {
    if (inColumn) setSearching(false);
  }, [inColumn, setSearching]);
  // Search on the rail expands Home with the keyboard up.
  const input = useRef<TextInput>(null);
  const asked = useRef(false);
  const searchRequested = useWideLayout(state => state.searchRequested);
  useEffect(() => {
    if (searchRequested && useWideLayout.getState().takeSearchRequest()) {
      asked.current = true;
      input.current?.focus();
    }
  }, [inColumn, searchRequested]);
  const onFocus = () => {
    const wanted = asked.current;
    asked.current = false;
    // Android's handoff from a screen that just closed beside the column: give the focus back.
    if (inColumn && !wanted && screenJustClosed()) return input.current?.blur();
    onFocusChange(true);
  };
  // While searching, a controller's R2 dictates the query; with no voice key on the host, it opens setup.
  const voice = useVoiceDictation(words => onQuery(insertAtSelection(query, null, words).text.trimEnd()));
  const dictation = useDictationSheets();
  const readOnly = useReadOnlyHost();
  useControllerActions('search', {
    'dictate-hold': event => {
      if (!voice.available) {
        if (readOnly || !voice.loaded) return false;
        if (event.phase === 'start') dictation.openSetup();
        return;
      }
      if (event.phase === 'start') voice.hold();
      else voice.release();
    },
  }, typing);
  const onFocusChange = (focused: boolean) => {
    setTyping(focused);
    if (inColumn) setSearching(focused);
  };
  // The keyboard closes while the app is in the background, and that last update never reaches
  // the screen; reading it again on each return puts the bar back on the bottom edge. Listing
  // deps replaces Reanimated's own, so the inset is listed too (a rotation changes it).
  const lift = useAnimatedStyle(() => ({ transform: [{ translateY: follows ? -Math.max(0, keyboardHeight.value - insets.bottom) : 0 }], opacity: withTiming(covered ? 0 : 1, { duration: 150 }) }), [returns, insets.bottom, follows, covered]);
  return (
    <Animated.View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 12) }, lift]}>
      {voice.audio ? <VoiceAudio {...voice.audio} /> : null}
      <DictationSheets sheets={dictation} voice={voice} />
      {voice.phase === 'idle' ? null : <View style={styles.listening}><ListeningBar phase={voice.phase} preview={voice.preview} /></View>}
      <Glass style={styles.search}>
        <Icon ios="magnifyingglass" android="search" size={16} />
        <TextInput
          ref={input}
          testID="panes-search"
          accessibilityLabel="Search panes"
          placeholder="Search panes"
          placeholderTextColor={theme.colors.textMuted}
          selectionColor={theme.colors.accent}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          value={query}
          onChangeText={onQuery}
          onPressIn={() => { asked.current = true; }}
          onFocus={onFocus}
          onBlur={() => onFocusChange(false)}
          style={[theme.typography.body, styles.input, { color: theme.colors.text }]}
        />
        {query ? (
          <IconButton label="Clear search" testID="panes-search-clear" size={30} onPress={() => onQuery('')}>
            <Icon ios="xmark.circle.fill" android="cancel" size={17} />
          </IconButton>
        ) : null}
      </Glass>
      {canCreate && !strip ? <Focusable onActivate={() => router.push('/new')}><Pressable
        testID="home-new"
        accessibilityRole="button"
        accessibilityLabel="New"
        accessibilityHint="Starts a Session or a Pane"
        onPress={() => router.push('/new')}
        style={({ pressed }) => [styles.new, { backgroundColor: theme.colors.accent, opacity: pressed ? 0.85 : 1 }]}
      >
        <Icon ios="plus" android="add" size={22} color={theme.colors.onAccent} />
      </Pressable></Focusable> : null}
    </Animated.View>
  );
}

/** Counts returns from the background. */
function useReturnsToForeground(): number {
  const [returns, setReturns] = useState(0);
  useEffect(() => {
    let backgrounded = false;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') backgrounded = true;
      else if (state === 'active' && backgrounded) {
        backgrounded = false;
        setReturns(count => count + 1);
      }
    });
    return () => subscription.remove();
  }, []);
  return returns;
}

const styles = StyleSheet.create({
  listening: { position: 'absolute', left: 16, right: 16, bottom: '100%' },
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingTop: PADDING_TOP },
  search: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: CONTROL, borderRadius: CONTROL / 2, paddingLeft: 16, paddingRight: 7 },
  input: { flex: 1, paddingVertical: 0 },
  new: { width: CONTROL, height: CONTROL, borderRadius: CONTROL / 2, alignItems: 'center', justifyContent: 'center' },
});

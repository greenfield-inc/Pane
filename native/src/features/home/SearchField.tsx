import { use, useEffect, useRef, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { useReadOnlyHost } from '@/daemon';
import { insertAtSelection } from '@/features/composer/insertText';
import { ListeningBar } from '@/features/controller/ListeningBar';
import { useControllerActions } from '@/features/controller/useControllerActions';
import { InColumn, screenJustClosed, useWideLayout } from '@/features/layout/wideLayout';
import { IconButton } from '@/features/panes/PaneKit';
import { DictationSheets, useDictationSheets } from '@/features/voice/DictationSheets';
import { useVoiceDictation } from '@/features/voice/useVoiceDictation';
import { VoiceAudio } from '@/features/voice/VoiceAudio';
import { useTheme } from '@/theme';
import { Icon } from '@/ui';

/** The field sits in a header that doesn't scroll, so its words stop growing here. */
const MAX_TEXT_SCALE = 1.4;

/**
 * A search box at the top of a list. While it has the keyboard, a controller's R2 dictates into it.
 * `takesRequests`: Home's, which the rail's search and a controller's L3 ask for the keyboard
 * (`requestSearch`).
 */
export function SearchField({ query, onQuery, label, testID, takesRequests = false, onCards = false }: {
  query: string;
  onQuery: (query: string) => void;
  /** Its placeholder and what a screen reader calls it. */
  label: string;
  /** On a screen of cards, where the plain fill would match the background: the field fills like a card. */
  onCards?: boolean;
  testID: string;
  takesRequests?: boolean;
}) {
  const theme = useTheme();
  const inColumn = use(InColumn);
  const [typing, setTyping] = useState(false);
  const setSearching = useWideLayout(state => state.setSearching);
  // A fold that moves Home out of the column takes its keyboard along.
  useEffect(() => () => {
    if (inColumn) setSearching(false);
  }, [inColumn, setSearching]);
  const input = useRef<TextInput>(null);
  const asked = useRef(false);
  const requested = useWideLayout(state => state.searchRequested) && takesRequests;
  useEffect(() => {
    if (requested && useWideLayout.getState().takeSearchRequest()) {
      asked.current = true;
      input.current?.focus();
    }
  }, [inColumn, requested]);
  const onFocusChange = (focused: boolean) => {
    setTyping(focused);
    if (inColumn) setSearching(focused);
  };
  const onFocus = () => {
    const wanted = asked.current;
    asked.current = false;
    // Android's handoff from a screen that just closed beside the column: give the focus back.
    if (inColumn && !wanted && screenJustClosed()) return input.current?.blur();
    onFocusChange(true);
  };
  // With no voice key on the host, R2 opens setup.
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
  return (
    <View style={styles.wrap}>
      {voice.audio ? <VoiceAudio {...voice.audio} /> : null}
      <DictationSheets sheets={dictation} voice={voice} />
      <View style={[styles.field, { backgroundColor: onCards ? theme.colors.surface : theme.colors.skeleton }]}>
        <Icon ios="magnifyingglass" android="search" size={17} />
        <TextInput
          ref={input}
          testID={testID}
          accessibilityLabel={label}
          placeholder={label}
          placeholderTextColor={theme.colors.textMuted}
          selectionColor={theme.colors.accent}
          maxFontSizeMultiplier={MAX_TEXT_SCALE}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          value={query}
          onChangeText={onQuery}
          onPressIn={() => { asked.current = true; }}
          onFocus={onFocus}
          onBlur={() => onFocusChange(false)}
          // A line height set on iOS's text box sits its words low.
          style={[theme.typography.body, styles.input, { lineHeight: undefined, color: theme.colors.text }]}
        />
        {query ? (
          <IconButton label="Clear search" testID={`${testID}-clear`} size={30} onPress={() => onQuery('')}>
            <Icon ios="xmark.circle.fill" android="cancel" size={17} />
          </IconButton>
        ) : null}
      </View>
      {voice.phase === 'idle' ? null : <View style={styles.listening}><ListeningBar phase={voice.phase} preview={voice.preview} /></View>}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginHorizontal: 16, marginBottom: 10, zIndex: 1 },
  field: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 38, borderRadius: 19, paddingLeft: 12, paddingRight: 4 },
  input: { flex: 1, paddingVertical: 0 },
  listening: { position: 'absolute', left: 0, right: 0, top: '100%' },
});

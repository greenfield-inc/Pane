import { useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { scaleType, useTheme } from '@/theme';
import { Button, Text } from '@/ui';

import { ComposerSheet } from '../composer/ComposerSheet';
import { copyMessage } from './messageMenu';

/** A message's text to select part of, from the menu its long press opens. */
export function MessageTextSheet({ text, onClose }: { text: string; onClose: () => void }) {
  const theme = useTheme();
  const [{ start, end }, setSelection] = useState({ start: 0, end: 0 });
  const selected = text.slice(start, end);
  return (
    <ComposerSheet visible onClose={onClose} testID="message-text-sheet">
      <View style={styles.header}>
        <Text variant="headline" accessibilityRole="header">Select text</Text>
      </View>
      {/* Editable only so iOS and Android allow selecting part of it (as CopySheet does); edits are ignored. */}
      <TextInput
        testID="message-text"
        accessibilityLabel="Message"
        value={text}
        onChangeText={() => undefined}
        onSelectionChange={event => setSelection(event.nativeEvent.selection)}
        showSoftInputOnFocus={false}
        multiline
        autoCorrect={false}
        spellCheck={false}
        selectionColor={theme.colors.accent}
        style={[scaleType(styles.text, theme.uiScale), { color: theme.chat.foreground, backgroundColor: theme.chat.muted, borderRadius: theme.radius.card }]}
      />
      <View style={styles.button}>
        <Button testID="message-text-copy" title={selected ? 'Copy selection' : 'Copy all'} onPress={() => { copyMessage(selected || text); onClose(); }} />
      </View>
    </ComposerSheet>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 16, paddingBottom: 12 },
  text: { marginHorizontal: 12, height: 300, padding: 14, fontSize: 16, lineHeight: 24, textAlignVertical: 'top' },
  button: { paddingHorizontal: 12, paddingTop: 12 },
});

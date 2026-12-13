import * as Clipboard from 'expo-clipboard';
import { Pressable, StyleSheet, View } from 'react-native';

import type { ReplyBoxName } from '@shared/approvalReply';

import { setBoxText } from '@/features/notify/replyDrafts';
import { pressedOpacity, Text } from '@/ui';
import { showToast } from '@/ui/toast';

/** Words that can't go as they stand (`strandedWords`), there to copy. `why` says what happened to them. */
export function StrandedWords({ card, box, text, why }: { card: string; box: ReplyBoxName; text: string; why: string }) {
  return (
    <View testID="answer-stranded" style={styles.words}>
      <Text variant="footnote" tone="muted">{`${why} It won’t be sent.`}</Text>
      <Text selectable variant="subhead">{text}</Text>
      <View style={styles.actions}>
        <TextLink testID="answer-stranded-copy" title="Copy" onPress={() => void Clipboard.setStringAsync(text).then(() => showToast({ message: 'Copied' }))} />
        <TextLink testID="answer-stranded-remove" title="Remove" onPress={() => setBoxText(card, box, '')} />
      </View>
    </View>
  );
}

function TextLink({ title, onPress, testID }: { title: string; onPress: () => void; testID: string }) {
  return <Pressable testID={testID} accessibilityRole="button" hitSlop={10} onPress={onPress} style={({ pressed }) => ({ opacity: pressedOpacity(pressed) })}><Text variant="callout" tone="accent">{title}</Text></Pressable>;
}

const styles = StyleSheet.create({
  words: { gap: 8 },
  actions: { flexDirection: 'row', gap: 20 },
});

import * as Haptics from 'expo-haptics';
import type { AndroidSymbol, SFSymbol } from 'expo-symbols';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';
import { Icon, pressedOpacity } from '@/ui';

import { Focusable } from '../controller/Focusable';

/** While a box records, in the mic's place: ✕ throws the words away, ✓ puts them in the box. Send sends them. */
export function DictationKeys({ onCancel, onKeep, testID }: { onCancel: () => void; onKeep: () => void; testID: string }) {
  return (
    <View style={styles.row}>
      <Key testID={`${testID}-cancel`} label="Throw the dictation away" ios="xmark" android="close" onPress={onCancel} />
      <Key testID={`${testID}-keep`} label="Put the words in the box" ios="checkmark" android="check" onPress={onKeep} />
    </View>
  );
}

function Key({ testID, label, ios, android, onPress }: { testID: string; label: string; ios: SFSymbol; android: AndroidSymbol; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Focusable onActivate={onPress}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label}
        onPress={() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); onPress(); }}
        android_ripple={{ color: theme.colors.border, borderless: true, radius: 22 }}
        style={({ pressed }) => [styles.target, { opacity: pressedOpacity(pressed) }]}>
        <Icon ios={ios} android={android} size={18} color={theme.colors.text} />
      </Pressable>
    </Focusable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row' },
  target: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});

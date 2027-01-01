import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { DEFAULT_MORNING_MINUTES, readSessionWhen, SESSION_WHEN_HINT, sessionWhenSuggestions, type SessionWhenReading } from '@shared/utils/sessionWhen';

import { useTheme } from '@/theme';
import { Button, Sheet, Text, TextField, toastFailure, ToastHost } from '@/ui';

import { useSnooze } from './hooks';

/**
 * Hold › Snooze until…: type "4h", "fri" or "dec 24 2pm" (the desktop's reader), pick a reading,
 * and add a message for when it wakes. Days land at 9:00 AM unless a time is typed: the morning
 * time set on the desktop isn't sent to the phone yet.
 */
export function SnoozeSheet() {
  const theme = useTheme();
  const { colors } = theme;
  const { sessionId, name } = useLocalSearchParams<{ sessionId: string; name?: string }>();
  const { snooze } = useSnooze();
  const [typed, setTyped] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const options = { now: Date.now(), morningMinutes: DEFAULT_MORNING_MINUTES };
  const readings = typed.trim() ? readSessionWhen(typed, options) : sessionWhenSuggestions(options);
  const pick = async (reading: SessionWhenReading) => {
    setBusy(true);
    try {
      await snooze(sessionId, reading.at, message.trim() || undefined);
      router.back();
    } catch (error) {
      toastFailure('Couldn’t snooze the Session', error);
      setBusy(false);
    }
  };
  return (
    <>
      <Sheet title={name ? `Snooze “${name}”` : 'Snooze'} testID="snooze-sheet">
        <TextField
          testID="snooze-until"
          label="Snooze until"
          placeholder="tomorrow, 4h, fri 2pm"
          autoFocus
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="done"
          value={typed}
          onChangeText={setTyped}
          onSubmitEditing={() => { if (readings[0]) void pick(readings[0]); }}
          hint={typed.trim() && readings.length === 0 ? SESSION_WHEN_HINT : 'Or type: 4h · 3d · fri 2pm · dec 24'}
        />
        <View style={[styles.list, { borderColor: colors.border, borderRadius: theme.radius.md }]}>
          {readings.map((reading, index) => (
            <Pressable
              key={`${reading.label}-${reading.at}`}
              testID={`snooze-reading-${index}`}
              accessibilityRole="button"
              disabled={busy}
              onPress={() => void pick(reading)}
              style={({ pressed }) => [styles.reading, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border }, { backgroundColor: pressed ? colors.surfacePressed : 'transparent' }]}
            >
              <Text variant="body" style={styles.flex}>{reading.label}</Text>
              <Text variant="callout" tone="secondary">{new Date(reading.at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</Text>
            </Pressable>
          ))}
        </View>
        <TextField testID="snooze-message" label="Message for when it wakes (optional)" placeholder="Check the nightly run" value={message} onChangeText={setMessage} multiline />
        <Text variant="footnote" tone="muted">Days land at 9:00 AM unless you type a time.</Text>
        <Button testID="snooze-cancel" title="Cancel" variant="secondary" onPress={() => router.back()} />
      </Sheet>
      <ToastHost />
    </>
  );
}

const styles = StyleSheet.create({
  list: { borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  reading: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, minHeight: 48 },
  flex: { flex: 1 },
});

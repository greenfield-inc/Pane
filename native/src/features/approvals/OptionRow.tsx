import { Pressable, StyleSheet, View } from 'react-native';

import type { NotifyChoice } from '@shared/types/notify';

import { Focusable } from '@/features/controller/Focusable';
import { useTheme, withAlpha } from '@/theme';
import { Icon, pressedOpacity, Text } from '@/ui';

import { OptionPicture } from './OptionPicture';
import { useGuardedPress } from './tapGuard';

/** One option, or the card's reply box (`own`), as a row of an approval's list: a tap picks it, or takes the pick back. */
export function OptionRow({ choice: { label, detail, recommended = false, image }, approval, own = false, on, last, disabled, onPress, onMic, testID }: {
  choice: NotifyChoice;
  /** The approval it belongs to, whose computer has its picture. */
  approval: string;
  own?: boolean;
  on: boolean;
  last: boolean;
  disabled: boolean;
  onPress: () => void;
  /** The reply row's mic. */
  onMic?: () => void;
  testID: string;
}) {
  const { colors } = useTheme();
  const press = useGuardedPress(onPress);
  return (
    <View style={[styles.row, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }, on && { backgroundColor: withAlpha(colors.accent, 0.12) }]}>
      <Focusable preferred={recommended} enabled={!disabled} onActivate={onPress} style={styles.fill}>
        <Pressable
          testID={testID}
          accessibilityRole={own ? 'button' : 'radio'}
          accessibilityLabel={own && on ? `Your reply: ${label}` : [label, recommended ? 'recommended' : undefined, detail].filter(Boolean).join(', ')}
          accessibilityHint={own ? 'Opens the composer' : undefined}
          accessibilityState={own ? { disabled } : { checked: on, disabled }}
          disabled={disabled}
          {...press}
          style={({ pressed }) => [styles.option, { opacity: pressedOpacity(pressed) }]}
        >
          {own ? null : (
            <View style={[styles.radio, on ? { borderColor: colors.accent, backgroundColor: colors.accent } : { borderColor: colors.border }]}>
              {on ? <Icon ios="checkmark" android="check" size={12} color={colors.onAccent} /> : null}
            </View>
          )}
          <View style={styles.fill}>
            <Text variant="body" tone={own && !on ? 'muted' : 'primary'} style={styles.label}>{label}</Text>
            {recommended ? <Text variant="subhead" style={{ color: colors.success }}>Recommended</Text> : null}
            {detail ? <Text variant="subhead" tone="muted">{detail}</Text> : null}
          </View>
          {onMic ? (
            <Pressable testID={`${testID}-mic`} accessibilityRole="button" accessibilityLabel="Reply by voice" accessibilityHint="Records into your reply. Nothing is sent." disabled={disabled} hitSlop={6} onPress={onMic}
              style={({ pressed }) => [styles.mic, { backgroundColor: colors.surfaceRaised, opacity: pressedOpacity(pressed) }]}>
              <Icon ios="mic" android="mic" size={18} color={colors.text} />
            </Pressable>
          ) : null}
          {own ? <View style={styles.pencil}><Icon ios="pencil" android="edit" size={17} /></View> : null}
        </Pressable>
      </Focusable>
      {image ? <OptionPicture testID={`${testID}-picture`} path={image} approval={approval} label={label} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'flex-start' },
  option: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 14, paddingVertical: 13 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  label: { fontWeight: '500' },
  pencil: { alignSelf: 'center' },
  mic: { alignSelf: 'center', width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginVertical: -8 },
});

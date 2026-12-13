import { use, type ComponentProps, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';
import { Icon, pressedOpacity, useGlass } from '@/ui';

import { ReachesColumn, StatusColumnWidth } from './BesideColumn';
import { STRIP_BUTTON, STRIP_GAP, STRIP_TOP, STRIP_TRAILING } from './statusColumn';

/**
 * Whether this window stacks a screen's controls under the status column (the folded iPhone Duo).
 * A bar asks before it draws Back or a symbol button in its row: where this is true, the button goes
 * in the screen's `ControlStrip`.
 */
export function useControlStrip(): boolean {
  return use(StatusColumnWidth) > 0 && use(ReachesColumn);
}

/**
 * A screen's controls on the folded iPhone Duo, stacked under the status column where iOS puts its own
 * toolbar and Back button (HIG, Designing for iPhone Duo: vertical controls). Back or Close comes
 * first, then the screen's main symbol buttons; a button with words, and one that belongs to a row
 * (the + of a strip of tabs), stays in its row. Render it as a direct child of the screen's root view,
 * which starts at the top of the window. On every other window it draws nothing.
 */
export function ControlStrip({ children }: { children: ReactNode }) {
  if (!useControlStrip()) return null;
  return <View testID="control-strip" pointerEvents="box-none" style={styles.strip}>{children}</View>;
}

/** One of the strip's buttons: a glass circle the size of the system's Back button, with a symbol. */
export function StripButton({ ios, android, label, onPress, testID }: {
  ios: ComponentProps<typeof Icon>['ios'];
  android: ComponentProps<typeof Icon>['android'];
  /** What VoiceOver reads: the strip shows symbols only. */
  label: string;
  onPress: () => void;
  testID?: string;
}) {
  const { colors } = useTheme();
  const glass = useGlass();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.button, glass.style, { shadowColor: colors.text, opacity: pressedOpacity(pressed) }]}
    >
      <Icon ios={ios} android={android} size={20} color={colors.text} />
    </Pressable>
  );
}

/** The strip's Back button. `label` says where it goes when that isn't plain "Back". */
export function StripBack({ onPress, label = 'Back', testID }: { onPress: () => void; label?: string; testID?: string }) {
  return <StripButton testID={testID} ios="chevron.left" android="arrow_back" label={label} onPress={onPress} />;
}

const styles = StyleSheet.create({
  // Over the screen's rows, which keep clear of it (`BesideColumn`); scrolled rows pass under its glass.
  strip: { position: 'absolute', top: STRIP_TOP, right: STRIP_TRAILING, width: STRIP_BUTTON, gap: STRIP_GAP, zIndex: 10 },
  button: {
    width: STRIP_BUTTON,
    height: STRIP_BUTTON,
    borderRadius: STRIP_BUTTON / 2,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOpacity: 0.1,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
  },
});

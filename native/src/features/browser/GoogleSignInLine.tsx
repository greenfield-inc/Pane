import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { openOutside } from '@/features/links/openOutside';
import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { isGoogleSignIn } from './googleSignIn';

const IOS = Platform.OS === 'ios';

/**
 * A line over a web view while its page is Google's sign-in: a passkey sign-in fails in the app's
 * web view and works in the phone's browser, which opens the page from here. Nothing otherwise.
 */
export function GoogleSignInLine({ url }: { url: string | null }) {
  const theme = useTheme();
  const { colors } = theme;
  if (!url || !isGoogleSignIn(url)) return null;
  return (
    <View testID="google-sign-in-line" style={[styles.line, { borderBottomColor: colors.border, backgroundColor: colors.surface }]}>
      <Icon ios="person.badge.key" android="passkey" size={16} color={colors.textSecondary} />
      <Text variant="footnote" tone="secondary" style={styles.message}>{`Google sign-in with a passkey works in ${IOS ? 'Safari' : 'your browser'}`}</Text>
      <Pressable
        testID="google-sign-in-open"
        accessibilityRole="button"
        hitSlop={8}
        onPress={() => openOutside(url)}
        style={({ pressed }) => [styles.action, { borderRadius: theme.radius.md, backgroundColor: pressed ? colors.surfacePressed : 'transparent' }]}
      >
        <Text variant="footnote" tone="accent" style={styles.semibold}>{IOS ? 'Open in Safari' : 'Open in the browser'}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 6, paddingVertical: 4, borderBottomWidth: 1 },
  message: { flex: 1, minWidth: 0 },
  action: { paddingHorizontal: 8, paddingVertical: 6 },
  semibold: { fontWeight: '600' },
});

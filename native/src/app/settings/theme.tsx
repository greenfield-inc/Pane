import { Stack, useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { THEME_OPTION_GROUPS } from '@shared/theme/themeCatalog';
import type { Theme } from '@shared/types/appearance';

import { useAppearancePreferences, useTheme } from '@/theme';
import { isAppearanceSlot, type AppearanceSlot } from '@/theme/appearance';
import { phoneTheme } from '@/theme/themePalettes';
import { Icon, ListRow, ListSection, Screen } from '@/ui';

const TITLES: Record<AppearanceSlot, string> = { theme: 'Theme', light: 'Light theme', dark: 'Dark theme' };

/**
 * Settings › Display › a theme: the desktop's 27 themes, in its order and groups. Picking one
 * draws the app in it at once when its slot is the one showing; the screen stays open to compare.
 */
export default function ThemeSettingsScreen() {
  const params = useLocalSearchParams<{ slot?: string }>();
  const slot: AppearanceSlot = isAppearanceSlot(params.slot) ? params.slot : 'theme';
  const chosen = useAppearancePreferences(state => state.appearance[slot]);
  const setSlot = useAppearancePreferences(state => state.setSlot);
  return (
    <>
      <Stack.Screen options={{ title: TITLES[slot] }} />
      <Screen scroll grouped testID="theme-settings">
        {THEME_OPTION_GROUPS.map(group => (
          <ListSection key={group.family} title={group.family}>
            {group.options.map(option => (
              <ListRow
                key={option.id}
                testID={`theme-option-${option.id}`}
                title={option.label}
                subtitle={option.description}
                leading={<Swatch theme={option.id} />}
                trailing={option.id === chosen ? <Selected /> : undefined}
                onPress={() => setSlot(slot, option.id)}
              />
            ))}
          </ListSection>
        ))}
      </Screen>
    </>
  );
}

/** A theme's page with its accent and text, so the list shows what each looks like. */
function Swatch({ theme }: { theme: Theme }) {
  const { colors } = phoneTheme(theme);
  return (
    <View style={[styles.swatch, { backgroundColor: colors.background, borderColor: colors.border }]}>
      <View style={[styles.line, { backgroundColor: colors.text }]} />
      <View style={[styles.dot, { backgroundColor: colors.accent }]} />
    </View>
  );
}

function Selected() {
  const theme = useTheme();
  return <Icon ios="checkmark" android="check" size={18} color={theme.colors.accentText} />;
}

const styles = StyleSheet.create({
  swatch: { width: 30, height: 30, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, padding: 6, justifyContent: 'space-between' },
  line: { height: 3, width: 14, borderRadius: 2 },
  dot: { width: 8, height: 8, borderRadius: 4, alignSelf: 'flex-end' },
});

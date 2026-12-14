import { LegendList, type LegendListRef } from '@legendapp/list/react-native';
import * as Haptics from 'expo-haptics';
import { Fragment, useRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';

import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { ComposerSheet } from '../composer/ComposerSheet';
import { useLargeText, useTextSizeKey } from './NewParts';

interface PickerOption {
  key: string;
  title: string;
  detail?: string;
  leading?: ReactNode;
  /** The heading over the first option of its group. */
  group?: string;
  disabled?: boolean;
}

export interface PickerSheetProps {
  testID: string;
  title: string;
  visible: boolean;
  onClose: () => void;
  options: readonly PickerOption[];
  selected: string | undefined;
  onPick: (key: string) => void;
  /** Shows a search field with this placeholder; `match` decides what a search leaves. */
  search?: { placeholder: string; match: (option: PickerOption, query: string) => boolean };
  /** Shown in place of the options when there are none. */
  empty?: string;
  /** Under the options: why some are missing, or a field of the sheet's own. In large text it scrolls with them, or it would leave them no room. */
  footer?: ReactNode;
}

type Row = { key: string; heading: string } | { key: string; option: PickerOption };

const ROW = 58;
const HEADING = 34;

/** One choice from a list, over New: a title, a search when the list can be long, and its groups. */
export function PickerSheet({ testID, title, visible, onClose, options, selected, onPick, search, empty, footer }: PickerSheetProps) {
  const theme = useTheme();
  const { colors } = theme;
  const { height, fontScale } = useWindowDimensions();
  const large = useLargeText();
  const textSize = useTextSizeKey();
  const list = useRef<LegendListRef>(null);
  const typingBelow = useRef(false);
  const [belowHeight, setBelowHeight] = useState(0);
  const [query, setQuery] = useState('');
  const close = () => {
    setQuery('');
    onClose();
  };
  const needle = query.trim().toLowerCase();
  const shown = needle && search ? options.filter(option => search.match(option, needle)) : options;
  const rows = shown.flatMap((option, index): Row[] => [
    ...(option.group && option.group !== shown[index - 1]?.group ? [{ key: `group:${option.group}`, heading: option.group }] : []),
    { key: option.key, option },
  ]);
  const scale = Math.max(1, theme.uiScale * fontScale);
  const full = rows.reduce((sum, row) => sum + ('heading' in row ? HEADING : ROW) * scale, 0);
  const below = typeof footer === 'string' ? <Text testID={`${testID}-note`} variant="footnote" tone="muted" style={styles.note}>{footer}</Text> : footer;
  const scrollsBelow = large && rows.length > 0 && !!below;
  return (
    <ComposerSheet visible={visible} onClose={close} testID={testID}>
      <Fragment key={textSize}>
        <Text variant="headline" accessibilityRole="header" style={styles.title}>{title}</Text>
        {search ? (
          <View style={[styles.search, { backgroundColor: colors.surfaceRaised, borderRadius: theme.radius.lg }]}>
            <Icon ios="magnifyingglass" android="search" size={16} />
            <View style={styles.searchField}>
              <TextInput
                testID={`${testID}-search`}
                accessibilityLabel={search.placeholder}
                value={query}
                onChangeText={setQuery}
                selectionColor={colors.accent}
                autoCapitalize="none"
                autoCorrect={false}
                // No lineHeight: iOS draws a field's text low with one, and cuts its bottom off.
                style={[theme.typography.body, styles.searchInput, { lineHeight: undefined, color: colors.text }]}
              />
              {/* Not the field's own placeholder: iOS reuses a field with the hint at its old size after the text size changed. */}
              {query ? null : (
                <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.searchHint}>
                  <Text testID={`${testID}-search-hint`} tone="muted" numberOfLines={1}>{search.placeholder}</Text>
                </View>
              )}
            </View>
          </View>
        ) : null}
        {rows.length > 0 ? (
          <LegendList
            ref={list}
            testID={`${testID}-list`}
            data={rows}
            extraData={selected}
            keyExtractor={row => row.key}
            estimatedItemSize={ROW}
            keyboardShouldPersistTaps="handled"
            // A list in a sheet needs a set height.
            style={[styles.list, { height: Math.min(full + (scrollsBelow ? belowHeight : 0), height * 0.5) }]}
            // The keyboard makes the list shorter: the field being typed in stays in view.
            onLayout={() => { if (typingBelow.current) void list.current?.scrollToEnd({ animated: false }); }}
            ListFooterComponent={scrollsBelow ? (
              <View testID={`${testID}-below`} onLayout={({ nativeEvent }) => setBelowHeight(nativeEvent.layout.height)} onFocus={() => { typingBelow.current = true; }} onBlur={() => { typingBelow.current = false; }}>{below}</View>
            ) : undefined}
            renderItem={({ item }) => ('heading' in item
              ? <Text variant="sectionLabel" tone="muted" accessibilityRole="header" style={styles.heading}>{item.heading}</Text>
              : <Option testID={`${testID}-${item.option.key}`} option={item.option} selected={item.option.key === selected} onPress={() => {
                void Haptics.selectionAsync();
                onPick(item.option.key);
                close();
              }} />)}
          />
        ) : (
          <Text testID={`${testID}-empty`} variant="subhead" tone="secondary" style={styles.note}>{needle ? `Nothing matches “${query.trim()}”.` : empty ?? ''}</Text>
        )}
        {scrollsBelow ? null : below}
      </Fragment>
    </ComposerSheet>
  );
}

function Option({ option, selected, onPress, testID }: { option: PickerOption; selected: boolean; onPress: () => void; testID: string }) {
  const { colors } = useTheme();
  const large = useLargeText();
  const { title, detail, leading, disabled } = option;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={[title, detail].filter(Boolean).join(', ')}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      android_ripple={{ color: colors.surfacePressed }}
      style={({ pressed }) => [styles.option, { backgroundColor: pressed ? colors.surfacePressed : 'transparent', opacity: disabled ? 0.5 : 1 }]}
    >
      {leading}
      <View style={styles.body}>
        <Text variant="rowTitle" numberOfLines={large ? 0 : 1}>{title}</Text>
        {/* Why it can't be picked is read in full. */}
        {detail ? <Text variant="rowDetail" tone="muted" numberOfLines={disabled || large ? 0 : 1}>{detail}</Text> : null}
      </View>
      {/* One fixed box, so picking never moves the text. */}
      <View style={styles.check}>{selected ? <Icon ios="checkmark" android="check" size={18} color={colors.accentText} /> : null}</View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  title: { textAlign: 'center', paddingHorizontal: 16, paddingBottom: 10 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginBottom: 6, paddingHorizontal: 12, minHeight: 44 },
  searchField: { flex: 1 },
  searchInput: { paddingVertical: 8 },
  searchHint: { ...StyleSheet.absoluteFill, justifyContent: 'center' },
  list: { flexGrow: 0, flexShrink: 1 },
  heading: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 4 },
  option: { minHeight: ROW, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 8 },
  body: { flex: 1, minWidth: 0, gap: 1 },
  check: { width: 20, alignItems: 'center' },
  note: { paddingHorizontal: 20, paddingVertical: 10 },
});

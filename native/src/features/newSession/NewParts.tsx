import type { AndroidSymbol, SFSymbol } from 'expo-symbols';
import { useEffect, type ReactNode } from 'react';
import { BackHandler, Pressable, ScrollView, StyleSheet, Switch, TextInput, View, type TextInputProps } from 'react-native';

import { useTheme } from '@/theme';
import { Button, Icon, ListRow, ListSection, pressedOpacity, Text } from '@/ui';
import { SHEET_MAX_WIDTH } from '@/ui/Sheet';

import { Focusable } from '../controller/Focusable';
import { MachineMark } from '../machines/MachineMark';
import type { Machine } from '../machines/machines';
import type { MachineBlock } from './newMachine';

/** The pieces New's Session and Pane sides share. */

/** A round 44 pt button of a bar. */
export function BarButton({ testID, label, ios, android, disabled, onPress }: { testID: string; label: string; ios: SFSymbol; android: AndroidSymbol; disabled?: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Focusable enabled={!disabled} onActivate={onPress}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
        android_ripple={{ color: colors.border, borderless: true, radius: 22 }}
        style={({ pressed }) => [styles.barButton, { opacity: disabled ? 0.4 : pressedOpacity(pressed) }]}>
        <Icon ios={ios} android={android} size={20} color={colors.text} />
      </Pressable>
    </Focusable>
  );
}

/** The scrolling part above the dock, or a page of options: one readable column on a wide screen. */
export function NewScroll({ children, testID }: { children: ReactNode; testID?: string }) {
  return (
    <ScrollView testID={testID} style={styles.fill} contentContainerStyle={styles.column} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      {children}
    </ScrollView>
  );
}

/** A page of options over New, in its place so the draft under it stays. Back (the bar's, Android's) returns to it. */
export function OptionsPage({ title, testID, onBack, action, children }: {
  title: string;
  testID: string;
  onBack: () => void;
  action?: { title: string; onPress: () => void };
  children: ReactNode;
}) {
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => { onBack(); return true; });
    return () => back.remove();
  }, [onBack]);
  return (
    <View testID={testID} style={styles.fill}>
      <View style={styles.bar}>
        <View style={styles.barSide}><BarButton testID="new-options-back" label="Back" ios="chevron.left" android="arrow_back" onPress={onBack} /></View>
        <Text variant="headline" accessibilityRole="header" numberOfLines={1} maxScale={1.3} style={styles.barTitle}>{title}</Text>
        <View style={[styles.barSide, styles.barEnd]}>
          {action ? (
            <Focusable onActivate={action.onPress}>
              <Pressable testID="new-options-save" accessibilityRole="button" hitSlop={10} onPress={action.onPress} style={styles.barAction}>
                <Text variant="headline" tone="accent" maxScale={1.3}>{action.title}</Text>
              </Pressable>
            </Focusable>
          ) : null}
        </View>
      </View>
      <NewScroll>{children}</NewScroll>
    </View>
  );
}

/** A row that opens a picker, with what is picked. */
export function PickRow({ testID, title, value, leading, disabled, onPress }: { testID: string; title: string; value: string; leading?: ReactNode; disabled?: boolean; onPress: () => void }) {
  return (
    <Focusable enabled={!disabled} onActivate={onPress}>
      <ListRow testID={testID} title={title} value={value} leading={leading} trailing="chevron" onPress={disabled ? undefined : onPress} />
    </Focusable>
  );
}

export function SwitchRow({ testID, title, detail, value, onChange }: { testID: string; title: string; detail: string; value: boolean; onChange: (value: boolean) => void }) {
  const { colors } = useTheme();
  return (
    <Focusable onActivate={() => onChange(!value)}>
      <ListRow title={title} subtitle={detail} subtitleLines={0} trailing={(
        <Switch testID={testID} accessibilityLabel={title} value={value} onValueChange={onChange} trackColor={{ true: colors.accent, false: undefined }} />
      )} />
    </Focusable>
  );
}

/** A text field in a card of its own, under its label. */
export function FieldCard({ label, hint, style, ...input }: TextInputProps & { label: string; hint?: string }) {
  const theme = useTheme();
  return (
    <ListSection title={label} footer={hint}>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={theme.colors.textMuted}
        selectionColor={theme.colors.accent}
        {...input}
        // One line has no lineHeight: iOS draws its text low with one, and cuts its bottom off.
        style={[theme.typography.body, styles.field, input.multiline ? null : { lineHeight: undefined }, { color: theme.colors.text }, style]}
      />
    </ListSection>
  );
}

/** What New is waiting for, or what went wrong, just above the main action. */
export function NewNote({ message, danger, info, testID, action }: { message: string; danger?: boolean; /** Good to know, not something to wait for. */ info?: boolean; testID?: string; action?: { title: string; onPress: () => void } }) {
  const { colors } = useTheme();
  const color = danger ? colors.danger : colors.textSecondary;
  return (
    <View style={styles.note}>
      <View testID={testID ?? (danger ? 'new-error' : 'new-blocked')} accessible accessibilityLiveRegion="polite" accessibilityLabel={message} style={styles.noteText}>
        <View style={styles.noteIcon}><Icon ios={danger ? 'exclamationmark.triangle' : info ? 'info.circle' : 'clock'} android={danger ? 'warning' : info ? 'info' : 'schedule'} size={16} color={color} /></View>
        <Text variant="subhead" style={[styles.fill, { color }]}>{message}</Text>
      </View>
      {action ? <Button testID={testID ? `${testID}-action` : undefined} variant="secondary" title={action.title} onPress={action.onPress} /> : null}
    </View>
  );
}

/** Why the machine can't take it now, with Retry once the phone needs telling to try again. */
export function BlockedNote({ block, onRetry }: { block: MachineBlock; onRetry: () => void }) {
  return <NewNote testID="new-blocked" message={block.message} action={block.canRetry ? { title: 'Retry now', onPress: onRetry } : undefined} />;
}

/** One of the picks above the main action: what it is now, and a way to change it. */
export function PickChip({ testID, label, name, leading, disabled, onPress }: { testID: string; label: string; name: string; leading: ReactNode; disabled: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Focusable enabled={!disabled} onActivate={onPress} style={styles.chipFrame}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${label}, ${name}`} accessibilityState={{ disabled }} disabled={disabled} hitSlop={4} onPress={onPress}
        style={({ pressed }) => [styles.chip, { backgroundColor: pressed ? colors.surfacePressed : colors.surfaceRaised, opacity: disabled ? 0.5 : 1 }]}>
        {leading}
        <Text variant="callout" numberOfLines={1} style={styles.chipText}>{name}</Text>
        <Icon ios="chevron.down" android="expand_more" size={13} />
      </Pressable>
    </Focusable>
  );
}

export function MachineChip({ machine, disabled, onPress }: { machine: Machine; disabled: boolean; onPress: () => void }) {
  return (
    <PickChip testID="new-machine" label="Run on" name={machine.name} disabled={disabled} onPress={onPress}
      leading={<MachineMark os={machine.os} slot={machine.slot} state={machine.state} />} />
  );
}

/** The bottom of New: the picks, why it can't go yet, and the main action. It rides above the keyboard. */
export function Dock({ picks, children }: { picks: ReactNode; children: ReactNode }) {
  return (
    <View style={styles.dock}>
      <View style={styles.picks}>{picks}</View>
      {children}
    </View>
  );
}

export function Greeting({ children }: { children: string }) {
  return <Text variant="largeTitle" accessibilityRole="header" style={styles.greeting}>{children}</Text>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  column: { width: '100%', maxWidth: SHEET_MAX_WIDTH, alignSelf: 'center', paddingHorizontal: 16, paddingBottom: 24 },
  bar: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingHorizontal: 8 },
  barSide: { minWidth: 60, flexDirection: 'row' },
  barEnd: { justifyContent: 'flex-end' },
  barTitle: { flex: 1, textAlign: 'center' },
  barAction: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  barButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  field: { minHeight: 52, paddingHorizontal: 16, paddingVertical: 12, textAlignVertical: 'top' },
  note: { gap: 8, paddingHorizontal: 4 },
  noteText: { flexDirection: 'row', gap: 8 },
  noteIcon: { paddingTop: 2 },
  dock: { width: '100%', maxWidth: SHEET_MAX_WIDTH, alignSelf: 'center', paddingHorizontal: 12, paddingTop: 8, paddingBottom: 6, gap: 8 },
  // Picks that no longer fit side by side stack.
  picks: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chipFrame: { flexShrink: 1, maxWidth: '100%' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, borderRadius: 20, paddingLeft: 10, paddingRight: 12, paddingVertical: 6 },
  chipText: { flexShrink: 1, fontWeight: '600' },
  greeting: { textAlign: 'center', paddingTop: 28, paddingBottom: 8 },
});

import type { AndroidSymbol, SFSymbol } from 'expo-symbols';
import { Fragment, useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { BackHandler, Pressable, ScrollView, StyleSheet, Switch, TextInput, useWindowDimensions, View, type StyleProp, type TextInputChangeEvent, type TextInputProps, type TextInputSelectionChangeEvent, type ViewStyle } from 'react-native';

import { useTheme, type TypographyVariant } from '@/theme';
import { Button, Icon, ListRow, ListSection, pressedOpacity, Text } from '@/ui';
import { SHEET_MAX_WIDTH } from '@/ui/Sheet';

import { plainText, typedEdit, type TypedText } from '../composer/smartPunctuation';
import { Focusable } from '../controller/Focusable';
import { MachineMark } from '../machines/MachineMark';
import type { Machine } from '../machines/machines';
import type { MachineBlock } from './newMachine';

/** The pieces New's Session and Pane sides share. */

/** Text so large that a label and its value no longer fit side by side. */
export const useLargeText = () => useTheme().uiScale * useWindowDimensions().fontScale > 1.4;

/**
 * A key that changes with the phone's text size, to draw text again: text already on screen keeps
 * the height of its old size, and is cut to slivers. `held` waits, for what a redraw would end.
 */
export function useTextSizeKey(held = false): number {
  const { fontScale } = useWindowDimensions();
  const [drawnAt, setDrawnAt] = useState(fontScale);
  if (!held && drawnAt !== fontScale) setDrawnAt(fontScale);
  return drawnAt;
}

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
function NewScroll({ children, testID, ref, onContentSizeChange }: { children: ReactNode; testID?: string; ref?: Ref<ScrollView>; onContentSizeChange?: () => void }) {
  const textSize = useTextSizeKey();
  return (
    <ScrollView ref={ref} onContentSizeChange={onContentSizeChange} testID={testID} style={styles.fill} contentContainerStyle={styles.column} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      <Fragment key={textSize}>{children}</Fragment>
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
  const textSize = useTextSizeKey();
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => { onBack(); return true; });
    return () => back.remove();
  }, [onBack]);
  return (
    <View testID={testID} style={styles.fill}>
      <View key={textSize} style={styles.bar}>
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

/** A row that opens a picker, with what is picked. Without `onPress` it only says it: no arrow. */
export function PickRow({ testID, title, value, leading, disabled, onPress }: { testID: string; title: string; value: string; leading?: ReactNode; disabled?: boolean; onPress?: () => void }) {
  const stacked = useLargeText();
  return (
    <Focusable enabled={!disabled && !!onPress} onActivate={() => onPress?.()}>
      <ListRow testID={testID} title={title} value={value} stacked={stacked} leading={leading} trailing={onPress ? 'chevron' : undefined} onPress={disabled ? undefined : onPress} />
    </Focusable>
  );
}

export function SwitchRow({ testID, title, detail, value, onChange }: { testID: string; title: string; detail: string; value: boolean; onChange: (value: boolean) => void }) {
  const { colors } = useTheme();
  return (
    <Focusable onActivate={() => onChange(!value)}>
      <ListRow title={title} titleLines={0} subtitle={detail} subtitleLines={0} trailing={(
        <Switch testID={testID} accessibilityLabel={title} value={value} onValueChange={onChange} trackColor={{ true: colors.accent, false: undefined }} />
      )} />
    </Focusable>
  );
}

type Selection = TextInputSelectionChangeEvent['nativeEvent']['selection'];

/** How long typing pauses before the field itself gets its hyphens back. */
const TYPING_PAUSE_MS = 500;

/**
 * The words of a `code` field. `onChangeText` hears at once what was meant, but the field keeps what the phone
 * put there until typing pauses, so its text isn't replaced between two letters. Replacing it can also move the
 * cursor and drops a selection, so once either has changed the field waits for the next letter, or to be left.
 */
function useTypedWords(code: 'command' | 'name' | undefined, value: string | undefined, onChangeText: ((text: string) => void) | undefined) {
  /**
   * Several edits can come before the next draw, so each starts from the last one, not from what was drawn.
   * `behind`: what can still be drawn from before it. Anything else drawn was not typed, such as a cleared field.
   */
  const last = useRef<{ typed: TypedText; meant: string; behind: string[] } | null>(null);
  const [typing, setTyping] = useState<{ text: string; meant: string } | null>(null);
  /** Where the last letter left the cursor, and where it is now. */
  const cursor = useRef<{ left?: Selection; now?: Selection }>({});
  useEffect(() => {
    if (!typing) return;
    const paused = setTimeout(() => {
      const { left, now } = cursor.current;
      if (left?.start === now?.start && left?.end === now?.end) setTyping(null);
    }, TYPING_PAUSE_MS);
    return () => clearTimeout(paused);
  }, [typing]);
  if (!code) return { value, onChangeText };
  return {
    value: typing && typing.meant === value ? typing.text : value,
    onChange: (event: TextInputChangeEvent) => {
      // SAFETY: iOS sends the cursor with each change; React Native's types leave it out. Android doesn't, nor does it swap hyphens.
      const { selection } = event.nativeEvent as typeof event.nativeEvent & { selection?: Selection };
      cursor.current = { left: selection, now: selection };
    },
    onSelectionChange: (event: TextInputSelectionChangeEvent) => { cursor.current.now = event.nativeEvent.selection; },
    onBlur: () => setTyping(null),
    onChangeText: (text: string) => {
      const drawn = value ?? '';
      const before = last.current;
      const follows = before && (drawn === before.meant || before.behind.includes(drawn));
      const typed = typedEdit(code, follows ? [before.typed, plainText(before.meant)] : [plainText(drawn)], text);
      const meant = typed.meant.join('');
      last.current = { typed, meant, behind: follows && drawn !== before.meant ? [...before.behind, before.meant] : [drawn] };
      setTyping(meant === text ? null : { text, meant });
      onChangeText?.(meant);
    },
  };
}

const AS_TYPED = { autoCapitalize: 'none', autoCorrect: false, spellCheck: false, smartInsertDelete: false } as const;

/**
 * A one-line field that draws its own hint. iOS reuses its fields, and their own placeholder keeps the
 * size it had before the text size changed. `style` is the words' own place, the hint's too. A screen
 * reader still hears the hint of an empty field. `code`: the keyboard must leave it as
 * typed. React Native can't turn iOS's smart dashes and quotes off, so a command gets its plain ones back,
 * and a name or a search only typed hyphens, as it can mean the others.
 */
export function HintedField({ hint, frame, variant = 'body', style, code, ...input }: Omit<TextInputProps, 'placeholder' | 'multiline' | 'onChange' | 'onSelectionChange' | 'onBlur'> & { hint: string | undefined; code?: 'command' | 'name'; frame?: StyleProp<ViewStyle>; variant?: TypographyVariant }) {
  const theme = useTheme();
  const shown = input.value ? undefined : hint;
  const words = useTypedWords(code, input.value, input.onChangeText);
  return (
    <View style={frame}>
      <TextInput
        accessibilityHint={shown === input.accessibilityLabel ? undefined : shown}
        selectionColor={theme.colors.accent}
        {...input}
        {...(code ? AS_TYPED : null)}
        {...words}
        // No lineHeight: iOS draws its text low with one, and cuts its bottom off.
        style={[theme.typography[variant], style, { lineHeight: undefined, color: theme.colors.text }]}
      />
      {shown ? (
        <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.fieldHint}>
          {/* No lineHeight here either, or the hint sits lower than what is typed. */}
          <Text variant={variant} tone="muted" numberOfLines={1} style={[style, { lineHeight: undefined }]}>{shown}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** A text field in a card of its own, under its label. */
export function FieldCard({ label, hint, style, placeholder, multiline, code, ...input }: TextInputProps & { label: string; hint?: string; code?: 'command' | 'name' }) {
  const theme = useTheme();
  return (
    <ListSection title={label} footer={hint}>
      {multiline ? (
        <TextInput
          accessibilityLabel={label}
          placeholder={placeholder}
          placeholderTextColor={theme.colors.textMuted}
          selectionColor={theme.colors.accent}
          multiline
          {...input}
          style={[theme.typography.body, styles.multiline, { color: theme.colors.text }, style]}
        />
      ) : <HintedField accessibilityLabel={label} hint={placeholder} code={code} {...input} style={[styles.field, style]} />}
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
  const large = useLargeText();
  return (
    <Focusable enabled={!disabled} onActivate={onPress} style={styles.chipFrame}>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${label}, ${name}`} accessibilityState={{ disabled }} disabled={disabled} hitSlop={4} onPress={onPress}
        style={({ pressed }) => [styles.chip, { backgroundColor: pressed ? colors.surfacePressed : colors.surfaceRaised, opacity: disabled ? 0.5 : 1 }]}>
        {leading}
        <Text variant="callout" numberOfLines={large ? 0 : 1} style={styles.chipText}>{name}</Text>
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

/**
 * New's main page: what scrolls, and under it the picks, why it can't go yet (`notes`) and the main
 * action, which ride above the keyboard. In large text the picks and notes would leave the page no
 * room, so they scroll at its end. `alert` is what went wrong, if anything: New scrolls to it once, so it
 * is seen, and never for a plain note. `held`: the action is busy with something a redraw would end.
 */
export function NewLayout({ testID, children, picks, notes, alert, held, action }: { testID?: string; children: ReactNode; picks: ReactNode; notes?: ReactNode; alert?: string; held?: boolean; action?: ReactNode }) {
  const large = useLargeText();
  const textSize = useTextSizeKey();
  const actionTextSize = useTextSizeKey(held);
  const scroll = useRef<ScrollView>(null);
  const scrolledTo = useRef<string>(undefined);
  const showAlert = () => {
    if (!large || alert === scrolledTo.current) return;
    scrolledTo.current = alert;
    if (alert) scroll.current?.scrollToEnd();
  };
  const above = <View key={textSize} style={styles.above}><View style={styles.picks}>{picks}</View>{notes}</View>;
  return (
    <>
      <NewScroll testID={testID} ref={scroll} onContentSizeChange={showAlert}>
        {children}
        {large ? above : null}
      </NewScroll>
      <View style={styles.dock}>
        {large ? null : above}
        <Fragment key={`action-${actionTextSize}`}>{action}</Fragment>
      </View>
    </>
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
  field: { paddingHorizontal: 16, paddingVertical: 16 },
  multiline: { minHeight: 52, paddingHorizontal: 16, paddingVertical: 12, textAlignVertical: 'top' },
  fieldHint: { ...StyleSheet.absoluteFill, justifyContent: 'center' },
  note: { gap: 8, paddingHorizontal: 4 },
  noteText: { flexDirection: 'row', gap: 8 },
  noteIcon: { paddingTop: 2 },
  dock: { width: '100%', maxWidth: SHEET_MAX_WIDTH, alignSelf: 'center', paddingHorizontal: 12, paddingTop: 8, paddingBottom: 6, gap: 8 },
  above: { gap: 8 },
  // Picks that no longer fit side by side stack.
  picks: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chipFrame: { flexShrink: 1, maxWidth: '100%' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, borderRadius: 20, paddingLeft: 10, paddingRight: 12, paddingVertical: 6 },
  chipText: { flexShrink: 1, fontWeight: '600' },
  greeting: { textAlign: 'center', paddingTop: 28, paddingBottom: 8 },
});

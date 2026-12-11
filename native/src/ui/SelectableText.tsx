import { UITextView } from '@bsky.app/react-native-uitextview';
import { createContext, use } from 'react';
import { Platform, Text as RNText, type TextProps } from 'react-native';

const Inside = createContext(false);

/** True inside a `SelectableText`, where nested text must be a `SelectableText` too. */
export function useInsideSelectableText(): boolean {
  return use(Inside);
}

/**
 * Text the person can select part of. React Native's own `selectable` Text on iOS only offers Copy
 * for the whole block, so on iOS this is a UITextView: a long press starts a selection with the
 * system's handles and menu, and a tap elsewhere clears it. Nested text keeps its `onPress` and
 * `onLongPress`; a span with `onLongPress` keeps the hold for itself instead of starting a selection.
 * A UITextView draws only `SelectableText` children, never a plain `Text`. Android keeps React
 * Native's Text, which selects by itself.
 */
export function SelectableText(props: TextProps) {
  const inside = use(Inside);
  if (Platform.OS !== 'ios') return <RNText {...props} />;
  // The root is the UITextView and is always selectable; a nested span's own `selectable` means nothing to it.
  const text = <UITextView {...props} selectable uiTextView />;
  return inside ? text : <Inside value>{text}</Inside>;
}

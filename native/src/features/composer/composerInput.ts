import { StyleSheet, type TextStyle } from 'react-native';

import { scaleType } from '@/theme';

const input = StyleSheet.create({
  text: { maxHeight: 160, paddingHorizontal: 10, paddingVertical: 2, fontSize: 16, lineHeight: 22, textAlignVertical: 'top' },
}).text;

/**
 * The text box of the chat's composer and of the box that answers an approval: one line tall, growing
 * as the words wrap. iOS keeps a multiline box's last height when its text is cleared, so an empty box
 * is held to one line again.
 */
export function composerInputStyle(uiScale: number, empty: boolean): TextStyle[] {
  const oneLine = input.lineHeight * uiScale + 2 * input.paddingVertical;
  return [scaleType(input, uiScale), { minHeight: oneLine }, ...(empty ? [{ height: oneLine }] : [])];
}

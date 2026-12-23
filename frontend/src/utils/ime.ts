/**
 * Whether a key press belongs to an input method that is still composing text (Japanese, Chinese,
 * Korean), so a key handler leaves it alone instead of sending or closing.
 *
 * React's own key event has no `isComposing`; the browser's event, `nativeEvent`, does. Safari
 * ends the composition before the Enter that commits it, so that Enter arrives with
 * `isComposing` false and only `keyCode` 229 says the input method took the key.
 */
export function isImeComposing(event: { nativeEvent: { isComposing: boolean }; keyCode: number }): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

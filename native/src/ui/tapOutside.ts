import { Keyboard } from 'react-native';

/**
 * For a root view: a tap that no button, list or text box took puts the keyboard away. A `Modal`
 * keeps its touches to itself, so one with a text box needs it on its own root.
 */
export const tapOutsideDismisses = {
  onStartShouldSetResponder: () => Keyboard.isVisible(),
  onResponderRelease: () => Keyboard.dismiss(),
};

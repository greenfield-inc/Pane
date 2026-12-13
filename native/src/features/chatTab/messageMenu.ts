import * as Clipboard from 'expo-clipboard';
import type { AccessibilityActionEvent } from 'react-native';

import { showActionMenu, toastFailure } from '@/ui';
import { showToast } from '@/ui/toast';

/** Copies a message as Markdown, and says so. */
export function copyMessage(text: string): void {
  Clipboard.setStringAsync(text).then(() => showToast({ message: 'Copied' }), error => toastFailure('Couldn’t copy the message', error));
}

/** A message's long press: Copy, and Select text to take part of it. Nothing about it shows in the chat (#2071). */
export function messageMenu(text: string, onSelect: (text: string) => void) {
  const copy = () => copyMessage(text);
  const select = () => onSelect(text);
  return {
    // The list reports a scroll whenever it redraws, and would take the press: every few seconds, and all the while
    // an agent writes. Moving the finger still ends it.
    cancelable: false,
    onLongPress: () => showActionMenu({
      actions: [
        { label: 'Copy', icon: { ios: 'doc.on.doc', android: 'content_copy' }, onPress: copy },
        { label: 'Select text', icon: { ios: 'character.cursor.ibeam', android: 'select' }, onPress: select },
      ],
    }),
    /** The same two for VoiceOver and TalkBack, which read them out as the message's actions. */
    accessibility: {
      accessibilityActions: [{ name: 'copy', label: 'Copy' }, { name: 'select', label: 'Select text' }],
      onAccessibilityAction: ({ nativeEvent }: AccessibilityActionEvent) => {
        if (nativeEvent.actionName === 'copy') copy();
        else if (nativeEvent.actionName === 'select') select();
      },
    },
  };
}

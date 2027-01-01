import * as Clipboard from 'expo-clipboard';
import type { AccessibilityActionEvent } from 'react-native';

import { chatTurns } from '@shared/chatTabPresentation';
import type { ChatTabViewer } from '@shared/chatTabViewer';
import type { ChatTabClient } from '@shared/types/chatTab';

import { showActionMenu, toastFailure } from '@/ui';
import { showToast } from '@/ui/toast';

import { lastReply } from './chatRows';

/** As many of the newest messages as a chat opens on. */
const NEWEST = 200;

/** Copies a message as Markdown, and says so. */
export function copyMessage(text: string): void {
  Clipboard.setStringAsync(text).then(() => showToast({ message: 'Copied' }), error => toastFailure('Couldn’t copy the message', error));
}

/** Copy last reply, in the ••• menu: the way to copy for a keyboard, which has no long press. */
export async function copyLastReply({ chat, viewer }: { chat: Pick<ChatTabClient, 'get'>; viewer: Pick<ChatTabViewer, 'panelId' | 'snapshot'> }): Promise<void> {
  const shown = viewer.snapshot();
  let { view, transcript } = shown;
  // Scrolled far back, the chat no longer holds its newest messages.
  if (shown.hasNewer) {
    try {
      view = await chat.get(viewer.panelId, NEWEST);
      transcript = view.transcript;
    } catch (error) {
      toastFailure('Couldn’t copy the last reply', error);
      return;
    }
  }
  const running = view?.status === 'working' || view?.status === 'blocked';
  const reply = lastReply(chatTurns(transcript?.messages ?? [], { running }));
  if (reply) copyMessage(reply);
  else showToast({ message: 'No reply to copy yet' });
}

/** A message's long press: Copy, and Select text to take part of it. Nothing about it shows in the chat (#2071). */
export function messageMenu(text: string, onSelect: (text: string) => void, onEdit?: () => void) {
  const copy = () => copyMessage(text);
  const select = () => onSelect(text);
  return {
    // The list reports a scroll whenever it redraws, and would take the press: every few seconds, and all the while
    // an agent writes. Moving the finger still ends it.
    cancelable: false,
    onLongPress: () => showActionMenu({
      actions: [
        ...(onEdit ? [{ label: 'Edit and continue', icon: { ios: 'pencil', android: 'edit' } as const, onPress: onEdit }] : []),
        { label: 'Copy', icon: { ios: 'doc.on.doc', android: 'content_copy' }, onPress: copy },
        { label: 'Select text', icon: { ios: 'character.cursor.ibeam', android: 'select' }, onPress: select },
      ],
    }),
    /** The same actions for VoiceOver and TalkBack, which read them out as the message's actions. */
    accessibility: {
      accessibilityActions: [...(onEdit ? [{ name: 'edit', label: 'Edit and continue' }] : []), { name: 'copy', label: 'Copy' }, { name: 'select', label: 'Select text' }],
      onAccessibilityAction: ({ nativeEvent }: AccessibilityActionEvent) => {
        if (nativeEvent.actionName === 'edit') onEdit?.();
        else if (nativeEvent.actionName === 'copy') copy();
        else if (nativeEvent.actionName === 'select') select();
      },
    },
  };
}

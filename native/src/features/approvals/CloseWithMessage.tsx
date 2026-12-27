import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { create } from 'zustand';

import { boxText } from '@shared/approvalReply';
import { askingAgent } from '@shared/approvalTalk';
import type { NotifyItem } from '@shared/types/notify';

import { canClose } from '@shared/approvalReceipts';

import { useDaemon } from '@/daemon';
import { useNotifyCommand } from '@/features/notify/hooks';
import { Notice } from '@/features/panes/PaneKit';
import { cardOf, draftOf, setBoxText, useApprovalReply } from '@/features/notify/replyDrafts';
import { useTheme } from '@/theme';
import { Button, Icon, pressedOpacity, showActionMenu, Text } from '@/ui';

import { CLOSE_BOX } from './answerInPlace';
import { useAnsweringState } from './Answering';
import { useArchiveHold } from './ArchiveUndo';
import { dismissWithUndo } from './archiveHold';
import { useCardVoice, useLiveBox, useWordsFirst } from './ReplyVoice';

/** Where a close with a message was started: a Session's card, or the approval's own page. */
type ClosingWhere = 'card' | 'page';

const useClosingStore = create<{ closing: { id: string; where: ClosingWhere } | null }>(() => ({ closing: null }));

/** Ends closing `id` with a message, unless another approval's close has started since. */
const stopClosing = (id: string) => useClosingStore.setState(state => (state.closing?.id === id ? { closing: null } : state));

/**
 * The trash's two choices: Close now (the caller's, held for Undo) and Close with a message, which
 * opens the composer of the approval `where` it was tapped.
 */
export function showTrashMenu(item: Pick<NotifyItem, 'id' | 'title'>, where: ClosingWhere, closeNow: () => void): void {
  showActionMenu({
    title: item.title,
    actions: [
      { label: 'Close now', destructive: true, icon: { ios: 'trash', android: 'delete' }, onPress: closeNow },
      { label: 'Close with a message', icon: { ios: 'text.bubble', android: 'chat' }, onPress: () => useClosingStore.setState({ closing: { id: item.id, where } }) },
    ],
  });
}

/** Close now, held for Undo. A reply recording into the approval ends first, and its words go as the close's reason. */
export function useCloseNow(): (item: Pick<NotifyItem, 'id' | 'title'>) => void {
  const { profile } = useDaemon();
  const archiving = useArchiveHold();
  const wordsFirst = useWordsFirst();
  return item => wordsFirst(cardOf(profile.id, item.id), words => dismissWithUndo(archiving, profile.id, item, words));
}

/** A Session card's trash, under its time, while the approval can be closed: Close now (held for Undo) or with a message. */
export function TrashButton({ item }: { item: NotifyItem }) {
  const { colors } = useTheme();
  const closeNow = useCloseNow();
  if (!canClose(item)) return null;
  return (
    <Pressable testID={`answer-trash-${item.id}`} accessibilityRole="button" accessibilityLabel="Dismiss approval" accessibilityHint="Close now, or with a message" hitSlop={{ top: 4, bottom: 12, left: 12, right: 12 }}
      onPress={() => showTrashMenu(item, 'card', () => closeNow(item))}
      style={({ pressed }) => [styles.trash, { opacity: pressedOpacity(pressed) }]}>
      <Icon ios="trash" android="delete" size={16} color={colors.textMuted} />
    </Pressable>
  );
}

/** Whether `item` is being closed with a message here. Its composer opens as that starts. */
export function useClosing(item: NotifyItem, where: ClosingWhere): boolean {
  const { setTarget } = useAnsweringState();
  const closing = useClosingStore(state => state.closing?.id === item.id && state.closing.where === where) && item.state === 'waiting';
  const { id } = item;
  useEffect(() => {
    if (closing) setTarget({ itemId: id, at: 0, box: CLOSE_BOX });
  }, [closing, id, setTarget]);
  return closing;
}

/**
 * In place of a card's answer while it is closed with a message: the message so far, then Close with
 * message, which closes it with the message as its reason (as the Activity tab's Close does), and Cancel.
 */
export function CloseWithMessage({ item }: { item: NotifyItem }) {
  const theme = useTheme();
  const { colors } = theme;
  const { target, setTarget } = useAnsweringState();
  const reply = useApprovalReply(item);
  const message = boxText(reply.draft, CLOSE_BOX).trim();
  const command = useNotifyCommand(sent => {
    if (sent.type !== 'close') return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setBoxText(reply.card, CLOSE_BOX, '');
    // Another card's composer may be open by now: it stays.
    stopClosing(item.id);
    setTarget(current => (current?.itemId === item.id ? null : current));
  });
  /** `words`: a reply recorded meanwhile, after the typed message. */
  const close = (words = '') => {
    const reason = [boxText(draftOf(reply.card), CLOSE_BOX).trim(), words].filter(Boolean).join(' ');
    command.mutate([reason ? { type: 'close', id: item.id, reason } : { type: 'close', id: item.id }]);
  };
  // A recording still going ends first, and its words go with the close: into the message, or from the reply.
  const voice = useCardVoice(reply.card, [CLOSE_BOX], () => close());
  const wordsFirst = useWordsFirst();
  // A close waiting for the reply's words, while that recording ends: Cancel takes it back, and a second tap doesn't queue another.
  const withdraw = useRef<() => void>(() => undefined);
  const [waiting, setWaiting] = useState(false);
  const recording = useLiveBox(reply.card) !== null;
  const pending = waiting && recording;
  const closeAfterWords = () => {
    if (pending) return;
    let ran = false;
    const stop = wordsFirst(reply.card, words => {
      ran = true;
      setWaiting(false);
      close(words);
    });
    if (ran) return;
    withdraw.current = stop;
    setWaiting(true);
  };
  const typing = target?.itemId === item.id && target.box === CLOSE_BOX;
  const cancel = () => {
    withdraw.current();
    withdraw.current = () => undefined;
    setWaiting(false);
    stopClosing(item.id);
    if (typing) setTarget(null);
  };
  return (
    <View testID={`close-message-${item.id}`} style={styles.stack}>
      <Pressable
        testID="close-message-box"
        accessibilityRole="button"
        accessibilityLabel={message ? `Your message: ${message}` : 'Add a message'}
        accessibilityHint="Opens the composer"
        onPress={() => setTarget({ itemId: item.id, at: 0, box: CLOSE_BOX })}
        style={({ pressed }) => [styles.box, { borderColor: typing || message ? colors.accentText : colors.border, backgroundColor: pressed ? colors.surfacePressed : colors.background, opacity: pressedOpacity(pressed) }]}
      >
        <Icon ios="pencil" android="edit" size={14} color={message ? colors.accentText : colors.textMuted} />
        <Text variant="callout" tone={message ? 'primary' : 'muted'} numberOfLines={3} style={styles.shrink}>{message || 'Add a message (optional)'}</Text>
      </Pressable>
      <Text variant="footnote" tone="secondary">{`${askingAgent(item)} is told you closed it${message ? ', with your message' : ''}.`}</Text>
      <View style={styles.actions}>
        <Button testID="close-message-send" title={message ? 'Close with message' : 'Close'} variant="destructive" loading={command.isPending || pending || voice.phase === 'transcribing'} disabled={voice.phase === 'starting'}
          onPress={() => { if (!voice.finishAndSend()) closeAfterWords(); }} />
        <Button testID="close-message-cancel" title="Cancel" variant="secondary" disabled={command.isPending} onPress={cancel} />
      </View>
      {command.isError ? <Notice testID="close-message-error" danger message={command.error.message} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 8 },
  // As tall as its icon, so a one-line title gains little height; hitSlop makes the target 44 points.
  trash: { width: 32, height: 20, marginRight: -8, alignItems: 'center', justifyContent: 'center' },
  shrink: { flexShrink: 1 },
  box: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, borderRadius: 22, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 8 },
  actions: { gap: 8, marginTop: 4 },
});

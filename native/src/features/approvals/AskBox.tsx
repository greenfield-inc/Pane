import { StyleSheet } from 'react-native';

import type { NotifyItem } from '@shared/types/notify';

import { OfflineNote } from '@/features/home/HomeNotes';
import { askCard, clearSentDraft, draftOf, useApprovalReply, useReplyDraft } from '@/features/notify/replyDrafts';
import { RowTouch } from '@/features/panes/RowTouch';

import { useAnsweringState } from './Answering';
import { askAnswer } from './approvalRules';
import { ReplyBox } from './ReplyBox';
import { useReplyUploads } from './ReplyUploads';
import { useCardVoice } from './ReplyVoice';
import { useSendAnswer } from './useSendAnswer';

/**
 * Asks whoever reads the approval about it. It keeps a draft of its own, so asking neither sends
 * nor loses what is picked and typed on the questions.
 */
export function AskBox({ item }: { item: NotifyItem }) {
  const { live } = useAnsweringState();
  const card = askCard(useApprovalReply(item).card);
  const draft = useReplyDraft(card);
  const uploads = useReplyUploads(card, item.source.paneId);
  const ask = useSendAnswer(item, {
    // Send can end a recording: its words are in the draft before this renders again.
    read: () => {
      const sent = draftOf(card);
      return { answer: askAnswer(item, sent.text), sent };
    },
    clear: sent => void clearSentDraft(card, sent),
  });
  const voice = useCardVoice(card, ['reply'], ask.send);
  if (!live) return <OfflineNote testID="ask-offline" text="You can ask when it’s back online." />;
  const canSend = uploads.copying.length === 0 && (askAnswer(item, draft.text) !== null || (voice.phase !== 'idle' && voice.phase !== 'starting'));
  return (
    <RowTouch style={styles.box}>
      <ReplyBox testID="approval-ask" card={card} box="reply" label="Ask about this approval" placeholder="Ask about this approval" canSend={canSend} busy={ask.busy} uploads={item.source.paneId === undefined ? undefined : uploads} onSend={() => { if (!voice.finishAndSend()) ask.send(); }} />
    </RowTouch>
  );
}

const styles = StyleSheet.create({
  box: { paddingHorizontal: 12, paddingVertical: 8 },
});

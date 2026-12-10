import { describe, expect, it } from 'vitest';

describe('a new Session\'s first message handed to its chat (T-200)', () => {
  it('waits for the chat and says the files are held only while Pane stays open', async () => {
    const { handFirstMessage } = await import('./firstMessageHandover');
    const { acceptChatDraft } = await import('../../utils/chatDraftHandover');
    const files = [new File(['a'], 'spec.pdf'), new File(['b'], 'big.zip')];
    const kept = handFirstMessage({ id: 'chat-1', type: 'chat' }, { text: 'Read these', files, machineName: 'build-box' });
    expect(kept).toBe('Your message and its 2 files wait for its chat while Pane stays open: open the Session there and they go into its message box, unsent. Quitting Pane drops them.');
    const taken: Array<{ text: string; send?: boolean; files?: readonly File[] }> = [];
    const stop = acceptChatDraft('chat-1', draft => taken.push(draft));
    stop();
    expect(taken).toHaveLength(1);
    expect(taken[0].text).toBe('Read these');
    expect(taken[0].send).toBe(true);
    expect(taken[0].files?.map(file => file.name)).toEqual(['spec.pdf', 'big.zip']);
  });

  it('keeps nothing when the Session started in a terminal, and says so', async () => {
    const { handFirstMessage } = await import('./firstMessageHandover');
    const { useErrorStore } = await import('../../stores/errorStore');
    expect(handFirstMessage({ id: 'term-1', type: 'terminal' }, { text: 'Hi', files: [new File(['a'], 'a.txt')], machineName: 'build-box' })).toBeUndefined();
    expect(useErrorStore.getState().currentError?.title).toBe('Session created; first message not sent');
  });
});

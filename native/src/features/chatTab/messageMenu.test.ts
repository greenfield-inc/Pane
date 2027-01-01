import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatTabView } from '@shared/types/chatTab';

const { showActionMenu, setStringAsync, showToast, toastFailure } = vi.hoisted(() => ({ showActionMenu: vi.fn(), toastFailure: vi.fn(), setStringAsync: vi.fn(async () => true), showToast: vi.fn() }));
vi.mock('expo-clipboard', () => ({ setStringAsync }));
vi.mock('@/ui', () => ({ showActionMenu, toastFailure }));
vi.mock('@/ui/toast', () => ({ showToast }));

const { copyLastReply, messageMenu } = await import('./messageMenu');

beforeEach(() => vi.clearAllMocks());

const said = (id: string, role: 'user' | 'assistant', text: string) => ({ id, role, parts: [{ type: 'text' as const, text }] });
const read = (status: 'idle' | 'working', messages: ReturnType<typeof said>[]): ChatTabView => ({
  panelId: 'p', agent: 'claude', generation: 1, status, canAttachImages: false, controls: [], commands: [], permissions: [], questions: [], queue: [], messageCount: messages.length,
  transcript: { panelId: 'p', generation: 1, revision: 0, start: 0, messages },
});
/** A chat showing `shown`, on a computer whose newest messages `get` reads. */
const chat = (shown: ChatTabView, get: () => Promise<ChatTabView> = vi.fn(), hasNewer = false): Parameters<typeof copyLastReply>[0] => ({
  chat: { get },
  viewer: { panelId: 'p', snapshot: () => ({ view: shown, transcript: shown.transcript, hasNewer, draft: '', confirmingDelivery: false, loadingEarlier: false, loadingNewer: false }) },
});

describe('Copy last reply', () => {
  const talk = [said('u1', 'user', 'One?'), said('a1', 'assistant', 'First.'), said('u2', 'user', 'Two?'), said('a2', 'assistant', 'Second.')];

  it('copies the newest finished reply, not one still being written', async () => {
    await copyLastReply(chat(read('idle', talk)));
    expect(setStringAsync).toHaveBeenLastCalledWith('Second.');
    await copyLastReply(chat(read('working', talk)));
    expect(setStringAsync).toHaveBeenLastCalledWith('First.');
  });

  it('reads the newest messages first when the chat is scrolled too far back to hold them', async () => {
    const get = vi.fn(async () => read('idle', talk));
    await copyLastReply(chat(read('idle', talk.slice(0, 2)), get, true));
    expect(get).toHaveBeenCalledWith('p', 200);
    expect(setStringAsync).toHaveBeenLastCalledWith('Second.');
  });

  it('copies nothing when that read fails, and says so', async () => {
    await copyLastReply(chat(read('idle', talk.slice(0, 2)), async () => { throw new Error('offline'); }, true));
    expect(setStringAsync).not.toHaveBeenCalled();
    expect(toastFailure).toHaveBeenCalledTimes(1);
  });

  it('says so when there is none', async () => {
    await copyLastReply(chat(read('idle', [said('u1', 'user', 'One?')])));
    expect(setStringAsync).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith({ message: 'No reply to copy yet' });
  });
});

describe("a message's menu", () => {
  it('offers an editable message on long press and to screen readers', () => {
    const edit = vi.fn();
    const menu = messageMenu('Question', vi.fn(), edit);
    menu.onLongPress();
    const actions = showActionMenu.mock.calls[0]![0].actions as { label: string; onPress(): void }[];
    actions.find(action => action.label === 'Edit and continue')!.onPress();
    expect(edit).toHaveBeenCalledOnce();
    expect(menu.accessibility.accessibilityActions).toContainEqual({ name: 'edit', label: 'Edit and continue' });
  });

  it('keeps its press when the list scrolls under the finger, as it does while an agent writes', () => {
    expect(messageMenu('hello', vi.fn()).cancelable).toBe(false);
  });

  it('offers Copy and Select text on a long press, and the same two as accessibility actions', async () => {
    const select = vi.fn();
    const menu = messageMenu('**hello**', select);
    menu.onLongPress();
    const actions = showActionMenu.mock.calls[0]![0].actions as { label: string; onPress(): void }[];
    expect(actions.map(action => action.label)).toEqual(['Copy', 'Select text']);
    expect(menu.accessibility.accessibilityActions.map(action => action.label)).toEqual(['Copy', 'Select text']);
    actions[0]!.onPress();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith({ message: 'Copied' }));
    expect(setStringAsync).toHaveBeenCalledWith('**hello**');
    actions[1]!.onPress();
    expect(select).toHaveBeenCalledWith('**hello**');
  });
});

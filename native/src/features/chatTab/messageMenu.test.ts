import { beforeEach, describe, expect, it, vi } from 'vitest';

const { showActionMenu, setStringAsync, showToast } = vi.hoisted(() => ({ showActionMenu: vi.fn(), setStringAsync: vi.fn(async () => true), showToast: vi.fn() }));
vi.mock('expo-clipboard', () => ({ setStringAsync }));
vi.mock('@/ui', () => ({ showActionMenu, toastFailure: vi.fn() }));
vi.mock('@/ui/toast', () => ({ showToast }));

const { copyLastReply, messageMenu } = await import('./messageMenu');

beforeEach(() => vi.clearAllMocks());

const said = (id: string, role: 'user' | 'assistant', text: string) => ({ id, role, parts: [{ type: 'text' as const, text }] });
const shown = (status: 'idle' | 'working', messages: ReturnType<typeof said>[]): Parameters<typeof copyLastReply>[0] => ({
  view: { panelId: 'p', agent: 'claude', generation: 1, status, canAttachImages: false, controls: [], commands: [], permissions: [], questions: [], queue: [], messageCount: messages.length },
  transcript: { panelId: 'p', generation: 1, revision: 0, start: 0, messages },
});

describe('Copy last reply', () => {
  const chat = [said('u1', 'user', 'One?'), said('a1', 'assistant', 'First.'), said('u2', 'user', 'Two?'), said('a2', 'assistant', 'Second.')];

  it('copies the newest finished reply, not one still being written', () => {
    copyLastReply(shown('idle', chat));
    expect(setStringAsync).toHaveBeenLastCalledWith('Second.');
    copyLastReply(shown('working', chat));
    expect(setStringAsync).toHaveBeenLastCalledWith('First.');
  });

  it('says so when there is none', () => {
    copyLastReply(shown('idle', [said('u1', 'user', 'One?')]));
    expect(setStringAsync).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith({ message: 'No reply to copy yet' });
  });
});

describe("a message's menu", () => {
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

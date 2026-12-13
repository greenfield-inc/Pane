import { beforeEach, describe, expect, it, vi } from 'vitest';

const { showActionMenu, setStringAsync, showToast } = vi.hoisted(() => ({ showActionMenu: vi.fn(), setStringAsync: vi.fn(async () => true), showToast: vi.fn() }));
vi.mock('expo-clipboard', () => ({ setStringAsync }));
vi.mock('@/ui', () => ({ showActionMenu, toastFailure: vi.fn() }));
vi.mock('@/ui/toast', () => ({ showToast }));

const { messageMenu } = await import('./messageMenu');

beforeEach(() => vi.clearAllMocks());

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

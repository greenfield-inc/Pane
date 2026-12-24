import { beforeEach, describe, expect, it, vi } from 'vitest';

const keyboard = vi.hoisted(() => new Map<string, () => void>());
vi.mock('react-native', () => ({
  Keyboard: { addListener: (name: string, heard: () => void) => { keyboard.set(name, heard); return { remove: () => keyboard.delete(name) }; } },
}));

import { keyboardFollow } from './keyboardFollow';

/** A list `below` points short of its end, which follows within 38 of it. */
const chat = { below: 0, getState: () => ({ isWithinMaintainScrollAtEndThreshold: chat.below <= 38 }), scrollToEnd: () => { chat.below = 0; } };
const follow = keyboardFollow(() => chat);
const says = (name: string) => keyboard.get(name)?.();
const grows = (by: number) => { chat.below += by; follow.grew(); };

beforeEach(() => { follow.dragEnd(); chat.below = 0; follow.scrolled(1000); follow.listen(); });

describe('a chat while the keyboard moves', () => {
  it('stays at its end when two lines of a reply arrive at once', () => {
    says('keyboardWillShow');
    grows(48);
    expect(chat.below).toBe(0);
    says('keyboardDidShow');
    // With the keyboard still, following is the list's own.
    grows(48);
    expect(chat.below).toBe(48);
  });

  it('goes back to its end when the reply had run ahead before the keyboard set off', () => {
    grows(48);
    follow.scrolled(1000);
    says('keyboardWillShow');
    grows(48);
    expect(chat.below).toBe(0);
  });

  it('stays where the person scrolled it up to', () => {
    chat.below = 300;
    follow.scrolled(700);
    says('keyboardWillShow');
    grows(48);
    says('keyboardDidShow');
    expect(chat.below).toBe(348);
  });

  it('stays where it opened, when the person had left it scrolled up', () => {
    chat.below = 300;
    follow.openedUp();
    says('keyboardWillShow');
    grows(48);
    says('keyboardDidShow');
    expect(chat.below).toBe(348);
  });

  it('goes with the drag that puts the keyboard away', () => {
    follow.dragStart();
    says('keyboardWillHide');
    chat.below = 200;
    follow.dragEnd();
    grows(24);
    says('keyboardDidHide');
    expect(chat.below).toBe(224);
  });

  it('is held only where the person scrolled up or is dragging, not where a reply ran ahead', () => {
    grows(48);
    follow.scrolled(1000);
    expect(follow.held()).toBe(false);
    follow.scrolled(700);
    expect(follow.held()).toBe(true);
    chat.below = 0;
    follow.scrolled(1048);
    expect(follow.held()).toBe(false);
    follow.dragStart();
    expect(follow.held()).toBe(true);
  });
});

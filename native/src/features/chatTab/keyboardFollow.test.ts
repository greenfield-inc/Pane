import { beforeEach, describe, expect, it, vi } from 'vitest';

const keyboard = vi.hoisted(() => new Map<string, () => void>());
vi.mock('react-native', () => ({
  Keyboard: { addListener: (name: string, heard: () => void) => { keyboard.set(name, heard); return { remove: () => keyboard.delete(name) }; } },
}));

import { keyboardFollow } from './keyboardFollow';

/** A conversation in a list 760 points high, which follows by itself within 38 of its end. */
const chat = { y: 0, size: 4_000, height: 760 };
const below = () => chat.size - chat.y - chat.height;
const at = () => ({ contentOffset: { y: chat.y }, contentSize: { height: chat.size }, layoutMeasurement: { height: chat.height } });
const toEnd = vi.fn(() => { chat.y = chat.size - chat.height; follow.scrolled(at()); });
const follow = keyboardFollow(() => ({ scrollToEnd: toEnd }));
const says = (name: string) => keyboard.get(name)?.();
const grows = (by: number) => { chat.size += by; follow.grew(at()); };
/** The person moves it to `short` points short of its end. */
const scrollsTo = (short: number) => { chat.y = chat.size - chat.height - short; follow.scrolled(at()); };

beforeEach(() => {
  Object.assign(chat, { y: 3_240, size: 4_000, height: 760 });
  follow.dragStart();
  follow.dragEnd(at());
  follow.listen();
  toEnd.mockClear();
});

describe('a chat that grows', () => {
  it('stays at its end when more comes in at once than the list follows', () => {
    grows(48);
    expect(below()).toBe(0);
    grows(900);
    expect(below()).toBe(0);
  });

  it('leaves what the list follows by itself to the list', () => {
    grows(20);
    expect(toEnd).not.toHaveBeenCalled();
  });

  it('stays at its end when Android moves it up to fill the screen as the keyboard leaves', () => {
    Object.assign(chat, { height: 494, y: 3_506 });
    follow.scrolled(at());
    grows(55);
    // The keyboard is gone: the list is taller, and its last rows need less scrolling.
    Object.assign(chat, { height: 795, y: chat.size - 795 });
    follow.scrolled(at());
    grows(71);
    expect(below()).toBe(0);
  });

  it('stays at its end when a line over the message box makes it shorter, unless the person scrolled up', () => {
    chat.height -= 48;
    follow.landed();
    expect(below()).toBe(0);
    scrollsTo(300);
    chat.height -= 48;
    follow.landed();
    expect(below()).toBe(348);
  });

  it('stays where the person scrolled it up to', () => {
    scrollsTo(300);
    grows(48);
    says('keyboardDidShow');
    expect(below()).toBe(348);
  });

  it('stays where a drag left it, however short, and goes with the drag meanwhile', () => {
    follow.dragStart();
    says('keyboardDidHide');
    chat.y -= 60;
    grows(24);
    follow.dragEnd(at());
    grows(24);
    says('keyboardDidHide');
    expect(below()).toBe(108);
  });

  it('stays with a flick up while it still glides, though the finger left it near its end', () => {
    follow.dragStart();
    chat.y -= 20;
    follow.dragEnd(at());
    // Momentum: the list knows it moved on before the chat is told.
    follow.dragStart();
    chat.y -= 200;
    grows(48);
    follow.dragEnd(at());
    grows(48);
    expect(below()).toBe(316);
  });

  it('is not held by an animated move to its end that a reply outran', () => {
    chat.size += 100;
    // An iPhone reports the end of such a move as it does the end of a glide.
    follow.dragEnd(at());
    grows(48);
    expect(below()).toBe(0);
  });

  it('goes to its end when the list believes it is there but Android stopped it short', () => {
    chat.size += 300;
    follow.grew({ ...at(), contentOffset: { y: chat.size - chat.height } });
    expect(below()).toBe(0);
  });

  it('stays where it opened, when the person had left it scrolled up', () => {
    chat.y -= 300;
    follow.opened(true);
    grows(48);
    says('keyboardDidShow');
    expect(below()).toBe(348);
  });

  it('follows again once the person is back at its end, or sends a message', () => {
    scrollsTo(300);
    scrollsTo(0);
    grows(48);
    expect(below()).toBe(0);
    scrollsTo(100);
    follow.sent();
    grows(48);
    expect(below()).toBe(0);
  });

  it('follows after a send, though Android never said the last drag ended', () => {
    follow.dragStart();
    follow.sent();
    grows(48);
    expect(below()).toBe(0);
  });

  it('follows a fresh conversation in place of a long one that was cleared', () => {
    scrollsTo(300);
    Object.assign(chat, { y: 0, size: 760 });
    follow.opened(false);
    grows(300);
    expect(below()).toBe(0);
  });

  it('is at its end once the keyboard is up or gone', () => {
    chat.height -= 300;
    says('keyboardDidShow');
    expect(below()).toBe(0);
  });

  it('is held only where the person scrolled up or is dragging, not where a reply ran ahead', () => {
    chat.size += 48;
    follow.scrolled(at());
    expect(follow.held()).toBe(false);
    scrollsTo(348);
    expect(follow.held()).toBe(true);
    scrollsTo(0);
    expect(follow.held()).toBe(false);
    follow.dragStart();
    expect(follow.held()).toBe(true);
  });
});

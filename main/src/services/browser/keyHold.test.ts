import { describe, expect, it } from 'vitest';
import { KeyHold, replayEvents, type HeldKey } from './keyHold';

function harness() {
  const toWindow: string[] = [];
  /** Whether the hold took its own replay for new typing. */
  const heldReplay: boolean[] = [];
  let fire: (() => void) | undefined;
  const hold: KeyHold = new KeyHold({
    later: (run) => {
      fire = run;
      return () => { fire = undefined; };
    },
    // Electron reports a sent key to before-input-event before sendInputEvent returns.
    toWindow: keys => {
      for (const key of keys) {
        toWindow.push(`${key.type}:${key.key}`);
        heldReplay.push(hold.windowKey(key));
      }
    },
  });
  return { hold, toWindow, heldReplay, timeout: () => fire?.() };
}

const down = (key: string): HeldKey => ({ type: 'keyDown', key, code: '', modifiers: [] });
const up = (key: string): HeldKey => ({ type: 'keyUp', key, code: '', modifiers: [] });

describe('KeyHold', () => {
  it('lets keys through when nothing may have taken focus', () => {
    const { hold, toWindow } = harness();
    expect(hold.pageKey(7, down('a'), false)).toBe(false);
    expect(hold.windowKey(down('b'))).toBe(false);
    expect(toWindow).toEqual([]);
  });

  it('sends keys a page caught after an agent click back once focus returns where they were typed, in order', () => {
    const { hold, toWindow, heldReplay } = harness();
    expect(hold.pageKey(7, down('a'), true)).toBe(true);
    expect(hold.pageKey(7, up('a'), false)).toBe(true);
    // Focus is back in the window, but the window's next key must wait behind the held ones.
    expect(hold.windowKey(down('b'))).toBe(true);
    hold.settled(7, 'returned');
    expect(toWindow).toEqual(['keyDown:a', 'keyUp:a', 'keyDown:b']);
    expect(heldReplay).toEqual([false, false, false]);
  });

  it.each(['left', 'kept'] as const)('drops every held key, the window\'s too, when focus settled elsewhere (%s)', (where) => {
    const { hold, toWindow } = harness();
    hold.pageKey(7, down('a'), true);
    hold.windowKey(down('b'));
    hold.settled(7, where);
    expect(toWindow).toEqual([]);
  });

  it('sends nothing held to the control the person moved to while keys waited', () => {
    const { hold, toWindow, timeout } = harness();
    hold.pageKey(7, down('a'), true);
    // Typed in one control, just before the person moves to another.
    hold.windowKey(down('b'));
    hold.settled(7, 'left');
    // What they type there is theirs at once, and nothing older follows it, however late the word.
    expect(hold.windowKey(down('c'))).toBe(false);
    hold.settled(7, 'returned');
    timeout();
    expect(toWindow).toEqual([]);
  });

  it('drops every held key when no word comes', () => {
    const { hold, toWindow, timeout } = harness();
    hold.pageKey(7, down('a'), true);
    hold.windowKey(down('b'));
    timeout();
    expect(toWindow).toEqual([]);
    expect(hold.windowKey(down('c'))).toBe(false);
  });

  it('never mixes two pages\' keys: a key in a second page drops the first one\'s', () => {
    const { hold, toWindow } = harness();
    hold.pageKey(7, down('a'), true);
    // The second page took no focus from the person: its key is theirs.
    expect(hold.pageKey(8, down('b'), false)).toBe(false);
    hold.settled(7, 'returned');
    expect(toWindow).toEqual([]);
    hold.pageKey(7, down('c'), true);
    expect(hold.pageKey(8, down('d'), true)).toBe(true);
    hold.settled(7, 'returned');
    expect(toWindow).toEqual([]);
    hold.settled(8, 'returned');
    expect(toWindow).toEqual(['keyDown:d']);
  });

  it('keeps a shortcut or dead key from overtaking held text: it is dropped, not sent late', () => {
    const { hold, toWindow } = harness();
    hold.pageKey(7, down('a'), true);
    expect(hold.pageKey(7, down('Dead'), true)).toBe(true);
    expect(hold.windowKey({ ...down('Enter'), modifiers: ['meta'] })).toBe(true);
    hold.settled(7, 'returned');
    expect(toWindow).toEqual(['keyDown:a']);
  });

  it('keeps a chord or dead key from the page that just took focus, and lets bare modifiers by', () => {
    const { hold } = harness();
    expect(hold.pageKey(7, { ...down('Shift'), modifiers: ['shift'] }, true)).toBe(false);
    expect(hold.windowKey(down('a'))).toBe(false);
    expect(hold.pageKey(7, { ...down('c'), modifiers: ['meta'] }, true)).toBe(true);
    expect(hold.windowKey({ ...down('Shift'), modifiers: ['shift'] })).toBe(false);
  });

  it('holds AltGr characters, which arrive as Control+Alt on Windows', () => {
    const { hold, toWindow } = harness();
    hold.pageKey(7, { ...down('@'), modifiers: ['control', 'alt'] }, true);
    hold.settled(7, 'returned');
    expect(toWindow).toEqual(['keyDown:@']);
  });

  it('does not hold keys in a page the person put focus in, until they leave it', () => {
    const { hold } = harness();
    hold.settled(7, 'kept');
    expect(hold.pageKey(7, down('a'), true)).toBe(false);
    hold.settled(7, 'left');
    expect(hold.pageKey(7, down('a'), true)).toBe(true);
  });

  it('ignores word about another page', () => {
    const { hold, toWindow } = harness();
    hold.pageKey(7, down('a'), true);
    hold.settled(8, 'returned');
    expect(toWindow).toEqual([]);
    hold.settled(7, 'returned');
    expect(toWindow).toEqual(['keyDown:a']);
  });

  it('replays a held key as the keyboard sent it: a typed character with its text, others without', () => {
    expect(replayEvents(down('a'))).toEqual([{ type: 'keyDown', keyCode: 'a', modifiers: [] }, { type: 'char', keyCode: 'a', modifiers: [] }]);
    expect(replayEvents({ ...down('Enter'), modifiers: ['shift'] })).toEqual([{ type: 'keyDown', keyCode: 'Return', modifiers: ['shift'] }, { type: 'char', keyCode: '\r', modifiers: ['shift'] }]);
    expect(replayEvents({ ...down('@'), modifiers: ['control', 'alt'] })).toEqual([{ type: 'keyDown', keyCode: '@', modifiers: ['control', 'alt'] }, { type: 'char', keyCode: '@', modifiers: ['control', 'alt'] }]);
    expect(replayEvents(up('ArrowLeft'))).toEqual([{ type: 'keyUp', keyCode: 'Left', modifiers: [] }]);
  });
});

import { describe, expect, it } from 'vitest';
import { KeyHold, replayEvents, type HeldKey, type KeyHoldDeps } from './keyHold';

function harness() {
  const toWindow: string[] = [];
  const toPage: string[] = [];
  let fire: (() => void) | undefined;
  const deps: KeyHoldDeps = {
    later: (run) => {
      fire = run;
      return () => { fire = undefined; };
    },
    toWindow: keys => toWindow.push(...keys.map(k => `${k.type}:${k.key}`)),
    toPage: (id, keys) => toPage.push(...keys.map(k => `${id}:${k.type}:${k.key}`)),
  };
  const hold = new KeyHold(deps);
  return { hold, deps, toWindow, toPage, timeout: () => fire?.() };
}

const down = (key: string): HeldKey => ({ type: 'keyDown', key, code: '', modifiers: [] });
const up = (key: string): HeldKey => ({ type: 'keyUp', key, code: '', modifiers: [] });

describe('KeyHold', () => {
  it('lets keys through when nothing may have taken focus', () => {
    const { hold, toWindow, toPage } = harness();
    expect(hold.pageKey(7, down('a'), false)).toBe(false);
    expect(hold.windowKey(down('b'))).toBe(false);
    expect(toWindow).toEqual([]);
    expect(toPage).toEqual([]);
  });

  it('sends keys a page caught after an agent click back to the window once focus returns, in order', () => {
    const { hold, toWindow, toPage } = harness();
    expect(hold.pageKey(7, down('a'), true)).toBe(true);
    expect(hold.pageKey(7, up('a'), false)).toBe(true);
    // Focus is back in the window, but the window's next key must wait behind the held ones.
    expect(hold.windowKey(down('b'))).toBe(true);
    hold.settled(7, true);
    expect(toWindow).toEqual(['keyDown:a', 'keyUp:a', 'keyDown:b']);
    expect(toPage).toEqual([]);
  });

  it('does not hold its own replay when the window sees it', () => {
    const { hold, deps } = harness();
    const held: boolean[] = [];
    // Electron reports a sent key to before-input-event before sendInputEvent returns.
    deps.toWindow = keys => held.push(...keys.map(key => hold.windowKey(key)));
    deps.toPage = (id, keys) => held.push(...keys.map(key => hold.pageKey(id, key, true)));
    hold.pageKey(7, down('a'), true);
    hold.settled(7, true);
    hold.pageKey(7, down('b'), true);
    hold.settled(7, false);
    expect(held).toEqual([false, false]);
  });

  it('leaves alone keys it could not send again: menu chords, dead keys and bare modifiers', () => {
    const { hold } = harness();
    expect(hold.pageKey(7, { ...down('c'), modifiers: ['meta'] }, true)).toBe(false);
    expect(hold.pageKey(7, { ...down('c'), modifiers: ['control'] }, true)).toBe(false);
    expect(hold.pageKey(7, down('Dead'), true)).toBe(false);
    expect(hold.pageKey(7, { ...down('Shift'), modifiers: ['shift'] }, true)).toBe(false);
    // AltGr arrives as Control+Alt on Windows, and types.
    expect(hold.pageKey(7, { ...down('@'), modifiers: ['control', 'alt'] }, true)).toBe(true);
    expect(hold.windowKey({ ...down('v'), modifiers: ['meta'] })).toBe(false);
  });

  it('gives the keys to the page when the person may keep focus there', () => {
    const { hold, toPage } = harness();
    hold.pageKey(7, down('a'), true);
    hold.settled(7, false);
    expect(toPage).toEqual(['7:keyDown:a']);
  });

  it('does not hold keys in a page the person put focus in, until they leave it', () => {
    const { hold } = harness();
    hold.settled(7, false);
    expect(hold.pageKey(7, down('a'), true)).toBe(false);
    expect(hold.pageKey(8, down('a'), true)).toBe(true);
    hold.settled(8, true);
    hold.settled(7, true);
    expect(hold.pageKey(7, down('a'), true)).toBe(true);
  });

  it('gives the keys to the page when no word comes: the person was already in it', () => {
    const { hold, toPage, timeout } = harness();
    hold.pageKey(7, down('a'), true);
    timeout();
    expect(toPage).toEqual(['7:keyDown:a']);
    expect(hold.windowKey(down('b'))).toBe(false);
  });

  it('ignores word about another page', () => {
    const { hold, toWindow, toPage } = harness();
    hold.pageKey(7, down('a'), true);
    hold.settled(8, true);
    expect(toWindow).toEqual([]);
    expect(toPage).toEqual([]);
  });

  it('replays a held key as the keyboard sent it: a typed character with its text, others without', () => {
    expect(replayEvents(down('a'))).toEqual([{ type: 'keyDown', keyCode: 'a', modifiers: [] }, { type: 'char', keyCode: 'a', modifiers: [] }]);
    expect(replayEvents({ ...down('Enter'), modifiers: ['shift'] })).toEqual([{ type: 'keyDown', keyCode: 'Return', modifiers: ['shift'] }, { type: 'char', keyCode: '\r', modifiers: ['shift'] }]);
    expect(replayEvents({ ...down('@'), modifiers: ['control', 'alt'] })).toEqual([{ type: 'keyDown', keyCode: '@', modifiers: ['control', 'alt'] }, { type: 'char', keyCode: '@', modifiers: ['control', 'alt'] }]);
    expect(replayEvents(up('ArrowLeft'))).toEqual([{ type: 'keyUp', keyCode: 'Left', modifiers: [] }]);
  });
});

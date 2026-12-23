import { describe, expect, it, vi } from 'vitest';

const keyboard = vi.hoisted(() => ({ up: true, listeners: new Map<string, () => void>() }));
vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
  Dimensions: { get: () => ({ height: 678 }) },
  Keyboard: {
    isVisible: () => keyboard.up,
    metrics: () => ({ height: 304, screenY: 374 }),
    addListener: (name: string, heard: () => void) => {
      keyboard.listeners.set(name, heard);
      return { remove: () => keyboard.listeners.delete(name) };
    },
  },
}));

import { keyboardEndNow, listenKeyboardEnd } from './useKeyboardEnd';

describe('listenKeyboardEnd', () => {
  it('tells a screen the keyboard left between its first render and its listening, as a fold can do', () => {
    let end = keyboardEndNow();
    expect(end).toBe(304);
    keyboard.up = false;
    const stop = listenKeyboardEnd(next => { end = next; });
    expect(end).toBe(0);
    stop();
    expect(keyboard.listeners.size).toBe(0);
  });
});

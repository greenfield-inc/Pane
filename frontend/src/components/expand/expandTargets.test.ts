import { describe, expect, it } from 'vitest';
import { registerExpandTarget, expandTargets, resolveExpandTarget } from './expandTargets';

interface Node { id: string; parent?: Node }
const root = (id: string) => ({ contains: (other: Node) => other.id === id || other.parent?.id === id });

describe('which tab the Expand shortcut acts on (T-161)', () => {
  const shown = [{ id: 'browser:a', root: root('a') }, { id: 'browser:b', root: root('b') }];

  it('the tab holding focus wins, a page inside it included', () => {
    expect(resolveExpandTarget<Node>({ active: { id: 'webview', parent: { id: 'b' } }, shown, lastInteractedId: 'browser:a', fallbackId: 'browser:a' })).toBe('browser:b');
  });

  it('then the tab last clicked, then the focused split\'s tab', () => {
    expect(resolveExpandTarget<Node>({ active: { id: 'chat-box' }, shown, lastInteractedId: 'browser:b', fallbackId: 'browser:a' })).toBe('browser:b');
    expect(resolveExpandTarget<Node>({ active: null, shown, lastInteractedId: 'browser:gone', fallbackId: 'browser:a' })).toBe('browser:a');
  });

  it('the only tab shown, or none when it is ambiguous or nothing can expand', () => {
    expect(resolveExpandTarget<Node>({ active: null, shown: [shown[0]], lastInteractedId: null, fallbackId: 'terminal' })).toBe('browser:a');
    expect(resolveExpandTarget<Node>({ active: null, shown, lastInteractedId: null, fallbackId: 'browser:c' })).toBeNull();
    expect(resolveExpandTarget<Node>({ active: null, shown: [], lastInteractedId: 'browser:a', fallbackId: 'browser:a' })).toBeNull();
  });

  it('an unregister only removes its own registration', () => {
    const first = registerExpandTarget('browser:x', { root: () => null });
    const second = registerExpandTarget('browser:x', { root: () => null });
    first();
    expect(expandTargets().has('browser:x')).toBe(true);
    second();
    expect(expandTargets().has('browser:x')).toBe(false);
  });
});

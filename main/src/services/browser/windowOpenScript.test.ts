import { afterEach, describe, expect, it, vi } from 'vitest';
import { nameWindowOpens, TAB_FEATURES } from './windowOpenScript';

/** A page's world, whose own window.open answers with `opened`. */
function page(opened: { closed: boolean } | null, clicked = true) {
  const native = vi.fn((_url?: string, _target?: string, _features?: string) => opened);
  const window = { open: native };
  vi.stubGlobal('window', window);
  vi.stubGlobal('navigator', { userActivation: { isActive: clicked } });
  const onReopen = vi.fn();
  nameWindowOpens(TAB_FEATURES, onReopen);
  return { native, onReopen, open: window.open };
}

describe('nameWindowOpens', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks for a tab by name when the page gave no features, keeps the ones it gave, and returns the page\'s window', () => {
    const opened = { closed: false };
    const { native, open } = page(opened);
    expect(open('/receipt')).toBe(opened);
    open('/receipt', 'print', 'width=500');
    open('/receipt', '_blank', 'noopener');
    expect(native.mock.calls).toEqual([['/receipt', undefined, 'popup=0'], ['/receipt', 'print', 'width=500'], ['/receipt', '_blank', 'noopener']]);
  });

  it('tells main of a window a click opened by name, and of no other', () => {
    const { onReopen, open } = page({ closed: false });
    open('/receipt');
    open('/receipt', 'print');
    expect(onReopen.mock.calls).toEqual([['print']]);
    const unasked = page({ closed: false }, false);
    unasked.open('/receipt', 'print');
    const refused = page(null);
    refused.open('/receipt', 'print');
    expect([...unasked.onReopen.mock.calls, ...refused.onReopen.mock.calls]).toEqual([]);
  });
});

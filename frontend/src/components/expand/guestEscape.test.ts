import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUEST_COLLAPSE_SCRIPT, GUEST_ESCAPE_MESSAGE, GUEST_EXPAND_SCRIPT } from './guestEscape';

// The scripts run inside the page of an expanded tab; here they run against a stand-in page.
class FakeElement {
  constructor(public tagName: string, public isContentEditable = false) {}
}

/** A scrolled area: the list the person scrolled before expanding. */
class FakeScroller {
  isConnected = true;
  scrollLeft = 0;
  scrollWidth = 300;
  clientWidth = 300;
  scrollHeight = 2000;
  constructor(public scrollTop: number, public clientHeight: number) {}
  scrollTo({ top, left }: { top: number; left: number }) { this.scrollTop = top; this.scrollLeft = left; }
}

interface FakeDocument { fullscreenElement: object | null; scrollingElement: null; querySelectorAll: () => FakeScroller[] }

interface FakeKey { key: string; defaultPrevented?: boolean; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; target?: FakeElement | null }

describe('an expanded tab\'s page (T-161)', () => {
  let keys: Array<(event: FakeKey) => void>;
  let resizes: Array<() => void>;
  let scrollers: FakeScroller[];
  let page: FakeDocument;
  let debug: ReturnType<typeof vi.fn>;
  const run = (script: string) => new Function(script)();

  beforeEach(() => {
    keys = [];
    resizes = [];
    scrollers = [];
    page = { fullscreenElement: null, scrollingElement: null, querySelectorAll: () => scrollers };
    debug = vi.fn();
    const fakeWindow = {
      addEventListener: (type: string, listener: (event: FakeKey) => void) => {
        if (type === 'keydown') keys.push(listener);
        if (type === 'resize') resizes.push(() => listener({ key: '' }));
      },
    };
    vi.stubGlobal('window', fakeWindow);
    vi.stubGlobal('document', page);
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('console', { ...console, debug });
    // Frames and the fallback timer run at once.
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { callback(); return 0; });
    vi.stubGlobal('setTimeout', (callback: () => void) => { callback(); return 0; });
  });

  afterEach(() => vi.unstubAllGlobals());

  const press = (event: FakeKey) => { for (const listener of keys) listener({ target: new FakeElement('DIV'), ...event }); };
  const resize = () => { const pending = resizes; resizes = []; for (const listener of pending) listener(); };

  it('reports an Esc the page left alone', () => {
    run(GUEST_EXPAND_SCRIPT);
    press({ key: 'Escape' });
    expect(debug).toHaveBeenCalledWith(GUEST_ESCAPE_MESSAGE);
  });

  it('leaves the page the Esc it used, typed in a field, with a modifier, or to leave full screen', () => {
    run(GUEST_EXPAND_SCRIPT);
    press({ key: 'Escape', defaultPrevented: true });
    press({ key: 'Escape', target: new FakeElement('INPUT') });
    press({ key: 'Escape', target: new FakeElement('DIV', true) });
    press({ key: 'Escape', shiftKey: true });
    press({ key: 'Enter' });
    page.fullscreenElement = {};
    press({ key: 'Escape' });
    expect(debug).not.toHaveBeenCalled();
  });

  it('listens for Esc once however often it runs (each expand, each load while expanded)', () => {
    run(GUEST_EXPAND_SCRIPT);
    run(GUEST_EXPAND_SCRIPT);
    expect(keys).toHaveLength(1);
  });

  it('puts back a scroll the bigger size clamped, once the page shrinks', () => {
    const list = new FakeScroller(500, 600);
    scrollers.push(list);
    run(GUEST_EXPAND_SCRIPT);
    // Expanded, the list is taller than its content allows at 500: the browser clamps it.
    list.clientHeight = 1784;
    list.scrollTop = 216;
    resize();
    list.clientHeight = 600;
    run(GUEST_COLLAPSE_SCRIPT);
    resize();
    expect(list.scrollTop).toBe(500);
  });

  it('keeps where the person scrolled while expanded, and never moves an area that was not clamped', () => {
    const scrolledWhileExpanded = new FakeScroller(500, 600);
    const unclamped = new FakeScroller(300, 600);
    scrollers.push(scrolledWhileExpanded, unclamped);
    run(GUEST_EXPAND_SCRIPT);
    scrolledWhileExpanded.scrollTop = 216;
    resize();
    scrolledWhileExpanded.scrollTop = 40;
    unclamped.scrollTop = 120;
    run(GUEST_COLLAPSE_SCRIPT);
    resize();
    expect(scrolledWhileExpanded.scrollTop).toBe(40);
    expect(unclamped.scrollTop).toBe(120);
  });
});

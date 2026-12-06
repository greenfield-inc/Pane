import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUEST_COLLAPSE_SCRIPT, guestEscapeMessage, guestExpandScript } from './guestEscape';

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

/** The element with focus in the page. */
class FakeFocus {}

/** The page's own dialog: shown or not (by display, visibility or opacity), and what it holds. */
class FakeDialog {
  /** Hidden with visibility or opacity: only `checkVisibility` with those options sees it. */
  faded = false;
  constructor(public open: boolean, private readonly holds: FakeFocus | null = null) {}
  checkVisibility(options?: { visibilityProperty?: boolean; opacityProperty?: boolean }) {
    if (!this.open) return false;
    return !(this.faded && options?.visibilityProperty && options.opacityProperty);
  }
  contains(other: FakeFocus) { return other === this.holds; }
}

interface FakeDocument { fullscreenElement: object | null; scrollingElement: null; activeElement: FakeFocus | null; querySelector: () => null; querySelectorAll: (selector: string) => Array<FakeScroller | FakeDialog> }

interface FakeKey { key: string; defaultPrevented?: boolean; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; target?: FakeElement | null }
type KeyListener = (event: FakeKey) => void;

interface FakeWindow {
  addEventListener(type: string, listener: KeyListener, capture?: boolean): void;
  removeEventListener(type: string, listener: KeyListener, capture?: boolean): void;
}

describe('an expanded tab\'s page (T-161)', () => {
  let capture: KeyListener[];
  let bubble: KeyListener[];
  let resizes: Array<() => void>;
  let scrollers: FakeScroller[];
  /** Modals: dialog[open], aria-modal, alertdialog. */
  let dialogs: FakeDialog[];
  /** Plain role="dialog" elements. */
  let roleDialogs: FakeDialog[];
  let page: FakeDocument;
  let debug: ReturnType<typeof vi.fn>;
  const run = (script: string) => new Function(script)();

  beforeEach(() => {
    capture = [];
    bubble = [];
    resizes = [];
    scrollers = [];
    dialogs = [];
    roleDialogs = [];
    page = {
      fullscreenElement: null, scrollingElement: null, activeElement: null, querySelector: () => null,
      querySelectorAll: (selector) => (selector === '*' ? scrollers : selector === '[role="dialog"]' ? roleDialogs : dialogs),
    };
    debug = vi.fn();
    const fakeWindow: FakeWindow = {
      addEventListener: (type, listener, phase) => {
        if (type === 'keydown') (phase === true ? capture : bubble).push(listener);
        if (type === 'resize') resizes.push(() => listener({ key: '' }));
      },
      removeEventListener: (type, listener, phase) => {
        const list = phase === true ? capture : bubble;
        if (type === 'keydown' && list.includes(listener)) list.splice(list.indexOf(listener), 1);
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

  /** A key down the page: capture listeners, the page's own handler, then bubble listeners. */
  const press = (event: FakeKey, pageHandler?: () => void) => {
    const full = { target: new FakeElement('DIV'), ...event };
    for (const listener of [...capture]) listener(full);
    pageHandler?.();
    for (const listener of [...bubble]) listener(full);
  };
  const resize = () => { const pending = resizes; resizes = []; for (const listener of pending) listener(); };

  it('reports an Esc the page left alone, with this expand\'s token', () => {
    run(guestExpandScript('t1'));
    press({ key: 'Escape' });
    expect(debug).toHaveBeenCalledWith(guestEscapeMessage('t1'));
    expect(guestEscapeMessage('t1')).not.toBe(guestEscapeMessage('t2'));
  });

  it('leaves the page the Esc it used, typed in a field, with a modifier, or to leave full screen', () => {
    run(guestExpandScript('t1'));
    press({ key: 'Escape', defaultPrevented: true });
    press({ key: 'Escape', target: new FakeElement('INPUT') });
    press({ key: 'Escape', target: new FakeElement('DIV', true) });
    press({ key: 'Escape', shiftKey: true });
    press({ key: 'Enter' });
    page.fullscreenElement = {};
    press({ key: 'Escape' });
    expect(debug).not.toHaveBeenCalled();
  });

  it('leaves the page an Esc that closes its own dialog, though its handler never calls preventDefault', () => {
    run(guestExpandScript('t1'));
    const dialog = new FakeDialog(true);
    dialogs.push(dialog);
    // The page's handler closes the dialog on the same key, without preventDefault.
    press({ key: 'Escape' }, () => { dialog.open = false; });
    expect(debug).not.toHaveBeenCalled();
    // A hidden dialog element in the page doesn't count: the next Esc collapses.
    press({ key: 'Escape' });
    expect(debug).toHaveBeenCalledTimes(1);
  });

  it('G-3: a modal hidden with visibility or opacity is closed; a plain role="dialog" keeps Esc only while it holds focus', () => {
    run(guestExpandScript('t1'));
    const faded = new FakeDialog(true);
    faded.faded = true;
    dialogs.push(faded);
    // A cookie banner marked as a dialog, always on screen, without focus.
    const field = new FakeFocus();
    roleDialogs.push(new FakeDialog(true, field));
    press({ key: 'Escape' });
    expect(debug).toHaveBeenCalledTimes(1);
    // Focus inside it: Esc is the page's.
    page.activeElement = field;
    press({ key: 'Escape' });
    expect(debug).toHaveBeenCalledTimes(1);
  });

  it('listens once however often it runs, and collapsing removes its listeners', () => {
    run(guestExpandScript('t1'));
    run(guestExpandScript('t2'));
    expect(capture).toHaveLength(1);
    expect(bubble).toHaveLength(1);
    // A load while expanded keeps listening, under the latest token.
    press({ key: 'Escape' });
    expect(debug).toHaveBeenCalledWith(guestEscapeMessage('t2'));
    run(GUEST_COLLAPSE_SCRIPT);
    expect(capture).toHaveLength(0);
    expect(bubble).toHaveLength(0);
  });

  it('puts back a scroll the bigger size clamped, once the page shrinks', () => {
    const list = new FakeScroller(500, 600);
    scrollers.push(list);
    run(guestExpandScript('t1'));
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
    run(guestExpandScript('t1'));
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

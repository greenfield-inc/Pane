import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUEST_ESCAPE_MESSAGE, GUEST_ESCAPE_SCRIPT } from './guestEscape';

// The script runs inside the page of an expanded tab; here it runs against a stand-in page.
class FakeElement {
  constructor(public tagName: string, public isContentEditable = false) {}
}

interface FakeDocument { fullscreenElement: object | null }

interface FakeKey { key: string; defaultPrevented?: boolean; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; target?: FakeElement | null }

describe('Esc inside an expanded page (T-161)', () => {
  let listeners: Array<(event: FakeKey) => void>;
  let page: FakeDocument;
  let debug: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    listeners = [];
    page = { fullscreenElement: null };
    debug = vi.fn();
    const fakeWindow = { addEventListener: (_type: string, listener: (event: FakeKey) => void) => listeners.push(listener) };
    vi.stubGlobal('window', fakeWindow);
    vi.stubGlobal('document', page);
    vi.stubGlobal('HTMLElement', FakeElement);
    vi.stubGlobal('console', { ...console, debug });
    new Function(GUEST_ESCAPE_SCRIPT)();
  });

  afterEach(() => vi.unstubAllGlobals());

  const press = (event: FakeKey) => { for (const listener of listeners) listener({ target: new FakeElement('DIV'), ...event }); };

  it('reports an Esc the page left alone', () => {
    press({ key: 'Escape' });
    expect(debug).toHaveBeenCalledWith(GUEST_ESCAPE_MESSAGE);
  });

  it('leaves the page the Esc it used, typed in a field, with a modifier, or to leave full screen', () => {
    press({ key: 'Escape', defaultPrevented: true });
    press({ key: 'Escape', target: new FakeElement('INPUT') });
    press({ key: 'Escape', target: new FakeElement('DIV', true) });
    press({ key: 'Escape', shiftKey: true });
    press({ key: 'Enter' });
    page.fullscreenElement = {};
    press({ key: 'Escape' });
    expect(debug).not.toHaveBeenCalled();
  });

  it('installs once however often it runs (each dom-ready while expanded)', () => {
    new Function(GUEST_ESCAPE_SCRIPT)();
    expect(listeners).toHaveLength(1);
  });
});

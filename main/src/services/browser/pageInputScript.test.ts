import { afterEach, describe, expect, it, vi } from 'vitest';
import { reportPageInput } from './pageInputScript';

class FakeElement {
  isContentEditable: boolean;
  constructor(private readonly editable = false) {
    this.isContentEditable = editable;
  }
  closest(selector: string): FakeElement | null {
    return this.editable && selector.includes('contenteditable') ? this : null;
  }
}
class FakeInputElement extends FakeElement {
  constructor(readonly type: string) { super(); }
}
class FakeTextAreaElement extends FakeElement {}

describe('reportPageInput', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function listen() {
    const listeners = new Map<string, (event: { isTrusted: boolean; target: unknown; composedPath?: () => unknown[] }) => void>();
    const notify = vi.fn();
    vi.stubGlobal('Element', FakeElement);
    vi.stubGlobal('HTMLInputElement', FakeInputElement);
    vi.stubGlobal('HTMLTextAreaElement', FakeTextAreaElement);
    vi.stubGlobal('document', { addEventListener: (type: string, listener: (event: { isTrusted: boolean; target: unknown; composedPath?: () => unknown[] }) => void) => listeners.set(type, listener) });
    reportPageInput(notify);
    return { listeners, notify };
  }

  it('reports trusted edits to text fields, textareas and contenteditable, without their content', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const { listeners, notify } = listen();
    const fire = (target: FakeElement, type = 'input') => listeners.get(type)?.({ isTrusted: true, target });

    fire(new FakeInputElement('text'));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith();

    // A held key's repeats coalesce.
    fire(new FakeTextAreaElement());
    expect(notify).toHaveBeenCalledTimes(1);

    now.mockReturnValue(2_000);
    fire(new FakeTextAreaElement());
    expect(notify).toHaveBeenCalledTimes(2);

    now.mockReturnValue(3_000);
    fire(new FakeElement(true));
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it('ignores non-text controls and untrusted events, and reports composition end', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const { listeners, notify } = listen();
    const fire = (target: FakeElement, type = 'input', isTrusted = true) => listeners.get(type)?.({ isTrusted, target });

    fire(new FakeInputElement('checkbox'));
    fire(new FakeInputElement('range'));
    fire(new FakeTextAreaElement(), 'input', false);
    expect(notify).not.toHaveBeenCalled();

    fire(new FakeTextAreaElement(), 'compositionend');
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('reports a text input inside an open shadow root', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const { listeners, notify } = listen();
    const input = new FakeInputElement('text');
    const host = new FakeElement();

    listeners.get('input')?.({ isTrusted: true, target: host, composedPath: () => [input, host] });

    expect(notify).toHaveBeenCalledTimes(1);
  });
});
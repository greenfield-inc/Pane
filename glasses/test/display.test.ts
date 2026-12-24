import { afterEach, describe, expect, it, vi } from 'vitest';
import { Display, type Page } from '../src/display';
import { FakeBridge } from './fakeBridge';

function page(header: string, body: string, footerBrightness: 1 | 4 = 1): Page {
  return {
    boxes: [
      { kind: 'text', name: 'header', x: 0, y: 0, w: 576, h: 32, lines: [header] },
      { kind: 'text', name: 'body', x: 0, y: 36, w: 576, h: 220, lines: [body], capture: true },
      { kind: 'text', name: 'footer', x: 0, y: 256, w: 576, h: 32, lines: ['footer'], brightness: footerBrightness },
    ],
  };
}

const listPage: Page = {
  boxes: [
    { kind: 'text', name: 'header', x: 0, y: 0, w: 576, h: 32, lines: ['Open a Pane · pick a computer'] },
    { kind: 'list', name: 'computers', x: 0, y: 32, w: 576, h: 128, items: ['studio-mac', 'devbox'], capture: true },
  ],
};

/** A list under a line of output; a press on it answers `question`. */
const asking = (question: string, output: string): Page => ({
  asks: question,
  boxes: [
    { kind: 'text', name: 'header', x: 0, y: 0, w: 576, h: 32, lines: ['pick one'] },
    { kind: 'text', name: 'context', x: 0, y: 32, w: 576, h: 60, lines: [output] },
    { kind: 'list', name: 'choices', x: 0, y: 96, w: 576, h: 88, items: ['Approve', 'Not yet'], capture: true },
  ],
});

describe('Display', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('creates the startup page once, then upgrades only the text that changed', async () => {
    const bridge = new FakeBridge();
    const display = new Display(bridge);
    await display.show(page('1/2', 'first'));
    await display.show(page('1/2', 'second'));
    expect(bridge.calls.map((call) => call.method)).toEqual(['create', 'upgrade']);
    const upgrade = bridge.calls[1];
    expect(upgrade?.method === 'upgrade' && [upgrade.update.containerID, upgrade.update.containerName, upgrade.update.content]).toEqual([2, 'body', 'second']);
  });

  it('counts only real writes as writes, so a poll that changes nothing never blocks a swipe', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const display = new Display(new FakeBridge());
    vi.setSystemTime(1_000);
    await display.show(page('1/2', 'first'));
    vi.setSystemTime(5_000);
    await display.show(page('1/2', 'first'));
    expect(display.lastWriteAt).toBe(1_000);
    await display.show(page('1/2', 'second'));
    expect(display.lastWriteAt).toBe(5_000);
  });

  it('times a question from when it reached the lenses, not from output that moves on above its list', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const bridge = new FakeBridge();
    const display = new Display(bridge);
    vi.setSystemTime(1_000);
    await display.show(asking('staging', 'line 1'));
    vi.setSystemTime(5_000);
    await display.show(asking('staging', 'line 2'));
    expect(display.lastWriteAt).toBe(5_000);
    expect(display.askedAt).toBe(1_000);

    let land = () => {};
    bridge.textContainerUpgrade = () => new Promise<boolean>((resolve) => { land = () => resolve(true); });
    const shown = display.show(asking('production', 'line 3'));
    expect(display.askedAt).toBe(Infinity);
    vi.setSystemTime(6_000);
    land();
    await shown;
    expect(display.askedAt).toBe(6_000);

    // Drawn in full again, its list starts at the first row again.
    display.invalidate();
    vi.setSystemTime(9_000);
    await display.show(asking('production', 'line 3'));
    expect(display.askedAt).toBe(9_000);
  });

  it.each([
    ['is lost', () => Promise.reject(new Error('lost'))],
    ['is not taken', () => Promise.resolve(false)],
  ])('a write that %s does not count as shown, and the page is sent again until it lands', async (_what, fail: () => Promise<boolean>) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const bridge = new FakeBridge();
    const resends: Array<{ again: () => void; ms: number }> = [];
    const display = new Display(bridge, (again, ms) => {
      resends.push({ again, ms });
      return { cancel: () => {} };
    });
    await display.show(asking('staging', 'Target: staging'));
    const rebuild = bridge.rebuildPageContainer.bind(bridge);
    bridge.textContainerUpgrade = fail;
    bridge.rebuildPageContainer = fail;
    await display.show(asking('production', 'Target: production'));
    expect(display.askedAt).toBe(Infinity);
    const resend = async () => {
      resends.at(-1)?.again();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    await resend();
    expect(display.askedAt).toBe(Infinity);
    expect(resends.map(({ ms }) => ms)).toEqual([500, 1_000]);

    bridge.rebuildPageContainer = rebuild;
    await resend();
    const last = bridge.calls.at(-1);
    expect(last?.method === 'rebuild' && last.page.textObject?.[1]?.content).toBe('Target: production');
    expect(display.askedAt).toBeLessThan(Infinity);
    expect(resends).toHaveLength(2);
  });

  it('redraws a whole new screen at once, so no frame mixes the old body with the new header', async () => {
    const bridge = new FakeBridge();
    const display = new Display(bridge);
    await display.show(page('devbox · not allowed', 'Allow this app.', 4));
    await display.show(page('1/2 · needs you', 'Stub the clock?', 1));
    expect(bridge.calls.map((call) => call.method)).toEqual(['create', 'rebuild']);
  });

  it('upgrades a brightness change in place', async () => {
    const bridge = new FakeBridge();
    const display = new Display(bridge);
    await display.show(page('a', 'b', 1));
    await display.show(page('a', 'b', 4));
    const last = bridge.calls.at(-1);
    expect(last?.method === 'upgrade' && [last.update.containerName, last.update.textColor]).toEqual(['footer', 4]);
  });

  it('rebuilds when the layout changes', async () => {
    const bridge = new FakeBridge();
    const display = new Display(bridge);
    await display.show(page('a', 'b'));
    await display.show(listPage);
    expect(bridge.calls.map((call) => call.method)).toEqual(['create', 'rebuild']);
    const rebuild = bridge.calls[1];
    expect(rebuild?.method === 'rebuild' && rebuild.page.listObject?.[0]?.itemContainer?.itemName).toEqual(['studio-mac', 'devbox']);
    expect(rebuild?.method === 'rebuild' && rebuild.page.containerTotalNum).toBe(2);
  });

  it('sends only the newest of the pages shown while a write is in flight', async () => {
    const bridge = new FakeBridge();
    const display = new Display(bridge);
    void display.show(page('a', 'one'));
    void display.show(page('a', 'two'));
    await display.show(page('a', 'three'));
    expect(bridge.calls.map((call) => (call.method === 'upgrade' ? call.update.content : call.method))).toEqual(['create', 'three']);
  });

  it('refuses a page with no box for input', () => {
    const display = new Display(new FakeBridge());
    expect(() => display.show({ boxes: [{ kind: 'text', name: 'a', x: 0, y: 0, w: 10, h: 10, lines: [] }] })).toThrow('exactly one box');
  });
});

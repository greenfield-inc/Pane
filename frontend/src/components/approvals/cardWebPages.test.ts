// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyItem, type NotifySnapshot } from '../../../../shared/types/notify';
import { useNotifyStore } from '../../stores/notifyStore';
import { closeImageViewer, openImageViewer } from './imageViewer/imageViewerStore';
import { holdCardPageSlot, MAX_CARD_PAGES, refreshCardPages, useCardWebPages } from './cardWebPages';

const url = (id: string) => `https://${id}.example/`;
const items = Array.from({ length: MAX_CARD_PAGES + 1 }, (_, index): NotifyItem => ({
  id: `q-${index}`, ui: 'approve', title: 'A page', state: 'waiting', createdAt: 0, source: { name: 'work', agent: 'Claude' }, links: [{ label: 'Page', url: url(`q-${index}`) }],
}));
const show = (shown: NotifyItem[]) => useNotifyStore.setState({ snapshot: {
  settings: DEFAULT_NOTIFY_SETTINGS, items: shown, queue: [], hidden: [], strip: null, stripSurface: null, pausedUntil: null,
  shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [], cardsOn: { kind: 'any' }, thisMachine: null,
} satisfies NotifySnapshot });
/** Opens a card's page; returns what leaving it does. */
const open = (itemId: string) => {
  const release = holdCardPageSlot({ itemId, url: url(itemId), title: 'Page', element: document.body.appendChild(document.createElement('div')), expandId: null, expanded: false });
  refreshCardPages();
  return release;
};
const kept = () => useCardWebPages.getState().pages.map((page) => page.itemId);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, 'checkVisibility').mockReturnValue(true);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 400));
  useCardWebPages.setState({ pages: [] });
  show(items);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('keeps a page past 15 minutes, lets it go 30 minutes after it was last seen, and never one on screen', () => {
  const minute = 60_000;
  const leave = open('q-0');
  vi.advanceTimersByTime(60 * minute);
  expect(kept()).toEqual(['q-0']);
  leave();
  vi.advanceTimersByTime(30 * minute - 1);
  const leaveAgain = open('q-0');
  leaveAgain();
  vi.advanceTimersByTime(16 * minute);
  expect(kept()).toEqual(['q-0']);
  vi.advanceTimersByTime(14 * minute - 1);
  expect(kept()).toEqual(['q-0']);
  vi.advanceTimersByTime(1);
  expect(kept()).toEqual([]);
});

it('keeps a handful, and the one hidden longest goes first', () => {
  for (const { id } of items.slice(0, MAX_CARD_PAGES)) { open(id)(); vi.advanceTimersByTime(1000); }
  open('q-0')();
  vi.advanceTimersByTime(1000);
  const leave = open(`q-${MAX_CARD_PAGES}`);
  expect(kept()).toHaveLength(MAX_CARD_PAGES);
  expect(kept()).toContain('q-0');
  expect(kept()).not.toContain('q-1');
  leave();
});

it('lets the page of an answered, gone or readdressed card go once nobody looks at it', () => {
  for (const next of [[{ ...items[0], state: 'answered' as const }], [], [{ ...items[0], links: [{ label: 'Page', url: 'https://moved.example/' }] }]]) {
    show(items);
    const leave = open('q-0');
    show(next);
    refreshCardPages();
    expect(kept()).toEqual(['q-0']);
    leave();
    expect(kept()).toEqual([]);
  }
});

it('gives two places showing one card a single page, over the newest, and back when that goes', () => {
  const leaveFirst = open('q-0');
  const { id, slot } = useCardWebPages.getState().pages[0];
  const leaveSecond = open('q-0');
  expect(useCardWebPages.getState().pages).toHaveLength(1);
  expect(useCardWebPages.getState().pages[0].slot).not.toBe(slot);
  leaveSecond();
  expect(useCardWebPages.getState().pages[0]).toMatchObject({ id, slot });
  leaveFirst();
});

it('hides a page under the image viewer of its own card', () => {
  const leave = open('q-0');
  const shown = () => useCardWebPages.getState().pages.map((page) => page.slot !== undefined);
  openImageViewer({ itemId: 'q-1', tabKey: 'qa', src: 'data:image/png;base64,' });
  refreshCardPages();
  expect(shown()).toEqual([true]);
  openImageViewer({ itemId: 'q-0', tabKey: 'qa', src: 'data:image/png;base64,' });
  refreshCardPages();
  expect(shown()).toEqual([false]);
  closeImageViewer();
  refreshCardPages();
  expect(shown()).toEqual([true]);
  leave();
});

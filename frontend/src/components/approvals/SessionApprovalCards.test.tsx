// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NotifyItem, NotifySnapshot } from '../../../../shared/types/notify';
import { DEFAULT_NOTIFY_SETTINGS } from '../../../../shared/types/notify';
import { useNotifyStore } from '../../stores/notifyStore';
import { useApprovalColumnStore } from '../../stores/approvalColumnStore';
import { SessionApprovalCards } from './SessionApprovalCards';

const base: NotifyItem = {
  id: 'q1',
  ui: 'options',
  title: 'Q-1: Ship it?',
  questions: [{ title: 'Ship it?', choices: [{ label: 'Yes' }, { label: 'No' }] }],
  source: { name: 'feature', agent: 'Claude', paneId: 'wp', panelId: 'w1', session: { id: 's1', name: 'Doozy', paneId: 'sp' } },
  state: 'answered',
  createdAt: 1_000,
  originKind: 'worker',
};
const older: NotifyItem = { ...base, id: 'old', reply: { id: 'r1', text: 'first', at: 10, state: 'answer' } };
const newest: NotifyItem = { ...base, id: 'new', reply: { id: 'r2', text: 'second', at: 20, state: 'answer' } };

function setItems(items: NotifyItem[]) {
  const snapshot: NotifySnapshot = {
    settings: DEFAULT_NOTIFY_SETTINGS, items, queue: [], hidden: [], strip: null, stripSurface: null, pausedUntil: null,
    shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [], cardsOn: { kind: 'any' }, thisMachine: null,
  };
  act(() => useNotifyStore.setState({ snapshot }));
}

let root: Root;
let container: HTMLDivElement;

function mount() {
  root = createRoot(container);
  act(() => root.render(<SessionApprovalCards sessionId="s1" />));
}

// The diagram renderer the card imports sets `fastdom` on the window when it loads.
afterAll(() => {
  Reflect.deleteProperty(globalThis, 'fastdom');
});

const statusLine = () => container.querySelector('[data-testid="session-approval-status"]');

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  useApprovalColumnStore.setState({ statusDismissed: {} });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('#1944: a dismissed status line stays dismissed across a remount, and an older reply does not take its place', () => {
  setItems([older, newest]);
  mount();
  expect(statusLine()?.getAttribute('data-item-id')).toBe('new');
  const dismiss = statusLine()?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]');
  act(() => dismiss?.click());
  expect(statusLine()).toBeNull();

  act(() => root.unmount());
  mount();
  expect(statusLine()).toBeNull();

  // A newer reply brings the line back.
  setItems([older, { ...newest, state: 'waiting', reply: { id: 'r3', text: 'third', at: 30, state: 'reading' } }]);
  expect(statusLine()?.getAttribute('data-item-id')).toBe('new');
});

const asked = (id: string, title: string, at: number, next: Partial<NotifyItem> = {}): NotifyItem => ({ ...base, id, title, createdAt: at, state: 'waiting', takesComments: true, ...next });
const said = (minutes: number, next: Partial<NonNullable<NotifyItem['talk']>[number]> = {}) => [{ id: 't', text: 'Why?', at: Date.now() - minutes * 60_000 - 30_000, state: 'delivered' as const, ...next }];
const working = { talkStatus: { kind: 'working' as const } };
const cardTitle = () => container.querySelector('[data-testid="session-approval-card-title"]')?.textContent;

it('gives a commented card\'s place to the next one, with one quiet line for those that wait', () => {
  const q19 = asked('q19', 'Q-19: Ask for a phone number?', 1);
  const q20 = asked('q20', 'Q-20: Which page?', 2);
  const q21 = asked('q21', 'Q-21: Merge it?', 3);
  setItems([q19, q20, q21]);
  mount();
  const first = cardTitle();
  const items = [q19, q20, q21].map(item => (item.title === first ? { ...item, talk: said(4), ...working } : item));
  setItems(items);
  expect(cardTitle()).not.toBe(first);
  expect(statusLine()?.getAttribute('data-kind')).toBe('waiting');
  expect(statusLine()?.textContent).toBe(`Waiting on Claude · ${first?.slice(0, 4)} · 4mOpen`);
  // All three wait: no card, one line, the longest wait first.
  setItems([{ ...q19, talk: said(9), ...working }, { ...q20, talk: said(4), ...working }, { ...q21, talk: said(1), ...working }]);
  expect(cardTitle()).toBeUndefined();
  expect(statusLine()?.textContent).toBe('Waiting on Claude · Q-19, Q-20, Q-21 · 9mOpen');
  expect(statusLine()?.getAttribute('data-item-id')).toBe('q19');
});

it('a card that comes back waits its turn, and the line says why it is back', () => {
  const q20 = asked('q20', 'Q-20: Which page?', 9, { talk: said(4), ...working });
  const q21 = asked('q21', 'Q-21: Merge it?', 3);
  setItems([q20, q21]);
  mount();
  expect(cardTitle()).toContain('Q-21');
  setItems([{ ...q20, talkStatus: undefined, readyAgain: Date.now(), talk: [...said(4, { ended: 'answered' }), { id: 'a', text: 'It fits.', at: Date.now(), by: 'feature' }] }, q21]);
  expect(cardTitle()).toContain('Q-21');
  expect(statusLine()?.textContent).toContain('Claude replied · Q-20');
  setItems([{ ...q20, talkStatus: { kind: 'stopped' } }, q21]);
  expect(cardTitle()).toContain('Q-21');
  expect(statusLine()?.getAttribute('data-kind')).toBe('trouble');
  expect(statusLine()?.textContent).toBe('Claude stopped · Q-20Open');
  // Late but still at work: amber, and not a card.
  setItems([{ ...q20, talk: said(26) }, q21]);
  expect(statusLine()?.textContent).toBe('No answer yet · Q-20 · 26mOpen');
  expect(statusLine()?.getAttribute('data-tone')).toBe('warning');
  // "Thanks", read and left: its card is back with a grey note, and no line.
  setItems([{ ...q20, talk: said(1, { ended: 'silent' }), talkStatus: undefined }]);
  expect(statusLine()).toBeNull();
  expect(container.querySelector('[data-testid="session-approval-card-note"]')?.textContent).toBe('Claude read this. No reply.');
});

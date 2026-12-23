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

import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { draw, textOf } from '@/testing/miniReact';

const undone = vi.hoisted(() => vi.fn());
const rows = vi.hoisted(() => new Map<string, () => boolean>());
vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ AccessibilityInfo: { isScreenReaderEnabled: () => Promise.resolve(false), addEventListener: () => ({ remove: () => undefined }) }, Pressable: 'Pressable', View: 'View', useWindowDimensions: () => ({ fontScale: 1 }), StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 } }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', useTheme: () => ({ colors: {} }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('@/features/controller/Focusable', () => ({ Focusable: 'Focusable' }));
vi.mock('@/features/home/homeSessions', () => ({ rowTime: () => 'now' }));
vi.mock('@/features/home/SessionRows', () => ({ WorkingRing: 'WorkingRing' }));
vi.mock('@/features/notify/replyDrafts', () => ({ useApprovalReply: () => ({}) }));
vi.mock('@/features/panes/SwipeRow', () => ({ SwipeRow: 'SwipeRow', useRowMenu: () => ({}), useSwipeRowAccessibility: () => ({}) }));
vi.mock('./useSendAnswer', () => ({ UNDO_MS: 3_000, offersUndo: (id: string, onScreen: () => boolean) => { rows.set(id, onScreen); return () => undefined; }, useSendAnswer: () => ({ busy: false, undoing: false, sendPicks: () => undefined, undo: undone }) }));

const { WaitingApprovalRow } = await import('./ApprovalListRow');
const { TapGuard } = await import('./tapGuard');

const TITLE = 'Merge #2031 and delete the old sessions table once the nightly backup has finished?';
const REASON = 'CI is green. '.repeat(30).trim();
const item: NotifyItem = { id: 'q1', ui: 'options', title: TITLE, context: REASON, state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Merge' }, { label: 'Wait' }] };
const opened = vi.fn();
const row = (shown: NotifyItem, held = false) => draw(createElement(WaitingApprovalRow, { item: shown, held, place: 'recent', onScreen: () => true, onHeldEnd: () => undefined, at: 1, now: 1, last: true, fresh: false, origin: false, machine: null, canAnswer: true, onPress: opened, testID: 'row' }));
const lines = (shown: NotifyItem, words: string) => row(shown).find(element => element.type === 'Text' as never && textOf(element) === words)?.props.numberOfLines;

it('shows the whole title beside answers that go in one tap', () => {
  expect(row(item).some(element => element.props.testID === 'row-answer-0')).toBe(true);
  expect(lines(item, TITLE)).toBeUndefined();
  // This one opens, and its page has the whole title.
  expect(lines({ ...item, choices: undefined, questions: [{ title: 'One?', choices: [{ label: 'A' }] }, { title: 'Two?', choices: [{ label: 'B' }] }] }, TITLE)).toBe(1);
});

it('cuts a long reason after two lines, and opens the approval from it', () => {
  expect(lines(item, REASON)).toBe(2);
  const text = row(item).find(element => element.props.testID === 'row');
  expect(textOf(text)).toContain(REASON);
  // SAFETY: a row's onPress takes nothing here.
  (text?.props.onPress as () => void)();
  expect(opened).toHaveBeenCalledOnce();
});

afterEach(() => vi.useRealTimers());

it('takes an Undo while the rest of the list is changing, once its own row has stood still', () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout'] });
  // SAFETY: miniReact's contexts hold their value.
  const guard = TapGuard as unknown as { value: () => number | null };
  const always = guard.value;
  guard.value = () => null;
  try {
    const undo = row({ ...item, state: 'sent', answerSummary: 'Merge' }, true).find(element => element.props.testID === 'row-undo');
    // SAFETY: the button's handlers take nothing here.
    const { onPressIn, onPress } = undo?.props as { onPressIn: () => void; onPress: () => void };
    // The second tap of a double tap on the answer it took the place of.
    onPressIn();
    onPress();
    expect(undone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    onPressIn();
    onPress();
    expect(undone).toHaveBeenCalledOnce();
  } finally {
    guard.value = always;
  }
});

it('says its Undo is on screen only where the list shows it and the phone can answer', () => {
  const shown = (over: object) => {
    draw(createElement(WaitingApprovalRow, { item, held: false, place: 'recent', onScreen: () => true, onHeldEnd: () => undefined, at: 1, now: 1, last: true, fresh: false, origin: false, machine: null, canAnswer: true, onPress: opened, testID: 'row', ...over }));
    return rows.get('q1')?.();
  };
  expect(shown({})).toBe(true);
  expect(shown({ onScreen: () => false })).toBe(false);
  // This phone only watches that computer: its row has no Undo.
  expect(shown({ canAnswer: false })).toBe(false);
});

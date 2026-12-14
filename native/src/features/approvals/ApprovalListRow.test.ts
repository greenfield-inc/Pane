import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { draw, textOf } from '@/testing/miniReact';

const undone = vi.hoisted(() => vi.fn());
const offers = vi.hoisted((): boolean[] => []);
const part = vi.hoisted(() => ({ current: null }));
const going = vi.hoisted(() => ({ undo: false }));
vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ AccessibilityInfo: { isScreenReaderEnabled: () => Promise.resolve(false), addEventListener: () => ({ remove: () => undefined }) }, Pressable: 'Pressable', View: 'View', useWindowDimensions: () => ({ fontScale: 1 }), StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 } }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', useTheme: () => ({ colors: {} }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('@/features/controller/Focusable', () => ({ Focusable: 'Focusable' }));
vi.mock('@/features/home/homeSessions', () => ({ rowTime: () => 'now' }));
vi.mock('@/features/home/SessionRows', () => ({ WorkingRing: 'WorkingRing' }));
vi.mock('@/features/notify/replyDrafts', () => ({ useApprovalReply: () => ({}) }));
vi.mock('@/features/panes/SwipeRow', () => ({ SwipeRow: 'SwipeRow', useRowMenu: () => ({}), useSwipeRowAccessibility: () => ({}) }));
vi.mock('./undoInView', () => ({ useUndoInView: (_id: string, offer: boolean) => { offers.push(offer); return part; } }));
vi.mock('./useSendAnswer', () => ({ useSendAnswer: () => ({ busy: false, undoing: going.undo, sendPicks: () => undefined, undo: undone }) }));

const { WaitingApprovalRow } = await import('./ApprovalListRow');
const { TapGuard } = await import('./tapGuard');
const { answerTaken, answerUndone } = await import('./undoTime');

const TITLE = 'Merge #2031 and delete the old sessions table once the nightly backup has finished?';
const REASON = 'CI is green. '.repeat(30).trim();
const item: NotifyItem = { id: 'q1', ui: 'options', title: TITLE, context: REASON, state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Merge' }, { label: 'Wait' }] };
const opened = vi.fn();
const ended = vi.fn();
const row = (shown: NotifyItem, held = false, canAnswer = true) => draw(createElement(WaitingApprovalRow, { item: shown, held, place: 'recent', onHeldEnd: ended, at: 1, now: 1, last: true, fresh: false, origin: false, machine: null, canAnswer, onPress: opened, testID: 'row' }));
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

it('says an agent’s prompt is only in its terminal now, once the agent stopped waiting on Pane', () => {
  const words = 'Claude is asking in the terminal now. Open the Pane to answer.';
  const prompt: NotifyItem = { ...item, choices: [{ label: 'Yes' }, { label: 'No' }], agentPrompt: { yes: 'Yes', no: 'No' } };
  const said = (shown: NotifyItem) => row(shown).filter(element => element.type === 'Text' as never).map(textOf);
  expect(said(prompt)).not.toContain(words);
  expect(said({ ...prompt, agentPrompt: { yes: 'Yes', no: 'No', inTerminal: true } })).toContain(words);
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

it('takes Undo from the toast only while the row shows one, judged by the button itself', () => {
  const undo = row(item, true).find(element => element.props.testID === 'row-undo');
  expect(offers.at(-1)).toBe(true);
  expect(undo?.props.ref).toBe(part);
  // Answered, but the list couldn't be read again: the row still has its buttons.
  row(item);
  expect(offers.at(-1)).toBe(false);
  // A computer this phone only watches.
  row(item, true, false);
  expect(offers.at(-1)).toBe(false);
});

it('lets the row go without an Undo when the list came too late for one, but never while an Undo is on its way', () => {
  vi.useFakeTimers();
  answerTaken('q1');
  vi.advanceTimersByTime(1_000);
  expect(row(item, true).some(element => element.props.testID === 'row-undo')).toBe(true);
  expect(ended).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1_600);
  expect(row(item, true).some(element => element.props.testID === 'row-undo')).toBe(false);
  expect(ended).toHaveBeenCalled();
  // Tapped in time, and still on its way.
  ended.mockClear();
  going.undo = true;
  expect(row(item, true).find(element => element.props.testID === 'row-undo')?.props.disabled).toBe(true);
  expect(ended).not.toHaveBeenCalled();
  going.undo = false;
  answerUndone('q1');
});

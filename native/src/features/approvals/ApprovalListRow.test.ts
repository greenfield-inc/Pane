import { createElement } from 'react';
import { expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { draw, textOf } from '@/testing/miniReact';

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ Pressable: 'Pressable', View: 'View', useWindowDimensions: () => ({ fontScale: 1 }), StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 } }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', useTheme: () => ({ colors: {} }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('@/features/controller/Focusable', () => ({ Focusable: 'Focusable' }));
vi.mock('@/features/home/homeSessions', () => ({ rowTime: () => 'now' }));
vi.mock('@/features/home/SessionRows', () => ({ WorkingRing: 'WorkingRing' }));
vi.mock('@/features/notify/replyDrafts', () => ({ useApprovalReply: () => ({}) }));
vi.mock('@/features/panes/SwipeRow', () => ({ SwipeRow: 'SwipeRow', useRowMenu: () => ({}), useSwipeRowAccessibility: () => ({}) }));
vi.mock('./useSendAnswer', () => ({ UNDO_MS: 3_000, useSendAnswer: () => ({ busy: false, undoing: false, sendPicks: () => undefined, undo: () => undefined }) }));

const { WaitingApprovalRow } = await import('./ApprovalListRow');

const TITLE = 'Merge #2031 and delete the old sessions table once the nightly backup has finished?';
const REASON = 'CI is green. '.repeat(30).trim();
const item: NotifyItem = { id: 'q1', ui: 'options', title: TITLE, context: REASON, state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Merge' }, { label: 'Wait' }] };
const opened = vi.fn();
const row = (shown: NotifyItem) => draw(createElement(WaitingApprovalRow, { item: shown, held: false, onHeldEnd: () => undefined, at: 1, now: 1, last: true, fresh: false, origin: false, machine: null, canAnswer: true, onPress: opened, testID: 'row' }));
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

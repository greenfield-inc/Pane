import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { draw, textOf } from '@/testing/miniReact';

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ AccessibilityInfo: { isScreenReaderEnabled: () => Promise.resolve(false), addEventListener: () => ({ remove: () => undefined }) }, Pressable: 'Pressable', View: 'View', useWindowDimensions: () => ({ fontScale: 1 }), StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 } }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', useTheme: () => ({ colors: {} }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('@/features/controller/Focusable', () => ({ Focusable: 'Focusable' }));
vi.mock('@/features/home/homeSessions', () => ({ rowTime: (at: number, now: number) => `${Math.round((now - at) / 60_000)}m` }));
vi.mock('@/features/home/SessionRows', () => ({ WorkingRing: 'WorkingRing' }));
vi.mock('@/features/notify/replyDrafts', () => ({ useApprovalReply: () => ({}) }));
vi.mock('@/features/panes/SwipeRow', () => ({ SwipeRow: 'SwipeRow', useRowMenu: () => ({}), useSwipeRowAccessibility: () => ({}) }));
vi.mock('./ApprovalConversation', () => ({ AgentMark: 'AgentMark' }));
vi.mock('./ReplyVoice', () => ({ usePicksWithWords: (_card: string, send: (picks: string[], text: string) => void) => (picks: string[]) => send(picks, '') }));
vi.mock('./useSendAnswer', () => ({ useSendAnswer: () => ({ busy: false, undoing: false, sendPicks: () => undefined, undo: () => undefined }) }));

const { WaitingApprovalRow, WithAgentRow } = await import('./ApprovalListRow');

const TITLE = 'Merge #2031 and delete the old sessions table once the nightly backup has finished?';
const REASON = 'CI is green. '.repeat(30).trim();
const item: NotifyItem = { id: 'q1', ui: 'options', title: TITLE, context: REASON, state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Merge' }, { label: 'Wait' }] };
const opened = vi.fn();
const row = (shown: NotifyItem, canAnswer = true) => draw(createElement(WaitingApprovalRow, { item: shown, now: 1, last: true, fresh: false, origin: false, machine: null, canAnswer, onPress: opened, testID: 'row' }));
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

it('says why a commented approval is the person’s again: a reply, an agent that stopped, or one that read it and left', () => {
  const talked: NotifyItem = { ...item, takesComments: true, talk: [{ id: 't1', text: 'Why?', at: 1, state: 'delivered' }] };
  const status = (shown: NotifyItem) => textOf(row(shown).find(element => element.props.testID === 'row-status'));
  expect(status({ ...talked, readyAgain: 2 })).toBe('Claude replied');
  expect(status({ ...talked, talkStatus: { kind: 'stopped' } })).toBe('Claude stopped');
  expect(status({ ...talked, talk: [{ id: 't1', text: 'Thanks', at: 1, state: 'delivered', ended: 'silent' }] })).toBe('Claude read this. No reply');
});

it('lists one with its agent by how long it has waited, amber after 15 minutes', () => {
  const now = Date.now();
  const held = (minutes: number): NotifyItem => ({ ...item, source: { ...item.source, session: { id: 's', name: 'Checkout redesign', paneId: 'p' } }, talk: [{ id: 't1', text: 'Why?', at: now - minutes * 60_000, state: 'delivered' }], talkStatus: { kind: 'working' } });
  const drawn = (minutes: number) => draw(createElement(WithAgentRow, { item: held(minutes), now, last: true, onPress: opened, testID: 'row' }));
  expect(textOf(drawn(4).find(element => element.props.testID === 'row-status'))).toBe('Claude is working on it · Checkout redesign');
  expect(textOf(drawn(4).find(element => element.props.testID === 'row'))).toContain('4m');
  expect(drawn(4).some(element => element.type === 'WorkingRing' as never)).toBe(true);
  expect(textOf(drawn(26).find(element => element.props.testID === 'row-status'))).toBe('No answer yet from Claude · Checkout redesign');
  expect(drawn(26).some(element => element.type === 'WorkingRing' as never)).toBe(false);
});

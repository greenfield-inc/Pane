import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentChatPermission } from '@shared/types/agentChat';

import { activate, dragSideways, drawn, drawTouchable, slippedTap, tap } from '@/testing/touch';

/** What was sent. */
const phone = vi.hoisted(() => ({ did: [] as string[] }));

vi.mock('react-native', async () => ({
  ActivityIndicator: () => null, Linking: {}, Platform: { OS: 'ios' }, ScrollView: 'RCTView', TextInput: () => null, View: 'RCTView', Pressable: (await import('@/testing/touch')).Pressable,
  StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 },
}));
// A plan that scrolls sideways: it holds the touch, and says when something takes it.
vi.mock('react-native-marked', async () => {
  const react = await import('react');
  return { useMarkdown: () => [react.createElement('RCTView', { key: 'plan', testID: 'plan', onStartShouldSetResponder: () => true, onResponderTerminate: () => void phone.did.push('plan lost its touch') } as object)] };
});
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('expo-haptics', () => ({ selectionAsync: () => Promise.resolve(), notificationAsync: () => Promise.resolve(), NotificationFeedbackType: {} }));
vi.mock('expo-router', () => ({ router: { back: () => undefined } }));
vi.mock('@/auth/hostsStore', () => ({ useHostsStore: () => undefined }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' } }) }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', scaleBox: () => ({}), scaleType: () => ({}), withAlpha: (color: string) => color, useTheme: () => ({ radius: {}, colors: {}, chat: {}, typography: { footnote: { lineHeight: 16 } }, uiScale: 1 }) }));
vi.mock('@/ui', async () => {
  const react = await import('react');
  const { Pressable } = await import('@/testing/touch');
  return {
    Button: ({ testID, disabled, onPress }: { testID: string; disabled?: boolean; onPress: () => void }) => react.createElement(Pressable, { testID, disabled, onPress }),
    Icon: () => null, Skeleton: () => null, SkeletonSwap: ({ children }: { children: ReactNode }) => children, Text: () => null, TextField: () => null, pressedOpacity: () => 1,
  };
});
vi.mock('@/features/controller/Focusable', () => ({ Focusable: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/features/controller/FocusScope', () => ({ ScopeRing: () => null }));
vi.mock('@/features/hosts/ConnectionStatus', () => ({ ConnectionBar: () => null }));
vi.mock('@/features/hosts/useConnectionPresence', () => ({ useConnectionPresence: () => ({}) }));
vi.mock('@/features/links/LinkMenu', () => ({ useLinkRenderer: () => undefined }));
vi.mock('@/features/panes/hooks', () => ({
  usePendingPermissions: () => ({ data: [{ id: 'r1', sessionId: 'p1', toolName: 'Bash', input: { command: 'rm -rf build' }, timestamp: 1 }] }),
  useProjects: () => ({ data: [] }),
  useRespondToPermission: () => ({ isPending: false, isError: false, mutate: ([, answer]: [string, { behavior: string }]) => void phone.did.push(answer.behavior) }),
}));
const { ApprovalCard, QuestionCard } = await import('@/features/chatTab/ChatTabDock');
const { PermissionSheet } = await import('@/features/panes/PermissionSheet');

const permission = (rawInput: object): AgentChatPermission => ({ id: 'a1', generation: 1, title: 'Run it', toolCall: { rawInput } as AgentChatPermission['toolCall'], options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] });
const prompt = (input: object) => createElement(ApprovalCard, { permission: permission(input), agent: 'Claude', disabled: false, onAnswer: option => void phone.did.push(option) });
const question = (titles: string[]) => createElement(QuestionCard, {
  question: { id: 'f1', generation: 1, message: 'Before I start', schema: { properties: Object.fromEntries(titles.map(title => [title, { title, type: 'string', enum: [`${title}-yes`, `${title}-no`] }])), required: titles } },
  disabled: false, onAnswer: answer => void phone.did.push(answer.action),
});

/** React draws what a press changed one step after it. */
const redraw = () => vi.advanceTimersByTimeAsync(1_000);

beforeEach(() => { vi.useFakeTimers(); phone.did.length = 0; });
afterEach(() => vi.useRealTimers());

describe.each([
  { where: 'Allow on an agent’s permission in a chat', button: 'chat-approval-0', show: () => prompt({ command: 'rm -rf build' }), does: 'allow' },
  { where: 'Skip on an agent’s question in a chat', button: 'chat-question-skip', show: () => question(['Deploy?']), does: 'decline' },
  { where: 'Allow on the permission sheet', button: 'permission-allow', show: () => createElement(PermissionSheet, { paneId: 'p1' }), does: 'allow' },
  { where: 'Deny on the permission sheet', button: 'permission-deny', show: () => createElement(PermissionSheet, { paneId: 'p1' }), does: 'deny' },
])('$where', ({ button, show, does }) => {
  it('does nothing on a sideways drag, and works on a tap or one that slips a few points', () => {
    drawTouchable(show());
    expect(drawn(button)).toBe(true);
    dragSideways(button);
    expect(phone.did).toEqual([]);
    tap(button);
    slippedTap(button);
    expect(phone.did).toEqual([does, does]);
  });

  it('works when a screen reader activates it, also after a drag', () => {
    drawTouchable(show());
    activate(button);
    dragSideways(button);
    activate(button);
    expect(phone.did).toEqual([does, does]);
  });
});

it('takes an agent’s questions step by step on taps, never on a sideways drag', async () => {
  drawTouchable(question(['Deploy?', 'Tell them?']));
  dragSideways('chat-choice-Deploy?-yes');
  tap('chat-question-next');
  await redraw();
  expect(drawn('chat-choice-Tell them?-yes')).toBe(false);
  slippedTap('chat-choice-Deploy?-yes');
  await redraw();
  dragSideways('chat-question-next');
  await redraw();
  expect(drawn('chat-choice-Tell them?-yes')).toBe(false);
  tap('chat-question-next');
  await redraw();
  expect(drawn('chat-choice-Tell them?-yes')).toBe(true);
  dragSideways('chat-choice-Tell them?-yes');
  slippedTap('chat-choice-Tell them?-yes');
  await redraw();
  dragSideways('chat-question-review-0');
  await redraw();
  dragSideways('chat-question-answer');
  expect(phone.did).toEqual([]);
  tap('chat-question-answer');
  expect(phone.did).toEqual(['accept']);
});

it('leaves a sideways drag on an agent’s plan to the plan, whose code and tables scroll', () => {
  drawTouchable(prompt({ plan: '# Plan' }));
  dragSideways('plan');
  expect(phone.did).toEqual([]);
});

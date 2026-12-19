import { createElement, useState, type ComponentProps, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentChatPermission } from '@shared/types/agentChat';
import type { NotifyItem, NotifyRemoteCommand } from '@shared/types/notify';

import { activate, dragSideways, drawn, drawTouchable, finger, slippedTap, tap, touch } from '@/testing/touch';

/** What was sent, by its kind, Approvals' commands whole, and whether the chat box is empty. */
const phone = vi.hoisted(() => ({ did: [] as string[], commands: [] as object[], empty: false }));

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
vi.mock('expo-haptics', () => ({ selectionAsync: () => Promise.resolve(), impactAsync: () => Promise.resolve(), ImpactFeedbackStyle: {}, notificationAsync: () => Promise.resolve(), NotificationFeedbackType: {} }));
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
vi.mock('@/features/approvals/ReplyBox', async () => {
  const react = await import('react');
  const { Pressable } = await import('@/testing/touch');
  return { ReplyBox: ({ testID, canSend, onSend }: { testID: string; canSend: boolean; onSend: () => void }) => react.createElement(Pressable, { testID: `${testID}-send`, disabled: !canSend, onPress: onSend }) };
});
vi.mock('@/features/approvals/ReplyUploads', () => ({ useReplyUploads: () => ({ receipts: [], copying: [] }) }));
vi.mock('@/features/approvals/ReplyVoice', () => ({ useFooterBar: () => undefined, usePicksWithWords: (_card: string, send: (picks: string[], text: string) => void) => (picks: string[]) => send(picks, ''), useWordsFirst: () => (_card: string, then: (words: string) => void) => then(''), useCardVoice: () => ({ phase: 'idle', finishAndSend: () => false }) }));
vi.mock('@/features/allMachines/allMachinesList', () => ({ sinceLabel: () => 'now' }));
vi.mock('@/features/composer/composerDrafts', async () => {
  const { DraftStore } = await import('@/features/composer/draftStore');
  const saved = new Map<string, string>();
  return { composerDraftStore: new DraftStore({ read: key => saved.get(key) ?? '', write: (key, text) => void saved.set(key, text) }) };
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
vi.mock('./hooks', () => {
  const sent = ([command]: [NotifyRemoteCommand]) => { phone.did.push(command.type); phone.commands.push(command); return Promise.resolve(); };
  const useCommand = () => ({ isPending: false, isError: false, mutate: sent, mutateAsync: sent });
  return { useNotifyCommand: useCommand, useMachineNotifyCommand: useCommand, useNotifyShared: () => ({}) };
});
// The chat box's Send is the library's own button; here it is the phone's Pressable, which that draws too.
vi.mock('@assistant-ui/react-native', async () => {
  const react = await import('react');
  const { Pressable } = await import('@/testing/touch');
  const View = ({ children }: { children?: ReactNode }) => react.createElement('RCTView', null, children);
  return {
    AttachmentPrimitive: {},
    ComposerPrimitive: { Root: View, Input: () => null, AddAttachment: () => null, Send: ({ testID, disabled }: { testID: string; disabled: boolean }) => react.createElement(Pressable, { testID, disabled, onPress: () => void phone.did.push('send') }) },
    useAuiState: (read: (state: object) => unknown) => read({ composer: { isEmpty: phone.empty, text: '', attachments: [] } }),
  };
});
vi.mock('@/features/composer/autocorrectPreference', () => ({ useAutocorrectInputProps: () => ({}) }));
vi.mock('@/features/composer/useHardwareKeyboard', () => ({ useHardwareKeyboard: () => ({ hardware: false, inputProps: {} }) }));
const { ApprovalCard, QuestionCard } = await import('@/features/chatTab/ChatTabDock');
const { ChatTabComposer } = await import('@/features/chatTab/ChatTabComposer');
const { DecisionCard, useDecisionAnswer } = await import('@/features/autopilot/DecisionCard');
const { PermissionSheet } = await import('@/features/panes/PermissionSheet');

let asked = 0;
const ask = (more: Partial<NotifyItem> = {}): NotifyItem => ({ id: `q${++asked}`, ui: 'options', title: 'Merge it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Merge' }, { label: 'Wait' }], ...more });
function Decision({ item }: { item: NotifyItem }) {
  return createElement(DecisionCard, { notifyId: item.id, item, variant: 'full', answer: useDecisionAnswer(item.id, item) });
}
const decision = (item: NotifyItem) => createElement(Decision, { item });
const permission = (rawInput: object): AgentChatPermission => ({ id: 'a1', generation: 1, title: 'Run it', toolCall: { rawInput } as AgentChatPermission['toolCall'], options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] });
const prompt = (input: object) => createElement(ApprovalCard, { permission: permission(input), agent: 'Claude', disabled: false, onAnswer: option => void phone.did.push(option) });
const question = (titles: string[]) => createElement(QuestionCard, {
  question: { id: 'f1', generation: 1, message: 'Before I start', schema: { properties: Object.fromEntries(titles.map(title => [title, { title, type: 'string', enum: [`${title}-yes`, `${title}-no`] }])), required: titles } },
  disabled: false, onAnswer: answer => void phone.did.push(answer.action),
});
const secret = { ui: 'secret', choices: undefined, secret: { project: 'web', name: 'API_KEY' } } as const;
/** The chat's box: with words in it, with the agent working on an empty box, or while it records. */
const box = ({ working = false, phase = 'idle' }: { working?: boolean; phase?: 'idle' | 'listening' }) => {
  phone.empty = working;
  const voice: ComponentProps<typeof ChatTabComposer>['voice'] = {
    phase, preview: '', startedAt: 0, loaded: true, available: true, recordingElsewhere: false, host: undefined, error: null, audio: null,
    start: () => Promise.resolve(null), toggle: () => undefined, clearError: () => undefined, hold: () => undefined, release: () => undefined,
    cancel: () => void phone.did.push('cancel'), finish: (send?: boolean) => void phone.did.push(send ? 'send words' : 'keep words'),
  };
  return createElement(ChatTabComposer, {
    agent: 'Claude', placeholder: '', disabled: false, pending: false, working, canStop: true, canAttach: true, canConfigure: true, marks: [], voice,
    onDraft: () => undefined, onCaret: () => undefined, onAttach: () => undefined, onRemoveImage: () => undefined, onSettings: () => undefined, onSubmit: () => undefined, onSetupVoice: () => undefined,
    onStop: () => void phone.did.push('stop'), onVoiceOptions: () => void phone.did.push('voice options'),
  });
};

/** React draws what a press changed one step after it. */
const redraw = () => vi.advanceTimersByTimeAsync(1_000);

beforeEach(() => { vi.useFakeTimers(); phone.did.length = 0; phone.commands.length = 0; });
afterEach(() => vi.useRealTimers());

describe.each([
  { where: 'Allow on an agent’s permission in a chat', button: 'chat-approval-0', show: () => prompt({ command: 'rm -rf build' }), does: 'allow' },
  { where: 'Skip on an agent’s question in a chat', button: 'chat-question-skip', show: () => question(['Deploy?']), does: 'decline' },
  { where: 'Allow on the permission sheet', button: 'permission-allow', show: () => createElement(PermissionSheet, { paneId: 'p1' }), does: 'allow' },
  { where: 'Deny on the permission sheet', button: 'permission-deny', show: () => createElement(PermissionSheet, { paneId: 'p1' }), does: 'deny' },
  { where: 'Decline on Autopilot’s card', button: 'notify-decline', show: () => decision(ask(secret)), does: 'answer' },
  { where: 'Undo on Autopilot’s card', button: 'decision-undo', show: () => decision(ask({ state: 'sent', answerSummary: 'Merge' })), does: 'undo' },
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

it('takes an option and Send on Autopilot’s card by a tap, never by a sideways drag', async () => {
  drawTouchable(decision(ask()));
  dragSideways('notify-choice-0');
  await redraw();
  tap('notify-reply-send');
  expect(phone.did).toEqual([]);
  slippedTap('notify-choice-0');
  await redraw();
  dragSideways('notify-reply-send');
  await redraw();
  expect(phone.did).toEqual([]);
  tap('notify-reply-send');
  expect(phone.did).toEqual(['answer']);
});

it('says which version of the question Autopilot’s card showed', () => {
  drawTouchable(decision(ask({ ...secret, id: 'updated', version: 2 })));
  tap('notify-decline');
  expect(phone.commands).toEqual([{ type: 'answer', id: 'updated', answer: { approved: false }, version: 2 }]);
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

describe.each([
  { where: 'Send', button: 'chat-send', show: () => box({}), does: 'send' },
  { where: 'Stop', button: 'chat-stop', show: () => box({ working: true }), does: 'stop' },
  { where: 'Send while it records', button: 'chat-send', show: () => box({ phase: 'listening' }), does: 'send words' },
])('$where in the chat box', ({ button, show, does }) => {
  it.each([25, 40, 80])('does nothing on a drag of %i points to the left', points => {
    drawTouchable(show());
    finger(button, { x: 360, y: 40 }, { x: 360 - points / 2, y: 40 }, { x: 360 - points, y: 41 });
    expect(phone.did).toEqual([]);
  });

  it.each([{ how: 'a tap', press: tap }, { how: 'a tap that slips a few points', press: slippedTap }, { how: 'a screen reader', press: activate }])('works on $how', ({ press }) => {
    drawTouchable(show());
    press(button);
    expect(phone.did).toEqual([does]);
  });

  it('works on a long press', () => {
    drawTouchable(show());
    touch(button, 'topTouchStart', { x: 360, y: 40 });
    vi.advanceTimersByTime(1_000);
    touch(button, 'topTouchEnd', { x: 360, y: 40 });
    vi.advanceTimersByTime(200);
    expect(phone.did).toEqual([does]);
  });
});

it.each([
  { from: 'Send while it records', to: 'Stop', held: 'chat-send', next: 'chat-stop', before: { working: true, phase: 'listening' }, after: { working: true } },
  { from: 'Stop', to: 'Send while it records', held: 'chat-stop', next: 'chat-send', before: { working: true }, after: { working: true, phase: 'listening' } },
] as const)('presses nothing when $from turns into $to under the finger', async ({ held, next, before, after }) => {
  let swap: () => void = () => undefined;
  const Swapping = () => {
    const [now, change] = useState<Parameters<typeof box>[0]>(before);
    swap = () => change(after);
    return box(now);
  };
  drawTouchable(createElement(Swapping));
  touch(held, 'topTouchStart', { x: 360, y: 40 });
  vi.advanceTimersByTime(60);
  swap();
  await redraw();
  expect(drawn(next)).toBe(true);
  // The phone ends a touch on the view it began on: a button React reused goes by its new name.
  touch(drawn(held) ? held : next, 'topTouchEnd', { x: 360, y: 40 });
  await redraw();
  expect(phone.did).toEqual([]);
});

it('leaves the mic’s long press and a recording’s keys as they were', () => {
  drawTouchable(box({}));
  touch('chat-mic', 'topTouchStart', { x: 300, y: 40 });
  vi.advanceTimersByTime(1_000);
  touch('chat-mic', 'topTouchMove', { x: 260, y: 40 });
  touch('chat-mic', 'topTouchEnd', { x: 260, y: 40 });
  expect(phone.did).toEqual(['voice options']);
  drawTouchable(box({ phase: 'listening' }));
  tap('chat-dictation-keep');
  tap('chat-dictation-cancel');
  expect(phone.did).toEqual(['voice options', 'keep words', 'cancel']);
});

import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { NotifyItem, NotifySharedState } from '@shared/types/notify';

import { NotifySheet } from './NotifySheet';
import { setBoxText } from './replyDrafts';

// Rendered without a native renderer: hooks hold their first value, and each
// React Native or app primitive stays an element whose props can be read.
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useState: <T>(initial: T | (() => T)) => [initial instanceof Function ? initial() : initial, () => undefined],
  useEffect: () => undefined,
  useSyncExternalStore: <T>(_subscribe: unknown, read: () => T) => read(),
}));
vi.mock('react-native', () => ({ Pressable: 'Pressable', View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('expo-haptics', () => ({ notificationAsync: () => Promise.resolve(), NotificationFeedbackType: { Success: 'success' } }));
vi.mock('expo-router', () => ({ router: { back: () => undefined, push: () => undefined } }));
vi.mock('@/auth/hostsStore', () => ({ useHostsStore: (select: (state: { profiles: [] }) => unknown) => select({ profiles: [] }) }));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1' } }) }));
vi.mock('@/features/panes/PaneKit', () => ({ DialogSection: 'DialogSection', DialogSheet: 'DialogSheet', Notice: 'Notice', SheetButton: 'SheetButton' }));
vi.mock('@/theme', () => ({ monoFontFamily: 'Menlo', withAlpha: (color: string) => color, useTheme: () => ({ radius: { lg: 12 }, colors: {}, typography: { footnote: { lineHeight: 16 } }, uiScale: 1 }) }));
vi.mock('@/ui', () => ({ Icon: 'Icon', Skeleton: 'Skeleton', SkeletonSwap: 'SkeletonSwap', Text: 'Text', TextField: 'TextField' }));
vi.mock('@/features/controller/Focusable', () => ({ Focusable: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/features/approvals/ReplyBox', () => ({ ReplyBox: 'ReplyBox' }));
const phone = vi.hoisted((): { copies: { state: string }[]; phase: string; finishAndSend: () => boolean; deliver: () => void } => ({ copies: [], phase: 'idle', finishAndSend: () => false, deliver: () => undefined }));
vi.mock('@/features/approvals/ReplyUploads', () => ({ useReplyUploads: () => ({ receipts: phone.copies, copying: phone.copies.filter(copy => copy.state !== 'done' && copy.state !== 'failed') }) }));
vi.mock('@/features/approvals/ReplyVoice', () => ({
  useCardVoice: (_card: string, _boxes: string[], deliver: () => void) => {
    phone.deliver = deliver;
    return { phase: phone.phase, finishAndSend: () => phone.finishAndSend() };
  },
}));
// The phone's saved drafts, in memory.
vi.mock('@/features/composer/composerDrafts', async () => {
  const { DraftStore } = await import('@/features/composer/draftStore');
  const saved = new Map<string, string>();
  return { composerDraftStore: new DraftStore({ read: key => saved.get(key) ?? '', write: (key, text) => void saved.set(key, text) }) };
});

const { shared, command } = vi.hoisted(() => {
  const secret: NotifyItem = {
    id: 'q-secret', ui: 'secret', title: 'Stripe test secret key', state: 'waiting', createdAt: 1_000,
    source: { paneId: 'pane-1', name: 'auth-refactor', agent: 'Claude' },
    secret: { project: 'stripe', name: 'STRIPE_SECRET_KEY' },
  };
  const trains: NotifyItem = {
    id: 'q-trains', ui: 'options', title: 'Turn on trains?', state: 'waiting', createdAt: 2_000,
    source: { paneId: 'pane-1', name: 'doozy-overhaul', agent: 'Claude' },
    choices: [{ label: 'Yes, turn it on', was: 'Yes' }, { label: 'No' }],
    version: 2, readyAgain: 3_000,
    revision: { asked: 'Can it be undone?', whatChanged: ['Added an undo step'], by: 'doozy-overhaul', at: 3_000 },
  };
  const both: NotifyItem = {
    id: 'q-both', ui: 'options', title: 'Set up trains', state: 'waiting', createdAt: 2_500,
    source: { paneId: 'pane-1', name: 'doozy-overhaul', agent: 'Claude' },
    questions: [{ title: 'Turn it on?', why: 'Trains cost money while on.', choices: [{ label: 'Yes' }, { label: 'No', recommended: true }] }, { title: 'How many?', choices: [{ label: 'One train' }] }],
    reply: { id: 'r1', text: 'Why one?', at: 2_600, state: 'question', reader: { kind: 'asker', name: 'Doozy' } },
  };
  // A loop's next run refreshed its own card: no question of the person's to quote.
  const refreshed: NotifyItem = { ...trains, id: 'q-loop', title: '5 new deals', revision: { asked: '', whatChanged: ['Two more deals'], by: 'deal-watch', at: 3_000 } };
  const lease: NotifyItem = {
    id: 'q-lease', ui: 'approve', title: 'Lease Stripe keys', state: 'waiting', createdAt: 4_000,
    source: { paneId: 'pane-1', name: 'auth-refactor', agent: 'Claude' },
    lease: { project: 'stripe', names: ['STRIPE_KEY'], references: { STRIPE_KEY: 'op://Dev/Stripe/key' }, lengthMs: 86_400_000, machine: 'devbox', memoryOnly: true },
    leaseError: '1Password is locked.',
  };
  const words: NotifyItem = {
    id: 'q-words', ui: 'options', title: 'Email the print shop?', state: 'waiting', createdAt: 5_000,
    source: { paneId: 'pane-1', name: 'labels', agent: 'Claude' },
    choices: [{ label: 'Send it', recommended: true }, { label: 'Change something', needsText: true }],
  };
  const shared: NotifySharedState = { machine: 'Work Mac', epoch: 'e1', revision: 1, enabled: true, queue: ['q-secret', 'q-trains', 'q-both', 'q-loop', 'q-lease'], hidden: [], items: [secret, trains, both, refreshed, lease, words] };
  return { shared, command: { isPending: false, isError: false, mutate: vi.fn(), mutateAsync: vi.fn(() => Promise.resolve()) } };
});
vi.mock('./hooks', () => ({
  useNotifyShared: () => ({ data: shared, isPending: false, isError: false }),
  useMachineNotifyShared: () => ({ data: undefined, isPending: false, isError: false }),
  useNotifyCommand: () => command,
  useMachineNotifyCommand: () => command,
}));

type Props = Record<string, unknown>;

/** Every host element in the tree, with function components called through. */
function elements(node: ReactNode | unknown, found: ReactElement<Props>[] = []): ReactElement<Props>[] {
  if (Array.isArray(node)) node.forEach(child => elements(child, found));
  if (!isValidElement<Props>(node)) return found;
  if (typeof node.type === 'function') return elements((node.type as (props: Props) => ReactNode)(node.props), found);
  found.push(node);
  Object.values(node.props).forEach(value => elements(value, found));
  return found;
}

describe('NotifySheet', () => {
  it('asks for a secret in a secure field, and sends a multi-line value to the computer', () => {
    const tree = elements(createElement(NotifySheet, { notifyId: 'q-secret' }));
    const field = tree.find(element => element.props.testID === 'notify-secret');
    expect(field?.type).toBe('TextField');
    expect(field?.props.secureTextEntry).toBe(true);
    expect(field?.props.multiline).toBeUndefined();
    expect(tree.find(element => element.props.testID === 'notify-secret-one-line')?.props.children)
      .toBe('Takes one line. Answer a multi-line value, such as a PEM key, on your computer.');
  });
});

describe('NotifySheet lease cards', () => {
  const tree = () => elements(createElement(NotifySheet, { notifyId: 'q-lease' }));
  const byId = (testID: string) => tree().find(element => element.props.testID === testID);

  it('lists each name with its reference, where and how long, and why the last try failed', () => {
    expect(byId('notify-lease-row-STRIPE_KEY')?.props.children).toBe('STRIPE_KEY  op://Dev/Stripe/key');
    expect(byId('notify-lease-on')?.props.children).toBe('On: devbox · 24 hours');
    expect(byId('notify-lease-memory-only')?.props.children).toBe('Held in memory only on devbox');
    expect(byId('notify-lease-error')?.props.children).toBe('1Password is locked.');
  });

  it('sends Approve to the computer and keeps Decline', () => {
    command.mutateAsync.mockClear();
    expect(byId('notify-approve')).toBeUndefined();
    expect(byId('notify-lease-approve-elsewhere')?.props.children).toBe('Approve on your computer: 1Password asks there.');
    (byId('notify-deny')?.props.onPress as () => void)();
    expect(command.mutateAsync).toHaveBeenCalledWith([{ type: 'answer', id: 'q-lease', answer: { approved: false }, version: 1 }]);
  });
});

describe('NotifySheet replies (P7)', () => {
  const byId = (tree: ReactElement<Props>[], testID: string) => tree.filter(element => element.props.testID === testID);
  const text = (element: ReactElement<Props> | undefined) => element?.props.children;

  it('shows a revised approval’s What changed and "Updated · ready again", and marks a reworded choice', () => {
    const tree = elements(createElement(NotifySheet, { notifyId: 'q-trains' }));
    expect(text(byId(tree, 'notify-reply-state')[0])).toBe('Updated · ready again');
    expect(text(byId(tree, 'notify-revision-asked')[0])).toBe('You asked: “Can it be undone?”');
    expect(byId(tree, 'notify-revision-line').map(text)).toEqual(['• Added an undo step']);
    expect(tree.some(element => element.props.children === 'Reworded, was “Yes”')).toBe(true);
  });

  it('shows an update that answers no question without "You asked"', () => {
    const tree = elements(createElement(NotifySheet, { notifyId: 'q-loop' }));
    expect(byId(tree, 'notify-revision-asked')).toEqual([]);
    expect(byId(tree, 'notify-revision-line').map(text)).toEqual(['• Two more deals']);
  });

  it('picks a tapped option without sending it, sends it with Send, and forgets it once the computer took it', async () => {
    command.mutateAsync.mockClear();
    const sheet = () => elements(createElement(NotifySheet, { notifyId: 'q-trains' }));
    const press = (testID: string) => (byId(sheet(), testID)[0]?.props.onPress as () => void)();
    const picked = () => byId(sheet(), 'notify-choice-0')[0]?.props.accessibilityState;
    const replyBox = () => byId(sheet(), 'notify-reply')[0];
    expect(replyBox()?.props.canSend).toBe(false);
    press('notify-choice-0');
    expect(command.mutateAsync).not.toHaveBeenCalled();
    expect(picked()).toEqual({ checked: true, disabled: false });
    expect(replyBox()?.props.canSend).toBe(true);
    (replyBox()?.props.onSend as () => void)();
    // q-trains is at its second version: the answer says which one the sheet showed.
    expect(command.mutateAsync).toHaveBeenCalledWith([{ type: 'answer', id: 'q-trains', answer: { picks: ['Yes, turn it on'] }, version: 2 }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(picked()).toEqual({ checked: false, disabled: false });
  });

  it('opens a picked option’s own box when it needs words, and holds Send until there are some', () => {
    const sheet = () => elements(createElement(NotifySheet, { notifyId: 'q-words' }));
    expect(byId(sheet(), 'notify-words-0')).toEqual([]);
    (byId(sheet(), 'notify-choice-1')[0]?.props.onPress as () => void)();
    const box = byId(sheet(), 'notify-words-0')[0];
    expect(box?.props).toMatchObject({ label: 'Change something', canSend: false });
    setBoxText(box?.props.card as string, box?.props.box as string, 'Say by Friday');
    expect(byId(sheet(), 'notify-words-0')[0]?.props.canSend).toBe(true);
  });

  it('holds every Send while a file is copying, and sends once a dictation’s words are in', () => {
    command.mutateAsync.mockClear();
    const sheet = () => elements(createElement(NotifySheet, { notifyId: 'q-words' }));
    const box = () => byId(sheet(), 'notify-words-0')[0];
    const pick = byId(sheet(), 'notify-choice-1')[0]?.props;
    if (!(pick?.accessibilityState as { checked: boolean }).checked) (pick?.onPress as () => void)();
    const { card, box: name } = box()?.props as { card: string; box: string };
    setBoxText(card, name, 'Say by Friday');

    // A file added in the reply box is still copying: the option's own Send waits too.
    phone.copies = [{ state: 'copying' }];
    expect(box()?.props.canSend).toBe(false);
    (box()?.props.onSend as () => void)();
    expect(command.mutateAsync).not.toHaveBeenCalled();

    // The reply box is dictating: Send in the option's box waits for those words, then sends once.
    phone.copies = [];
    phone.phase = 'listening';
    phone.finishAndSend = () => true;
    (box()?.props.onSend as () => void)();
    expect(command.mutateAsync).not.toHaveBeenCalled();
    setBoxText(card, 'reply', 'and copy Sam');
    phone.deliver();
    expect(command.mutateAsync).toHaveBeenCalledTimes(1);
    expect(command.mutateAsync).toHaveBeenCalledWith([{ type: 'answer', id: 'q-words', answer: { picks: ['Change something'], text: 'Say by Friday\nand copy Sam' }, version: 1 }]);
    phone.phase = 'idle';
    phone.finishAndSend = () => false;
  });

  it('shows each of several questions with its choices, and how the last reply was taken', () => {
    const tree = elements(createElement(NotifySheet, { notifyId: 'q-both' }));
    expect(byId(tree, 'notify-question-0')).toHaveLength(1);
    expect(byId(tree, 'notify-question-1')).toHaveLength(1);
    expect(byId(tree, 'notify-choice-0-1')).toHaveLength(1);
    expect(text(byId(tree, 'notify-reply-state')[0])).toBe('Doozy is getting more context');
    expect(text(byId(tree, 'notify-reply-detail')[0])).toBe('You wrote: “Why one?”');
    // Each question's why sits under it; a question without one shows none.
    expect(text(byId(tree, 'notify-question-why-0')[0])).toBe('Trains cost money while on.');
    expect(byId(tree, 'notify-question-why-1')).toHaveLength(0);
    // Nothing starts picked, recommended or not, so Send waits.
    expect(byId(tree, 'notify-choice-0-1')[0]?.props.accessibilityState).toEqual({ checked: false, disabled: false });
    expect(byId(tree, 'notify-reply')[0]?.props.canSend).toBe(false);
  });
});

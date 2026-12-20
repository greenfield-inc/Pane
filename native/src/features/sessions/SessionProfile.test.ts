import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { draw, miniReact, textOf } from '@/testing/miniReact';

const computer = vi.hoisted(() => ({
  readOnly: false,
  /** The chat on screen has its messages. */
  read: true,
  answers: {} as Record<string, unknown>,
  asked: new Set<string>(),
  activity: undefined as object[] | undefined,
  controls: undefined as object[] | undefined,
}));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ View: 'View', Pressable: 'Pressable', StyleSheet: { create: <T>(styles: T) => styles }, useWindowDimensions: () => ({ width: 402, height: 874 }) }));
vi.mock('expo-haptics', () => ({ impactAsync: () => Promise.resolve(), ImpactFeedbackStyle: {} }));
vi.mock('@/daemon', () => ({
  useDaemon: () => ({ client: {}, profile: { id: 'h', label: 'studio-mac' } }),
  useReadOnlyHost: () => computer.readOnly,
  useInvokeQuery: (channel: string, _args: unknown[], { enabled }: { enabled: boolean }) => {
    if (enabled) computer.asked.add(channel);
    return { data: enabled ? computer.answers[channel] : undefined };
  },
}));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {}, uiScale: 1 }) }));
vi.mock('@/ui', () => ({ Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('../chatTab/useChatTab', () => ({ chatTabViewerFor: () => ({ viewer: { subscribe: () => () => undefined, snapshot: () => ({ transcript: computer.read ? {} : undefined, view: { controls: computer.controls } }) } }) }));
vi.mock('../home/SessionRows', () => ({ WorkingRing: 'WorkingRing' }));
vi.mock('../layout/FloatingCard', () => ({ FloatingCard: ({ visible, children }: { visible: boolean; children: ReactNode }) => (visible ? children : null) }));
vi.mock('../newSession/NewParts', () => ({ useLargeText: () => false }));
vi.mock('../newSession/ProfileAvatar', () => ({ ProfileAvatar: 'ProfileAvatar' }));
vi.mock('./hooks', () => ({ useSessionActivity: () => ({ data: computer.activity }) }));
const { ProfileButton, ProfileCard, useSessionFace } = await import('./SessionProfile');

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>';
// SAFETY: the fields the button and its card read.
const session = { id: 's1', name: 'Spring sale', agent: 'claude', agentProfile: { ref: 'studio/lead', hash: 'h' } } as Parameters<typeof ProfileCard>[0]['session'];
const chat = { id: 'c1', sessionId: 'p1', type: 'chat', title: 'Claude', state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } } as const;
const option = (category: string, name: string) => ({ id: category, name: category, category, type: 'select', currentValue: name, options: [{ value: name, name }] });
const face = (opened = true, of = session) => miniReact.render(miniReact.create(), () => useSessionFace(of, opened, chat));
const card = (of = session) => textOf(draw(createElement(ProfileCard, { visible: true, onClose: () => undefined, place: {}, width: 300, face: face(true, of)!, session: of, chat })).filter(node => node.type === 'Text').map(node => node.props.children as ReactNode).map(words => `${textOf(words)}|`));

beforeEach(() => {
  computer.asked.clear();
  Object.assign(computer, {
    readOnly: false, read: true, activity: [{ sessionId: 's1', state: 'working', workingPanes: 0 }], controls: [option('model', 'Opus 5.5'), option('thought_level', 'High')],
    answers: {
      'chat-tab:profiles': { profiles: [{ ref: 'studio/lead', plugin: 'studio', version: '1', harness: 'claude', hidden: false, title: 'Launch Lead', description: 'Plans a launch.' }] },
      'profiles:photos': { profiles: { 'studio/lead': `data:image/svg+xml;base64,${btoa(SVG)}` } },
    },
  });
});

describe('reading who the Session is with', () => {
  it('has their picture and title once the chat has its messages', () => {
    expect(face()).toMatchObject({ name: 'Launch Lead', picture: SVG });
  });

  it.each([
    { when: 'the Session is still opening', set: {}, opened: false },
    { when: 'the chat’s messages are on their way', set: { read: false }, opened: true },
    { when: 'the phone is Read only', set: { readOnly: true }, opened: true },
  ])('asks the computer for nothing while $when, and still says who', ({ set, opened }) => {
    Object.assign(computer, set);
    expect(face(opened)).toMatchObject({ profileRef: 'studio/lead', name: 'Studio lead', picture: undefined });
    expect([...computer.asked]).toEqual([]);
  });

  it('asks for nothing for an agent on its own', () => {
    expect(face(true, { ...session, agentProfile: undefined })).toEqual({ agent: 'claude', name: 'Claude', picture: undefined });
    expect([...computer.asked]).toEqual([]);
  });
});

describe('the card', () => {
  it('says who, whether it works, what for, the Session, agent and model, and computer', () => {
    expect(card()).toBe('Launch Lead|Working|Plans a launch.|Session|Spring sale|Agent|Claude · Opus 5.5 · High|Computer|studio-mac|');
  });

  it('leaves out what an older computer or a Read only phone doesn’t have', () => {
    Object.assign(computer, { readOnly: true, activity: undefined, controls: undefined });
    expect(card()).toBe('Studio lead|Session|Spring sale|Agent|Claude|Computer|studio-mac|');
  });

  it('has no description for an agent on its own', () => {
    computer.activity = [];
    expect(card({ ...session, agentProfile: undefined })).toBe('Claude|Idle|Session|Spring sale|Agent|Claude · Opus 5.5 · High|Computer|studio-mac|');
  });
});

describe('the button, to VoiceOver', () => {
  it('says who it is and what waits, that a tap opens the menu, and opens the card without a hold', () => {
    const onAbout = vi.fn();
    const [button] = draw(createElement(ProfileButton, { face: face()!, testID: 'b', waiting: 3, onPress: () => undefined, onAbout }));
    expect(button.props).toMatchObject({ accessibilityLabel: 'Launch Lead, 3 waiting', accessibilityHint: 'Opens the Session’s menu', accessibilityActions: [{ name: 'about', label: 'About Launch Lead' }] });
    // SAFETY: the handler above.
    (button.props.onAccessibilityAction as (event: object) => void)({ nativeEvent: { actionName: 'about' } });
    expect(onAbout).toHaveBeenCalledOnce();
  });
});

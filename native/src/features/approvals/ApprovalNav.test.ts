import { createElement, isValidElement, type ReactElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { draw } from '@/testing/miniReact';

const phone = vi.hoisted(() => ({ keyboard: 0 }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ Pressable: 'Pressable', ScrollView: 'ScrollView', View: 'View', useWindowDimensions: () => ({ height: 678 }), StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 } }));
vi.mock('expo-router', () => ({ useNavigation: () => ({ getState: () => ({ routes: [{ key: 'home', name: 'index' }, { key: 'here', name: 'approval' }] }) }), useRoute: () => ({ key: 'here' }) }));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {} }), withAlpha: (color: string) => color }));
vi.mock('@/ui', () => ({ Glass: 'Glass', Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('@/features/app/goBack', () => ({ goBack: () => undefined }));
vi.mock('@/features/controller/Focusable', () => ({ Focusable: 'Focusable' }));
vi.mock('@/features/notify/hooks', () => ({ useNotifyShared: () => ({}) }));
vi.mock('@/features/layout/useKeyboardEnd', () => ({ useKeyboardEnd: () => phone.keyboard }));
vi.mock('@/features/layout/wideLayout', () => ({ useShowsBack: () => true }));
vi.mock('@/features/layout/ControlStrip', () => ({ ControlStrip: 'ControlStrip', StripBack: 'StripBack', StripButton: 'StripButton', useControlStrip: () => true }));
vi.mock('@/features/sessions/SessionProfile', () => ({ ProfileButton: () => null }));
vi.mock('@/features/duo/duoStore', () => ({}));
vi.mock('./ReplyVoice', () => ({ useFooterBar: () => undefined }));

const { ApprovalStrip } = await import('./ApprovalNav');
const { approvalViews, StripThumb } = await import('@/features/duo/ThumbRail');

const item: NotifyItem = { id: 'q1', ui: 'options', title: 'Ship it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Ship' }, { label: 'Wait' }] };
const strip = (shown = item) => {
  const drawn = draw(createElement(ApprovalStrip, { testID: 'approval-back', low: true, parts: approvalViews(shown, 'files', () => undefined) }));
  const { group = [], more } = drawn.find(element => element.type === 'ControlStrip' as never)?.props as { group?: ReactElement[]; more?: ReactElement };
  return { group: group.filter(isValidElement), more };
};

beforeEach(() => { phone.keyboard = 0; });

it('stacks the approval’s parts over Back, the open one marked', () => {
  const { group, more } = strip();
  expect(more).toBeUndefined();
  expect(group.at(-1)?.type).toBe('StripBack');
  const buttons = group.slice(0, -1).map(element => StripThumb(element.props as Parameters<typeof StripThumb>[0]).props);
  expect(buttons.map(({ testID, label, badge, on }) => ({ testID, label, badge, on }))).toEqual([
    { testID: 'approval-part-questions', label: 'Questions, 1 question', badge: '1', on: false },
    { testID: 'approval-part-files', label: 'Files', badge: undefined, on: true },
    { testID: 'approval-part-explainer', label: 'Explainer', badge: undefined, on: false },
    { testID: 'approval-part-activity', label: 'Activity, 1 entry', badge: '1', on: false },
  ]);
});

it('leaves out the Explainer of an approval from another computer, which has none here', () => {
  expect(strip({ ...item, machineId: 'other' }).group.map(element => element.key)).toEqual(['questions', 'files', 'activity', null]);
});

it('keeps Back alone while the keyboard is up: the strip puts a group away', () => {
  phone.keyboard = 300;
  const { group, more } = strip();
  expect(group).toEqual([]);
  expect(more?.type).toBe('StripBack');
});

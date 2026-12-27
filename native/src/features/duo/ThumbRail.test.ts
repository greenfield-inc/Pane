import { createElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { draw } from '@/testing/miniReact';

import { back, DUO_START, openApproval, openFile, openRef, openTabBeside, toggleFull, type DuoState } from './duoSteps';

const item: NotifyItem = { id: 'q1', ui: 'options', title: 'Ship it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' }, choices: [{ label: 'Ship' }] };
const rail = vi.hoisted(() => ({ duo: {} as object, session: null as object | null, tab: null as object | null }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
// The unfolded Duo on its side is 669 pt tall.
vi.mock('react-native', () => ({ Pressable: 'Pressable', ScrollView: 'ScrollView', View: 'View', useWindowDimensions: () => ({ height: 669 }), StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {} } }));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {} }), withAlpha: () => '' }));
vi.mock('@/ui', () => ({ Glass: 'Glass', Icon: 'Icon', Text: 'Text', pressedOpacity: () => 1 }));
vi.mock('@/features/layout/ControlStrip', () => ({}));
vi.mock('@/features/notify/hooks', () => ({ useNotifyShared: () => ({ data: { items: [item] } }) }));
vi.mock('@/features/sessions/SessionProfile', () => ({ ProfileButton: 'ProfileButton' }));
vi.mock('./duoStore', () => ({
  useDuo: () => rail.duo,
  useSessionThumbs: () => rail.session,
  useRightTab: () => rail.tab,
  duoLeave: () => undefined,
}));

const { ThumbRail } = await import('./ThumbRail');

const go = (...steps: ((state: DuoState) => DuoState)[]) => { rail.duo = { ...steps.reduce((state, step) => step(state), DUO_START), go: () => undefined }; };
/** The bottom capsule's buttons, top to bottom, and whether any of them scroll. */
const bottom = () => {
  const drawn = draw(createElement(ThumbRail, { inset: 84 }));
  const capsules = drawn.filter(element => element.props.testID === 'duo-thumbs');
  const inside = draw(capsules.at(-1));
  return { labels: inside.filter(element => element.type === 'Pressable' as never).map(element => element.props.accessibilityLabel), scrolls: inside.some(element => element.type === 'ScrollView' as never) };
};
const session = (tabs: boolean) => ({ sessionId: 's', views: ['chat'], files: 3, waiting: 0, agentOnPage: false, openTabs: tabs ? () => undefined : null });
const approval = (state: DuoState) => openApproval(state, 'q1');
const chatFile = (state: DuoState) => openFile(state, { sessionId: 's' } as never, 'notes.md');
const VIEWS = ['Chat', 'Page', 'Approvals', 'Files, 3 files'];

beforeEach(() => { rail.session = session(false); rail.tab = null; });

it('has Full screen right above an approval’s way back, all without scrolling, and one way back in full screen', () => {
  go(approval);
  expect(bottom().labels.slice(-2)).toEqual(['Full screen', 'Close']);
  expect(bottom()).toMatchObject({ labels: { length: 6 }, scrolls: false });
  go(approval, toggleFull);
  expect(bottom().labels.filter(label => label === 'Full screen')).toEqual([]);
  expect(bottom().labels.at(-1)).toBe('Back to the split view');
  // A file beside a full-screen approval has nothing to grow into.
  go(approval, toggleFull, state => openRef(state, 'q1', 'page'));
  expect(bottom().labels.at(-1)).toBe('Close the file');
  expect(bottom().labels).not.toContain('Full screen');
});

it('has Full screen under the views beside a file from the chat, and its way back alone in full screen', () => {
  go(chatFile);
  expect(bottom().labels).toEqual([...VIEWS, 'Full screen']);
  go(chatFile, toggleFull);
  expect(bottom().labels).toEqual(['Back to the split view']);
  go(chatFile, toggleFull, back);
  expect(bottom().labels).toEqual([...VIEWS, 'Full screen']);
});

it('has a right tab’s Full screen and its way back in one place, with the tab switcher above too', () => {
  rail.session = session(true);
  go(openTabBeside);
  rail.tab = { expanded: false, toggleFull: () => undefined };
  expect(bottom()).toEqual({ labels: [...VIEWS, 'Full screen'], scrolls: false });
  rail.tab = { expanded: true, toggleFull: () => undefined };
  expect(bottom()).toEqual({ labels: [...VIEWS, 'Back to the split view'], scrolls: false });
  // A Pane outside a Session has no other thumb buttons.
  rail.session = null;
  expect(bottom().labels).toEqual(['Back to the split view']);
});

it('scrolls the parts and never Full screen or the way back when even touching buttons don’t fit', () => {
  rail.session = session(true);
  go(approval);
  const scrolled = draw(createElement(ThumbRail, { inset: 84 })).filter(element => element.type === 'ScrollView' as never).flatMap(element => draw(element.props.children as never)).map(element => element.props.accessibilityLabel);
  expect(bottom().scrolls).toBe(true);
  expect(scrolled).toContain('Files');
  expect(scrolled).not.toContain('Full screen');
  expect(scrolled).not.toContain('Close');
});

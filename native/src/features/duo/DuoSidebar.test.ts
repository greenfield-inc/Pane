import { createContext, createElement, use, useImperativeHandle, useLayoutEffect, type ReactElement, type ReactNode, type Ref } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { MachineFeed } from '@/features/allMachines/allMachinesList';
import { loadFabric } from '@/testing/fabric';

type Handler = (event: { absoluteX: number; absoluteY: number }, success?: boolean) => void;
type Gesture = Partial<Record<'start' | 'update' | 'end' | 'finalize', Handler>>;
interface Button { accessibilityLabel?: string; accessibilityState?: { selected?: boolean }; onPress(): void }

const app = vi.hoisted(() => ({
  /** What is on screen to press, with the drag around it. */
  buttons: new Map<string, { props: unknown; gesture: unknown }>(),
  feeds: [] as unknown[],
  groups: [] as { id: string; name: string }[],
  enabled: true,
  invoked: [] as unknown[],
  pushed: [] as unknown[],
  opened: [] as unknown[],
  toasts: [] as { message: string; action: { onPress(): void } }[],
}));

vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('react-native', () => {
  const InButton = createContext('');
  return {
    View: ({ ref, children }: { ref?: Ref<object>; children?: ReactNode }) => {
      const button = use(InButton);
      // The tiles stand side by side at the top, 68 pt each.
      const at = ['group-tile-all', 'group-tile-Shop', 'group-tile-Site'].indexOf(button);
      useImperativeHandle(ref, () => ({ measureInWindow: (done: (...box: number[]) => void) => done(at * 68, 60, 48, 48) }));
      return createElement('RCTView', null, children);
    },
    Pressable: ({ testID, children, ...props }: { testID: string; children?: ReactNode }) => {
      const gesture = use(Drag);
      useLayoutEffect(() => {
        app.buttons.set(testID, { props, gesture });
        return () => { app.buttons.delete(testID); };
      });
      return createElement(InButton, { value: testID }, children);
    },
    ScrollView: ({ children }: { children?: ReactNode }) => children,
    TextInput: () => null,
    StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 },
  };
});
const Drag = createContext<Gesture | null>(null);
vi.mock('react-native-gesture-handler', () => ({
  Gesture: { Pan: () => {
    const heard: Gesture = {};
    const on = (name: keyof Gesture) => (handler: Handler) => { heard[name] = handler; return pan; };
    const pan: object = { heard, enabled: () => pan, activateAfterLongPress: () => pan, onStart: on('start'), onUpdate: on('update'), onEnd: on('end'), onFinalize: on('finalize') };
    return pan;
  } },
  GestureDetector: ({ gesture, children }: { gesture: { heard: Gesture }; children: ReactNode }) => createElement(Drag, { value: gesture.heard }, children),
}));
vi.mock('react-native-reanimated', async () => {
  const { useRef } = await import('react');
  return {
    // The lifted copy of a dragged row isn't one to press.
    default: { View: ({ testID, children }: { testID?: string; children?: ReactNode }) => (testID === 'session-lifted' ? null : children) },
    makeMutable: <T>(value: T) => ({ value }),
    measure: () => ({ height: 44, pageX: 0, pageY: 200, width: 296 }),
    useAnimatedRef: () => useRef(null),
    useAnimatedStyle: () => ({}),
    useSharedValue: <T>(value: T) => useRef({ value }).current,
    withTiming: (to: number) => to,
  };
});
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (run: (...args: unknown[]) => void, ...args: unknown[]) => run(...args) }));
vi.mock('@legendapp/list/react-native', () => ({
  LegendList: ({ data, renderItem, keyExtractor, ListFooterComponent }: { data: unknown[]; renderItem: (row: { item: unknown }) => ReactElement; keyExtractor: (item: unknown) => string; ListFooterComponent: ReactNode }) =>
    [...data.map(item => createElement(Drag, { key: keyExtractor(item), value: null }, renderItem({ item }))), createElement(Drag, { key: 'footer', value: null }, ListFooterComponent)],
}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ cancelQueries: async () => undefined, setQueryData: () => undefined, getQueryData: () => undefined, invalidateQueries: async () => undefined }) }));
vi.mock('expo-router', () => ({ router: { push: (href: unknown) => app.pushed.push(href) } }));
vi.mock('expo-haptics', () => ({ impactAsync: async () => undefined, ImpactFeedbackStyle: {} }));
vi.mock('@/auth/secureStore', () => ({ secureStore: { getItem: async () => null, setItem: async () => undefined } }));
vi.mock('@/daemon', () => ({
  useDaemonEvent: () => undefined,
  useDaemonQueryKey: (channel: string) => [channel],
  useInvokeQuery: (channel: string) => ({ data: channel === 'session-groups:list' ? app.groups : channel === 'orchestration-sessions:list' ? { sessions: [{ id: 'checkout', groupId: 'shop' }] } : app.enabled, isSuccess: true, isPending: false }),
  useInvokeMutation: (channel: string) => ({ mutateAsync: async (args: unknown) => { app.invoked.push([channel, args]); } }),
}));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {}, machine: ['blue'], radius: {}, uiScale: 1 }), withAlpha: () => '' }));
vi.mock('@/ui', () => ({ Icon: () => null, Text: () => null, pressedOpacity: () => 1, toastFailure: vi.fn(), useKeyboardHeight: () => ({ value: 0 }) }));
vi.mock('@/ui/toast', () => ({ showToast: (toast: { message: string; action: { onPress(): void } }) => { app.toasts.push(toast); } }));
vi.mock('@/features/sessionGroups/GroupIcon', () => ({ GroupIcon: () => null }));
vi.mock('@/features/allMachines/AllMachinesRows', () => ({ offlineAlert: () => () => undefined }));
vi.mock('@/features/approvals/useSessionTodoScope', () => ({ useTodosRead: () => undefined }));
vi.mock('@/features/home/SessionRows', () => ({ WorkingRing: () => null }));
vi.mock('@/features/home/useBoard', () => ({ useBoard: () => ({ archiving: { hidden: new Set() } }) }));
vi.mock('@/features/home/useHomeData', () => ({ useHomeFeeds: () => ({ feeds: app.feeds, all: true, chipMachines: [], here: { profile: { id: 'studio', label: 'Studio' } } }) }));
vi.mock('@/features/layout/wideLayout', () => ({
  screenId: () => undefined,
  useOpenFromHome: () => (href: unknown) => app.opened.push(href),
  useWideLayout: (read: (state: object) => unknown) => read({ open: null, setSearching: () => undefined }),
}));
vi.mock('@/features/panes/usePaneActions', () => ({ usePaneActions: () => ({}) }));
vi.mock('@/features/remoteScreen/ScreenButton', () => ({ ScreenButton: () => null }));
vi.mock('@/features/sessions/hooks', () => ({ useReorderSessions: () => async (ids: string[]) => { app.invoked.push(['reorder', ids]); return { saved: Promise.resolve() }; } }));
vi.mock('@/features/sessions/useReadAhead', () => ({ useReadAhead: () => undefined }));

const phone = loadFabric({ measure: () => done => done(0, 0, 0, 0, 0, 0) });
const { DuoSidebar } = await import('./DuoSidebar');
const { useDuo } = await import('./duoStore');
const { useGroupView, useShowTileOf } = await import('@/features/sessionGroups/hooks');
const { useSidebarSections } = await import('@/features/panes/sidebarSections');
const { useHomeView } = await import('@/features/home/homeView');

const session = (id: string, extra: object = {}) => ({ id, name: id, internalSessionId: id, createdAt: '2026-12-16T10:00:00Z', updatedAt: '2026-12-16T10:00:00Z', associations: [], ...extra });
// SAFETY: the sidebar reads only these of a machine's fields.
const feed = (key: string, sessions: object[], asks: string[] = []) => ({ key, name: key, snapshot: {
  projects: [], sessions,
  notify: { machine: key, epoch: 'e', revision: 1, enabled: true, queue: [], hidden: [], items: asks.map(id => ({ id: `ask-${id}`, title: 'Ship it?', createdAt: 1, ui: 'approve', state: 'waiting', source: { name: 'agent', session: { id, name: id } } })) },
} }) as unknown as MachineFeed;
const snooze = { until: '2026-12-18T17:00:00Z', at: '2026-12-16T10:00:00Z' };

const settle = () => new Promise(done => { setTimeout(done, 20); });
const show = async (peek = false) => {
  phone.render(createElement(DuoSidebar, { peek }), 1, null, false);
  await settle();
};
const shown = (prefix: string) => [...app.buttons.keys()].filter(id => id.startsWith(prefix)).map(id => id.slice(prefix.length)).sort();
// SAFETY: every Pressable the sidebar draws has these.
const button = (id: string) => app.buttons.get(id)!.props as Button;
const press = async (id: string) => {
  button(id).onPress();
  await settle();
};
/** Holds a Session, moves it to a point on screen and lets go. */
const drag = async (id: string, x: number, y: number) => {
  // SAFETY: what the gesture mock recorded.
  const held = () => app.buttons.get(`duo-session-${id}`)!.gesture as Required<Gesture>;
  held().start({ absoluteX: 40, absoluteY: 220 });
  held().update({ absoluteX: x, absoluteY: y });
  await settle();
  held().end({ absoluteX: x, absoluteY: y }, true);
  await settle();
};

beforeEach(() => {
  app.feeds = [
    feed('studio', [session('banner', { isPinned: true, groupId: 'shop' }), session('checkout', { groupId: 'shop' }), session('prices', { groupId: 'shop' }), session('docs'), session('refunds', { groupId: 'shop', snooze })], ['checkout']),
    feed('mini', [session('stock', { groupId: 'shop' }), session('notes')]),
  ];
  app.groups = [{ id: 'shop', name: 'Shop' }, { id: 'site', name: 'Site' }];
  app.enabled = true;
  app.invoked = [];
  app.pushed = [];
  app.opened = [];
  app.toasts = [];
  useSidebarSections.setState(state => ({ expanded: { ...state.expanded, inGroups: false } }));
  useGroupView.setState({ chosen: null });
  useHomeView.setState({ query: '', filter: 'all' });
});
afterEach(() => phone.render(null, 1, null, false));

it('lists every computer’s Sessions in the group a tap picks, and starts a new one there', async () => {
  await show();
  expect(shown('group-tile-')).toEqual(['Shop', 'Site', 'all']);
  expect(button('group-tile-Shop').accessibilityLabel).toBe('Shop, 1 waiting on you');
  // The first tile, No group, lists the Sessions in no group, with the rest folded under In groups.
  expect(button('group-tile-all').accessibilityLabel).toBe('No group');
  expect(shown('duo-session-')).toEqual(['docs', 'notes']);
  await press('duo-section-inGroups');
  expect(shown('duo-session-')).toEqual(['banner', 'checkout', 'docs', 'notes', 'prices', 'stock']);
  await press('duo-section-inGroups');
  useHomeView.setState({ query: 'sto' });
  await settle();
  expect(shown('duo-session-')).toEqual(['stock']);
  useHomeView.setState({ query: '' });
  await press('group-tile-Shop');
  expect(shown('duo-session-')).toEqual(['banner', 'checkout', 'prices', 'stock']);
  expect(shown('duo-section-')).toEqual(['pinned', 'sessions']);
  expect(shown('snoozed-')).toEqual(['refunds', 'toggle', 'wake-refunds']);
  await press('home-new');
  expect(app.pushed).toEqual([{ pathname: '/new', params: { kind: 'session', groupId: 'shop' } }]);
  useHomeView.setState({ query: 'sto' });
  await settle();
  expect(shown('duo-session-')).toEqual(['stock']);
});

it('opens the group’s page from its chosen tile, closing what is open beside the chat', async () => {
  await show();
  await press('group-tile-Shop');
  expect(app.opened).toEqual([]);
  useDuo.setState({ active: true, item: { kind: 'approval', notifyId: 'ask-checkout' } });
  await press('group-tile-Shop');
  expect(app.opened).toEqual([{ pathname: '/group/[groupId]', params: { groupId: 'shop' } }]);
  expect(useDuo.getState().item).toBeNull();
  useDuo.getState().setActive(false);
});

it('moves a held Session onto the tile it is dropped on, and still reorders within its section', async () => {
  await show();
  await drag('docs', 1 * 68 + 20, 80);
  await press('duo-section-inGroups');
  await drag('checkout', 20, 80);
  expect(app.toasts.map(toast => toast.message)).toEqual(['Moved docs to Shop', 'Moved checkout out of Shop']);
  app.toasts[1].action.onPress();
  await settle();
  expect(app.invoked).toEqual([
    ['session-groups:assign', [{ sessionIds: ['docs'], group: 'shop' }]],
    ['session-groups:assign', [{ sessionIds: ['checkout'], group: null }]],
    ['session-groups:assign', [{ sessionIds: ['checkout'], group: 'shop' }]],
  ]);
  // In groups keeps the tiles' order: a drop among its rows, or on its own tile, moves nothing.
  app.invoked = [];
  await drag('checkout', 40, 220 + 44);
  await drag('checkout', 1 * 68 + 20, 80);
  expect(app.invoked).toEqual([]);
  await press('group-tile-Shop');
  await drag('checkout', 40, 220 + 44);
  expect(app.invoked).toEqual([['reorder', ['prices', 'checkout']]]);
  // Another computer's Session stays where it is, as on Home.
  app.invoked = [];
  await drag('stock', 1 * 68 + 20, 80);
  expect(app.invoked).toEqual([]);
});

it('leaves the tiles to the sidebar over the chat while that one shows', async () => {
  useDuo.setState({ peek: true });
  await show();
  expect(shown('group-tile-')).toEqual([]);
  await show(true);
  expect(shown('group-tile-')).toEqual(['Shop', 'Site', 'all']);
  useDuo.setState({ peek: false });
});

it('opening a Session keeps the tile while Needs you lists every group, but not once unfolded', async () => {
  const Opened = () => { useShowTileOf('checkout'); return null; };
  const openFrom = async (active: boolean) => {
    useDuo.setState({ active });
    useGroupView.setState({ chosen: 'site' });
    useHomeView.setState({ filter: 'needs' });
    phone.render(createElement(Opened, { key: String(active) }), 1, null, false);
    await settle();
    return useGroupView.getState().chosen;
  };
  expect(await openFrom(false)).toBe('site');
  expect(await openFrom(true)).toBe('shop');
  useDuo.getState().setActive(false);
});

it('changes nothing with the switch off', async () => {
  app.enabled = false;
  useGroupView.setState({ chosen: 'shop' });
  await show();
  expect(shown('group-tile-')).toEqual([]);
  expect(shown('duo-session-')).toEqual(['banner', 'checkout', 'docs', 'notes', 'prices', 'refunds', 'stock']);
  expect(shown('snoozed-')).toEqual([]);
});

import { createElement, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ToolPanel } from '@shared/types/panels';

import { drawTouchable, tap, touch } from '@/testing/touch';

type Params = { sessionId: string; panelId?: string };
type Read<T> = { data?: T; isPending?: boolean; isError?: boolean; error?: Error };
/** What the computer has answered so far, and the screen's route. */
const phone = vi.hoisted(() => ({
  session: {} as Read<object>,
  approvals: {} as Read<object>,
  /** The phone has a list of the Session's files: without one there is no Files. */
  files: true,
  params: { sessionId: 's1' } as Params,
  redraw: () => undefined as void,
  /** The test IDs on screen now. */
  shown: new Set<string>(),
  /** The folded iPhone Duo: the views are buttons in the sidebar under the status column. */
  folded: false,
}));
/** A view that says when it comes and goes. */
const Shown = vi.hoisted(() => async () => {
  const react = await import('react');
  return function View(props: { testID?: string; children?: ReactNode }) {
    const { testID } = props;
    react.useEffect(() => {
      if (!testID) return undefined;
      phone.shown.add(testID);
      return () => void phone.shown.delete(testID);
    }, [testID]);
    return react.createElement('RCTView', props as object);
  };
});

vi.mock('react-native', async () => ({
  Platform: { OS: 'ios' }, Keyboard: { dismiss: () => undefined }, View: await Shown(), ScrollView: await Shown(), Modal: ({ visible, children }: { visible: boolean; children: ReactNode }) => (visible ? children : null), Pressable: (await import('@/testing/touch')).Pressable,
  StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 }, useWindowDimensions: () => ({ height: 800 }),
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('@legendapp/list/react-native', () => ({ LegendList: () => null }));
vi.mock('expo-haptics', () => ({ selectionAsync: () => Promise.resolve(), impactAsync: () => Promise.resolve(), ImpactFeedbackStyle: {} }));
vi.mock('@/features/home/SessionRows', () => ({ WorkingRing: () => null }));
vi.mock('@/features/newSession/NewParts', () => ({ useLargeText: () => false }));
vi.mock('@/features/newSession/ProfileAvatar', () => ({ ProfileAvatar: () => null }));
vi.mock('@/features/chatTab/useChatTab', () => ({ chatTabViewerFor: () => ({ viewer: { subscribe: () => () => undefined, snapshot: () => ({}) } }) }));
vi.mock('expo-router', () => ({
  router: {},
  useIsFocused: () => true,
  useLocalSearchParams: () => phone.params,
  useNavigation: () => ({ setParams: (params: Partial<Params>) => { phone.params = { ...phone.params, ...params }; phone.redraw(); } }),
}));
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' } }), useReadOnlyHost: () => false, useInvokeQuery: () => ({}) }));
// Nothing is held for Undo here.
vi.mock('@/features/approvals/ArchiveUndo', () => ({ useUnheldNotify: <T>(state: T) => state, ArchiveUndoBar: () => null }));
vi.mock('@/theme', () => ({ withAlpha: (color: string) => color, useTheme: () => ({ colors: {}, chat: {}, terminal: {}, machine: ['blue'] }) }));
vi.mock('@/ui', async () => {
  const react = await import('react');
  const View = await Shown();
  const view = (testID: string, children?: ReactNode) => react.createElement(View, { testID }, children);
  return {
    BottomGap: () => null, Icon: () => null, ListRow: () => null, Text: () => null, pressedOpacity: () => 1,
    ErrorState: ({ title }: { title: string }) => view(title), EmptyState: ({ testID }: { testID: string }) => view(testID),
    KeyboardAvoider: ({ testID, children }: { testID: string; children: ReactNode }) => view(testID, children),
    SkeletonSwap: ({ loading, skeleton, children }: { loading: boolean; skeleton: ReactNode; children: ReactNode }) => (loading ? skeleton : children),
    Glass: () => null, restingGap: () => 0, KeyboardFloat: await Shown(),
  };
});
vi.mock('@/ui/Text', () => ({ Text: () => null }));
vi.mock('@/ui/toast', () => ({ showToast: () => undefined }));
vi.mock('@/features/perf/usePerfMarks', () => ({ useJourneyMark: () => undefined, useScreenJourney: () => undefined }));
vi.mock('@/features/layout/useKeyboardVisible', () => ({ useKeyboardVisible: () => false }));
vi.mock('@/features/layout/wideLayout', () => ({ useAvoidsKeyboard: () => true, useShowsBack: () => false, useWideLayout: (read: (state: object) => unknown) => read({ wide: false }) }));
vi.mock('@/features/notify/hooks', () => ({ useNotifyShared: () => phone.approvals }));
vi.mock('@/features/home/BoardRows', async () => {
  const react = await import('react');
  const View = await Shown();
  return { CardSkeleton: ({ testID }: { testID: string }) => react.createElement(View, { testID }) };
});
vi.mock('@/features/hosts/ConnectionStatus', () => ({ ConnectionBar: () => null }));
vi.mock('@/features/hosts/ReadOnlyChip', () => ({ ReadOnlyChip: () => null }));
vi.mock('@/features/hosts/useConnectionPresence', () => ({ useConnectionPresence: () => ({ live: false }) }));
vi.mock('@/features/panes/usePaneActions', () => ({ usePaneActions: () => ({}) }));
vi.mock('@/features/composer/ComposerSheet', () => ({ ComposerSheet: () => null, useAfterSheetCloses: () => ({ afterClose: (action: () => void) => action(), onDismiss: () => undefined }) }));
vi.mock('@/features/app/goBack', () => ({ goBack: () => undefined, goHome: () => undefined }));
vi.mock('@/features/layout/ControlStrip', async () => {
  const react = await import('react');
  const { Pressable } = await import('@/testing/touch');
  return {
    ControlStrip: ({ more, group }: { more: ReactNode; group: ReactNode }) => (phone.folded ? react.createElement(react.Fragment, null, more, group) : null),
    StripBack: () => null,
    StripButton: ({ testID, onPress }: { testID: string; onPress: () => void }) => react.createElement(Pressable, { testID, onPress }),
    useControlStrip: () => phone.folded,
  };
});
vi.mock('@/features/layout/BesideColumn', () => ({
  useSidebarInset: () => (phone.folded ? { paddingRight: 84 } : null),
  useFolded: () => phone.folded,
  KeepsSidebar: ({ children }: { children: ReactNode }) => children,
  BesideColumn: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/features/approvals/AnswerCard', () => ({ AnswerCard: () => null }));
vi.mock('@/features/approvals/AnswerComposer', () => ({ AnswerComposer: () => null }));
// The Approvals tab's guard against a tap landing on a row that just moved, and its frame for Undo.
vi.mock('@/features/approvals/tapGuard', async () => ({ TapGuard: (await import('react')).createContext(() => 0), useTapGuard: () => () => 0 }));
vi.mock('@/features/approvals/SessionApprovalsPill', () => ({ openSessionApproval: () => undefined }));
vi.mock('@/features/approvals/useSessionTodoScope', () => ({ useSessionTodoScope: () => undefined }));
vi.mock('@/features/chatTab/ChatTabRows', () => ({ CHAT_LIST: { top: 0 }, ChatRowsSkeleton: () => null }));
vi.mock('@/features/terminal/PanelTabs', () => ({ TAB_TYPES: {} }));
vi.mock('@/features/terminal/TerminalSkeletons', () => ({ PanelTabsSkeleton: () => null }));
vi.mock('@/features/terminal/TerminalTopBar', () => ({ TerminalTopBar: () => null }));
vi.mock('@/features/sessionFiles/hooks', () => ({ useSessionFiles: () => ({ files: [], hidden: !phone.files }) }));
vi.mock('@/features/sessionFiles/SessionFilesTab', async () => {
  const react = await import('react');
  const View = await Shown();
  return { SessionFilesTab: () => react.createElement(View, { testID: 'session-files' }) };
});
// What the phone keeps about each Session, in memory.
vi.mock('@/daemon/savedStateFiles', () => ({ lastTabsFiles: { read: () => null, write: () => undefined, remove: () => undefined, list: () => [] } }));
vi.mock('@/features/demo/demoHost', () => ({ DEMO_PROFILE: { id: 'pane-demo' } }));
vi.mock('./useReadAhead', () => ({ useReadOnOpen: () => undefined }));
vi.mock('./hooks', () => ({ useSessionView: () => phone.session, useSessions: () => ({ data: { sessions: [{ id: 's1', name: 'Launch', agent: 'claude' }] } }), useSessionActivity: () => ({}) }));
// The opened Session shows the tab its route names, by the rule the real screen uses.
vi.mock('@/features/terminal/TerminalScreen', async () => {
  const react = await import('react');
  const { pickPanel, sessionApprovalsPanel, sessionFilesPanel, sessionWorkspacePanels, tabView } = await import('@/features/terminal/panels');
  const View = await Shown();
  type Session = Parameters<typeof sessionWorkspacePanels>[0];
  return {
    TerminalScreen: ({ session }: { session: Session }) => {
      const panel = pickPanel([...sessionWorkspacePanels(session, []), ...(phone.files ? [sessionFilesPanel(session)] : []), sessionApprovalsPanel(session)], phone.params.panelId ?? null, undefined);
      return react.createElement(View, { testID: `opened on ${panel ? tabView(panel) : 'nothing'}` });
    },
  };
});
const { SessionScreen } = await import('./SessionScreen');
const { useLastTabs } = await import('@/features/terminal/useLastTabs');

const chat: ToolPanel = { id: 'c1', sessionId: 'p1', type: 'chat', title: 'Claude', state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
const opened = { data: { session: { id: 's1', panelIds: { claude: 'c1' } }, panel: chat, internalSession: { id: 'p1' } } };

function Phone() {
  const [, setDraws] = useState(0);
  phone.redraw = () => setDraws(draws => draws + 1);
  return createElement(SessionScreen);
}
const drawn = (testID: string) => phone.shown.has(testID);
/** React draws what a press changed one step after it. */
const settle = () => vi.advanceTimersByTimeAsync(1_000);
const openSession = async () => { drawTouchable(createElement(Phone)); await settle(); };
const press = async (view: string) => { tap('session-switch'); await settle(); tap(`switch-${view}`); await settle(); };
const answer = async (read: Partial<Pick<typeof phone, 'session' | 'approvals'>>) => { Object.assign(phone, read); phone.redraw(); await settle(); };

beforeEach(() => {
  vi.useFakeTimers();
  phone.shown.clear();
  useLastTabs.getState().forget('host-1');
  Object.assign(phone, { session: {}, approvals: { isPending: true }, files: true, folded: false, params: { sessionId: 's1' } });
});
afterEach(() => vi.useRealTimers());

describe('the folded iPhone Duo', () => {
  it('puts the views in the sidebar under the status column, with no menu button at the top', async () => {
    phone.folded = true;
    await openSession();
    expect(() => tap('session-switch')).toThrow("isn't drawn");
    tap('session-thumb-files');
    await settle();
    expect(drawn('session-files')).toBe(true);
    tap('session-thumb-chat');
    await settle();
    expect(drawn('session-files')).toBe(false);
  });

  it('leaves the sidebar out on every other phone, where the picture opens the views', async () => {
    await openSession();
    expect(() => tap('session-thumb-chat')).toThrow("isn't drawn");
    await press('files');
    expect(drawn('session-files')).toBe(true);
  });
});

describe('the picture of who the Session is with', () => {
  const card = 'session-profile-card';
  const hold = async (button: string) => {
    touch(button, 'topTouchStart', { x: 10, y: 10 });
    await settle();
    const opened = drawn(card);
    touch(button, 'topTouchEnd', { x: 10, y: 10 });
    await settle();
    return opened;
  };

  it('on the folded Duo, opens their card on a hold, which a tap elsewhere closes', async () => {
    phone.folded = true;
    await openSession();
    expect(await hold('terminal-more')).toBe(true);
    expect(drawn(card)).toBe(true);
    tap(`${card}-scrim`);
    await settle();
    expect(drawn(card)).toBe(false);
  });

  it('on an iPhone, opens the menu on a tap and their card on a hold', async () => {
    await openSession();
    tap('session-switch');
    await settle();
    expect([drawn('session-switch-menu'), drawn(card)]).toEqual([true, false]);
    tap('session-switch-menu-scrim');
    await settle();
    expect(await hold('session-switch')).toBe(true);
    expect(drawn('session-switch-menu')).toBe(false);
  });
});

describe('a pick in a Session’s switch before the Session is read', () => {
  it('shows Approvals at once, loading, and the Session then opens on it', async () => {
    await openSession();
    expect(drawn('session-chat-skeleton')).toBe(true);
    await press('approvals');
    expect(drawn('session-approvals-skeleton')).toBe(true);
    expect(drawn('session-chat-skeleton')).toBe(false);
    await answer({ session: opened });
    expect(drawn('opened on approvals')).toBe(true);
  });

  it.each([
    { state: 'empty', approvals: { data: { items: [], answered: [] } }, shows: 'session-approvals-empty' },
    { state: 'unreadable', approvals: { isError: true, error: new Error('offline') }, shows: 'Couldn’t read Approvals' },
  ])('shows Approvals $state while the Session still loads', async ({ approvals, shows }) => {
    phone.approvals = approvals;
    await openSession();
    await press('approvals');
    expect(drawn(shows)).toBe(true);
  });

  it('shows Files at once, and the Session then opens on it', async () => {
    await openSession();
    await press('files');
    expect(drawn('session-files')).toBe(true);
    expect(drawn('session-chat-skeleton')).toBe(false);
    await answer({ session: opened });
    expect(drawn('opened on files')).toBe(true);
  });

  it('shows the chat where the route names Files and the phone has no list of them', async () => {
    phone.files = false;
    phone.params = { sessionId: 's1', panelId: 'session-files:s1' };
    await openSession();
    expect(drawn('session-files')).toBe(false);
    expect(drawn('session-chat-skeleton')).toBe(true);
  });

  it('goes back to the chat, which the Session then opens on', async () => {
    await openSession();
    await press('approvals');
    expect(drawn('session-chat-skeleton')).toBe(false);
    await press('chat');
    expect(drawn('session-chat-skeleton')).toBe(true);
    await answer({ session: opened });
    expect(drawn('opened on chat')).toBe(true);
  });

  it('starts on Files where the Session was left on it, and still goes to the chat', async () => {
    useLastTabs.getState().record('host-1', 's1', { left: 'session-files:s1', right: null, focus: 'left' });
    await openSession();
    expect(drawn('session-files')).toBe(true);
    await press('chat');
    expect(drawn('session-chat-skeleton')).toBe(true);
    await answer({ session: opened });
    expect(drawn('opened on chat')).toBe(true);
  });

  it('switches as well when the Session couldn’t be read', async () => {
    phone.session = { isError: true, error: new Error('offline') };
    await openSession();
    expect(drawn('Couldn’t open the Session')).toBe(true);
    await press('approvals');
    expect(drawn('session-approvals-skeleton')).toBe(true);
    await press('chat');
    expect(drawn('Couldn’t open the Session')).toBe(true);
  });
});

import { createElement, useEffect, useImperativeHandle, useState, type ReactNode, type Ref } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { drawTouchable } from '@/testing/touch';

/**
 * The real approval screen in the real workspace (`TerminalScreen`), with only the page, the bars and
 * the tabs' bodies stood in for: what starts the page over is a parent that comes or goes between them.
 */
const phone = vi.hoisted(() => ({
  wide: false, items: [] as object[], session: undefined as object | undefined, redraw: () => undefined as void,
  /** How often the page was mounted, and whether it last drew with the Pane's tabs beside it. */
  pages: 0, beside: undefined as boolean | undefined,
  /** The status column's width: more than 0 on the folded iPhone Duo. */
  column: 0,
  /** How the page last drew, and the thumb buttons the strip was given. */
  page: undefined as { part: string; rail?: boolean } | undefined, pick: (_part: string) => undefined as void, id: 'q1', strip: [] as readonly { key: string; on: boolean; onPress: () => void }[],
  /** The test IDs on screen now. */
  shown: new Set<string>(),
  /** What was told that a Pane was seen. */
  seen: [] as string[],
  /** The Session whose files were last asked for. */
  filesOf: undefined as string | undefined,
  /** The route's params: `panelId` is the tab open beside the approval. */
  params: {} as { panelId?: string },
}));
/** A view that says when it comes and goes. */
const Shown = vi.hoisted(() => async () => {
  const react = await import('react');
  return function View({ testID, children }: { testID?: string; children?: ReactNode }) {
    react.useEffect(() => {
      if (!testID) return undefined;
      phone.shown.add(testID);
      return () => void phone.shown.delete(testID);
    }, [testID]);
    return react.createElement('RCTView', { testID } as object, children);
  };
});

vi.mock('react-native', async () => ({
  Platform: { OS: 'ios' }, View: await Shown(), Pressable: (await import('@/testing/touch')).Pressable,
  StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 }, Alert: {}, Keyboard: {}, BackHandler: { addEventListener: () => ({ remove: () => undefined }) },
  useWindowDimensions: () => ({ width: 400, height: 800 }),
}));
vi.mock('@/features/layout/useKeyboardEnd', () => ({ useKeyboardEnd: () => 0 }));
vi.mock('@/features/layout/useKeyboardVisible', () => ({ useKeyboardVisible: () => false }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: () => Promise.resolve() }) }));
vi.mock('expo-clipboard', () => ({}));
vi.mock('expo-router', () => ({ router: {}, Stack: { Screen: () => null }, useIsFocused: () => true, useLocalSearchParams: () => phone.params, useNavigation: () => ({ setParams: () => undefined }) }));
vi.mock('@/daemon', () => ({
  useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' }, client: { onEvent: () => () => undefined } }), useReadOnlyHost: () => false,
  useInvokeQuery: (channel: string) => ({ data: channel === 'panels:list' ? [chat] : undefined }),
  useInvokeMutation: (channel: string) => ({ mutate: ([id]: [string]) => { if (channel === 'sessions:mark-viewed') phone.seen.push(`viewed ${id}`); } }),
}));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {}, chat: {}, terminal: {}, radius: {} }) }));
vi.mock('@/ui', async () => {
  const none = () => null;
  return {
    BottomGap: none, EmptyState: none, ErrorState: none, failureHaptic: none, Icon: none, LatestButton: none, Text: none, Skeleton: none, toastFailure: none, pageStyle: none, KeyboardRow: await Shown(), KeyboardAvoider: await Shown(),
    SkeletonSwap: ({ loading, skeleton, children }: { loading: boolean; skeleton: ReactNode; children: ReactNode }) => (loading ? skeleton : children),
  };
});
vi.mock('@/features/layout/wideLayout', async () => {
  const state = () => ({ wide: phone.wide, collapsed: true, window: { width: 800, height: 900 } });
  return { LandingWidth: (await import('react')).createContext(null), useAvoidsKeyboard: () => true, useWideLayout: Object.assign((read: (now: object) => unknown) => read(state()), { getState: state }) };
});
vi.mock('@/features/sessions/hooks', () => ({ useSessionView: () => ({ data: phone.session }) }));
vi.mock('@/features/notify/hooks', () => ({ useNotifyShared: () => ({ data: { items: phone.items, answered: [] }, refetch: () => Promise.resolve() }) }));
vi.mock('./ApprovalPage', () => ({
  ApprovalPage: ({ beside, part, rail, opens, onPart }: { beside: boolean; part: string; rail?: boolean; opens?: Ref<(part: string) => void>; onPart: (part: string) => void }) => {
    useImperativeHandle(opens, () => onPart);
    useEffect(() => void phone.pages++, []);
    phone.beside = beside;
    phone.page = { part, rail };
    phone.pick = onPart;
    return null;
  },
}));
vi.mock('./CloseWithMessage', () => ({ CloseWithMessage: () => null, TrashButton: () => null, useClosing: () => false, showTrashMenu: () => undefined, useCloseNow: () => () => undefined }));
vi.mock('./ReplyVoice', () => ({ useFooterBar: () => undefined, usePicksWithWords: (_card: string, send: (picks: string[], text: string) => void) => (picks: string[]) => send(picks, ''), useWordsFirst: () => (_card: string, then: (words: string) => void) => then(''), useAfterWords: () => (then: () => void) => then(), useHeldVoice: () => undefined }));
vi.mock('./ApprovalNav', async () => {
  const View = await Shown();
  return { ApprovalNav: ({ children }: { children?: ReactNode }) => children, ApprovalStrip: ({ parts }: { parts: typeof phone.strip }) => { phone.strip = parts; return null; }, NavButton: ({ testID }: { testID: string }) => createElement(View, { testID }) };
});
// The deck draws the card the route names; its motion runs on the UI thread, which isn't here.
vi.mock('./ApprovalDeck', () => ({
  ApprovalDeck: ({ routeId, renderCard }: { routeId: string; renderCard: (key: string) => ReactNode }) => renderCard(routeId),
  DeckStepTouch: ({ children }: { children: ReactNode }) => children,
  useApprovalDeck: () => ({ store: { caughtUp: () => undefined }, step: () => undefined }),
}));
vi.mock('./approvalDeckStore', () => ({ usePendingApproval: () => null, useShownApproval: (_store: unknown, routeId: string) => routeId }));
vi.mock('@/features/terminal/PanelTabs', async () => {
  const View = await Shown();
  return { offerClose: () => undefined, TAB_TYPES: {}, PanelTabs: () => createElement(View, { testID: 'tabs' }) };
});
vi.mock('@/features/sessionFiles/hooks', () => ({ useSessionFilesLive: () => undefined, useSessionFiles: (id: string | undefined) => { phone.filesOf = id; return { files: [], hidden: true }; } }));
vi.mock('@/features/sessionFiles/SessionFilesTab', () => ({ SessionFilesTab: () => null }));
vi.mock('@/features/sessions/SessionProfile', () => ({ ProfileButton: () => null }));
vi.mock('@/features/sessions/SessionTopBar', () => ({ useSessionTop: () => ({ top: 0, switchSpace: 0 }), SessionTopBar: () => null }));
// Each place that keeps a Pane as seen: the Ready mark, this phone's own record and its alerts (and the computer's, above).
vi.mock('@/features/panes/hooks', () => ({ useAgentStatuses: () => ({ data: { unseen: { p1: true }, agentStatus: {} } }), useMarkPaneSeen: () => (id: string) => void phone.seen.push(`ready ${id}`) }));
vi.mock('@/features/terminal/useLastTabs', () => ({ useLastTabs: Object.assign((read: (state: object) => unknown) => read({ record: () => undefined }), { getState: () => ({ last: {} }) }) }));
vi.mock('@/features/home/useOpenedOnPhone', () => ({ useOpenedOnPhone: () => (_host: string, id: string) => void phone.seen.push(`opened ${id}`) }));
vi.mock('@/features/notifications/device', () => ({ clearPaneNotifications: (id: string) => { phone.seen.push(`alerts ${id}`); return Promise.resolve(); } }));
vi.mock('@/features/composer/useComposerDraft', () => ({ useComposerDraft: () => ({ draft: '', insert: () => undefined }) }));
vi.mock('@/features/controller/useControllerActions', () => ({ useControllerActions: () => undefined }));
// Nothing below is drawn or asked here.
vi.mock('@/features/layout/ControlStrip', () => ({}));
vi.mock('@/features/home/HomeNotes', () => ({ Empty: () => null }));
vi.mock('@/features/home/useBoard', () => ({ useBoard: () => ({ archiving: { hidden: new Set() } }) }));
vi.mock('@/features/home/useHomeData', () => ({ useHomeFeeds: () => ({ feeds: [], notice: null, retry: () => undefined }) }));
vi.mock('@/features/hosts/ConnectionStatus', () => ({ ConnectionBar: () => null, Dimmed: () => null }));
vi.mock('@/features/hosts/useConnectionPresence', () => ({ useConnectionPresence: () => ({ live: true, presence: 'live' }) }));
vi.mock('@/features/perf/usePerfMarks', () => ({ useJourneyMark: () => undefined, useScreenJourney: () => undefined, useLiveMarks: () => undefined }));
vi.mock('@/features/perf/perfMarks', () => ({ perfMark: () => undefined }));
vi.mock('@/features/approvals/ApprovalFooter', () => ({ OnwardFooter: () => null }));
vi.mock('@/features/approvals/approvalSortPreference', () => ({ useApprovalSort: () => 'newest' }));
vi.mock('@/features/approvals/approvalWalk', async (importOriginal: () => Promise<object>) => ({ ...(await importOriginal()), approvalStops: () => [], walkApprovals: () => ({}) }));
vi.mock('@/features/approvals/openApproval', () => ({}));
vi.mock('@/features/approvals/useSessionTodoScope', () => ({ useSessionTodoScope: () => undefined }));
vi.mock('@/features/approvals/SessionApprovalsTab', () => ({}));
vi.mock('@/features/approvals/SessionApprovalsPill', () => ({ openSessionApproval: () => undefined, SessionApprovalsPill: () => null }));
vi.mock('@/features/browser/BrowserTab', () => ({ BrowserTab: () => null }));
vi.mock('@/features/device/DeviceTab', () => ({ DeviceTab: () => null }));
vi.mock('@/features/diff/DiffTab', () => ({ DiffTab: () => null, DiffEditorTab: () => null }));
vi.mock('@/features/files/ExplorerTab', () => ({ ExplorerTab: () => null }));
vi.mock('@/features/files/FileViewer', () => ({ FileViewer: () => null }));
vi.mock('@/features/demo/demoHost', () => ({ isDemoProfile: () => false }));
vi.mock('@/features/demo/explainDemoLimit', () => ({}));
vi.mock('@/features/composer/composerDrafts', () => ({ composerDraftStore: {}, draftKey: () => 'k' }));
vi.mock('@/features/hosts/hostSettings', () => ({ useAffordances: () => ({ data: { resumePausedOnOpen: true }, isPending: false }) }));
vi.mock('@/features/runScript/LogsTab', () => ({ LogsTab: () => null }));
vi.mock('@/features/app/backOwner', () => ({ othersOwnBack: () => false, useOwnsBack: () => undefined }));
vi.mock('@/features/sessionBoard/SessionOverviewTab', () => ({}));
vi.mock('@/features/shortcuts/ShortcutsSheet', () => ({}));
vi.mock('@/features/tabs/PlaceholderTab', () => ({ PlaceholderTab: () => null }));
vi.mock('@/features/chatTab/ChatTabBody', () => ({ ChatTabBody: () => null }));
vi.mock('@/features/chatTab/messageMenu', () => ({}));
vi.mock('@/features/chatTab/useChatTab', () => ({}));
vi.mock('@/features/links/LinkMenu', () => ({ LinkPane: () => null }));
vi.mock('@/features/receive/ContentReceiver', () => ({ ContentReceiver: () => null }));
vi.mock('@/features/receive/discard', () => ({}));
vi.mock('@/features/receive/received', () => ({}));
vi.mock('@/features/receive/useTakeShare', async () => ({ ShareDestination: (await import('react')).createContext(''), useTakeShare: () => undefined }));
vi.mock('@/features/upload/AttachSheet', () => ({}));
vi.mock('@/features/upload/pickFiles', () => ({}));
vi.mock('@/features/upload/UploadReceipts', () => ({ UploadReceipts: () => null }));
vi.mock('@/features/upload/useUploads', () => ({ useUploads: () => ({ receipts: [] }) }));
vi.mock('@/features/voice/useVoiceDictation', () => ({ useVoiceDictation: () => ({ phase: 'idle' }) }));
vi.mock('@/features/voice/VoiceAudio', () => ({}));
vi.mock('@/features/voice/DictationSheets', () => ({ useDictationSheets: () => ({}), DictationSheets: () => null, VoiceSavedNotice: () => null }));
vi.mock('@/features/voice/VoiceMessage', () => ({}));
vi.mock('@/features/controller/Focusable', () => ({ Focusable: () => null }));
vi.mock('@/features/controller/focusContext', async () => ({ ColumnActive: (await import('react')).createContext(true) }));
vi.mock('@/features/controller/KeyPad', () => ({}));
vi.mock('@/features/controller/rumble', () => ({}));
vi.mock('@/features/terminal/CopySheet', () => ({}));
vi.mock('@/features/terminal/controllerLayout', () => ({}));
vi.mock('@/features/terminal/controllerPreference', () => ({ useControllerShown: () => [false, () => undefined] }));
vi.mock('@/features/terminal/FloatingController', () => ({}));
vi.mock('@/features/terminal/PausedTerminal', () => ({ PausedTerminal: () => null }));
vi.mock('@/features/terminal/RefitVeil', () => ({}));
vi.mock('@/features/terminal/sidePanelPreference', () => ({ useSidePanel: (f: (s: object) => unknown) => f({ expanded: false, setExpanded: () => undefined }) }));
vi.mock('@/features/terminal/TerminalInputBar', () => ({ TerminalInputBar: () => null }));
vi.mock('@/features/terminal/TerminalSkeletons', () => ({ KeptScreen: () => null, PanelTabsSkeleton: () => null, TerminalSkeleton: () => null }));
vi.mock('@/features/terminal/TerminalTopBar', () => ({ TerminalTopBar: () => null }));
vi.mock('@/features/terminal/TerminalTouchSurface', () => ({}));
vi.mock('@/features/terminal/TerminalWebView', () => ({}));
vi.mock('@/features/terminal/useTerminal', () => ({ useTerminal: () => ({}) }));
vi.mock('@/features/terminal/tabSwitchFailure', () => ({}));

const { ApprovalScreen } = await import('./ApprovalScreen');
const { StatusColumnWidth } = await import('@/features/layout/BesideColumn');

const chat = { id: 'c1', sessionId: 'p1', type: 'chat', title: 'Claude', state: { isActive: true, customState: {} }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
const asked = (more: Partial<NotifyItem> = {}): NotifyItem => ({ id: 'q1', ui: 'options', title: 'Merge it?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude', paneId: 'p1' }, choices: [{ label: 'Merge' }, { label: 'Wait' }], ...more });
const bySession = asked({ source: { name: 'lead', agent: 'Claude', paneId: 'p1', session: { id: 's1', name: 'Build', paneId: 'p1', orchestrator: true } } });
const session = { session: { id: 's1', name: 'Build', panelIds: { claude: 'c1' } }, panel: chat, internalSession: { id: 'p1' } };

let open = true;
function Phone() {
  const [, setDraws] = useState(0);
  phone.redraw = () => setDraws(draws => draws + 1);
  return open ? createElement(StatusColumnWidth, { value: phone.column }, createElement(ApprovalScreen, { notifyId: phone.id })) : null;
}
/** React draws what changed one step after it. */
const settle = () => vi.advanceTimersByTimeAsync(1_000);
const openApproval = async () => { drawTouchable(createElement(Phone)); await settle(); };
const change = async (now: Partial<Pick<typeof phone, 'wide' | 'items' | 'session' | 'column' | 'id'>>) => { Object.assign(phone, now); phone.redraw(); await settle(); };

beforeEach(() => {
  vi.useFakeTimers();
  open = true;
  phone.shown.clear();
  Object.assign(phone, { wide: false, column: 0, id: 'q1', page: undefined, strip: [], items: [asked()], session: undefined, pages: 0, beside: undefined, seen: [], filesOf: undefined, params: {} });
});
afterEach(async () => {
  open = false;
  phone.redraw();
  await settle();
  vi.useRealTimers();
});

// The page holds its open part, the question it is on and the box being typed into, so it must mount once.
describe('an approval’s page is drawn once', () => {
  it('through an unfold and a fold, alone on a phone and beside the Pane’s tabs when wide', async () => {
    await openApproval();
    expect([phone.beside, phone.shown.has('tabs')]).toEqual([false, false]);
    await change({ wide: true });
    expect([phone.beside, phone.shown.has('tabs')]).toEqual([true, true]);
    await change({ wide: false });
    expect([phone.beside, phone.shown.has('tabs')]).toEqual([false, false]);
    expect(phone.pages).toBe(1);
  });

  it.each([{ width: 'a phone', wide: false }, { width: 'a tablet', wide: true }])('through its answer, on $width', async ({ wide }) => {
    phone.wide = wide;
    await openApproval();
    await change({ items: [asked({ state: 'sent' })] });
    await change({ items: [asked({ state: 'answered' })] });
    expect(phone.pages).toBe(1);
  });

  it('when its Session is read only after it opened', async () => {
    phone.items = [bySession];
    await openApproval();
    await change({ session });
    expect(phone.pages).toBe(1);
  });
});

describe('an approval’s parts', () => {
  const shown = () => ({ strip: phone.strip.map(part => part.key), on: phone.strip.find(part => part.on)?.key, page: phone.page });

  it('are in the strip on the folded Duo, and a fold or unfold keeps the open one', async () => {
    phone.column = 84;
    await openApproval();
    expect(shown()).toEqual({ strip: ['questions', 'files', 'explainer', 'activity'], on: 'questions', page: { part: 'questions', rail: true } });
    phone.strip.find(part => part.key === 'files')?.onPress();
    await settle();
    expect(shown()).toEqual({ strip: ['questions', 'files', 'explainer', 'activity'], on: 'files', page: { part: 'files', rail: true } });
    await change({ wide: true, column: 0 });
    expect(shown()).toEqual({ strip: [], on: undefined, page: { part: 'files', rail: false } });
    await change({ wide: false, column: 84 });
    expect(shown().on).toBe('files');
  });

  it('start on Questions again when the page is drawn anew', async () => {
    phone.items = [asked(), asked({ id: 'q2' })];
    await openApproval();
    phone.pick('files');
    await settle();
    expect(phone.page?.part).toBe('files');
    await change({ id: 'q2' });
    await change({ id: 'q1' });
    expect(phone.page?.part).toBe('questions');
  });

  it.each([{ width: 'an ordinary phone', wide: false }, { width: 'a tablet', wide: true }])('stay on the page on $width', async ({ wide }) => {
    phone.wide = wide;
    await openApproval();
    expect(shown()).toEqual({ strip: [], on: undefined, page: { part: 'questions', rail: false } });
  });
});

it('asks for its Session’s files only beside the Session’s tabs: alone, nothing shows them', async () => {
  Object.assign(phone, { items: [bySession], session });
  await openApproval();
  expect(phone.filesOf).toBeUndefined();
  await change({ wide: true });
  expect(phone.filesOf).toBe('s1');
});

describe('the Pane that asked', () => {
  it('isn’t marked seen by an approval that shows alone', async () => {
    await openApproval();
    open = false;
    await change({});
    expect(phone.seen).toEqual([]);
  });

  it('is marked seen once its tabs show beside the approval', async () => {
    await openApproval();
    await change({ wide: true });
    expect(new Set(phone.seen)).toEqual(new Set(['ready p1', 'viewed p1', 'opened p1', 'alerts p1']));
  });
});

it('offers a trash button in the top bar for a waiting approval, at a phone’s width and beside the Pane’s tabs alike', async () => {
  await openApproval();
  expect(phone.shown.has('approval-dismiss')).toBe(true);
  await change({ wide: true });
  expect([phone.shown.has('tabs'), phone.shown.has('approval-dismiss')]).toEqual([true, true]);
  // Answered, there is nothing left to dismiss.
  await change({ items: [asked({ state: 'answered' })] });
  expect(phone.shown.has('approval-dismiss')).toBe(false);
});

it('hides the trash while another of the Pane’s tabs is open in the approval’s place', async () => {
  phone.wide = true;
  phone.params = { panelId: 'c1' };
  await openApproval();
  expect([phone.shown.has('tabs'), phone.shown.has('approval-dismiss')]).toEqual([true, false]);
  phone.params = { panelId: 'approval' };
  await change({});
  expect(phone.shown.has('approval-dismiss')).toBe(true);
});

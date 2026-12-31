import { createElement, useEffect, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionPanelLayout, ToolPanel } from '@shared/types/panels';

import type { MachineFeed } from '@/features/allMachines/allMachinesList';
import { parseIncomingLink } from '@/features/links/links';
import { buildWidgetSnapshot } from '@/features/widgets/buildSnapshot';
import { drawTouchable } from '@/testing/touch';

/** The real `TerminalScreen`, with its bars and its tabs' bodies stood in for: which tab shows after leaving and coming back. */
type Params = { panelId?: string; beside?: string; focus?: string; mirrored?: string };
const phone = vi.hoisted(() => ({
  wide: false,
  params: {} as Params,
  panels: [] as object[],
  hostActive: undefined as object | undefined,
  /** Whether the computer has answered with its tabs. */
  listed: true,
  /** The computer couldn't read its tabs. */
  unreadable: false,
  /** Each tab's agent that works or waits here, by tab id. */
  agents: {} as Record<string, string>,
  layout: null as object | null,
  redraw: () => undefined as void,
  /** The tabs drawn now. */
  shown: new Set<string>(),
  /** The uploads each tab was last drawn with. */
  uploads: {} as Record<string, unknown>,
  /** The tabs the computer was asked to bring forward. */
  activated: [] as string[],
  /** A press on a tab, in the strip or in the Session's menu. */
  pick: (_panel: object) => undefined as void,
}));
/** A tab's body, by its tab's id. */
const Body = vi.hoisted(() => ({ panel, uploads }: { panel: { id: string }; uploads?: unknown }) => {
  useEffect(() => { phone.uploads[panel.id] = uploads; });
  useEffect(() => {
    phone.shown.add(panel.id);
    return () => void phone.shown.delete(panel.id);
  }, [panel.id]);
  return null;
});
const Children = vi.hoisted(() => ({ children }: { children?: ReactNode }) => children);

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' }, StyleSheet: { create: <T>(styles: T) => styles, hairlineWidth: 1 }, Alert: {}, Keyboard: {}, BackHandler: {}, Pressable: Children,
  // The screen says how wide it is, as a layout pass does.
  View: Children,
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: () => Promise.resolve() }) }));
vi.mock('expo-clipboard', () => ({}));
vi.mock('expo-router', () => ({
  router: {}, Stack: { Screen: () => null }, useIsFocused: () => true, useLocalSearchParams: () => phone.params,
  useNavigation: () => ({ setParams: (params: Params) => { phone.params = { ...phone.params, ...params }; phone.redraw(); } }),
}));
vi.mock('@/daemon', () => ({
  useDaemon: () => ({ profile: { id: 'host-1', label: 'Mac mini' }, client: { onEvent: () => () => undefined } }), useReadOnlyHost: () => false,
  useInvokeQuery: (channel: string, _args: unknown, options?: { enabled?: boolean }) => ({
    isPending: channel === 'panels:list' && !phone.listed && !phone.unreadable,
    isError: channel === 'panels:list' && phone.unreadable,
    data: channel === 'panels:list' && !phone.listed ? undefined : options?.enabled === false ? undefined : channel === 'panels:list' ? phone.panels : channel === 'panels:getActive' ? phone.hostActive : channel === 'panels:get-layout' ? phone.layout : undefined,
  }),
  useInvokeMutation: (channel: string) => ({ mutate: (args: string[]) => { if (channel === 'panels:set-active') phone.activated.push(args[1]); } }),
}));
vi.mock('@/daemon/savedStateFiles', () => ({ lastTabsFiles: { read: () => null, write: () => undefined, remove: () => undefined, list: () => [] } }));
vi.mock('@/features/demo/demoHost', () => ({ DEMO_PROFILE: { id: 'pane-demo' }, isDemoProfile: () => false }));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {}, chat: {}, terminal: {}, radius: {} }) }));
vi.mock('@/ui', () => ({
  BottomGap: () => null, EmptyState: () => null, ErrorState: () => null, pageStyle: () => null, toastFailure: () => undefined, SkeletonSwap: Children,
  KeyboardAvoider: ({ onLayout, children }: { onLayout: (event: object) => void; children: ReactNode }) => {
    useEffect(() => onLayout({ nativeEvent: { layout: { width: phone.wide ? 900 : 390 } } }), []);
    return children;
  },
}));
vi.mock('@/features/layout/wideLayout', async () => {
  const state = () => ({ wide: phone.wide, collapsed: true, window: { width: 1200, height: 900 } });
  return { LandingWidth: (await import('react')).createContext(null), useAvoidsKeyboard: () => true, useWideLayout: Object.assign((read: (now: object) => unknown) => read(state()), { getState: state }) };
});
vi.mock('@/features/terminal/PanelTabs', () => ({ offerClose: () => undefined, TAB_TYPES: {}, PanelTabs: ({ onSelect }: { onSelect: typeof phone.pick }) => { phone.pick = onSelect; return null; } }));
vi.mock('@/features/sessions/SessionTopBar', () => ({ useSessionTop: () => ({ top: 0, switchSpace: 0 }), SessionTopBar: ({ onOpenTab }: { onOpenTab: typeof phone.pick }) => { phone.pick = onOpenTab; return null; } }));
vi.mock('@/features/chatTab/ChatTabBody', () => ({ ChatTabBody: Body }));
vi.mock('@/features/browser/BrowserTab', () => ({ BrowserTab: Body }));
vi.mock('@/features/diff/DiffTab', () => ({ DiffTab: Body, DiffEditorTab: Body }));
vi.mock('@/features/approvals/SessionApprovalsTab', () => ({ SessionApprovalsTab: () => null }));
vi.mock('@/features/approvals/SessionApprovalsPill', () => ({ SessionApprovalsPill: () => null }));
vi.mock('@/features/device/DeviceTab', () => ({ DeviceTab: Body }));
vi.mock('@/features/files/ExplorerTab', () => ({ ExplorerTab: Body }));
vi.mock('@/features/files/FileViewer', () => ({ FileViewer: Body }));
vi.mock('@/features/runScript/LogsTab', () => ({ LogsTab: Body }));
vi.mock('@/features/sessionBoard/SessionOverviewTab', () => ({ SessionOverviewTab: () => null }));
vi.mock('@/features/sessionFiles/SessionFilesTab', () => ({ SessionFilesTab: () => null }));
vi.mock('@/features/links/LinkPane', () => ({ LinkPane: Children, useOpenLink: () => ({}) }));
vi.mock('@/features/sessionFiles/hooks', () => ({ useSessionFilesLive: () => undefined, useSessionFiles: () => ({ files: [], hidden: true }) }));
vi.mock('@/features/panes/hooks', () => ({ useAgentStatuses: () => ({ data: { agentStatus: phone.agents, agentStatusSession: Object.fromEntries(Object.keys(phone.agents).map(id => [id, 'p1'])), agentType: {}, unseen: {} } }), useMarkPaneSeen: () => () => undefined }));
vi.mock('@/features/home/useOpenedOnPhone', () => ({ useOpenedOnPhone: () => () => undefined }));
vi.mock('@/features/notifications/device', () => ({ clearPaneNotifications: () => Promise.resolve() }));
vi.mock('@/features/composer/composerDrafts', () => ({ composerDraftStore: {}, draftKey: () => '' }));
vi.mock('@/features/composer/useComposerDraft', () => ({ useComposerDraft: () => ({ draft: '', insert: () => undefined }) }));
vi.mock('@/features/controller/useControllerActions', () => ({ useControllerActions: () => undefined }));
vi.mock('@/features/hosts/useConnectionPresence', () => ({ useConnectionPresence: () => ({ presence: 'live', live: true }) }));
vi.mock('@/features/hosts/hostSettings', () => ({ useAffordances: () => ({ isPending: false }) }));
vi.mock('@/features/upload/useUploads', () => ({ useUploads: () => useState(() => ({ receipts: [] }))[0] }));
vi.mock('@/features/voice/useVoiceDictation', () => ({ useVoiceDictation: () => ({ phase: 'idle' }) }));
vi.mock('@/features/controller/focusContext', async () => ({ ColumnActive: (await import('react')).createContext(true) }));
vi.mock('@/features/receive/useTakeShare', async () => ({ ShareDestination: (await import('react')).createContext(''), useTakeShare: () => undefined }));
vi.mock('@/features/approvals/Answering', () => ({ AnsweringProvider: Children }));
vi.mock('@/features/approvals/ApprovalMentions', () => ({ SessionApprovalMentions: Children }));
vi.mock('@/features/app/backOwner', () => ({ othersOwnBack: () => false, useOwnsBack: () => undefined }));
vi.mock('@/features/perf/perfMarks', () => ({ perfMark: () => undefined }));
// A terminal's own parts, which nothing here draws.
vi.mock('@/features/shortcuts/ShortcutsSheet', () => ({}));
vi.mock('@/features/upload/AttachSheet', () => ({}));
vi.mock('@/features/upload/pickFiles', () => ({}));
vi.mock('@/features/upload/UploadReceipts', () => ({}));
vi.mock('@/features/voice/VoiceAudio', () => ({}));
vi.mock('@/features/voice/DictationSheets', () => ({}));
vi.mock('@/features/voice/VoiceMessage', () => ({}));
vi.mock('@/features/controller/Focusable', () => ({}));
vi.mock('@/features/controller/KeyPad', () => ({}));
vi.mock('@/features/controller/rumble', () => ({}));
vi.mock('@/features/receive/ContentReceiver', () => ({}));
vi.mock('@/features/receive/discard', () => ({}));
vi.mock('@/features/receive/received', () => ({}));
vi.mock('@/features/chatTab/messageMenu', () => ({}));
vi.mock('@/features/chatTab/useChatTab', () => ({}));
vi.mock('@/features/chatTab/chatSettingsRequest', () => ({}));
vi.mock('@/features/hosts/ConnectionStatus', () => ({}));
vi.mock('@/features/perf/usePerfMarks', () => ({}));
vi.mock('@/features/demo/explainDemoLimit', () => ({}));
vi.mock('@/features/duo/DuoTabHead', () => ({}));
vi.mock('./CopySheet', () => ({}));
vi.mock('./controllerPreference', () => ({}));
vi.mock('./FloatingController', () => ({}));
vi.mock('./PausedTerminal', () => ({}));
vi.mock('./RefitVeil', () => ({}));
vi.mock('./TerminalInputBar', () => ({}));
vi.mock('./TerminalTouchSurface', () => ({}));
vi.mock('./TerminalWebView', () => ({}));
vi.mock('./useTerminal', () => ({}));
vi.mock('@/features/tabs/PlaceholderTab', () => ({}));
vi.mock('./TerminalTopBar', () => ({ TerminalTopBar: () => null }));
vi.mock('./sidePanelPreference', () => ({ useSidePanel: (read: (state: object) => unknown) => read({ expanded: false, setExpanded: () => undefined }) }));

const { TerminalScreen } = await import('./TerminalScreen');
const { useLastTabs } = await import('./useLastTabs');

const tab = (id: string, type: ToolPanel['type'], position: number): ToolPanel => ({ id, sessionId: 'p1', type, title: id, state: { isActive: false, customState: {} }, metadata: { createdAt: '', lastActiveAt: '', position } });
const chat = tab('chat', 'chat', 0);
const page = tab('page', 'browser', 1);
const diff = tab('diff', 'diff', 2);
const session = { session: { id: 's1', name: 'Build', panelIds: { claude: 'chat' } }, panel: chat, internalSession: { id: 'p1' } } as unknown as Parameters<typeof TerminalScreen>[0]['session'];
/** The desktop showing two tabs side by side, the left one in use. */
const desktopSplit = (left: string, right: string) => ({
  root: { type: 'split', id: 'root', direction: 'row', sizes: [50, 50], children: [left, right].map(id => ({ type: 'group', id: `g-${id}`, panelIds: [id], activePanelId: id })) },
  focusedGroupId: `g-${left}`,
}) as unknown as SessionPanelLayout;

let screen: 'session' | 'pane' | null = null;
function Phone() {
  const [, setDraws] = useState(0);
  phone.redraw = () => setDraws(draws => draws + 1);
  return screen ? createElement(TerminalScreen, { paneId: 'p1', session: screen === 'session' ? session : undefined }) : null;
}
/** Each change to the route draws the screen again, which can change it once more. */
const settle = async () => { for (let draw = 0; draw < 8; draw++) await vi.advanceTimersByTimeAsync(100); };
/** Opens the screen as a row on Home does, or as a link that names a tab. */
const open = async (what: 'session' | 'pane', params: Params = {}) => {
  phone.params = params;
  screen = what;
  phone.redraw();
  await settle();
  return shown();
};
const redraw = async () => { phone.redraw(); await settle(); };
const leave = async () => { screen = null; phone.redraw(); await settle(); };
const pick = async (panel: ToolPanel) => { phone.pick(panel); await settle(); };
const shown = () => [...phone.shown].sort();

beforeEach(async () => {
  vi.useFakeTimers();
  useLastTabs.getState().forget('host-1');
  Object.assign(phone, { wide: false, listed: true, unreadable: false, agents: {}, params: {}, panels: [chat, page, diff], hostActive: undefined, layout: null, activated: [] });
  screen = null;
  drawTouchable(createElement(Phone));
  await settle();
});
afterEach(async () => {
  await leave();
  vi.useRealTimers();
});

describe('coming back to a Session on a phone', () => {
  it('opens on the chat the first time, then on the tab it was left on, without moving the desktop', async () => {
    expect(await open('session')).toEqual(['chat']);
    await pick(page);
    await leave();
    phone.activated = [];
    expect(await open('session')).toEqual(['page']);
    expect(phone.activated).toEqual([]);
  });

  it('opens on the tab a link or an alert names, and on that one the next time', async () => {
    await open('session');
    await pick(page);
    await leave();
    expect(await open('session', { panelId: 'chat' })).toEqual(['chat']);
    await leave();
    expect(await open('session')).toEqual(['chat']);
  });

  it('shows nothing else first while the computer has not answered with its tabs yet', async () => {
    await open('session');
    await pick(page);
    await leave();
    phone.listed = false;
    expect(await open('session')).toEqual([]);
    phone.listed = true;
    await redraw();
    expect(shown()).toEqual(['page']);
  });

  it('opens on the chat when the tab is gone', async () => {
    await open('session');
    await pick(page);
    await leave();
    phone.panels = [chat, diff];
    expect(await open('session')).toEqual(['chat']);
  });

  it('opens on the chat while the computer cannot read its tabs, and on the tab once it can', async () => {
    await open('session');
    await pick(page);
    await leave();
    Object.assign(phone, { listed: false, unreadable: true });
    expect(await open('session')).toEqual(['chat']);
    await leave();
    Object.assign(phone, { listed: true, unreadable: false });
    expect(await open('session')).toEqual(['page']);
  });
});

describe('coming back to a Pane whose agent waits for an answer', () => {
  it('opens on the tab that waits, wherever the Pane was left', async () => {
    await open('pane');
    await pick(diff);
    await leave();
    phone.agents = { shell: 'working', chat: 'blocked' };
    expect(await open('pane')).toEqual(['chat']);
  });

  it('opens on the tab the widget says waits, while the phone still has its agent at work', async () => {
    await open('pane');
    await pick(diff);
    await leave();
    phone.agents = { chat: 'working' };
    // The widget has read the computer since; the phone, just opened, has not.
    const feed = { key: 'host-1', name: 'Mac mini', snapshot: {
      projects: [{ id: 1, name: 'Pane', sessions: [{ id: 'p1', name: 'build', createdAt: '2026-11-30T09:00:00Z' }] }],
      statuses: { agentStatus: { chat: 'blocked' }, agentStatusSession: { chat: 'p1' }, agentType: {}, unseen: {} },
    } } as MachineFeed;
    const [row] = buildWidgetSnapshot({ computers: [{ feed, color: { light: '', dark: '' }, history: null }], updatedAt: 0, now: 0, clock: String }).waiting;
    expect(row?.question).toBe('Waiting in its terminal');
    const link = parseIncomingLink(row?.link ?? '');
    expect(await open('pane', { panelId: link.type === 'open' ? link.target.panelId : undefined })).toEqual(['chat']);
  });

  it('opens on the tab it was left on while its agents only work', async () => {
    await open('pane');
    await pick(diff);
    await leave();
    phone.agents = { chat: 'working' };
    expect(await open('pane')).toEqual(['diff']);
  });

  it('keeps the page beside it on a tablet', async () => {
    phone.wide = true;
    await open('session');
    await pick(page);
    await leave();
    phone.agents = { chat: 'blocked' };
    expect(await open('session')).toEqual(['chat', 'page']);
  });
});

it('comes back to a Pane’s tab, whichever one the desktop has in front since', async () => {
  phone.hostActive = page;
  expect(await open('pane')).toEqual(['page']);
  await pick(chat);
  await leave();
  phone.hostActive = page;
  expect(await open('pane')).toEqual(['chat']);
});

it('stays on the tab a Pane shows in place of one that is gone, when the desktop goes to another', async () => {
  await open('pane');
  await pick(diff);
  await leave();
  phone.panels = [chat, page];
  phone.hostActive = page;
  expect(await open('pane')).toEqual(['page']);
  phone.hostActive = chat;
  await redraw();
  expect(shown()).toEqual(['page']);
});

describe('coming back to a Session on a tablet', () => {
  beforeEach(() => { phone.wide = true; });

  it('shows the two tabs it was left on where the desktop shows one', async () => {
    await open('session');
    await pick(page);
    expect(shown()).toEqual(['chat', 'page']);
    await leave();
    expect(await open('session')).toEqual(['chat', 'page']);
  });

  it('shows the desktop’s split, with the tab last in use here in its place', async () => {
    phone.layout = desktopSplit('chat', 'page');
    expect(await open('session')).toEqual(['chat', 'page']);
    await pick(diff);
    await leave();
    expect(await open('session')).toEqual(['chat', 'diff']);
    await leave();
    phone.panels = [chat, page];
    expect(await open('session')).toEqual(['chat', 'page']);
  });

  it('puts a tab picked before the desktop’s split came in its place there', async () => {
    await open('session');
    await pick(diff);
    phone.layout = desktopSplit('chat', 'page');
    await redraw();
    expect(shown()).toEqual(['chat', 'diff']);
  });
});

it('keeps a chat\'s files on their way when it moves to the other column', async () => {
  phone.wide = true;
  await open('pane', { panelId: 'page', beside: 'chat' });
  expect(shown()).toEqual(['chat', 'page']);
  const uploads = phone.uploads.chat;
  expect(uploads).toBeDefined();
  // The sides swap, and swap back.
  for (const params of [{ panelId: 'chat', beside: 'page' }, { panelId: 'page', beside: 'chat' }]) {
    phone.uploads = {};
    phone.params = params;
    await redraw();
    expect(phone.uploads.chat).toBe(uploads);
  }
});

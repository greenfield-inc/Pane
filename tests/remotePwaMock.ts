import type { Page } from '@playwright/test';
import type { OrchestrationSessionRecord } from '../shared/types/orchestrationSession';
import { PANE_CHAT_AGENT_LABELS } from '../shared/types/paneChat';
import { boundary, decodeBoundary, type JsonValue } from '../shared/validation/boundaryDecoder';
import type { StoppedSignIn } from '../shared/types/browser';
import type { ListeningPortsSnapshot } from '../shared/types/listeningPorts';

// Test harness for the Remote Pane PWA — the browser-served surface at
// `/remote.html`, which talks to a remote Pane daemon over HTTP+SSE rather than
// to Electron. Nothing here touches `window.electronAPI`; see
// `tests/electronApiMock.ts` for the desktop equivalent.

export interface RemotePwaMockOptions {
  /** Panes the mock host reports, in sidebar order. */
  sessionNames?: string[];
  /** Enable one voice mode without a real transcription service. */
  voiceMode?: 'streaming' | 'recorded';
  /** Panels the selected pane reports, in host order. */
  panelTitles?: string[];
  /** Each panel's type, by index into panelTitles; terminal when absent. */
  panelTypes?: string[];
  /** Host-defined terminal shortcuts offered in the mobile input bar. */
  shortcuts?: Array<{ id: string; key: string; label: string; text: string }>;
  /** Index of the panel the host reports as active. */
  activePanelIndex?: number;
  /** Orchestration Sessions the mock host reports. */
  orchestrationSessionNames?: string[];
  /** Browser panels after the terminals, by title and saved URL ('' for a new tab). */
  /** `driver` is the tab's driver in its state: an agent driving makes the web app stream it. */
  browserPanels?: Array<{ title: string; url: string; driver?: { by: 'agent'; agent: string } }>;
  /** What `ports:list` answers. */
  ports?: ListeningPortsSnapshot;
  /** Worktree files by relative path, served through `file:*`; adds the Explorer tab last. Binary files are `null`. */
  files?: Record<string, string | null>;
  /** Answers the text file commands instead of `files`, as a host with a real folder does. */
  fileCommands?: (channel: string, args: JsonValue[]) => Promise<JsonValue>;
  /** Agent statuses the host already reports when the PWA connects. */
  agentStatuses?: RemotePwaMockHost['agentStatuses'];
  /** Each Session's activity the host reports; null for a host too old to have it. */
  sessionActivity?: RemotePwaMockHost['sessionActivity'];
  /** The host streams its browser tabs (S2); without it the host is older and the PWA loads its own copy. */
  browserStream?: { driver?: { by: 'agent'; agent: string } | { by: 'person' }; signIn?: StoppedSignIn };
}

/**
 * The mock host's mutable state. Tests change it to stand in for work done on
 * the host (desktop, CLI or another device) while the PWA is not listening.
 */
export interface RemotePwaMockHost {
  panes: MockPane[];
  archivedPanes: MockPane[];
  sessions: OrchestrationSessionRecord[];
  /** The selected pane's worktree; `file:write` changes it. */
  files: Record<string, string | null>;
  fileCommands?: RemotePwaMockOptions['fileCommands'];
  /** The host's last-used tab per Pane, as `panels:set-active` and host activations leave it. */
  activePanelIds: Record<string, string>;
  /** Extra panels in each Session's workspace Pane (keyed by Session id), after its agent chats. */
  sessionTools: Record<string, Array<{ id: string; title: string }>>;
  /** While set, the host holds its reply on that channel until the promise settles. */
  held: Record<string, Promise<void>>;
  /** The `panels:agent-statuses` baseline: what the host's agents are doing now. */
  agentStatuses: Array<{ sessionId: string; panelId: string; state: 'blocked' | 'working' | 'idle' | 'unknown' }>;
  /** The `orchestration-sessions:activity-list` baseline; null for a host without it. */
  sessionActivity: Array<{ sessionId: string; state: 'working' | 'idle'; workingPanes: number }> | null;
  /** A streaming host's tab state, and every browser:input, browser:watch and browser:driver call it got. */
  browserStream: (RemotePwaMockOptions['browserStream'] & { calls: Array<{ channel: string; args: JsonValue[] }>; version: number; servedVersion?: number }) | null;
}

/** A small JPEG the streaming mock host sends as every frame. */
const MOCK_STREAM_FRAME = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAUKADAAQAAAABAAAAPAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAPABQAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQABf/aAAwDAQACEQMRAD8A+X6KKK/vw/ncKKKKACiiigAooooAKKKKAP/Q+X6KKK/vw/ncKKKKACiiigAooooAKKKKAP/R+X6KKK/vw/ncKKKKACiiigAooooAKKKKAP/S+X6KKK/vw/ncKKKKACiiigAooooAKKKKAP/Z';

const PROFILE = {
  id: 'anim-host',
  label: 'MacBook Pro',
  baseUrl: 'http://anim-pane.test/remote/browser',
  token: 'anim-token-12345678',
  transport: 'http+sse',
} as const;

// Enough scrollback that the terminal reads as a working shell in the clips and
// the scroll joystick has something to move over.
const TERMINAL_SCROLLBACK = [
  '\x1b[32m➜\x1b[0m  \x1b[36mpane\x1b[0m git:(\x1b[31manimations-for-the-pane-web-app\x1b[0m) pnpm lint\r\n',
  '\r\n',
  '> pane@2.4.66 lint /Users/dev/pane\r\n',
  '> node scripts/lint.mjs\r\n',
  '\r\n',
  '  \x1b[32m✓\x1b[0m oxlint      \x1b[90m412 files\x1b[0m\r\n',
  '  \x1b[32m✓\x1b[0m eslint      \x1b[90m88 files\x1b[0m\r\n',
  '  \x1b[32m✓\x1b[0m knip        \x1b[90mno unused exports\x1b[0m\r\n',
  '  \x1b[32m✓\x1b[0m boundaries  \x1b[90mconformant\x1b[0m\r\n',
  '\r\n',
  '\x1b[32m➜\x1b[0m  \x1b[36mpane\x1b[0m git:(\x1b[31manimations-for-the-pane-web-app\x1b[0m) ',
].map((data) => ({
  sessionId: 'anim-remote-0',
  type: 'stdout' as const,
  data,
  timestamp: new Date(0).toISOString(),
}));

const baseSession = {
  prompt: 'evidence fixture',
  status: 'running',
  createdAt: new Date(0).toISOString(),
  lastActivity: new Date(0).toISOString(),
  output: [],
  jsonMessages: [],
  isRunning: true,
  permissionMode: 'ignore',
  projectId: 1,
  isFavorite: false,
  toolType: 'none',
  archived: false,
};

type MockPane = typeof baseSession & { id: string; name: string; worktreePath: string; displayOrder: number };

function buildFixtures(options: RemotePwaMockOptions) {
  const sessionNames = options.sessionNames ?? [
    'scrub Sentry request bodies',
    'server-side funnel events',
    'sms opt-in consent at signup',
  ];
  const panelTitles = options.panelTitles ?? ['claude', 'shell'];

  const sessions: MockPane[] = sessionNames.map((name, index) => ({
    ...baseSession,
    id: `anim-remote-${index}`,
    name,
    worktreePath: `/Users/dev/pane/worktrees/${index}`,
    displayOrder: index,
  }));

  const project = {
    id: 1,
    name: 'dcouple/pane',
    path: '/Users/dev/pane',
    active: true,
    created_at: new Date(0).toISOString(),
    updated_at: new Date(0).toISOString(),
    sessions,
  };

  // Every Pane has the same tabs; the first Pane keeps the historic ids.
  const panel = (paneId: string, type: string, title: string, index: number, customState?: { currentUrl: string }) => ({
    id: paneId === sessions[0].id ? `anim-panel-${index}` : `${paneId}-panel-${index}`,
    sessionId: paneId,
    type,
    title,
    state: { isActive: index === 0, hasBeenViewed: index === 0, customState },
    metadata: {
      createdAt: new Date(0).toISOString(),
      lastActiveAt: new Date(0).toISOString(),
      position: index,
    },
  });
  const panelsFor = (paneId: string) => {
    const panels = [
      ...panelTitles.map((title, index) => panel(paneId, options.panelTypes?.[index] ?? 'terminal', title, index)),
      ...(options.browserPanels ?? []).map((browser, index) => (
        panel(paneId, 'browser', browser.title, panelTitles.length + index, browser.driver ? { currentUrl: browser.url, driver: browser.driver } : { currentUrl: browser.url })
      )),
    ];
    if (options.files) panels.push(panel(paneId, 'explorer', 'Explorer', panels.length));
    return panels;
  };

  const affordances = {
    terminalShortcuts: options.shortcuts ?? [
      { id: 's1', key: 'r', label: 'Run the test suite', text: 'pnpm test', enabled: true },
      { id: 's2', key: 'l', label: 'Lint and typecheck', text: 'pnpm lint && pnpm typecheck', enabled: true },
      { id: 's3', key: 'g', label: 'Status', text: 'git status --short', enabled: true },
    ],
    customCommands: [
      { name: 'Codex', command: 'codex' },
    ],
    sessionAgents: { agents: ['claude', 'codex'], defaultAgent: 'codex' },
    voiceTranscription: {
      availableModes: options.voiceMode ? [options.voiceMode] : [],
      defaultMode: options.voiceMode ?? 'streaming',
      configured: {
        cleanup: false, recorded: false, streaming: false,
        fal: false, deepgram: false, openRouter: false,
      },
      modes: {
        streaming: { label: 'Live', priceLabel: '', latencyLabel: '', recommended: true },
        recorded: { label: 'Batch', priceLabel: '', latencyLabel: '', recommended: false },
      },
    },
  };

  const panelsByPane = Object.fromEntries(sessions.map(pane => [pane.id, panelsFor(pane.id)]));
  const host: RemotePwaMockHost = {
    panes: sessions,
    archivedPanes: [],
    sessions: (options.orchestrationSessionNames ?? []).map(buildOrchestrationSession),
    files: { ...options.files },
    fileCommands: options.fileCommands,
    activePanelIds: Object.fromEntries(sessions.map(pane => [pane.id, panelsByPane[pane.id][options.activePanelIndex ?? 0].id])),
    sessionTools: {},
    held: {},
    agentStatuses: options.agentStatuses ?? [],
    sessionActivity: options.sessionActivity === undefined ? [] : options.sessionActivity,
    browserStream: options.browserStream ? { ...options.browserStream, calls: [], version: 1 } : null,
  };

  const ports = options.ports ?? { host: 'MacBook Pro', ports: [] };
  return { project, panelsByPane, panel, affordances, host, ports };
}

function buildOrchestrationSession(name: string, index: number): OrchestrationSessionRecord {
  const id = `__orchestration_session_mock-${index}__`;
  return {
    id,
    name,
    archived: false,
    isPinned: false,
    agent: 'claude',
    internalSessionId: `${id}terminal__`,
    panelIds: { claude: `${id}claude`, codex: `${id}codex`, cursor: `${id}cursor`, opencode: `${id}opencode`, pi: `${id}pi`, agy: `${id}agy` },
    goal: '',
    context: '',
    decisions: [],
    blockers: [],
    nextAction: '',
    evidence: [],
    outputs: [],
    associations: [],
    activity: [],
    revision: 1,
    createdAt: new Date(index * 1000).toISOString(),
    updatedAt: new Date(index * 1000).toISOString(),
  };
}

function sessionPanel(session: OrchestrationSessionRecord, id: string, title: string, position: number) {
  return {
    id,
    sessionId: session.internalSessionId,
    type: 'terminal',
    title,
    state: { isActive: position === 0, hasBeenViewed: true },
    metadata: { createdAt: session.createdAt, lastActiveAt: session.createdAt, position },
  };
}

/**
 * A Session's workspace Pane in host order: its agent chat, its tools, and the
 * chats of agents it no longer uses (which the PWA hides) between them.
 */
function sessionWorkspace(session: OrchestrationSessionRecord, tools: Array<{ id: string; title: string }> = []) {
  const chat = sessionPanel(session, session.panelIds[session.agent], PANE_CHAT_AGENT_LABELS[session.agent], 0);
  if (tools.length === 0) return [chat];
  const otherAgent = session.agent === 'codex' ? 'claude' : 'codex';
  const [first, ...rest] = tools.map((tool, index) => sessionPanel(session, tool.id, tool.title, index + 1));
  return [chat, first, sessionPanel(session, session.panelIds[otherAgent], PANE_CHAT_AGENT_LABELS[otherAgent], tools.length + 1), ...rest];
}

/** The agent chat a mock Session opens on, shaped like the host's Session view. */
function orchestrationSessionView(session: OrchestrationSessionRecord) {
  const panel = sessionPanel(session, session.panelIds[session.agent], PANE_CHAT_AGENT_LABELS[session.agent], 0);
  return {
    session,
    internalSession: {
      ...baseSession,
      id: session.internalSessionId,
      name: session.name,
      worktreePath: `/Users/dev/.pane/sessions/${session.id}`,
      isHidden: true,
    },
    panel,
    agent: session.agent,
    cwd: `/Users/dev/.pane/sessions/${session.id}`,
    guidePath: '/Users/dev/.pane/guide.md',
    started: true,
  };
}

/**
 * Runs in the page before the PWA loads. The saved profile is seeded into
 * localStorage so the connection screen offers a one-click Connect.
 */
function installClientMocks(profile: typeof PROFILE): void {
  window.localStorage.setItem('pane.remotePwa.savedProfiles', JSON.stringify([profile]));

  // The PWA opens an EventSource for host push events. It stays quiet unless a
  // test sends an event (`emitRemoteHostEvent`), and it has to be able to
  // *drop*, because losing the host is the defining event of using Pane from a
  // phone and the status bar's motion is about saying so.
  class MockEventSource {
    onopen: ((event: Event) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    constructor(readonly url: string) {
      // Handed to the registrar rather than aliased into a local, so the
      // newest stream is reachable without keeping a `self` around.
      register(this);
      // While the host is held down, the client's retries connect to nothing —
      // which is what keeps `reconnecting` on screen for as long as a caller
      // needs rather than for one backoff interval.
      if (!held) {
        window.setTimeout(() => this.open(), 0);
      }
    }
    readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();
    addEventListener(name: string, listener: (event: MessageEvent) => void): void {
      this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
    }
    removeEventListener(): void {}
    private closed = false;
    open(): void {
      if (this.closed) return;
      this.onopen?.(new Event('open'));
      const data = JSON.stringify({ timestamp: new Date().toISOString(), replay: 'none' });
      for (const listener of this.listeners.get('ready') ?? []) listener(new MessageEvent('ready', { data }));
    }
    close(): void { this.closed = true; }
  }

  let live: MockEventSource | undefined;
  let held = false;
  const register = (source: MockEventSource) => { live = source; };

  Object.defineProperty(window, 'EventSource', { configurable: true, value: MockEventSource });

  // Drops the stream the way a phone leaving wifi does, and keeps it down. The
  // client's own backoff walks the status to `reconnecting` and keeps retrying
  // into the void until the host is brought back.
  Object.defineProperty(window, '__paneRemoteDropConnection', {
    configurable: true,
    value: () => {
      held = true;
      live?.onerror?.(new Event('error'));
    },
  });

  // Delivers one host event on the live stream, as the daemon's SSE does.
  Object.defineProperty(window, '__paneRemoteEmit', {
    configurable: true,
    value: (channel: string, args: unknown[]) => {
      const data = JSON.stringify({ channel, args, timestamp: new Date().toISOString() });
      for (const listener of live?.listeners.get('daemon-event') ?? []) listener(new MessageEvent('daemon-event', { data }));
    },
  });

  Object.defineProperty(window, '__paneRemoteHeartbeat', {
    configurable: true,
    value: (timestamp: string) => {
      for (const listener of live?.listeners.get('heartbeat') ?? []) listener(new MessageEvent('heartbeat', { data: JSON.stringify({ timestamp }) }));
    },
  });

  // Lets the next retry through, and opens the one already waiting so the
  // recovery does not have to sit out another backoff interval.
  Object.defineProperty(window, '__paneRemoteRestoreConnection', {
    configurable: true,
    value: () => {
      held = false;
      live?.open();
    },
  });
}

/**
 * Stands up a fake remote Pane host and drives the PWA to its connected state.
 * The saved profile is seeded into localStorage, so the PWA reconnects to it on
 * open rather than needing a pasted code.
 */
export async function openConnectedRemotePwa(
  page: Page,
  options: RemotePwaMockOptions = {},
): Promise<RemotePwaMockHost> {
  const fixtures = buildFixtures(options);
  hostFixtures.set(fixtures.host, fixtures);
  pageHosts.set(page, fixtures.host);

  await page.addInitScript(installClientMocks, PROFILE);

  await installRemoteHostRoute(page, fixtures);

  await page.goto('/remote.html', { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.getByRole('tablist', { name: 'Remote tool panels' }).waitFor();
  await page.getByRole('status').filter({ hasText: /^Connected to/ }).waitFor();
  return fixtures.host;
}

/**
 * How long a reload may take to show the PWA's first screen. A shard that starts
 * with a remote PWA test reloads against a cold Vite server, which can take well
 * over the default 5 s to serve the app's modules again.
 */
const REMOTE_PWA_RELOAD_TIMEOUT_MS = 20_000;

/**
 * Reloads the PWA and waits until it has drawn its first screen: the panel tabs,
 * the Disconnect button of a host it is still reaching, or the connect form.
 * The test's own assertions then run against a loaded app.
 */
export async function reloadRemotePwa(page: Page): Promise<void> {
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.getByRole('tablist', { name: 'Remote tool panels' })
    .or(page.getByRole('button', { name: 'Disconnect' }))
    .or(page.getByRole('button', { name: 'Connect', exact: true }))
    .first()
    .waitFor({ timeout: REMOTE_PWA_RELOAD_TIMEOUT_MS });
}

/** Changes what the host answers to `ports:list` from now on, without sending `ports:changed`. */
export function setRemoteHostPorts(page: Page, ports: ListeningPortsSnapshot): void {
  const host = pageHosts.get(page);
  const fixtures = host ? hostFixtures.get(host) : undefined;
  if (!fixtures) throw new Error('Open the host with openConnectedRemotePwa first.');
  fixtures.ports = ports;
}

/**
 * Drops the host's event stream, the way a phone leaving wifi does, and holds it
 * down. The client's own backoff walks the status to `reconnecting` and stays
 * there — deliberately, because a host that came straight back would leave the
 * reconnecting state on screen for a single backoff interval, which is not long
 * enough to assert against or to record.
 *
 * Pair with `restoreRemoteConnection` to complete the round trip.
 */
export async function dropRemoteConnection(page: Page): Promise<void> {
  await page.evaluate(() => {
    const drop = window.__paneRemoteDropConnection;
    if (!drop) throw new Error('Remote PWA mock is not installed on this page.');
    drop();
  });
}

const pageHosts = new WeakMap<Page, RemotePwaMockHost>();
const hostFixtures = new WeakMap<RemotePwaMockHost, ReturnType<typeof buildFixtures>>();

/**
 * Connects another client (its own browser context, so its own storage) to a
 * host already opened with `openConnectedRemotePwa`. Both clients share the
 * host's state.
 */
export async function connectAnotherRemoteClient(page: Page, host: RemotePwaMockHost): Promise<void> {
  const fixtures = hostFixtures.get(host);
  if (!fixtures) throw new Error('Open the host with openConnectedRemotePwa first.');
  pageHosts.set(page, host);
  await page.addInitScript(installClientMocks, PROFILE);
  await installRemoteHostRoute(page, fixtures);
  await page.goto('/remote.html', { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.getByRole('tablist', { name: 'Remote tool panels' }).waitFor();
  await page.getByRole('status').filter({ hasText: /^Connected to/ }).waitFor();
}

/** Sends one host event to this client, the way the daemon's event stream does. */
export async function emitRemoteHostEvent(page: Page, channel: string, ...args: JsonValue[]): Promise<void> {
  const host = pageHosts.get(page);
  if (host && channel === 'panel:agentStatus') {
    const status = decodeBoundary(args[0], boundary.object({ panelId: boundary.string, sessionId: boundary.string, state: boundary.enumeration('blocked', 'working', 'idle', 'unknown') }));
    host.agentStatuses = [...host.agentStatuses.filter(item => item.panelId !== status.panelId), status];
  }
  if (host?.sessionActivity && channel === 'orchestration-sessions:activity') {
    const activity = decodeBoundary(args[0], boundary.object({ sessionId: boundary.string, state: boundary.enumeration('working', 'idle'), workingPanes: boundary.number }));
    host.sessionActivity = [...host.sessionActivity.filter(item => item.sessionId !== activity.sessionId), activity];
  }
  await page.evaluate(({ channel, args }) => {
    const emit = window.__paneRemoteEmit;
    if (!emit) throw new Error('Remote PWA mock is not installed on this page.');
    emit(channel, args);
  }, { channel, args });
}

/** Sets the sign-in the host's tab stopped (browser:view signIn), or clears it as the page's next load does. */
export function setRemoteBrowserSignIn(page: Page, signIn: StoppedSignIn | undefined): void {
  const stream = pageHosts.get(page)?.browserStream;
  if (!stream) throw new Error('The mock host does not stream its browser tab.');
  stream.signIn = signIn;
  stream.version += 1;
}

/** Sets the driver in the host's browser tab state, as an agent's call or a Take over does, and tells the web app. */
export async function setRemoteBrowserDriver(page: Page, driver: { by: 'agent'; agent: string } | { by: 'person'; agentWaiting?: string } | undefined): Promise<void> {
  const host = pageHosts.get(page);
  const fixtures = host ? hostFixtures.get(host) : undefined;
  const panel = fixtures && Object.values(fixtures.panelsByPane).flat().find(candidate => candidate.type === 'browser');
  if (!panel) throw new Error('The mock host has no browser tab.');
  // SAFETY: A browser panel's custom state is its BrowserPanelState, a plain JSON object.
  const { driver: _old, ...rest } = (panel.state.customState ?? {}) as Record<string, JsonValue>;
  panel.state = { ...panel.state, customState: driver ? { ...rest, driver } : rest };
  if (host?.browserStream) {
    host.browserStream.driver = driver?.by === 'agent' ? driver : driver ? { by: 'person' } : undefined;
    host.browserStream.version += 1;
  }
  await emitRemoteHostEvent(page, 'panel:updated', JSON.parse(JSON.stringify(panel)));
}

/** Brings the held host back, settling the status to `connected`. */
export async function restoreRemoteConnection(page: Page): Promise<void> {
  await page.evaluate(() => {
    const restore = window.__paneRemoteRestoreConnection;
    if (!restore) throw new Error('Remote PWA mock is not installed on this page.');
    restore();
  });
}

declare global {
  interface Window {
    /** Installed by `openConnectedRemotePwa`; see `dropRemoteConnection`. */
    __paneRemoteDropConnection?: () => void;
    /** Installed by `openConnectedRemotePwa`: one heartbeat on the live stream. */
    __paneRemoteHeartbeat?: (timestamp: string) => void;
    /** Installed by `openConnectedRemotePwa`; see `restoreRemoteConnection`. */
    __paneRemoteRestoreConnection?: () => void;
    /** Installed by `openConnectedRemotePwa`; see `emitRemoteHostEvent`. */
    __paneRemoteEmit?: (channel: string, args: unknown[]) => void;
  }
}

/** Serves the daemon's invoke endpoint for the channels the PWA calls. */
async function installRemoteHostRoute(
  page: Page,
  fixtures: ReturnType<typeof buildFixtures>,
): Promise<void> {
  await page.route('http://anim-pane.test/**', async (route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      return;
    }

    // SAFETY: the test route receives the remote invoke envelope emitted by this fixture.
    const body = JSON.parse(request.postData() ?? '{}') as { channel?: string; args?: JsonValue[] };
    const { host } = fixtures;
    const args = body.args ?? [];
    // SAFETY: the PWA sends a `{ sessionId }` selector first on every orchestration channel.
    const sessionId = (args[0] as { sessionId?: string } | null)?.sessionId;
    const session = host.sessions.find(candidate => candidate.id === sessionId);
    const ownerSession = host.sessions.find(candidate => candidate.internalSessionId === args[0]);
    let result: JsonValue | ListeningPortsSnapshot = null;
    if (body.channel) await host.held[body.channel];

    switch (body.channel) {
      case 'sessions:get-all-with-projects':
        result = [{ ...fixtures.project, sessions: host.panes }];
        break;
      case 'sessions:get-archived-with-projects':
        result = host.archivedPanes.length > 0 ? [{ ...fixtures.project, sessions: host.archivedPanes }] : [];
        break;
      case 'sessions:delete':
        host.archivedPanes.push(...host.panes.filter(pane => pane.id === args[0]));
        host.panes = host.panes.filter(pane => pane.id !== args[0]);
        break;
      case 'sessions:toggle-favorite':
        for (const pane of host.panes) {
          if (pane.id !== args[0]) continue;
          pane.isFavorite = !pane.isFavorite;
          result = { isFavorite: pane.isFavorite, favoritePinnedAt: new Date().toISOString() };
        }
        break;
      case 'sessions:restore':
        host.panes.push(...host.archivedPanes.filter(pane => pane.id === args[0]));
        host.archivedPanes = host.archivedPanes.filter(pane => pane.id !== args[0]);
        break;
      case 'panels:agent-statuses':
        result = { success: true, data: host.agentStatuses };
        break;
      case 'orchestration-sessions:activity-list':
        // An older host has no such command and answers as for any unknown one.
        result = host.sessionActivity ? { success: true, data: host.sessionActivity } : { success: false, error: 'No handler registered for orchestration-sessions:activity-list' };
        break;
      case 'panels:list':
        result = ownerSession ? sessionWorkspace(ownerSession, host.sessionTools[ownerSession.id]) : fixtures.panelsByPane[String(args[0])] ?? [];
        break;
      case 'panels:getActive':
        result = ownerSession
          ? orchestrationSessionView(ownerSession).panel
          : fixtures.panelsByPane[String(args[0])]?.find(panel => panel.id === host.activePanelIds[String(args[0])]) ?? null;
        break;
      case 'panels:set-active':
        host.activePanelIds[String(args[0])] = String(args[1]);
        result = { success: true };
        break;
      case 'orchestration-sessions:list':
        result = { success: true, data: { sessions: host.sessions } };
        break;
      case 'orchestration-sessions:get':
        result = session
          ? { success: true, data: orchestrationSessionView(session) }
          : { success: false, error: 'Session not found' };
        break;
      case 'orchestration-sessions:create': {
        // SAFETY: the create sheet sends an OrchestrationSessionCreateInput.
        const input = args[0] as { name: string; agent?: 'claude' | 'codex' | 'cursor'; isPinned?: boolean };
        const created = { ...buildOrchestrationSession(input.name, host.sessions.length + 10), agent: input.agent ?? 'claude', isPinned: input.isPinned ?? false };
        host.sessions.push(created);
        result = { success: true, data: orchestrationSessionView(created) };
        break;
      }
      case 'orchestration-sessions:update': {
        if (!session) {
          result = { success: false, error: 'Session not found' };
          break;
        }
        // SAFETY: the PWA sends an OrchestrationSessionUpdateInput second.
        Object.assign(session, args[1] as Partial<OrchestrationSessionRecord>, { updatedAt: new Date().toISOString() });
        result = { success: true, data: session };
        break;
      }
      case 'remote:pwa-affordances':
        result = fixtures.affordances;
        break;
      case 'projects:list-branches':
        result = [
          { name: 'origin/main', isCurrent: false, hasWorktree: false, isRemote: true },
          { name: 'main', isCurrent: true, hasWorktree: false, isRemote: false },
          { name: 'animations-for-the-pane-web-app', isCurrent: true, hasWorktree: true, isRemote: false },
        ];
        break;
      case 'projects:detect-branch':
        result = 'main';
        break;
      case 'ports:list':
        result = fixtures.ports;
        break;
      case 'panels:create': {
        // SAFETY: the PWA sends a CreatePanelRequest first.
        const request = args[0] as { sessionId: string; type: string; title: string };
        const existing = fixtures.panelsByPane[request.sessionId] ?? [];
        result = fixtures.panel(request.sessionId, request.type, request.title, existing.length, request.type === 'browser' ? { currentUrl: '' } : undefined);
        break;
      }
      case 'file:list': {
        // SAFETY: the PWA sends a FileListRequest first.
        const folder = (args[0] as { path?: string }).path ?? '';
        result = { success: true, files: listMockFolder(host.files, folder) };
        break;
      }
      case 'file:close-kept':
        result = host.fileCommands ? await host.fileCommands(body.channel, args) : { success: true };
        break;
      case 'file:read': {
        if (host.fileCommands) { result = await host.fileCommands(body.channel, args); break; }
        // SAFETY: the PWA sends a FileReadRequest first.
        const content = host.files[(args[0] as { filePath: string }).filePath];
        result = content === undefined ? { success: false, error: 'ENOENT' }
          : content === null ? { success: false, binary: true, error: 'Binary files cannot be edited as text' }
          : { success: true, content };
        break;
      }
      case 'file:write': {
        if (host.fileCommands) { result = await host.fileCommands(body.channel, args); break; }
        // SAFETY: the PWA sends a FileWriteRequest first.
        const request = args[0] as { filePath: string; content: string };
        host.files[request.filePath] = request.content;
        result = { success: true };
        break;
      }
      case 'sessions:get-diff-manifest':
        result = { success: true, data: MOCK_DIFF.manifest };
        break;
      case 'sessions:get-file-diff':
        result = { success: true, data: { patch: MOCK_DIFF.patch, status: 'changed' } };
        break;
      case 'panels:checkInitialized':
        result = true;
        break;
      case 'terminal:getState':
        result = { scrollbackBuffer: TERMINAL_SCROLLBACK };
        break;
      case 'browser:frame':
      case 'browser:view':
      case 'browser:input':
      case 'browser:watch':
      case 'browser:driver':
        result = await answerBrowser(host, body.channel, args);
        break;
      default:
        // Panel mutations and terminal writes acknowledge without doing work;
        // no clip depends on the host acting on them.
        result = null;
        break;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, result }),
    });
  });
}

/**
 * The browser stream channels (shared/types/browserStream.ts): one still frame, a tab state whose
 * driver Take over and Hand back change, and every call recorded. A host without the stream
 * answers as an older one does, for any unknown command.
 */
async function answerBrowser(host: RemotePwaMockHost, channel: string, args: JsonValue[]): Promise<JsonValue> {
  const stream = host.browserStream;
  if (!stream) return { success: false, error: `No handler registered for ${channel}` };
  const wait = () => new Promise(resolve => setTimeout(resolve, 1_000));
  if (channel === 'browser:frame') {
    if (Number(args[2]) >= 1) {
      await wait();
      return { unchanged: true, seq: 1 };
    }
    return { frame: { seq: 1, data: MOCK_STREAM_FRAME, width: 800, height: 600 } };
  }
  if (channel === 'browser:view') {
    if (Number(args[1]) >= stream.version) await wait();
    const view: JsonValue = { version: stream.version, url: 'https://example.com/signup', title: 'Sign up', loading: false, canGoBack: true, canGoForward: false, pointer: 'default', downloads: [], host: 'MacBook Pro' };
    stream.servedVersion = stream.version;
    const withSignIn = stream.signIn ? { ...view, signIn: stream.signIn } : view;
    return stream.driver ? { ...withSignIn, driver: stream.driver } : withSignIn;
  }
  stream.calls.push({ channel, args });
  if (channel === 'browser:driver') {
    stream.driver = args[1] === 'person' ? { by: 'person' } : { by: 'agent', agent: 'Claude Code' };
    stream.version += 1;
  }
  return channel === 'browser:input' ? { field: null } : { success: true };
}

/** The branch's changes, the way `sessions:get-diff-manifest` and `sessions:get-file-diff` answer. */
const MOCK_DIFF = {
  manifest: {
    files: [{ path: 'src/app.ts', kind: 'modified', additions: 1, deletions: 1, isBinary: false }],
    resolvedBase: { kind: 'comparison-base', ref: 'refs/remotes/origin/main' },
    stats: { additions: 1, deletions: 1, filesChanged: 1 },
  },
  patch: 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,2 +1,2 @@\n keep\n-const answer = 41;\n+const answer = 42;\n',
};

/** One folder of the mock worktree, folders first, the way `file:list` answers. */
function listMockFolder(files: Record<string, string | null>, folder: string) {
  const prefix = folder ? `${folder}/` : '';
  const entries = new Map<string, { name: string; path: string; isDirectory: boolean; size?: number }>();
  for (const [path, content] of Object.entries(files)) {
    if (!path.startsWith(prefix)) continue;
    const [name, ...rest] = path.slice(prefix.length).split('/');
    entries.set(name, rest.length
      ? { name, path: `${prefix}${name}`, isDirectory: true }
      : { name, path, isDirectory: false, size: content?.length ?? 1024 });
  }
  return [...entries.values()].sort((a, b) => (a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1));
}

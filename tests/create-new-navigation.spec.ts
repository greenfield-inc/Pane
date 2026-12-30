// New, Send, and where you end up: from every place New can be opened, with everything that can
// move underneath while you type or while the create runs. create-new.spec.ts covers the page itself.
import { expect, test, type Page } from '@playwright/test';
import { gotoApp } from './electronApiMock';
import { notifyFixture } from './fixtures/notifySnapshot';
import {
  dismissStartupDialogs, installSessionsFixture, paneFixture, sessionFixture, type SessionFixtureOptions, type UiSessionFixture,
} from './orchestrationSessionsFixture';
import type { MachineCommand } from '../shared/types/machineConnections';
import type { CreateSessionRequest } from '../shared/types/session';
import type { JsonObject } from '../shared/validation/boundaryDecoder';

const PROJECTS = [
  { id: 1, name: 'Shop', path: '/tmp/shop', active: true },
  { id: 2, name: 'Refunds', path: '/tmp/refunds', active: false },
];
const pane = (id: string, name: string, projectId: number, extra: JsonObject = {}) => ({ ...paneFixture(id, name, extra.isFavorite === true), projectId, ...extra });
const PANES = [
  pane('shop', 'checkout-latency', 1),
  pane('refunds', 'refund-emails', 2),
  pane('pinned', 'release-notes', 1, { isFavorite: true }),
  pane('joined', 'price-sync', 1),
  // Refunds' own Pane, which its repository view opens.
  pane('refunds-main', 'main', 2, { isMainRepo: true }),
];
const SESSIONS = [
  sessionFixture('busy', 'Warehouse prices', '', '', '2026-11-30T12:00:00.000Z', [{ paneId: 'joined', panelIds: [], attachedAt: '2026-11-30T12:00:00.000Z' }]),
  sessionFixture('quiet', 'Weekend blog post', '', '', '2026-11-29T12:00:00.000Z'),
  { ...sessionFixture('paused', 'Paused research', '', '', '2026-11-28T12:00:00.000Z'), paused: { at: '2026-11-28T13:00:00.000Z', by: 'person' } },
  sessionFixture('broken', 'Broken import', '', '', '2026-11-27T12:00:00.000Z'),
];

interface TestControls {
  /** `sessions.create` requests, as the renderer sent them. */
  paneRequests: Array<CreateSessionRequest & { clientRequestId: string }>;
  /** Machines the window was switched to. */
  switches: string[];
  /** Makes the next calls of these wait for `release`. */
  hold: (call: HeldCall) => void;
  release: (call: HeldCall) => void;
}
type HeldCall = 'layout' | 'create-session' | 'create-pane' | 'create-folder' | 'repository-pane' | 'machine-run' | 'switch' | 'launch-chat';
interface MockControls {
  emitRemoteDaemonResyncRequested: (event: { hostChanged: boolean }) => void;
  emitRemoteConnectionState: (updates: { status: 'restoring' | 'connected' }) => void;
  addSession: (session: JsonObject) => void;
  archiveSession: (id: string) => void;
  emitPaneFocusRequested: (paneId: string) => void;
  emitPaneOpenLink: (target: JsonObject) => void;
  holdOrchestrationLists: () => void;
  releaseOrchestrationLists: () => void;
  emitMachineEvent: (event: JsonObject) => void;
  getMachineRuns: () => Array<{ command: MachineCommand }>;
  getOrchestrationCreateInputs: () => JsonObject[];
  getOrchestrationSelectedSessionId: () => string | undefined;
}

async function openApp(page: Page, options: SessionFixtureOptions & { sessions?: UiSessionFixture[]; panes?: JsonObject[]; lateSessions?: boolean; held?: HeldCall } = {}) {
  const { sessions = SESSIONS, panes = PANES, lateSessions = false, held: heldCall, ...fixture } = options;
  await installSessionsFixture(page, sessions, panes, {
    projects: PROJECTS, activeProjectId: 1, notifySnapshot: notifyFixture(), ...fixture,
    initialConfig: { sessionProfilesEnabled: true, chatTabsEnabled: true, ...fixture.initialConfig },
  });
  await page.addInitScript(({ late, saved, heldFromStart }) => {
    const waiting = new Map<HeldCall, { until: Promise<void>; go: () => void }>();
    const held = (call: HeldCall) => waiting.get(call)?.until;
    const controls: TestControls = {
      paneRequests: [], switches: [],
      hold: call => {
        let go = () => {};
        const until = new Promise<void>(resolve => { go = resolve; });
        waiting.set(call, { until, go });
      },
      release: call => { waiting.get(call)?.go(); waiting.delete(call); },
    };
    Object.assign(window, { __newTest: controls });
    if (heldFromStart) controls.hold(heldFromStart);
    const { orchestrationSessions, sessions: panesApi, projects, folders, uiState, remoteDaemon, machines } = window.electronAPI;
    const { create, select } = orchestrationSessions;
    orchestrationSessions.create = async input => { await held('create-session'); return create(input); };
    orchestrationSessions.select = async selector => selector.sessionId === 'broken' ? { success: false, error: 'Broken import could not be opened' } : select(selector);
    panesApi.create = async request => {
      // SAFETY: the renderer always adds its request id, which the host echoes on session:created.
      controls.paneRequests.push(request as TestControls['paneRequests'][number]);
      await held('create-pane');
      return { success: true, data: { jobId: 'job-1' } };
    };
    const getPane = panesApi.get;
    panesApi.get = async id => id === 'gone' ? { success: false, error: 'This Pane is gone' } : getPane(id);
    const repositoryPane = panesApi.getOrCreateMainRepoSession;
    panesApi.getOrCreateMainRepoSession = async id => { await held('repository-pane'); return repositoryPane(id); };
    projects.listBranches = async () => ({ success: true, data: [{ name: 'origin/main', isCurrent: true, hasWorktree: false, isRemote: true }] });
    const getExpanded = uiState.getExpanded;
    uiState.getExpanded = async () => {
      const read = await getExpanded();
      return read.data ? { ...read, data: { ...read.data, expandedProjects: [1, 2], expandedSessions: ['busy'] } } : read;
    };
    const readLayout = uiState.getSessionWorkspaceLayout;
    uiState.getSessionWorkspaceLayout = async id => { await held('layout'); return readLayout(id); };
    const launchChat = uiState.getLaunchChat;
    uiState.getLaunchChat = async () => { await held('launch-chat'); return launchChat(); };
    const createFolder = folders.create;
    folders.create = async (...args) => { await held('create-folder'); return createFolder(...args); };
    const updateClient = remoteDaemon.updateClientState;
    remoteDaemon.updateClientState = async updates => {
      const result = await updateClient(updates);
      controls.switches.push(updates.activeProfileId ?? 'local');
      await held('switch');
      return result;
    };
    if (machines) {
      const run = machines.run;
      machines.run = async (...args) => { await held('machine-run'); return run(...args); };
    }
    // The window was last left on this Session.
    const layouts = '__pane_test_session_workspace_layouts__';
    if (saved && !localStorage.getItem(layouts)) {
      localStorage.setItem(layouts, JSON.stringify({ '': { version: 1, root: { type: 'session', id: 'tile', sessionId: 'quiet' }, focusedTileId: 'tile' } }));
    }
    // SAFETY: installSessionsFixture adds this control before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: MockControls };
    if (late) mockWindow.__paneTestElectronMock.holdOrchestrationLists();
  }, { late: lateSessions, saved: sessions.some(session => session.id === 'quiet'), heldFromStart: heldCall });
  await gotoApp(page);
  await dismissStartupDialogs(page);
}

/** Runs `use` in the page with this spec's controls, which openApp installs. */
const own = async <Result>(page: Page, use: (controls: TestControls) => Result) => (await page.evaluateHandle(() => {
  // SAFETY: openApp installs this before the app loads.
  const testWindow = window as typeof window & { __newTest: TestControls };
  return testWindow.__newTest;
})).evaluate(use);
/** The same with the mocked host's. */
const host = async <Result>(page: Page, use: (controls: MockControls) => Result) => (await page.evaluateHandle(() => {
  // SAFETY: installSessionsFixture installs this before the app loads.
  const mockWindow = window as typeof window & { __paneTestElectronMock: MockControls };
  return mockWindow.__paneTestElectronMock;
})).evaluate(use);

const newPage = (page: Page) => page.getByTestId('create-new-page');
const sidebar = (page: Page) => page.getByTestId('sidebar');
const newButton = (page: Page) => sidebar(page).getByRole('button', { name: 'New', exact: true });
const message = (page: Page) => newPage(page).getByRole('textbox', { name: 'Message', exact: true });
const send = (page: Page) => newPage(page).getByTestId('create-new-submit');
const project = (page: Page) => newPage(page).getByLabel('Project', { exact: true });
const sessionRow = (page: Page, id: string) => page.getByTestId(`orchestration-session-${id}`);
const paneRow = (page: Page, name: string) => sidebar(page).locator('[id^="project-sessions-"]').getByRole('button', { name: new RegExp(`^${name}`) }).and(page.locator('[data-row-open]'));
const current = (page: Page) => sidebar(page).locator('[aria-current="page"]');
const shownTile = (page: Page) => page.locator('[data-session-tile][data-session-focused="true"]');
const alerts = (page: Page) => page.getByRole('alert');

/** The Session is what the sidebar marks, what the main area shows and what the next launch opens on. */
async function expectOnSession(page: Page, id: string) {
  // The saved layout is read and written after the view opens, so it settles last.
  await expect.poll(() => page.evaluate(async () => {
    const layout = (await window.electronAPI.uiState.getSessionWorkspaceLayout(null)).data;
    return layout?.root.type === 'session' ? layout.root.sessionId : null;
  })).toBe(id);
  await expect(newPage(page)).toHaveCount(0);
  await expect(sessionRow(page, id)).toHaveAttribute('aria-current', 'page');
  await expect(current(page)).toHaveCount(1);
  await expect(shownTile(page)).toHaveAttribute('data-session-tile', id);
  await expect(alerts(page)).toHaveCount(0);
}

async function expectOnPane(page: Page, name: string) {
  await expect(newPage(page)).toHaveCount(0);
  await expect(paneRow(page, name)).toHaveAttribute('aria-current', 'page');
  await expect(current(page)).toHaveCount(1);
  // A Session that did not open still says so in the sidebar; the Pane shows no error of its own.
  await expect(alerts(page).and(page.locator(':not([data-testid="sidebar"] *)'))).toHaveCount(0);
}

async function writeSession(page: Page, text = 'Why are refund emails late?') {
  await newButton(page).click();
  await expect(newPage(page)).toHaveAttribute('data-mode', 'session');
  await message(page).fill(text);
}

/** New, open on a Session, makes a Pane instead. */
async function choosePane(page: Page) {
  await newPage(page).getByRole('button', { name: 'More options', exact: true }).click();
  await newPage(page).getByRole('radiogroup', { name: 'Create', exact: true }).getByText('Pane', { exact: true }).click();
  await newPage(page).getByRole('button', { name: 'Back', exact: true }).click();
}

/** Presses Create on a new Pane and leaves its setup running, as main does. */
async function askForPane(page: Page, inProject = 'Refunds', name = 'fresh-pane') {
  await sidebar(page).getByRole('button', { name: `New pane in ${inProject}`, exact: true }).click();
  await newPage(page).locator('#worktreeTemplate').fill(name);
  await send(page).click();
}

/** Main made the Pane the last request asked for. */
const paneArrives = (page: Page, name = 'fresh-pane') => page.evaluate(({ base }) => {
  // SAFETY: openApp and installSessionsFixture install these before the app loads.
  const testWindow = window as typeof window & { __newTest: TestControls; __paneTestElectronMock: MockControls };
  const { __newTest, __paneTestElectronMock } = testWindow;
  const request = __newTest.paneRequests[__newTest.paneRequests.length - 1];
  __paneTestElectronMock.addSession({ ...base, projectId: request.projectId ?? 0, clientRequestId: request.clientRequestId });
}, { base: paneFixture(`new-${name}`, name) });

/** Every place New can be pressed from, and how a person gets there. */
const PLACES: Array<{ place: string; go: (page: Page) => Promise<void>; empty?: boolean }> = [
  { place: 'Home', go: async () => {} },
  { place: 'an app with no Panes or Sessions', empty: true, go: async () => {} },
  { place: 'a Pane', go: async page => { await paneRow(page, 'checkout-latency').click(); await expect(paneRow(page, 'checkout-latency')).toHaveAttribute('aria-current', 'page'); } },
  { place: 'a pinned Pane', go: async page => { await sidebar(page).getByRole('button', { name: /^release-notes/ }).and(page.locator('[data-row-open]')).first().click(); } },
  { place: 'a Pane opened under its Session', go: async page => { await page.locator('[id^="orchestration-session-panes-"]').getByRole('button', { name: /^price-sync/ }).first().click(); } },
  { place: 'a Pane that is gone', go: async page => { await host(page, controls => controls.emitPaneFocusRequested('gone')); await expect(page.getByText('This Pane is gone')).toBeVisible(); } },
  { place: 'a repository', go: async page => { await host(page, controls => controls.emitPaneOpenLink({ kind: 'repo', repoId: 2 })); } },
  { place: 'a Session', go: async page => { await sessionRow(page, 'quiet').click(); await expect(shownTile(page)).toHaveAttribute('data-session-tile', 'quiet'); } },
  { place: 'a Session with Panes', go: async page => { await sessionRow(page, 'busy').click(); await expect(shownTile(page)).toHaveAttribute('data-session-tile', 'busy'); } },
  { place: 'a paused Session', go: async page => { await sessionRow(page, 'paused').click(); await expect(shownTile(page)).toHaveAttribute('data-session-tile', 'paused'); } },
  { place: 'a Session that did not open', go: async page => { await sessionRow(page, 'broken').click(); await expect(page.getByText('Broken import could not be opened').first()).toBeVisible(); } },
  { place: 'Approvals', go: async page => { await page.getByTestId('approvals-nav').click(); await expect(page.getByTestId('approvals-nav')).toHaveAttribute('aria-pressed', 'true'); } },
  { place: 'Resources', go: async page => { await sidebar(page).getByRole('button', { name: 'Resources', exact: true }).click(); } },
];

for (const { place, go, empty } of PLACES) {
  const options = empty ? { sessions: [], panes: [] } : {};
  test(`a new Session opens, from ${place}`, async ({ page }) => {
    await openApp(page, options);
    await go(page);
    await writeSession(page);
    await send(page).click();
    await expectOnSession(page, 'created-session-1');
  });

  test(`a new Pane opens, from ${place}`, async ({ page }) => {
    await openApp(page, options);
    await go(page);
    await askForPane(page);
    await expect(newPage(page)).toHaveCount(0);
    await paneArrives(page);
    await expectOnPane(page, 'fresh-pane');
  });
}

const REMOTE: SessionFixtureOptions = {
  computers: [{ id: 'build', label: 'build-box', routes: [{ id: 'public:https://build.example', kind: 'public', source: 'link', baseUrl: 'https://build.example', token: 'synthetic' }] }],
  machineConnections: {
    machines: [
      { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
      { id: 'build', label: 'build-box', kind: 'remote', status: 'online', offlineSince: null },
    ],
    reads: { build: {
      'orchestration-sessions:list': { success: true, data: { sessions: [] } },
      'projects:get-all': { success: true, data: [{ id: 7, name: 'Warehouse', path: '/srv/warehouse' }] },
      'projects:list-branches': { success: true, data: [
        { name: 'origin/main', isCurrent: true, hasWorktree: false, isRemote: true },
        { name: 'origin/next', isCurrent: false, hasWorktree: false, isRemote: true },
      ] },
    } },
  },
  machines: { machineRunAnswers: { build: {
    'create-session': { success: true, data: { session: { id: 'busy' } } },
    'create-pane': { success: true, data: { jobId: 'job-1' } },
  } } },
};

async function runOnBuild(page: Page) {
  await newPage(page).getByRole('button', { name: 'Run on', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'build-box', exact: true }).click();
}

for (const target of ['local', 'remote']) {
  test(`reselecting this computer while sending a ${target} Session finishes New without navigating`, async ({ page }) => {
    const held = target === 'local' ? 'create-session' : 'machine-run';
    await openApp(page, { ...REMOTE, held });
    await paneRow(page, 'refund-emails').click();
    await writeSession(page);
    if (target === 'remote') await runOnBuild(page);
    await send(page).click();
    await expect(send(page)).toBeDisabled();
    await page.getByRole('button', { name: /Switch machine$/ }).click();
    await page.getByRole('menuitemradio', { name: /devbox/ }).click();
    await expect(newPage(page)).toBeVisible();
    if (target === 'local') await own(page, controls => controls.release('create-session'));
    else await own(page, controls => controls.release('machine-run'));
    await expectOnPane(page, 'refund-emails');
    if (target === 'local') await expect(sessionRow(page, 'created-session-1')).toBeVisible();
    expect(await own(page, controls => controls.switches)).toEqual([]);
  });
}

test('classic New keeps the selected remote branch when another machine connects', async ({ page }) => {
  await openApp(page, { ...REMOTE, initialConfig: { sessionProfilesEnabled: false } });
  await newButton(page).click();
  await page.getByRole('radio', { name: 'Pane', exact: true }).click();
  await page.getByRole('radio', { name: /build-box/ }).click();
  const branch = page.getByRole('combobox', { name: 'Base Branch' });
  await expect(branch).toHaveValue('origin/main');
  await branch.click();
  await page.getByRole('option', { name: 'origin/next' }).click();
  await host(page, controls => controls.emitMachineEvent({ type: 'machines', machines: [
    { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
    { id: 'build', label: 'build-box', kind: 'remote', status: 'online', offlineSince: null },
    { id: 'travel', label: 'travel-box', kind: 'remote', status: 'online', offlineSince: null },
  ] }));
  await expect(page.getByRole('radio', { name: /travel-box/ })).toBeEnabled();
  await expect(branch).toHaveValue('origin/next');
});

async function startRestore(page: Page) {
  await expect.poll(() => own(page, controls => controls.switches)).toEqual(['build']);
  await host(page, controls => {
    controls.holdOrchestrationLists();
    controls.emitRemoteDaemonResyncRequested({ hostChanged: true });
  });
  await expect(paneRow(page, 'refund-emails')).toBeVisible();
}

async function finishRestore(page: Page) {
  await host(page, controls => new Promise<void>(resolve => {
    window.addEventListener('pane:host-restored', () => resolve(), { once: true });
    controls.releaseOrchestrationLists();
  }));
}

test('a new draft survives remote Send finishing without a remembered destination', async ({ page }) => {
  await openApp(page, REMOTE);
  await sessionRow(page, 'quiet').click();
  await expectOnSession(page, 'quiet');
  await page.evaluate(() => { window.electronAPI.uiState.saveNavigationMemory = async () => ({ success: false }); });
  await writeSession(page);
  await runOnBuild(page);
  await send(page).click();
  await startRestore(page);
  await writeSession(page, 'Follow up tomorrow');
  await finishRestore(page);
  await expect(message(page)).toHaveValue('Follow up tomorrow');
  await expect(send(page)).toBeEnabled();
  expect(await host(page, controls => controls.getOrchestrationSelectedSessionId())).toBe('quiet');
});

test('a Session link followed while a remote Send restores keeps its destination', async ({ page }) => {
  await openApp(page, REMOTE);
  await writeSession(page);
  await runOnBuild(page);
  await send(page).click();
  await startRestore(page);
  await host(page, controls => controls.emitPaneOpenLink({ kind: 'session', sessionId: 'quiet' }));
  await finishRestore(page);
  await expect(sessionRow(page, 'quiet')).toHaveAttribute('aria-current', 'page');
  expect(await host(page, controls => controls.getOrchestrationSelectedSessionId())).toBe('quiet');
});

test('a remote Send saves the restored Session once the machine accepts writes', async ({ page }) => {
  await openApp(page, REMOTE);
  await sessionRow(page, 'quiet').click();
  await expectOnSession(page, 'quiet');
  await writeSession(page);
  await runOnBuild(page);
  await send(page).click();
  await startRestore(page);
  await host(page, controls => controls.emitRemoteConnectionState({ status: 'restoring' }));
  await finishRestore(page);
  await expect(sessionRow(page, 'busy')).toHaveAttribute('aria-current', 'page');
  const selected = () => host(page, controls => controls.getOrchestrationSelectedSessionId());
  expect(await selected()).toBe('quiet');
  await host(page, controls => controls.emitRemoteConnectionState({ status: 'connected' }));
  await expect.poll(selected).toBe('busy');
});

for (const destination of ['Pane', 'Main']) {
  test(`a ${destination} row clicked while the destination restores stays open after remote Send`, async ({ page }) => {
    await openApp(page, REMOTE);
    await writeSession(page);
    await runOnBuild(page);
    await send(page).click();
    await startRestore(page);
    const row = destination === 'Pane' ? paneRow(page, 'refund-emails') : sidebar(page).getByRole('button', { name: 'Refunds (Main)' });
    await row.click();
    await finishRestore(page);
    await expect(row).toHaveAttribute('aria-current', 'page');
  });
}

test('a remote Pane arriving after a cancelled open is listed without replacing the clicked Pane', async ({ page }) => {
  await openApp(page, { ...REMOTE, held: 'switch' });
  await sidebar(page).getByRole('button', { name: 'New pane in Refunds', exact: true }).click();
  await runOnBuild(page);
  await expect(project(page)).toHaveValue('7');
  await newPage(page).locator('#worktreeTemplate').fill('price-import');
  await send(page).click();
  await startRestore(page);
  await paneRow(page, 'refund-emails').click();
  await finishRestore(page);
  await expectOnPane(page, 'refund-emails');
  await own(page, controls => controls.release('switch'));
  await page.evaluate(base => {
    // SAFETY: installSessionsFixture adds the mock host.
    const app = window as typeof window & { __paneTestElectronMock: MockControls };
    const mock = app.__paneTestElectronMock;
    const { command } = mock.getMachineRuns()[0];
    if (command.type !== 'create-pane' || !command.request.clientRequestId) throw new Error('Missing Pane request');
    mock.addSession({ ...base, clientRequestId: command.request.clientRequestId });
  }, pane('late', 'price-import', 2));
  await expect(paneRow(page, 'price-import')).toBeVisible();
  await expectOnPane(page, 'refund-emails');
});

test('New clears the sidebar drag selection and a late saved layout keeps the new Session focused', async ({ page }) => {
  await openApp(page, { held: 'layout' });
  await sessionRow(page, 'busy').click();
  await sessionRow(page, 'quiet').click({ modifiers: ['Shift'] });
  const selected = sidebar(page).locator('[data-session-selected]');
  await expect(selected).toHaveCount(2);
  await writeSession(page);
  await expect(selected).toHaveCount(0);
  await send(page).click();
  await expect(sessionRow(page, 'created-session-1')).toHaveAttribute('aria-current', 'page');
  await own(page, controls => controls.release('layout'));
  await expectOnSession(page, 'created-session-1');
});

test('a recent Session opens from New, also the one the host had selected', async ({ page }) => {
  await openApp(page);
  await newButton(page).click();
  await newPage(page).getByTestId('create-new-recent-busy').click();
  await expectOnSession(page, 'busy');
});

test.describe('while the Session is being created', () => {
  async function sendAndHold(page: Page) {
    await openApp(page);
    await sessionRow(page, 'quiet').click();
    await writeSession(page);
    await own(page, controls => controls.hold('create-session'));
    await send(page).click();
    await expect(message(page)).toBeDisabled();
  }
  /** The create finished: its row is there, and nothing else moved. */
  async function finishAndExpectListed(page: Page) {
    await own(page, controls => controls.release('create-session'));
    await expect(sessionRow(page, 'created-session-1')).toBeVisible();
    await expect(sessionRow(page, 'created-session-1')).not.toHaveAttribute('aria-current', 'page');
    expect(await host(page, controls => controls.getOrchestrationSelectedSessionId())).not.toBe('created-session-1');
  }

  test('two presses of Send before the page can redraw make one Session', async ({ page }) => {
    await openApp(page);
    await sessionRow(page, 'quiet').click();
    await writeSession(page);
    await send(page).evaluate((button: HTMLElement) => { button.click(); button.click(); });
    await expect(sessionRow(page, 'created-session-1')).toBeVisible();
    expect(await host(page, controls => controls.getOrchestrationCreateInputs())).toHaveLength(1);
    await expectOnSession(page, 'created-session-1');
  });

  test('a change to another Session does not drop the new one', async ({ page }) => {
    await sendAndHold(page);
    await sessionRow(page, 'busy').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Pin Session', exact: true }).click();
    await expect(page.getByTestId('orchestration-pinned-session-busy')).toBeVisible();
    await own(page, controls => controls.release('create-session'));
    await expectOnSession(page, 'created-session-1');
  });

  test('pressing New again during Send leaves the next draft editable and on screen', async ({ page }) => {
    await sendAndHold(page);
    await newButton(page).click();
    await expect(message(page)).toBeEditable();
    await expect(message(page)).toHaveValue('');
    await expect(newPage(page).getByRole('combobox', { name: 'To', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(message(page)).toBeFocused();
    await page.keyboard.type('Check delivery times');
    await finishAndExpectListed(page);
    await expect(newButton(page)).toHaveAttribute('aria-current', 'page');
    await expect(message(page)).toHaveValue('Check delivery times');
    await send(page).click();
    await expectOnSession(page, 'created-session-2');
  });

  test('a link during Send followed by New keeps the draft on the reopened page', async ({ page }) => {
    await sendAndHold(page);
    await host(page, controls => controls.emitPaneOpenLink({ kind: 'session', sessionId: 'busy' }));
    await expectOnSession(page, 'busy');
    await writeSession(page, 'Next draft');
    await finishAndExpectListed(page);
    await expect(message(page)).toHaveValue('Next draft');
    await newPage(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expectOnSession(page, 'busy');
  });

  for (const { where, go, stays } of [
    { where: 'the Session you were already on', go: (page: Page) => sessionRow(page, 'quiet').click(), stays: (page: Page) => sessionRow(page, 'quiet') },
    { where: 'another Session', go: (page: Page) => sessionRow(page, 'busy').click(), stays: (page: Page) => sessionRow(page, 'busy') },
    { where: 'a Pane', go: (page: Page) => paneRow(page, 'refund-emails').click(), stays: (page: Page) => paneRow(page, 'refund-emails') },
    { where: 'a Session by its link', go: (page: Page) => host(page, controls => controls.emitPaneOpenLink({ kind: 'session', sessionId: 'busy' })), stays: (page: Page) => sessionRow(page, 'busy') },
    { where: 'a Pane by its link', go: (page: Page) => host(page, controls => controls.emitPaneFocusRequested('refunds')), stays: (page: Page) => paneRow(page, 'refund-emails') },
  ]) {
    test(`going to ${where} keeps you there`, async ({ page }) => {
      await sendAndHold(page);
      await go(page);
      await expect(newPage(page)).toHaveCount(0);
      await finishAndExpectListed(page);
      await expect(current(page)).toHaveCount(1);
      await expect(stays(page)).toHaveAttribute('aria-current', 'page');
    });
  }
});

test.describe('while the Pane is being set up', () => {
  test('going to a Session keeps you there', async ({ page }) => {
    await openApp(page);
    await sessionRow(page, 'quiet').click();
    await askForPane(page);
    await expect(newPage(page)).toHaveCount(0);
    await sessionRow(page, 'busy').click();
    await paneArrives(page);
    await expect(paneRow(page, 'fresh-pane')).toBeVisible();
    await expect(sessionRow(page, 'busy')).toHaveAttribute('aria-current', 'page');
    await expect(current(page)).toHaveCount(1);
  });

  test('New opened again keeps its draft', async ({ page }) => {
    await openApp(page);
    await sessionRow(page, 'quiet').click();
    await askForPane(page);
    await expect(newPage(page)).toHaveCount(0);
    await writeSession(page, 'The next idea');
    await paneArrives(page);
    await expect(paneRow(page, 'fresh-pane')).toBeVisible();
    await expect(message(page)).toHaveValue('The next idea');
  });

  test('New opened again before the host answered keeps its draft', async ({ page }) => {
    await openApp(page);
    await sessionRow(page, 'quiet').click();
    await own(page, controls => controls.hold('create-pane'));
    await askForPane(page);
    await expect(send(page)).toBeDisabled();
    await sessionRow(page, 'quiet').click();
    await expect(newPage(page)).toHaveCount(0);
    await writeSession(page, 'The next idea');
    await own(page, controls => controls.release('create-pane'));
    // Arrives after the host's answer, so the answer has been handled once its row is there.
    await paneArrives(page);
    await expect(paneRow(page, 'fresh-pane')).toBeVisible();
    await expect(message(page)).toHaveValue('The next idea');
  });

  test('one that is ready before the host answered opens, and the answer leaves it open', async ({ page }) => {
    await openApp(page);
    await own(page, controls => controls.hold('create-pane'));
    await askForPane(page);
    await expect(send(page)).toBeDisabled();
    await paneArrives(page);
    await expectOnPane(page, 'fresh-pane');
    await own(page, controls => controls.release('create-pane'));
    await expectOnPane(page, 'fresh-pane');
  });

  test('leaving while the folder for several Panes is made keeps you there', async ({ page }) => {
    await openApp(page);
    await sidebar(page).getByRole('button', { name: 'New pane in Refunds', exact: true }).click();
    await newPage(page).getByRole('button', { name: 'More options', exact: true }).click();
    await newPage(page).getByTitle('Create multiple panes', { exact: true }).click();
    await newPage(page).getByRole('slider').fill('2');
    await newPage(page).getByRole('button', { name: 'Back', exact: true }).click();
    await newPage(page).locator('#worktreeTemplate').fill('fresh-pane');
    await own(page, controls => controls.hold('create-folder'));
    await send(page).click();
    await expect(send(page)).toBeDisabled();
    await sessionRow(page, 'busy').click();
    await own(page, controls => controls.release('create-folder'));
    await expect.poll(() => own(page, controls => controls.paneRequests.length)).toBe(1);
    await paneArrives(page);
    await expect(paneRow(page, 'fresh-pane')).toBeVisible();
    await expect(sessionRow(page, 'busy')).toHaveAttribute('aria-current', 'page');
  });

  test('every Pane of one request opens as it arrives, until you go elsewhere', async ({ page }) => {
    await openApp(page);
    await askForPane(page);
    await paneArrives(page, 'fresh-one');
    await expectOnPane(page, 'fresh-one');
    await paneArrives(page, 'fresh-two');
    await expectOnPane(page, 'fresh-two');
    await sessionRow(page, 'busy').click();
    await paneArrives(page, 'fresh-three');
    await expect(paneRow(page, 'fresh-three')).toBeVisible();
    await expect(sessionRow(page, 'busy')).toHaveAttribute('aria-current', 'page');
  });

  test('leaving New before another machine answered keeps this window on this computer', async ({ page }) => {
    await openApp(page, REMOTE);
    await sidebar(page).getByRole('button', { name: 'New pane in Refunds', exact: true }).click();
    await runOnBuild(page);
    await expect(project(page)).toHaveValue('7');
    await newPage(page).locator('#worktreeTemplate').fill('price-import');
    await own(page, controls => controls.hold('machine-run'));
    await send(page).click();
    await expect(send(page)).toBeDisabled();
    await sessionRow(page, 'busy').click();
    await expect(newPage(page)).toHaveCount(0);
    await own(page, controls => controls.release('machine-run'));
    // The machine last created on is saved as its answer is handled, just before the window would switch.
    await expect.poll(() => page.evaluate(() => Object.values(localStorage).some(value => value.includes('build')))).toBe(true);
    await expect(sessionRow(page, 'busy')).toHaveAttribute('aria-current', 'page');
    expect(await own(page, controls => controls.switches)).toEqual([]);
    await expect(alerts(page)).toHaveCount(0);
  });
});

test('Send opens and saves the new Session before the first list arrives', async ({ page }) => {
  await openApp(page, { lateSessions: true });
  await writeSession(page);
  await send(page).click();
  await expect(sessionRow(page, 'created-session-1')).toHaveAttribute('aria-current', 'page');
  await expect.poll(() => host(page, controls => controls.getOrchestrationSelectedSessionId())).toBe('created-session-1');
  await host(page, controls => controls.releaseOrchestrationLists());
  await expectOnSession(page, 'created-session-1');
});

test.describe('what the app moves by itself leaves New open', () => {
  test('the Session list landing', async ({ page }) => {
    await openApp(page, { lateSessions: true });
    await writeSession(page);
    await host(page, controls => controls.releaseOrchestrationLists());
    await expect(sessionRow(page, 'quiet')).toBeVisible();
    await expect(message(page)).toHaveValue('Why are refund emails late?');
  });

  test('the Session underneath archived elsewhere, and a Pane still joins only the one you were on', async ({ page }) => {
    await openApp(page);
    await sessionRow(page, 'quiet').click();
    await sidebar(page).getByRole('button', { name: 'New pane in Refunds', exact: true }).click();
    await expect(newPage(page).getByRole('switch', { name: 'Add to Weekend blog post', exact: true })).toBeVisible();
    await page.evaluate(() => window.electronAPI.orchestrationSessions.update({ sessionId: 'quiet' }, { archived: true }));
    await expect(sessionRow(page, 'quiet')).toHaveCount(0);
    // The view underneath moved to another Session.
    await expect(sessionRow(page, 'busy')).toHaveAttribute('aria-current', 'page');
    await expect(newPage(page).getByRole('switch', { name: /^Add to / })).toHaveCount(0);
    await newPage(page).locator('#worktreeTemplate').fill('fresh-pane');
    await send(page).click();
    await expect(newPage(page)).toHaveCount(0);
    expect(await own(page, controls => controls.paneRequests.map(request => request.associateSessionId ?? null))).toEqual([null]);
  });

  test('the Pane underneath archived elsewhere, and the Pane still goes to its project', async ({ page }) => {
    await openApp(page);
    await paneRow(page, 'refund-emails').click();
    await newButton(page).click();
    await choosePane(page);
    await expect(project(page)).toHaveValue('2');
    await host(page, controls => controls.archiveSession('refunds'));
    await expect(paneRow(page, 'refund-emails')).toHaveCount(0);
    await expect(project(page)).toHaveValue('2');
  });

  test('a repository\'s own Pane loading, and the Pane goes to that repository', async ({ page }) => {
    await openApp(page);
    await paneRow(page, 'checkout-latency').click();
    await own(page, controls => controls.hold('repository-pane'));
    await host(page, controls => controls.emitPaneOpenLink({ kind: 'repo', repoId: 2 }));
    await newButton(page).click();
    await message(page).fill('Why are refund emails late?');
    await own(page, controls => controls.release('repository-pane'));
    await expect(page.getByText('Loading main repository session')).toHaveCount(0);
    await expect(message(page)).toHaveValue('Why are refund emails late?');
    await choosePane(page);
    await expect(project(page)).toHaveValue('2');
  });

  test('the Session underneath archived elsewhere before you chose Pane, which then joins no other', async ({ page }) => {
    await openApp(page);
    await sessionRow(page, 'quiet').click();
    await writeSession(page);
    await page.evaluate(() => window.electronAPI.orchestrationSessions.update({ sessionId: 'quiet' }, { archived: true }));
    await expect(sessionRow(page, 'busy')).toHaveAttribute('aria-current', 'page');
    await choosePane(page);
    await expect(newPage(page).locator('#worktreeTemplate')).toBeVisible();
    await expect(newPage(page).getByRole('switch', { name: /^Add to / })).toHaveCount(0);
  });

  test('a reconnect that finds the Pane underneath gone', async ({ page }) => {
    await openApp(page);
    await paneRow(page, 'refund-emails').click();
    await writeSession(page);
    await page.evaluate(() => {
      const { sessions } = window.electronAPI;
      const getAll = sessions.getAll;
      sessions.getAll = async () => {
        const read = await getAll();
        return { ...read, data: read.data?.filter(listed => listed.id !== 'refunds') };
      };
    });
    await host(page, controls => controls.emitRemoteDaemonResyncRequested({ hostChanged: false }));
    await expect(paneRow(page, 'refund-emails')).toHaveCount(0);
    await expect(message(page)).toHaveValue('Why are refund emails late?');
  });

  test('the chat this launch reopens', async ({ page }) => {
    await openApp(page, { held: 'launch-chat', launchChat: { paneId: 'refunds', panelId: 'chat' } });
    await writeSession(page);
    await own(page, controls => controls.release('launch-chat'));
    // Launch has decided once its stand-in for the chat is gone.
    await expect(page.locator('textarea[data-launch-composer]')).toHaveCount(0);
    await expect(message(page)).toHaveValue('Why are refund emails late?');
    await expect(paneRow(page, 'refund-emails')).not.toHaveAttribute('aria-current', 'page');
  });
});

test.describe('New opens as asked, whatever it was last used for', () => {
  test('from Approvals, a Pane goes to the project you came from, not the one waiting there', async ({ page }) => {
    const { items: [question], ...approvals } = notifyFixture();
    await openApp(page, { notifySnapshot: { ...approvals, items: [{ ...question, source: { paneId: 'shop', panelId: 'shop-agent', name: 'checkout-latency', agent: 'Claude' } }] } });
    await paneRow(page, 'refund-emails').click();
    await page.getByTestId('approvals-nav').click();
    await page.getByTestId('approval-tab').filter({ hasText: "checkout-latency's tab" }).click();
    await expect(page.getByTestId('approvals-origin')).toContainText('checkout-latency');
    await newButton(page).click();
    await choosePane(page);
    await expect(project(page)).toHaveValue('2');
  });

  const switchToPane = async (page: Page) => {
    await newPage(page).getByRole('button', { name: 'More options', exact: true }).click();
    await newPage(page).getByRole('radiogroup', { name: 'Create', exact: true }).getByText('Pane', { exact: true }).click();
    await expect(newPage(page)).toHaveAttribute('data-mode', 'pane');
  };

  test('the + beside Sessions, pressed again', async ({ page }) => {
    await openApp(page);
    await page.getByTestId('new-orchestration-session').click();
    await switchToPane(page);
    await page.getByTestId('new-orchestration-session').click();
    await expect(newPage(page)).toHaveAttribute('data-mode', 'session');
    await expect(newPage(page).getByRole('heading', { name: 'What should we work on?', exact: true })).toBeVisible();
  });

  test('a project\'s +, pressed again', async ({ page }) => {
    await openApp(page);
    const plus = sidebar(page).getByRole('button', { name: 'New pane in Refunds', exact: true });
    await plus.click();
    await expect(project(page)).toHaveValue('2');
    await project(page).selectOption('1');
    await plus.click();
    await expect(project(page)).toHaveValue('2');
  });

  test('New and the + beside Sessions, after a project\'s +', async ({ page }) => {
    await openApp(page);
    const plus = sidebar(page).getByRole('button', { name: 'New pane in Refunds', exact: true });
    await plus.click();
    await expect(newPage(page)).toHaveAttribute('data-mode', 'pane');
    await newButton(page).click();
    await expect(newPage(page)).toHaveAttribute('data-mode', 'session');
    await plus.click();
    await expect(newPage(page)).toHaveAttribute('data-mode', 'pane');
    await page.getByTestId('new-orchestration-session').click();
    await expect(newPage(page)).toHaveAttribute('data-mode', 'session');
  });
});

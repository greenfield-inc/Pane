import { expect, test, type Page } from '@playwright/test';
import { gotoApp } from './electronApiMock';
import { notifyFixture } from './fixtures/notifySnapshot';
import { installSessionsFixture, paneFixture, sessionFixture, type SessionFixtureOptions } from './orchestrationSessionsFixture';
import { tabLink, type NotifyItem, type NotifyTabLink } from '../shared/types/notify';
import type { MachineState } from '../shared/types/machineConnections';
import type { JsonObject, JsonValue } from '../shared/validation/boundaryDecoder';

// A card's link to a tab of a Session's own: that tab lives in the Session's hidden Pane, which is in
// no Pane list. The link shows it beside the card and opens its Session on it, never a missing Pane.

const at = '2026-12-20T09:00:00.000Z';
const release = sessionFixture('s-release', 'Release work', '', '', at);
const other = sessionFixture('s-other', 'Other work', '', '', at);
const own = release.internalSessionId;

const panel = (id: string, sessionId: string, type: 'browser' | 'terminal', title: string, customState: JsonObject): JsonObject => ({
  id, sessionId, type, title, state: { isActive: false, hasBeenViewed: true, customState }, metadata: { createdAt: at, lastActiveAt: at, position: 1 },
});
const signIn = panel('signin-tab', own, 'browser', 'Example sign-in', { currentUrl: 'http://127.0.0.1:9/' });
const logs = panel('logs-tab', own, 'terminal', 'Build logs', { isInitialized: true, initialCommand: 'tail -f build.log' });
const shell = panel('shell-tab', own, 'terminal', 'Terminal', { isInitialized: true });
const spare = panel('spare-tab', own, 'terminal', 'Spare shell', { isInitialized: true });
const hidden = { ...paneFixture(own, 'Session: Release work'), isHidden: true };
const signInLink = tabLink('Sign-in tab', own, 'signin-tab', true);

function card(link: NotifyTabLink, extra: Partial<NotifyItem> = {}): NotifyItem {
  return {
    id: 'q-tab', ui: 'options', title: 'Q-11: Sign in so I can read the invoices?', state: 'waiting', createdAt: Date.parse(at), originKind: 'orchestrator',
    source: { paneId: own, panelId: release.panelIds.claude, name: 'Release work', agent: 'Claude', session: { id: release.id, name: release.name, paneId: own, orchestrator: true } },
    choices: [{ label: 'Done', recommended: true }, { label: 'Not now' }], links: [link], ...extra,
  };
}

interface Options { link?: NotifyTabLink; item?: Partial<NotifyItem>; fixture?: SessionFixtureOptions; sessions?: typeof release[] }

async function start(page: Page, { link = signInLink, item, fixture, sessions = [release, other] }: Options = {}): Promise<void> {
  await installSessionsFixture(page, sessions, [], {
    initialPanels: [signIn, logs, shell, spare],
    sessionReads: { [own]: { data: hidden } },
    notifySnapshot: { ...notifyFixture(), items: [card(link, item)], queue: ['q-tab'] },
    ...fixture,
  });
  await page.setViewportSize({ width: 1600, height: 900 });
  await gotoApp(page);
}

/** Opens the card's link from the Approvals screen. */
async function openLink(page: Page, link = signInLink): Promise<void> {
  await page.getByTestId('approvals-nav').click();
  await page.getByTestId('approval-tab').filter({ hasText: link.label }).click();
}

type MockWindow = typeof window & { __paneTestElectronMock: Record<string, (...args: JsonValue[]) => JsonValue> };
const emit = (page: Page, name: string, ...args: JsonValue[]) => page.evaluate(({ method, values }) => {
  // SAFETY: installElectronApiMock defines these test-only controls before the page loads.
  (window as MockWindow).__paneTestElectronMock[method](...values);
}, { method: name, values: args });

const header = (page: Page) => page.getByTestId('approval-tab-link-header');
const linkedTab = (page: Page) => page.getByTestId('approval-tab-link');
const ownTab = (page: Page, name: string) => page.locator(`[data-session-content-id="${release.id}"]`).getByRole('tab', { name });

for (const [kind, link, title] of [['browser', signInLink, 'Example sign-in'], ['terminal', tabLink('Logs', own, 'logs-tab'), 'Build logs']] as const) {
  test(`a Session's own ${kind} tab shows beside the card, headed by its title and Session, and Open in Pane opens the Session on it`, async ({ page }, testInfo) => {
    await start(page, { link });
    await openLink(page, link);
    await expect(page.getByTestId('approval-tab-link-title')).toHaveText(title);
    await expect(header(page)).toContainText('in Release work');
    if (kind === 'browser') await expect(page.locator('[data-browser-page="signin-tab"]')).toHaveAttribute('data-browser-page-visible', 'true');
    else await expect(linkedTab(page).locator('.xterm')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`${kind}.png`) });

    await page.getByTestId('approval-tab-link-open-pane').click();
    await expect(ownTab(page, title)).toHaveAttribute('aria-selected', 'true');
    await page.screenshot({ path: testInfo.outputPath(`${kind}-opened.png`) });
  });
}

test("in the Session's own column the tab is drawn once: beside the card, then back in the Session", async ({ page }) => {
  await start(page, { link: tabLink('Logs', own, 'logs-tab') });
  await page.getByTestId(`orchestration-session-${release.id}`).click();
  await ownTab(page, 'Build logs').click();
  await page.getByTestId('session-approvals-button').click();
  await page.getByTestId('approval-tab').filter({ hasText: 'Logs' }).click();
  await expect(linkedTab(page).locator('.xterm')).toBeVisible();
  // The Session's own conversation, always on screen, and the tab, once.
  await expect(page.locator('.xterm:visible')).toHaveCount(2);
  await expect(page.getByTestId('panel-in-card')).toBeVisible();

  // Open in Pane closes the column it was pressed in, so the tab is in front, live again.
  await page.getByTestId('approval-tab-link-open-pane').click();
  await expect(page.getByTestId('approval-column')).toHaveCount(0);
  await expect(page.getByTestId('panel-in-card')).toHaveCount(0);
  await expect(page.locator('.xterm:visible')).toHaveCount(2);
});

test("a Session's own page the card lays over still takes clicks in the card", async ({ page }, testInfo) => {
  const layout = { version: 1, root: { type: 'split', id: 'root', direction: 'row', sizes: [50, 50], children: [
    { type: 'group', id: 'left', panelIds: [release.panelIds.claude], activePanelId: release.panelIds.claude },
    { type: 'group', id: 'right', panelIds: ['signin-tab', 'logs-tab'], activePanelId: 'signin-tab' },
  ] } };
  await start(page, { fixture: { initialLayout: layout } });
  await page.getByTestId(`orchestration-session-${release.id}`).click();
  await expect(ownTab(page, 'Example sign-in')).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('session-approvals-button').click();
  await page.getByTestId('approval-tab').filter({ hasText: 'Sign-in tab' }).click();
  await expect(header(page)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('over-split.png') });
  const box = await linkedTab(page).getByTestId('approval-origin-tab').boundingBox();
  if (!box) throw new Error('The linked tab has no place on screen');
  const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-browser-page]')?.getAttribute('data-browser-page'), [box.x + box.width / 2, box.y + box.height / 2] as const);
  expect(hit).toBe('signin-tab');
});

test("a pane:// link and `panes focus` to a Session's own tab open the Session on it", async ({ page }) => {
  await start(page);
  await page.getByTestId(`orchestration-session-${other.id}`).click();
  await emit(page, 'emitPaneOpenLink', { kind: 'pane', paneId: own, panelId: 'signin-tab' });
  await expect(ownTab(page, 'Example sign-in')).toHaveAttribute('aria-selected', 'true');
  await emit(page, 'emitPaneFocusRequested', own, 'logs-tab');
  await expect(ownTab(page, 'Build logs')).toHaveAttribute('aria-selected', 'true');
  // The Session's plain shell is its terminal drawer, not a tab.
  await emit(page, 'emitPaneFocusRequested', own, 'shell-tab');
  await expect(page.getByRole('button', { name: 'Collapse terminal' })).toBeVisible();
  // Any other plain shell shows nowhere until something asks for it.
  await expect(ownTab(page, 'Spare shell')).toHaveCount(0);
  await emit(page, 'emitPaneFocusRequested', own, 'spare-tab');
  await expect(ownTab(page, 'Spare shell')).toHaveAttribute('aria-selected', 'true');
});

test.describe('says what is true when the tab is gone', () => {
  const message = (page: Page) => page.getByTestId('approval-origin-missing');

  test('closed', async ({ page }) => {
    await start(page, { fixture: { initialPanels: [logs] } });
    await openLink(page);
    await expect(message(page)).toHaveText('This tab was closed in Release work.');
  });

  test('closed while it shows', async ({ page }) => {
    await start(page);
    await openLink(page);
    await expect(header(page)).toBeVisible();
    await emit(page, 'emitPanelDeleted', 'signin-tab', own);
    await expect(message(page)).toHaveText('This tab was closed in Release work.');
  });

  test('its Session is archived', async ({ page }) => {
    await start(page, { sessions: [{ ...release, archived: true }, other] });
    await openLink(page);
    await expect(message(page)).toHaveText('Release work is archived, so its tab isn’t open. Restore it to open the tab.');
  });

  test('its Pane is archived', async ({ page }) => {
    const link = tabLink('Preview', 'pane-old', 'preview-tab');
    await start(page, { link, fixture: { sessionReads: { 'pane-old': { data: { ...paneFixture('pane-old', 'invoice-export'), archived: true } } } } });
    await openLink(page, link);
    await expect(message(page)).toHaveText('invoice-export is archived, so its tab isn’t open. Restore it to open the tab.');
  });

  test('not found, naming no other computer', async ({ page }) => {
    const link = tabLink('Preview', 'pane-gone', 'preview-tab');
    await start(page, { link, fixture: { sessionReads: { 'pane-gone': { error: 'Session not found' } } } });
    await openLink(page, link);
    await expect(message(page)).toHaveText('Pane didn’t find this tab on this computer: no Pane or Session here has it.');
  });
});

test.describe('a tab on a linked computer', () => {
  const machines: MachineState[] = [
    { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
    { id: 'build', label: 'build-box', kind: 'remote', status: 'online', offlineSince: null },
  ];
  const lists = (sessions: JsonValue[]) => ({
    'sessions:get-all-with-projects': { success: true, data: [] }, 'orchestration-sessions:list': { success: true, data: { sessions } },
    'panels:agent-statuses': { success: true, data: [] }, 'permission:getPending': { success: true, data: [] }, 'notify:remote-snapshot': null,
  });
  const linked: Options = {
    item: { machineId: 'build', machine: 'build-box' },
    fixture: { machines: { platform: 'darwin', workspaceAccess: { machineName: 'studio-mac' }, machineConnections: { machines, reads: { local: lists([]), build: lists([JSON.parse(JSON.stringify(release))]) } } } },
  };

  /** Links build-box and turns on All machines, whose lists say which computer holds what. */
  async function startLinked(page: Page): Promise<void> {
    await start(page, linked);
    await page.evaluate(() => window.electronAPI.remoteDaemon.upsertConnectionProfile({
      id: 'build', label: 'build-box', baseUrl: 'https://build-box.example.ts.net:8443', token: '', transport: 'http+sse', tailnetMachine: 'build-box', tailnetDomain: 'example.ts.net',
    }));
    await page.getByRole('button', { name: /Switch machine$/ }).click();
    await page.getByRole('menuitemradio', { name: /All machines/ }).click();
    await expect(page.getByTestId('all-machines-session-row')).toHaveText(/Release work/);
  }

  test('one press opens its Session there on that tab, where the card then shows its live page', async ({ page }, testInfo) => {
    await startLinked(page);
    await openLink(page);
    await page.getByTestId('approval-tab-link-open-machine').click();
    // The switch lands on the Session, not on its hidden Pane; main's host-change resync restores it.
    // SAFETY: installElectronApiMock defines these test-only controls before the page loads.
    await expect.poll(() => page.evaluate(() => (window as MockWindow).__paneTestElectronMock.getNavigationMemory('build')))
      .toMatchObject({ view: 'pane-chat', orchestrationSessionId: release.id });
    await emit(page, 'emitRemoteDaemonResyncRequested', { hostChanged: true });
    await expect(ownTab(page, 'Example sign-in')).toHaveAttribute('aria-selected', 'true');

    await openLink(page);
    await expect(page.getByTestId('approval-tab-link-title')).toHaveText('Example sign-in');
    await expect(header(page)).toContainText('in Release work on build-box');
    await expect(page.locator('[data-browser-page="signin-tab"]')).toHaveAttribute('data-browser-page-visible', 'true');
    await page.screenshot({ path: testInfo.outputPath('linked.png') });
  });

  test('offline', async ({ page }) => {
    await startLinked(page);
    await openLink(page);
    await emit(page, 'emitMachineEvent', { type: 'machines', machines: machines.map(machine => (machine.id === 'build' ? { ...machine, status: 'offline', offlineSince: '2026-12-20T09:00:00.000Z' } : { ...machine })) });
    await expect(page.getByTestId('approval-tab-link-machine')).toHaveText('build-box is offline, so its tab can’t open now. Pane keeps trying to reach it.');
  });
});

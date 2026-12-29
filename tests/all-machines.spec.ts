import { expect, test, type Locator, type Page } from '@playwright/test';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import type { MachineCommand, MachineConnectionsEvent, MachineState } from '../shared/types/machineConnections';
import type { TailnetMachineList } from '../shared/types/workspaceAccess';
import type { ProfilesOverview } from '../shared/types/profileEditor';
import type { JsonObject, JsonValue } from '../shared/validation/boundaryDecoder';
import { notifyFixture } from './fixtures/notifySnapshot';
import { expectEvenRows, layoutBox, ROW_MARK_VIEWS, countColumns, sessionRowParts, triggerFixture, waitingApprovals } from './orchestrationSessionsFixture';

/** Profiles on (T-63): avatar rows. */
const PROFILES_ON = { appearanceMode: 'system', sessionProfilesEnabled: true };

type MachinesMock = {
  getMachineRuns: () => Array<{ machineId: string; command: MachineCommand }>;
  getMachineReads: () => Array<{ machineId: string; channel: string }>;
  getPreferences: () => Record<string, string>;
  emitMachineEvent: (event: MachineConnectionsEvent, reads?: Record<string, Record<string, JsonValue>>) => void;
  getNavigationMemory: (hostId: string | null) => JsonValue;
  emitRemoteDaemonResyncRequested: (event: { hostChanged: boolean }) => void;
  getConfig: () => { machineMarks?: JsonObject };
};

const mock = (page: Page) => page.evaluateHandle(() => {
  // SAFETY: installElectronApiMock defines this test-only object before the app loads.
  return (window as typeof window & { __paneTestElectronMock: MachinesMock }).__paneTestElectronMock;
});

// Each machine's rows are hours old, so a Pane that turns active is the newest by far.
const pane = (id: string, name: string, projectId: number, lastActivity: string) => ({
  id, name, projectId, worktreePath: `/code/${name}`, prompt: '', status: 'stopped', createdAt: '2026-10-30T08:00:00Z', lastActivity,
  output: [], jsonMessages: [], archived: false, isHidden: false, isFavorite: false,
});
const project = (id: number, name: string, panes: JsonValue[], repository?: string) => {
  const row = { id, name, path: `/code/${name}`, active: false, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z', sessions: panes };
  return repository ? { ...row, repository } : row;
};
const session = (id: string, name: string, paneIds: string[]) => ({
  id, name, agent: 'claude', internalSessionId: `${id}-internal`, panelIds: { claude: `${id}-c`, codex: `${id}-x`, cursor: `${id}-u` },
  goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [], activity: [], revision: 1,
  associations: paneIds.map(paneId => ({ paneId, panelIds: [], attachedAt: '2026-10-30T08:00:00Z' })),
  createdAt: '2026-10-30T08:00:00Z', updatedAt: '2026-10-30T09:00:00Z',
});
const lists = (projects: JsonValue[], sessions: JsonValue[] = [], statuses: JsonValue[] = []) => ({
  'sessions:get-all-with-projects': { success: true, data: projects },
  'orchestration-sessions:list': { success: true, data: { sessions } },
  'panels:agent-statuses': { success: true, data: statuses },
  'permission:getPending': { success: true, data: [] },
  'notify:remote-snapshot': null,
});

const machines: MachineState[] = [
  { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
  { id: 'build', label: 'build-box', kind: 'remote', status: 'online', offlineSince: null },
  { id: 'devbox', label: 'parsa-devbox', kind: 'remote', status: 'online', offlineSince: null },
  // No zone: local time, so it reads 9:14 wherever the test runs.
  { id: 'travel', label: 'travel-laptop', kind: 'remote', status: 'offline', offlineSince: '2026-10-30T09:14:00' },
];

const reads = {
  local: lists(
    [project(1, 'acme-web', [pane('a1', 'fix-checkout-race', 1, '2026-10-30T09:10:00Z'), pane('a2', 'add-dark-mode', 1, '2026-10-30T09:00:00Z')])],
    [session('s1', 'Spring sale launch', ['a1', 'a2'])],
  ),
  // Same project and Pane ids as this computer's, on another machine.
  build: lists(
    [
      project(1, 'acme-web', [pane('a1', 'load-test-checkout', 1, '2026-10-30T08:30:00Z')]),
      project(2, 'infra', [pane('b2', 'terraform-upgrade', 2, '2026-10-30T08:40:00Z')]),
    ],
    [session('s1', 'Backup rotation', ['b2'])],
  ),
  devbox: lists([project(1, 'pane', [pane('d1', 'windows-installer', 1, '2026-10-30T08:20:00Z')])]),
  travel: lists([project(4, 'blog', [pane('t1', 'trip-notes', 4, '2026-10-30T07:00:00Z')])]),
};

const tailnetMachines: TailnetMachineList = {
  ok: true,
  tailnet: 'demo.github',
  domain: 'tail1234.ts.net',
  machines: [
    { name: 'build-box', dnsName: 'build-box.tail1234.ts.net', url: 'https://build-box.tail1234.ts.net:8443', os: 'Linux', ownerLogin: 'demo@github', mine: true, state: 'available', profileId: 'build' },
    { name: 'parsa-devbox', dnsName: 'parsa-devbox.tail1234.ts.net', url: 'https://parsa-devbox.tail1234.ts.net:8443', os: 'Windows', ownerLogin: 'demo@github', mine: true, state: 'available', profileId: 'devbox' },
    { name: 'travel-laptop', dnsName: 'travel-laptop.tail1234.ts.net', url: 'https://travel-laptop.tail1234.ts.net:8443', os: 'macOS', ownerLogin: 'demo@github', mine: true, state: 'offline', profileId: 'travel' },
  ],
};

const PROJECTS = ['acme-web', 'infra', 'pane', 'blog'];

/**
 * Turns All machines on. Projects start closed; `open` opens them all, and the line an away machine's
 * Panes fold into, as most tests need their Pane rows. `preferences` are this computer's saved ones, to stand in for a relaunch.
 */
async function openAllMachines(page: Page, colorScheme: 'light' | 'dark' = 'light', { open = true, preferences = {}, extra = {} }: { open?: boolean; preferences?: Record<string, string>; extra?: Partial<Parameters<typeof installElectronApiMock>[1]> } = {}) {
  await page.emulateMedia({ colorScheme });
  await installElectronApiMock(page, {
    initialPreferences: preferences,
    // The mock serves one set of Panes whichever machine the app is on: build-box's, once it switches there.
    initialProjects: [{ id: 1, name: 'acme-web', path: '/code/acme-web', active: true, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z' }],
    initialSessions: [pane('a1', 'load-test-checkout', 1, '2026-10-30T08:30:00Z')],
    platform: 'darwin',
    workspaceAccess: { machineName: 'studio-mac' },
    tailnetMachines,
    machineConnections: { machines, reads },
    initialConfig: { appearanceMode: 'system' },
    ...extra,
  });
  await gotoApp(page);
  await page.evaluate(async (saved) => {
    for (const machine of saved) {
      await window.electronAPI.remoteDaemon.upsertConnectionProfile({
        id: machine.id, label: machine.name, baseUrl: `https://${machine.name}.tail1234.ts.net:8443`, token: '', transport: 'http+sse',
        tailnetMachine: machine.name, tailnetDomain: 'tail1234.ts.net',
      });
    }
  }, [{ id: 'build', name: 'build-box' }, { id: 'devbox', name: 'parsa-devbox' }, { id: 'travel', name: 'travel-laptop' }]);
  // A relaunch comes back in All machines.
  if (preferences.sidebar_all_machines !== 'true') {
    await page.getByRole('button', { name: 'Agents run on studio-mac. Switch machine' }).click();
    await page.getByRole('menuitemradio', { name: /All machines/ }).click();
  }
  await expect(page.getByTestId('all-machines-sidebar')).toBeVisible();
  await expect(page.getByTestId('all-machines-project')).toHaveCount(4);
  // A relaunch keeps the projects it had open.
  if (open) {
    for (const name of PROJECTS) {
      const expand = page.getByRole('button', { name: `Expand project ${name}` });
      if (await expand.count()) await expand.click();
    }
    // A machine offline for 15 minutes has its Panes under a line in each project: open those too.
    for (const line of await page.getByTestId('all-machines-away-panes').getByRole('button', { name: /^Expand / }).all()) await line.click();
  }
}

// The window title bar is drawn only on macOS (isMac reads navigator.platform), so its tests run as a Mac whatever the host.
const asMac = (page: Page) => page.addInitScript(() => {
  Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' });
});

const sessionRows = (page: Page) => page.getByTestId('all-machines-session-row');
/** A row's machine bar: its colour's alpha and its animation. */
const barLook = (row: Locator) => row.evaluate((el) => {
  const bar = getComputedStyle(el, '::after');
  const alpha = /rgba\((?:[^,]+,){3}\s*([\d.]+)\)|\/\s*([\d.]+)\)/.exec(bar.backgroundColor);
  return { alpha: alpha ? Number(alpha[1] ?? alpha[2]) : 1, animation: bar.animationName };
});
const savedLayout = async (page: Page) => (await mock(page)).evaluate(api => api.getPreferences().sidebar_all_machines_layout ?? null);

const projectRows = (page: Page, name: string) => page.getByTestId('all-machines-project')
  .filter({ has: page.getByRole('button', { name: `Collapse project ${name}` }) })
  .getByTestId('all-machines-pane-row');

for (const profiles of [false, true]) test(`All machines shows and counts remote workers the Session host can see without a local snapshot, profiles ${profiles ? 'on' : 'off'}`, async ({ page }, testInfo) => {
  const hub = session('hub', 'Release checks', []);
  const remote = (id: string, label: string, state: string) => ({
    paneId: 'a1', name: `Build on ${label}`, machine: { id, label, state }, panelIds: [], attachedAt: '2026-10-30T08:00:00Z',
  });
  const members = [remote('build', 'linux-vm', 'online'), remote('old', 'staging', 'older-pane'), remote('lost', 'test-vm', 'unreachable')];
  const build = lists(reads.build['sessions:get-all-with-projects'].data, [{ ...hub, associations: members }]);
  await openAllMachines(page, 'light', { open: false, extra: { machineConnections: { machines, reads: { ...reads, build } }, ...(profiles && { initialConfig: PROFILES_ON }) } });
  await expect(sessionRows(page).filter({ hasText: 'Release checks' }).getByTestId('session-approvals-slot')).toHaveText('3');
  await page.getByRole('button', { name: 'Expand Release checks' }).click();
  await expect(page.getByRole('button', { name: 'Build on linux-vm on linux-vm', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Build on staging.*needs a Pane update/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Build on test-vm on test-vm. The Session’s computer can’t reach test-vm', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('all-remote-members.png') });
});

test('All machines lists every machine\'s rows, one project per repository, and keeps an offline machine\'s rows', async ({ page }) => {
  await openAllMachines(page);

  await expect(page.getByTestId('all-machines-project')).toHaveCount(4);
  // acme-web is open on studio-mac and build-box: one project, each Pane with its machine.
  // A row names its machine to screen readers; on screen its edge bar shows it (D-41, D-122).
  expect(await projectRows(page, 'acme-web').locator('[data-row-open]').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))))
    .toEqual(['fix-checkout-race on studio-mac', 'add-dark-mode on studio-mac', 'load-test-checkout on build-box']);
  await expect(page.getByRole('button', { name: 'fix-checkout-race on studio-mac' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'load-test-checkout on build-box' })).toBeVisible();
  await expect(page.getByTestId('all-machines-session-row')).toHaveText([/Spring sale launch.*2$/, /Backup rotation.*1$/]);
  await expect(page.getByRole('button', { name: 'Session Backup rotation on build-box' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'travel-laptop went offline at 9:14' })).toContainText('Its rows are from then.');
  await expect(page.getByRole('button', { name: 'trip-notes on travel-laptop' })).toBeVisible();
  expect(await (await mock(page)).evaluate(api => api.getPreferences().sidebar_all_machines)).toBe('true');
});

test('agent events move no Session or Pane row', async ({ page }) => {
  await openAllMachines(page);
  const before = await projectRows(page, 'acme-web').allTextContents();
  await expect(sessionRows(page)).toHaveText([/Spring sale launch/, /Backup rotation/]);

  // build-box's worker starts working, then asks you something. Its Session spins while build-box
  // says it is working, and goes back to the idle ring (never red) when it waits on you.
  const icon = () => sessionRows(page).filter({ hasText: 'Backup rotation' }).getByTestId('session-activity-icon');
  for (const state of ['working', 'blocked'] as const) {
    await (await mock(page)).evaluate((api, build) => {
      api.emitMachineEvent({ type: 'event', machineId: 'build', channel: 'panel:agentStatus', args: [] }, { build });
      api.emitMachineEvent({ type: 'event', machineId: 'build', channel: 'orchestration-sessions:activity', args: [] }, { build });
    }, {
      'panels:agent-statuses': { success: true, data: [
        { panelId: 'p', sessionId: 'a1', state, reason: null },
        { panelId: 'q', sessionId: 's1-internal', state, reason: null },
      ] },
      'orchestration-sessions:activity-list': { success: true, data: [{ sessionId: 's1', state: state === 'working' ? 'working' : 'idle', workingPanes: state === 'working' ? 1 : 0 }] },
    });
    // The event landed: build-box's activity was read again and its Session shows it.
    await expect(icon()).toHaveAttribute('data-state', state === 'working' ? 'working' : 'idle');
    if (state === 'working') {
      // The spinner alone: its count is in its name and tooltip, not the row (T-163).
      await expect(icon()).toHaveAccessibleName('1 agent working');
      await expect(sessionRows(page).filter({ hasText: 'Backup rotation' })).not.toContainText('working');
    }
    await expect(icon()).not.toHaveClass(/status-error/);
    await expect(projectRows(page, 'acme-web')).toHaveText(before);
    await expect(sessionRows(page)).toHaveText([/Spring sale launch/, /Backup rotation/]);
  }
});

test('All machines shows each machine\'s own Session activity, and an offline machine\'s Sessions idle (J13)', async ({ page }, testInfo) => {
  await openAllMachines(page);
  const icon = (name: string) => sessionRows(page).filter({ hasText: name }).getByTestId('session-activity-icon');
  // build-box says its Session works (an idle orchestrator with a working worker); this machine says nothing.
  await (await mock(page)).evaluate((api, build) => {
    api.emitMachineEvent({ type: 'event', machineId: 'build', channel: 'panel:agentStatus', args: [] }, { build });
    api.emitMachineEvent({ type: 'event', machineId: 'build', channel: 'orchestration-sessions:activity', args: [] }, { build });
  }, {
    'panels:agent-statuses': { success: true, data: [{ panelId: 'w', sessionId: 'b2', state: 'working', reason: null }] },
    'orchestration-sessions:activity-list': { success: true, data: [{ sessionId: 's1', state: 'working', workingPanes: 1 }] },
  });
  await expect(icon('Backup rotation')).toHaveAttribute('data-state', 'working');
  await expect(icon('Spring sale launch')).toHaveAttribute('data-state', 'idle');
  await page.screenshot({ path: testInfo.outputPath('j13-all-machines-working.png') });
  // Hovering the spinner says how many agents work, and in which Panes (T-163).
  await icon('Backup rotation').hover();
  await expect(page.getByRole('tooltip')).toHaveText('1 agent workingterraform-upgrade');
  await page.mouse.move(0, 0);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  // build-box goes offline: past the grace its marks pulse and its Session reads idle.
  const offline = machines.map(machine => machine.id === 'build' ? { ...machine, status: 'offline' as const, offlineSince: new Date(Date.now() - 60_000).toISOString() } : machine);
  await (await mock(page)).evaluate((api, list) => api.emitMachineEvent({ type: 'machines', machines: list }), offline);
  await expect(icon('Backup rotation')).toHaveAttribute('data-state', 'idle');
  await expect(sessionRows(page).filter({ hasText: 'Backup rotation' })).toHaveAttribute('data-machine-presence', 'pulsing');
  // Reconnecting shows without leaning on the faint bar: it pulses in the machine's full colour.
  expect(await barLook(sessionRows(page).filter({ hasText: 'Backup rotation' }))).toEqual({ alpha: 1, animation: 'pane-machine-pulse' });
  expect(await barLook(sessionRows(page).filter({ hasText: 'Spring sale launch' }))).toEqual({ alpha: 0.1, animation: 'none' });
  await page.screenshot({ path: testInfo.outputPath('j13-all-machines-offline.png') });
});

for (const scheme of ['light', 'dark'] as const) test(`a machine offline briefly keeps its rows, one offline for 15 minutes folds its Sessions into one line, and they return in place when it answers (${scheme})`, async ({ page }, testInfo) => {
  // Every machine answers at first. build-box has three Sessions; a permission request waits on a Pane of one of them.
  const fleet = machines.map(machine => (machine.id === 'travel' ? { ...machine, status: 'online' as const, offlineSince: null } : machine));
  await openAllMachines(page, scheme, { extra: { machineConnections: { machines: fleet, reads: {
    ...reads,
    build: {
      ...lists(
        [project(1, 'acme-web', [pane('a1', 'load-test-checkout', 1, '2026-10-30T08:30:00Z')]), project(2, 'infra', [pane('b2', 'terraform-upgrade', 2, '2026-10-30T08:40:00Z'), pane('b3', 'rotate-keys', 2, '2026-10-30T08:35:00Z')])],
        [session('s1', 'Backup rotation', ['b2']), session('s2', 'Key rotation', ['b3']), session('s3', 'Nightly builds', [])],
      ),
      'permission:getPending': { success: true, data: [{ id: 'r1', sessionId: 'b3', toolName: 'Bash', input: { command: 'vault rotate' }, timestamp: 1 }] },
    },
  } } } });
  await page.setViewportSize({ width: 1280, height: 900 });
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`offline-${name}-${scheme}.png`), clip: { x: 0, y: 0, width: 420, height: 900 } });
  // Which Sessions are listed where, whatever their machine's outage adds to the label.
  const names = () => sessionRows(page).evaluateAll(rows => rows.map(row => row.querySelector('button')?.getAttribute('aria-label')?.replace(/, reconnecting$|\. .*$/, '')));
  const everySession = ['Session Spring sale launch on studio-mac', 'Session Backup rotation on build-box', 'Session Key rotation on build-box', 'Session Nightly builds on build-box'];
  await expect.poll(names).toEqual(everySession);
  const buildOffline = async (minutes: number) => {
    // The last heartbeat came `minutes` ago; the stream was called dead 12 s after it.
    const heard = Date.now() - minutes * 60_000;
    const list = fleet.map(machine => (machine.id === 'build'
      ? { ...machine, status: 'offline' as const, offlineSince: new Date(heard + 12_000).toISOString(), lastHeardAt: new Date(heard).toISOString() }
      : machine));
    await (await mock(page)).evaluate((api, next) => api.emitMachineEvent({ type: 'machines', machines: next }), list);
  };
  const row = (name: string) => sessionRows(page).filter({ hasText: name });
  const banner = page.getByRole('status').filter({ hasText: 'build-box went offline' });
  const line = page.getByTestId('all-machines-away');

  // A brief outage: every row where it was, the machine's edge bar pulsing, and no banner.
  await buildOffline(1);
  await expect(row('Backup rotation').getByRole('button', { name: 'Session Backup rotation on build-box, reconnecting', exact: true })).toBeVisible();
  await expect(row('Backup rotation')).toHaveAttribute('data-machine-presence', 'pulsing');
  expect(await names()).toEqual(everySession);
  await expect(banner).toHaveCount(0);
  await expect(line).toHaveCount(0);
  // The actions button takes its place once the row is hovered.
  await row('Backup rotation').hover();
  await row('Backup rotation').getByRole('button', { name: 'Actions for Backup rotation' }).hover();
  await expect(page.getByRole('tooltip')).toHaveText('build-box · Linux · reconnecting');
  await page.mouse.move(600, 400);
  await shot('1-brief-outage');

  // Past five minutes it reads offline, with the banner that says since when.
  await buildOffline(6);
  await expect(row('Backup rotation').getByRole('button', { name: /^Session Backup rotation on build-box\. build-box is offline since .+/ })).toBeVisible();
  await expect(banner).toBeVisible();
  expect(await names()).toEqual(everySession);

  // Past fifteen its Sessions fold into one line at the foot of the list, but for the one with a request waiting.
  await buildOffline(16);
  await expect(line).toHaveCount(1);
  await expect(line.getByRole('button', { name: /^Expand build-box, offline since .+, 2 Sessions$/ })).toHaveAttribute('aria-expanded', 'false');
  await expect(line).toContainText(/^build-box · offline since .+ · 2 Sessions/);
  expect(await names()).toEqual(['Session Spring sale launch on studio-mac', 'Session Key rotation on build-box']);
  await expect(banner).toHaveCount(0);
  // The line sits under everything else in the list.
  const lineBox = await line.boundingBox();
  const lastProject = await page.getByTestId('all-machines-project').last().boundingBox();
  expect(lineBox?.y ?? 0).toBeGreaterThan(lastProject?.y ?? Infinity);
  await shot('2-collapsed');

  // Opened by hand, its Sessions show under the line.
  await line.getByRole('button', { name: /^Expand build-box/ }).click();
  await expect(line.getByTestId('all-machines-session-row')).toHaveCount(2);
  await expect(line.getByRole('button', { name: /^Collapse build-box/ })).toHaveAttribute('aria-expanded', 'true');
  await expect(line.getByRole('button', { name: 'Session Backup rotation on build-box' })).toBeVisible();
  await page.mouse.move(600, 400);
  await shot('3-expanded-by-hand');

  // It answers again: the line goes and every row is back in its own place, with no click.
  await (await mock(page)).evaluate((api, next) => api.emitMachineEvent({ type: 'machines', machines: next }), fleet);
  await expect(line).toHaveCount(0);
  await expect.poll(names).toEqual(everySession);
  await expect(row('Backup rotation')).not.toHaveAttribute('data-machine-presence');
  await shot('4-reconnected');

  // Away a second time, it starts folded again.
  await buildOffline(20);
  await expect(line.getByRole('button', { name: /^Expand build-box/ })).toHaveAttribute('aria-expanded', 'false');
});

test('a machine offline for 15 minutes keeps a Session whose Pane is open and one with a request waiting, and with nothing to fold it keeps its banner', async ({ page }) => {
  const fleet = machines.map(machine => (machine.id === 'travel' ? { ...machine, status: 'online' as const, offlineSince: null } : machine));
  // build-box has two Sessions: one holds the Pane about to be opened, the other a Pane with a permission request waiting.
  await openAllMachines(page, 'light', { extra: { machineConnections: { machines: fleet, reads: {
    ...reads,
    build: {
      ...lists(
        [project(1, 'acme-web', [pane('a1', 'load-test-checkout', 1, '2026-10-30T08:30:00Z')]), project(2, 'infra', [pane('b3', 'rotate-keys', 2, '2026-10-30T08:35:00Z')])],
        [session('s1', 'Load testing', ['a1']), session('s2', 'Key rotation', ['b3'])],
      ),
      'permission:getPending': { success: true, data: [{ id: 'r1', sessionId: 'b3', toolName: 'Bash', input: { command: 'vault rotate' }, timestamp: 1 }] },
    },
  } } } });
  await page.getByRole('button', { name: 'load-test-checkout on build-box' }).click();
  // The switch leaves the Pane in build-box's navigation memory; main's host-change resync restores it.
  await expect.poll(async () => (await mock(page)).evaluate(api => api.getNavigationMemory('build')))
    .toEqual({ view: 'sessions', projectId: null, paneId: 'a1' });
  await (await mock(page)).evaluate(api => api.emitRemoteDaemonResyncRequested({ hostChanged: true }));
  await expect(page.getByRole('button', { name: 'load-test-checkout on build-box' })).toHaveAttribute('aria-current', 'page');

  const heard = Date.now() - 16 * 60_000;
  const offline = fleet.map(machine => (machine.id === 'build'
    ? { ...machine, status: 'offline' as const, offlineSince: new Date(heard + 12_000).toISOString(), lastHeardAt: new Date(heard).toISOString() }
    : machine));
  await (await mock(page)).evaluate((api, next) => api.emitMachineEvent({ type: 'machines', machines: next }), offline);

  // Past fifteen minutes both Sessions are still in the list, so there is no line, and the banner stays.
  await expect(page.getByRole('status').filter({ hasText: 'build-box went offline' })).toBeVisible();
  await expect(sessionRows(page).filter({ hasText: 'Load testing' })).toBeVisible();
  await expect(sessionRows(page).filter({ hasText: 'Key rotation' })).toBeVisible();
  await expect(page.getByTestId('all-machines-away')).toHaveCount(0);
  // Under Projects the same two Panes stay too: the one that is open and the one with the request.
  await expect(projectRows(page, 'acme-web').filter({ hasText: 'load-test-checkout' })).toBeVisible();
  await expect(projectRows(page, 'infra')).toHaveText([/rotate-keys/]);
  await expect(page.getByTestId('all-machines-away-panes')).toHaveCount(0);
});

for (const scheme of ['light', 'dark'] as const) test(`a machine offline for 15 minutes folds its Panes into one line under each project, and they return in place when it answers (${scheme})`, async ({ page }, testInfo) => {
  // Every machine answers at first. build-box has Panes in two projects; a permission request waits on one of them.
  const fleet = machines.map(machine => (machine.id === 'travel' ? { ...machine, status: 'online' as const, offlineSince: null } : machine));
  await openAllMachines(page, scheme, { extra: { machineConnections: { machines: fleet, reads: {
    ...reads,
    build: {
      ...lists(
        [
          project(1, 'acme-web', [pane('a1', 'load-test-checkout', 1, '2026-10-30T08:30:00Z'), pane('a3', 'perf-baseline', 1, '2026-10-30T08:25:00Z')]),
          project(2, 'infra', [pane('b2', 'terraform-upgrade', 2, '2026-10-30T08:40:00Z'), pane('b3', 'rotate-keys', 2, '2026-10-30T08:35:00Z')]),
        ],
        [session('s1', 'Backup rotation', ['b2'])],
      ),
      'permission:getPending': { success: true, data: [{ id: 'r1', sessionId: 'b3', toolName: 'Bash', input: { command: 'vault rotate' }, timestamp: 1 }] },
    },
  } } } });
  await page.setViewportSize({ width: 1280, height: 900 });
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`offline-panes-${name}-${scheme}.png`), clip: { x: 0, y: 0, width: 420, height: 900 } });
  // Which Panes are listed where, whatever their machine's outage adds to the label.
  const names = (projectName: string) => projectRows(page, projectName).evaluateAll(rows => rows.map(row => row.querySelector('button')?.getAttribute('aria-label')?.replace(/, reconnecting$|\. .*$/, '')));
  const everyPane = {
    'acme-web': ['fix-checkout-race on studio-mac', 'add-dark-mode on studio-mac', 'load-test-checkout on build-box', 'perf-baseline on build-box'],
    infra: ['terraform-upgrade on build-box', 'rotate-keys on build-box'],
  };
  const inPlace = async () => {
    await expect.poll(() => names('acme-web')).toEqual(everyPane['acme-web']);
    await expect.poll(() => names('infra')).toEqual(everyPane.infra);
  };
  await inPlace();
  const buildOffline = async (minutes: number) => {
    const heard = Date.now() - minutes * 60_000;
    const list = fleet.map(machine => (machine.id === 'build'
      ? { ...machine, status: 'offline' as const, offlineSince: new Date(heard + 12_000).toISOString(), lastHeardAt: new Date(heard).toISOString() }
      : machine));
    await (await mock(page)).evaluate((api, next) => api.emitMachineEvent({ type: 'machines', machines: next }), list);
  };
  const projectNamed = (name: string) => page.getByTestId('all-machines-project').filter({ has: page.getByRole('button', { name: `Collapse project ${name}` }) });
  const line = (name: string) => projectNamed(name).getByTestId('all-machines-away-panes');
  const lines = page.getByTestId('all-machines-away-panes');

  // Offline for under fifteen minutes: every Pane where it was, and no line.
  await buildOffline(6);
  await expect(projectRows(page, 'acme-web').filter({ hasText: 'load-test-checkout' }).getByRole('button', { name: /^load-test-checkout on build-box\. build-box is offline since .+/ })).toBeVisible();
  await inPlace();
  await expect(lines).toHaveCount(0);

  // Past fifteen its Panes fold into one line at the foot of each project, but for the one with a request waiting.
  await buildOffline(16);
  await expect(lines).toHaveCount(2);
  await expect(line('acme-web').getByRole('button', { name: /^Expand build-box in acme-web, offline since .+, 2 Panes$/ })).toHaveAttribute('aria-expanded', 'false');
  await expect(line('acme-web')).toContainText(/^build-box · offline since .+ · 2 Panes/);
  await expect(line('infra')).toContainText(/^build-box · offline since .+ · 1 Pane(?!s)/);
  expect(await names('acme-web')).toEqual(['fix-checkout-race on studio-mac', 'add-dark-mode on studio-mac']);
  expect(await names('infra')).toEqual(['rotate-keys on build-box']);
  // The line sits under the project's own rows.
  const lineBox = await line('acme-web').boundingBox();
  const lastRow = await projectRows(page, 'acme-web').last().boundingBox();
  expect(lineBox?.y ?? 0).toBeGreaterThan(lastRow?.y ?? Infinity);
  await page.mouse.move(600, 400);
  await shot('1-folded');

  // Opened by hand, the project's Panes show under its line; the other project's line stays closed.
  await line('acme-web').getByRole('button', { name: /^Expand build-box/ }).click();
  await expect(line('acme-web').getByTestId('all-machines-pane-row')).toHaveCount(2);
  await expect(line('acme-web').getByRole('button', { name: 'load-test-checkout on build-box' })).toBeVisible();
  await expect(line('infra').getByRole('button', { name: /^Expand build-box/ })).toHaveAttribute('aria-expanded', 'false');
  await page.mouse.move(600, 400);
  await shot('2-expanded-by-hand');

  // It answers again: the lines go and every Pane is back in its own place, with no click.
  await (await mock(page)).evaluate((api, next) => api.emitMachineEvent({ type: 'machines', machines: next }), fleet);
  await expect(lines).toHaveCount(0);
  await inPlace();
  await shot('3-reconnected');

  // Away a second time, it starts folded again.
  await buildOffline(20);
  await expect(line('acme-web').getByRole('button', { name: /^Expand build-box/ })).toHaveAttribute('aria-expanded', 'false');
});

/** How a row's name is drawn: its colour, its weight, and the opacity its ancestors leave it. */
const ink = (name: Locator) => name.evaluate((element) => {
  let opacity = 1;
  for (let node: Element | null = element; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
  const style = getComputedStyle(element);
  return { color: style.color, weight: style.fontWeight, opacity };
});

for (const scheme of ['light', 'dark'] as const) test(`a paused row looks like a running one, and an offline machine's rows are gray (${scheme})`, async ({ page }, testInfo) => {
  const paused = { at: '2026-10-30T08:50:00Z', by: 'manual' };
  // A running and a paused Session and Pane on this computer, on build-box (online) and on travel-laptop
  // (offline for ten minutes: past reconnecting, and not yet long enough for its Sessions to fold).
  const tenMinutesAgo = new Date(Date.now() - 10 * 60_000).toISOString();
  await openAllMachines(page, scheme, { extra: { machineConnections: { machines: machines.map(machine => (machine.id === 'travel' ? { ...machine, offlineSince: tenMinutesAgo } : machine)), reads: {
    ...reads,
    local: lists(
      [project(1, 'acme-web', [pane('a1', 'fix-checkout-race', 1, '2026-10-30T09:10:00Z'), { ...pane('a2', 'add-dark-mode', 1, '2026-10-30T09:00:00Z'), paused }])],
      [session('s1', 'Spring sale launch', ['a1', 'a2']), { ...session('s2', 'Paused here', []), paused, chatPaused: true }],
    ),
    build: lists(
      [project(2, 'infra', [pane('b2', 'terraform-upgrade', 2, '2026-10-30T08:40:00Z'), { ...pane('b3', 'rotate-keys', 2, '2026-10-30T08:35:00Z'), paused }])],
      [session('s1', 'Backup rotation', ['b2']), { ...session('s2', 'Paused on build', []), paused }],
    ),
    travel: lists(
      [project(4, 'blog', [pane('t1', 'trip-notes', 4, '2026-10-30T07:00:00Z'), { ...pane('t2', 'old-drafts', 4, '2026-10-30T06:00:00Z'), paused }])],
      [session('s1', 'Trip planning', ['t1']), { ...session('s2', 'Paused on travel', []), paused }],
    ),
  } } } });
  const sessionRow = (name: string) => sessionRows(page).filter({ hasText: name });
  const paneRow = (name: string) => page.getByTestId('all-machines-pane-row').filter({ hasText: name });
  await page.setViewportSize({ width: 1280, height: 900 });
  // Off the rows: a hovered row lifts its faint text (index.css).
  await page.mouse.move(1200, 880);
  await expect(sessionRows(page)).toHaveCount(6);
  await expect(page.getByTestId('all-machines-pane-row')).toHaveCount(7);
  await page.screenshot({ path: testInfo.outputPath(`paused-and-offline-${scheme}.png`), clip: { x: 0, y: 0, width: 420, height: 900 } });

  for (const rows of [
    { row: sessionRow, running: ['Spring sale launch', 'Backup rotation', 'Trip planning'], paused: ['Paused here', 'Paused on build', 'Paused on travel'] },
    { row: paneRow, running: ['fix-checkout-race', 'terraform-upgrade', 'trip-notes'], paused: ['add-dark-mode', 'rotate-keys', 'old-drafts'] },
  ]) {
    const drawn = (names: string[]) => Promise.all(names.map(name => ink(rows.row(name).getByText(name, { exact: true }))));
    const [here, online, offline] = await drawn(rows.paused);
    const [runningHere, runningOnline, runningOffline] = await drawn(rows.running);
    // One look whether paused or running, on every machine that answers; another on one that doesn't.
    expect({ here, online, runningOnline }).toEqual({ here: runningHere, online: runningHere, runningOnline: runningHere });
    expect(offline).toEqual(runningOffline);
    expect(offline.color).not.toBe(here.color);
    // Only the shown computer's setting is known, so no other row promises that opening it starts it.
    for (const [index, name] of rows.paused.entries()) {
      await expect(rows.row(name).getByRole('button', { name: index === 0 ? /\. Paused .+\. Open it to start it again$/ : /\. Paused \d+ \w+ ago$/ })).toBeVisible();
    }
  }

  // A project whose machines are all offline keeps its name's look; its marks are struck through.
  const projectName = (name: string) => ink(page.getByRole('button', { name: `Collapse project ${name}` }).getByText(name, { exact: true }));
  expect(await projectName('blog')).toEqual(await projectName('infra'));
  await expect(page.getByRole('button', { name: 'Collapse project blog' }).getByTestId('machine-mark')).toHaveAttribute('data-presence', 'struck');

  // The machine's edge bar dims too, and the row's label and tooltip say since when.
  for (const row of [sessionRow('Trip planning'), sessionRow('Paused on travel'), paneRow('trip-notes'), paneRow('old-drafts')]) {
    await expect(row).toHaveAttribute('data-machine-presence', 'dimmed');
    // A solid neutral bar, not the faint machine colour dimmed further.
    expect(await barLook(row)).toEqual({ alpha: 1, animation: 'none' });
    await expect(row.getByRole('button', { name: /on travel-laptop\. travel-laptop is offline since/ }).first()).toBeVisible();
  }
  for (const row of [sessionRow('Backup rotation'), sessionRow('Paused on build'), sessionRow('Paused here'), paneRow('rotate-keys')]) {
    await expect(row).not.toHaveAttribute('data-machine-presence');
  }
  await sessionRow('Trip planning').hover();
  await sessionRow('Trip planning').getByRole('button', { name: 'Actions for Trip planning' }).hover();
  await expect(page.getByRole('tooltip')).toHaveText('travel-laptop · macOS · offline');
});

/** build-box, away for `minutes`; its stream was called dead 12 s after it was last heard. */
const buildAway = (minutes: number): MachineState[] => {
  const heard = Date.now() - minutes * 60_000;
  return machines.map(machine => (machine.id === 'build'
    ? { ...machine, status: 'offline' as const, offlineSince: new Date(heard + 12_000).toISOString(), lastHeardAt: new Date(heard).toISOString() }
    : machine.id === 'travel' ? { ...machine, status: 'online' as const, offlineSince: null } : machine));
};
const allOnline = machines.map(machine => ({ ...machine, status: 'online' as const, offlineSince: null }));
const setMachines = async (page: Page, list: MachineState[]) => (await mock(page)).evaluate((api, next) => api.emitMachineEvent({ type: 'machines', machines: next }), list);

test('a dismissed offline banner returns only once its computer has come back and dropped again', async ({ page }) => {
  await openAllMachines(page, 'light', { extra: { machineConnections: { machines: buildAway(9), reads } } });
  const banner = page.getByRole('status').filter({ hasText: 'build-box went offline' });
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: 'Dismiss: build-box went offline' }).click();
  await expect(banner).toHaveCount(0);

  // The same outage, told again, and a visit to one computer's own sidebar don't bring it back.
  const [{ offlineSince, lastHeardAt }] = await page.evaluate(async () => (await window.electronAPI.machines.list()).filter(machine => machine.id === 'build'));
  const sameOutage = buildAway(9).map(machine => (machine.id === 'build' ? { ...machine, offlineSince, lastHeardAt } : machine));
  await setMachines(page, sameOutage.map(machine => (machine.id === 'build' ? { ...machine, status: 'connecting' as const } : machine)));
  await setMachines(page, sameOutage);
  await expect(sessionRows(page).filter({ hasText: 'Backup rotation' }).getByRole('button', { name: /build-box is offline since/ })).toBeVisible();
  await expect(banner).toHaveCount(0);

  await setMachines(page, allOnline);
  await expect(page.getByRole('button', { name: 'Session Backup rotation on build-box', exact: true })).toBeVisible();
  await setMachines(page, buildAway(6));
  await expect(banner).toBeVisible();
});

test('an offline row is gray with its mark struck through, has no ring, keeps its bold, and offers Retry', async ({ page }) => {
  await page.addInitScript(() => addEventListener('DOMContentLoaded', () => {
    const retried: string[] = [];
    Object.assign(window, { __retried: retried });
    window.electronAPI.machines.retry = async (machineId) => { retried.push(machineId); };
  }));
  const build = {
    ...lists(
      [project(2, 'infra', [pane('b2', 'terraform-upgrade', 2, '2026-10-30T08:40:00Z'), pane('b3', 'rotate-keys', 2, '2026-10-30T08:35:00Z')])],
      [session('s1', 'Backup rotation', []), session('s2', 'Key rotation', [])],
      [
        { sessionId: 'b2', panelId: 'b2-tab', state: 'working' },
        { sessionId: 'b3', panelId: 'b3-tab', state: 'blocked' },
        { sessionId: 's2-internal', panelId: 's2-c', state: 'blocked' },
      ],
    ),
    'orchestration-sessions:activity-list': { success: true, data: [{ sessionId: 's1', state: 'working', workingPanes: 0 }] },
  };
  await openAllMachines(page, 'light', { extra: { machineConnections: { machines: allOnline, reads: { ...reads, build } }, initialConfig: PROFILES_ON } });
  const row = (name: string) => page.locator('[data-testid="all-machines-session-row"], [data-testid="all-machines-pane-row"]').filter({ hasText: name });
  const ring = (name: string) => row(name).getByTestId('working-ring');
  const weight = (name: string) => row(name).getByText(name, { exact: true });
  for (const name of ['Backup rotation', 'terraform-upgrade']) await expect(ring(name)).toHaveCount(1);
  for (const name of ['Key rotation', 'rotate-keys']) await expect(weight(name)).toHaveCSS('font-weight', '600');

  await setMachines(page, buildAway(9));
  for (const name of ['Backup rotation', 'terraform-upgrade', 'Key rotation', 'rotate-keys']) {
    await expect(row(name)).toHaveClass(/pane-row-gray/);
    await expect(row(name).getByTestId('machine-mark-line')).toHaveCount(1);
  }
  for (const name of ['Backup rotation', 'terraform-upgrade']) await expect(ring(name)).toHaveCount(0);
  for (const name of ['Key rotation', 'rotate-keys']) await expect(weight(name)).toHaveCSS('font-weight', '600');

  await row('rotate-keys').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Retry build-box' }).click();
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: the test's own counter, set above before the app loads.
    return (window as typeof window & { __retried?: string[] }).__retried;
  })).toEqual(['build']);
  // A computer that answers has nothing to retry.
  await setMachines(page, allOnline);
  await row('rotate-keys').click({ button: 'right' });
  await expect(page.getByRole('menuitem').first()).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /^Retry/ })).toHaveCount(0);
});

for (const setting of [true, false]) test(`opening a paused row starts it on its own computer ${setting ? 'by default' : 'unless that computer has it off'}`, async ({ page }) => {
  const paused = { at: '2026-10-30T08:50:00Z', by: 'manual' };
  const affordances = { 'remote:pwa-affordances': { resumePausedOnOpen: setting } };
  await openAllMachines(page, 'light', { extra: { machineRunAnswers: { local: { resume: { ok: true } }, build: { resume: { ok: true } } }, machineConnections: { machines, reads: {
    ...reads,
    local: { ...lists([project(1, 'acme-web', [{ ...pane('a1', 'fix-checkout-race', 1, '2026-10-30T09:10:00Z'), paused }])], [session('s1', 'Spring sale launch', ['a1'])]), ...affordances },
    build: { ...lists([project(2, 'infra', [{ ...pane('b2', 'terraform-upgrade', 2, '2026-10-30T08:40:00Z'), paused }, pane('b3', 'rotate-keys', 2, '2026-10-30T08:35:00Z')])]), ...affordances },
  } } } });
  const resumed = async () => (await mock(page)).evaluate(api => api.getMachineRuns().filter(({ command }) => command.type === 'resume').map(({ machineId, command }) => [machineId, command]));
  const asked = async (machineId: string) => (await mock(page)).evaluate((api, id) => api.getMachineReads().filter(read => read.machineId === id && read.channel === 'remote:pwa-affordances').length, machineId);
  await page.getByRole('button', { name: /^fix-checkout-race on studio-mac/ }).click();
  await expect.poll(() => asked('local')).toBe(1);
  const here = ['local', { type: 'resume', target: { kind: 'pane', id: 'a1' } }];
  await expect.poll(resumed).toEqual(setting ? [here] : []);
  await page.getByRole('button', { name: /^terraform-upgrade on build-box/ }).click();
  await expect.poll(() => asked('build')).toBe(1);
  await expect.poll(resumed).toEqual(setting ? [here, ['build', { type: 'resume', target: { kind: 'pane', id: 'b2' } }]] : []);
});

test('opening a Session starts its chat only when that is paused, never the paused tab beside it', async ({ page }) => {
  // A `paused` Session whose chat isn't has only the tabs beside its chat, and its Panes, paused.
  const paused = { at: '2026-10-30T08:50:00Z', by: 'manual' };
  const affordances = { 'remote:pwa-affordances': { resumePausedOnOpen: true } };
  const sessionsOf = (id: string, where: string) => [
    { ...session(`${id}-run`, `Running ${where}`, []), paused },
    { ...session(`${id}-stop`, `Stopped ${where}`, []), paused, chatPaused: true },
  ];
  await openAllMachines(page, 'light', { extra: { machineRunAnswers: { local: { resume: { ok: true } }, build: { resume: { ok: true } } }, machineConnections: { machines, reads: {
    ...reads,
    local: { ...reads.local, 'orchestration-sessions:list': { success: true, data: { sessions: sessionsOf('l', 'here') } }, ...affordances },
    build: { ...reads.build, 'orchestration-sessions:list': { success: true, data: { sessions: sessionsOf('b', 'there') } }, ...affordances },
  } } } });
  const resumed = async () => (await mock(page)).evaluate(api => api.getMachineRuns().filter(({ command }) => command.type === 'resume').map(({ machineId, command }) => [machineId, command]));
  const open = (name: string) => sessionRows(page).filter({ hasText: name }).getByRole('button', { name: new RegExp(`^(Open )?Session ${name} on `) }).click();
  const expected: JsonValue[] = [];
  for (const [machine, id, where] of [['local', 'l', 'here'], ['build', 'b', 'there']]) {
    await open(`Running ${where}`);
    await open(`Stopped ${where}`);
    expected.push([machine, { type: 'resume', target: { kind: 'panel', id: `${id}-stop-c` } }]);
    await expect.poll(resumed).toEqual(expected);
  }
});

test('a Session says its own agent, or while folded one of its Panes\', isn\'t running: no mark, no bold', async ({ page }) => {
  const stopped = (sessionId: string) => ({ sessionId, panelId: `${sessionId}-tab`, state: 'blocked', couldNotStart: 'Claude is signed out.' });
  await openAllMachines(page, 'light', { extra: { machineConnections: { machines, reads: { ...reads, local: {
    ...reads.local,
    'orchestration-sessions:list': { success: true, data: { sessions: [session('s1', 'Own chat', []), session('s2', 'Folded', ['a1'])] } },
    'panels:agent-statuses': { success: true, data: [stopped('s1-internal'), stopped('a1')] },
  } } } } });
  const row = (name: string) => sessionRows(page).filter({ hasText: name });
  await expect(row('Own chat').getByRole('button', { name: /An agent in it isn’t running: Claude is signed out$/ })).toBeVisible();
  const folded = row('Folded').getByRole('button', { name: /An agent in one of its Panes isn’t running: Claude is signed out$/ });
  await expect(folded).toBeVisible();
  for (const name of ['Own chat', 'Folded']) {
    await expect(row(name).getByText(name, { exact: true })).not.toHaveCSS('font-weight', '600');
    await expect(row(name).locator('[data-testid^="row-icon-"]')).toHaveCount(0);
  }
  await row('Folded').hover();
  await expect(page.getByTestId('row-note-pane-not-running')).toBeVisible();
  // The Pane says it itself: under its project, and in its Session once that is open.
  await expect(page.getByTestId('row-icon-could-not-start')).toHaveCount(1);
  await row('Folded').getByRole('button', { name: 'Expand Folded' }).click();
  await expect(folded).toHaveCount(0);
  await expect(page.getByTestId('row-icon-could-not-start')).toHaveCount(2);
});

test('a row on a read-only machine, which has no actions button, still names its machine and that it is offline on hover', async ({ page }) => {
  const watched = machines.map(machine => machine.kind === 'remote' ? { ...machine, access: 'read' as const } : machine);
  await openAllMachines(page, 'light', { extra: { machineConnections: { machines: watched, reads } } });
  const row = page.getByTestId('all-machines-pane-row').filter({ hasText: 'trip-notes' });
  await expect(row).not.toContainText('Read only');
  await expect(row.getByTestId('row-icon-read-only')).toBeVisible();
  await row.hover();
  await expect(page.getByTestId('row-note-offline')).toHaveText(/^travel-laptop is offline since .+/);
  await expect(page.getByTestId('row-note-read-only')).toHaveText('travel-laptop is read only here');
});

test('with Profiles off, a Session row keeps its activity icon after the chevron, and no avatar (T-63)', async ({ page }) => {
  await openAllMachines(page);
  const row = sessionRows(page).filter({ hasText: 'Spring sale launch' });
  await expect(row.getByTestId('profile-avatar')).toHaveCount(0);
  await expect(row.getByTestId('session-activity-icon')).toHaveAttribute('data-state', 'idle');
  const toggle = await layoutBox(row.getByRole('button', { name: /^(Expand|Collapse) Spring sale launch/ }));
  const name = await layoutBox(row.locator('span.truncate').first());
  expect(name.x - (toggle.x + toggle.width)).toBe(6 + 12 + 6);
});

test('a Session row shows its avatar at the row\'s padding, and while it works a spinner before its count, then its machine mark, which its actions replace on hover (T-63, J18, D-526)', async ({ page }, testInfo) => {
  const withProfile = { ...reads, build: { ...reads.build, 'orchestration-sessions:list': { success: true, data: { sessions: [
    { ...session('s1', 'Backup rotation', ['b2']), agentProfile: { ref: 'greenfield/orchestrator', hash: 'h' } },
  ] } } } };
  await openAllMachines(page, 'light', { extra: { machineConnections: { machines, reads: withProfile }, initialConfig: PROFILES_ON } });
  const row = sessionRows(page).filter({ hasText: 'Backup rotation' });
  const plain = sessionRows(page).filter({ hasText: 'Spring sale launch' });
  await expect(row.getByTestId('profile-avatar')).toHaveAttribute('aria-label', 'Profile Greenfield orchestrator');
  await expect(plain.getByTestId('profile-avatar')).toHaveAttribute('aria-label', 'Claude, no profile');
  // No reserved left slot: the avatar starts at the row's 8px padding and the name 6px after it,
  // and a Session with Panes shows its chevron over the avatar only on hover or keyboard focus.
  const offsets = async (target: typeof row) => {
    const box = await layoutBox(target);
    return { avatar: (await layoutBox(target.getByTestId('profile-avatar'))).x - box.x, name: (await layoutBox(target.locator('span.truncate').first())).x - box.x };
  };
  expect(await offsets(row)).toEqual({ avatar: 8, name: 8 + 16 + 6 });
  expect(await offsets(plain)).toEqual({ avatar: 8, name: 8 + 16 + 6 });
  const toggle = row.getByRole('button', { name: 'Expand Backup rotation', exact: true });
  expect(await layoutBox(toggle)).toEqual(await layoutBox(row.getByTestId('profile-avatar')));
  await page.mouse.move(900, 600);
  await expect(toggle).toHaveCSS('opacity', '0');
  await row.hover();
  await expect(toggle).toHaveCSS('opacity', '1');
  await expect(row.getByTestId('session-activity-icon')).toHaveCount(0);
  await (await mock(page)).evaluate((api, build) => api.emitMachineEvent(
    { type: 'event', machineId: 'build', channel: 'orchestration-sessions:activity', args: [] }, { build },
  ), { 'orchestration-sessions:activity-list': { success: true, data: [{ sessionId: 's1', state: 'working', workingPanes: 0 }] } });
  const spinner = row.getByTestId('session-activity-icon');
  await expect(spinner).toHaveAttribute('data-state', 'working');
  // The right side reads spinner, then the Pane count (or approvals badge), then the machine mark,
  // last on the row; the row's actions button sits over the mark and shows in its place on hover (D-526).
  const spinnerBox = await layoutBox(spinner);
  const countBox = await layoutBox(row.getByTestId('session-approvals-slot'));
  const labelBox = await layoutBox(row.getByTestId('all-machines-machine-label'));
  const actionsBox = await layoutBox(row.getByTestId('all-machines-row-actions'));
  await expect(row.getByTestId('session-approvals-slot')).toHaveText('1');
  expect(spinnerBox.x + spinnerBox.width).toBeLessThanOrEqual(countBox.x);
  expect(countBox.x + countBox.width).toBeLessThanOrEqual(labelBox.x);
  expect(actionsBox).toEqual(labelBox);
  expect(await offsets(row)).toEqual({ avatar: 8, name: 8 + 16 + 6 });
  await page.screenshot({ path: testInfo.outputPath('j18-all-machines-rows.png') });
});

test('in All machines, Profiles is one sidebar item too: it opens the Profiles screen, with no list under it (D-518)', async ({ page }) => {
  const summary = (name: string, title: string) => ({ name, ref: `greenfield/${name}`, entry: `agents/${name}.md`, harness: 'claude', title, tree: [] });
  const overview: ProfilesOverview = { machine: 'studio-mac', plugins: [{ name: 'greenfield', version: '0.1.0', bundled: true, edited: false, files: [], profiles: [summary('orchestrator', 'Orchestrator'), summary('business', 'Business')] }] };
  await openAllMachines(page, 'light', { extra: { initialConfig: PROFILES_ON, profileEditor: { overview, files: {} } } });
  await page.getByTestId('profiles-nav').click();
  await expect(page.getByTestId('profiles-view')).toBeVisible();
  const sidebar = page.getByTestId('all-machines-sidebar');
  await expect(sidebar.getByTestId('profiles-sidebar')).toHaveCount(0);
  await expect(sidebar.locator('[data-sidebar-key^="profile:"]')).toHaveCount(0);
  await page.getByTestId('profile-row-greenfield-business').click();
  await expect(page.getByTestId('profiles-title')).toHaveText('Business');
  await page.getByTestId('profiles-back').click();
  await expect(page.getByTestId('profiles-list')).toBeVisible();
  await page.getByTestId('profiles-nav').click();
  await expect(page.getByTestId('profiles-view')).toHaveCount(0);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`on hover, a working row's actions button sits after its spinner and its count, never over them, even with a one-digit count (T-63, ${scheme})`, async ({ page }, testInfo) => {
    const working = { ...reads, build: { ...reads.build, 'orchestration-sessions:activity-list': { success: true, data: [{ sessionId: 's1', state: 'working', workingPanes: 0 }] } } };
    await openAllMachines(page, scheme, { extra: { machineConnections: { machines, reads: working }, initialConfig: PROFILES_ON } });
    const row = sessionRows(page).filter({ hasText: 'Backup rotation' });
    const spinner = row.getByTestId('session-activity-icon');
    await expect(spinner).toHaveAttribute('data-state', 'working');
    await expect(row.getByTestId('session-approvals-slot')).toHaveText('1');
    const actions = row.getByTestId('all-machines-row-actions');
    await row.hover();
    await expect(actions).toHaveCSS('opacity', '1');
    await row.screenshot({ path: testInfo.outputPath(`row-working-hovered-${scheme}.png`) });
    const spinnerBox = await layoutBox(spinner);
    const countBox = await layoutBox(row.getByTestId('session-approvals-slot'));
    const actionsBox = await layoutBox(actions);
    expect(spinnerBox.x + spinnerBox.width).toBeLessThanOrEqual(actionsBox.x);
    expect(countBox.x + countBox.width).toBeLessThanOrEqual(actionsBox.x);
    // The count stays readable on hover: nothing fades it out.
    await expect(row.getByTestId('session-approvals-slot')).toHaveCSS('opacity', '1');
  });
}

for (const profilesOn of [false, true]) {
  test(`hovering a Session row in All machines moves nothing, and its … never overlaps a visible bolt, Profiles ${profilesOn ? 'on' : 'off'}`, async ({ page }) => {
    const triggers = [{ ...triggerFixture('t1', 'weekly-notes') }];
    const long = 'A Session whose name is far too long for the sidebar';
    const local = lists([project(1, 'acme-web', [pane('a1', 'fix-checkout-race', 1, '2026-10-30T09:10:00Z'), pane('a2', 'add-dark-mode', 1, '2026-10-30T09:00:00Z')])], [
      { ...session('s1', 'Spring sale launch', ['a1', 'a2']), triggers, isPinned: true },
      { ...session('s2', long, []), triggers, readState: { clock: 2, viewed: 1, replied: 2 } },
      { ...session('s3', 'Loose ends', []), triggers },
      session('s4', 'No trigger', ['a1']),
    ]);
    const working = { ...local, 'orchestration-sessions:activity-list': { success: true, data: [{ sessionId: 's3', state: 'working', workingPanes: 0 }] } };
    await openAllMachines(page, 'light', { extra: { machineConnections: { machines, reads: { ...reads, local: working } }, initialConfig: { ...PROFILES_ON, sessionProfilesEnabled: profilesOn } } });
    // The offline machine's line takes focus on load, which scrolls the list; measure from its top.
    await page.locator('.pane-sidebar-list').evaluate((el) => { el.scrollTop = 0; });
    for (const name of ['Spring sale launch', long, 'Loose ends', 'No trigger']) {
      const row = sessionRows(page).filter({ hasText: name });
      const bolt = row.getByTestId('session-trigger');
      const actions = row.getByTestId('all-machines-row-actions');
      await page.mouse.move(900, 600);
      await expect(actions).toHaveCSS('opacity', '0');
      const parts = await sessionRowParts(row);
      const slot = await layoutBox(actions);
      await row.hover({ position: { x: 60, y: 10 } });
      await expect(actions).toHaveCSS('opacity', '1');
      expect(await sessionRowParts(row), name).toEqual(parts);
      if (name === 'No trigger') continue;
      // Profiles on, the … takes the machine mark's place and the bolt stays; off, it takes the bolt's.
      if (profilesOn) {
        const box = await layoutBox(bolt);
        expect(box.x + box.width).toBeLessThanOrEqual(slot.x);
        // With no count between them, the bolt sits right beside the machine mark.
        if (name !== 'Spring sale launch') expect(slot.x - (box.x + box.width)).toBe(6);
      } else {
        await expect(bolt).toBeHidden();
        expect(await layoutBox(bolt)).toEqual(slot);
      }
    }
    await sessionRows(page).filter({ hasText: 'Loose ends' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Triggers…' }).click();
    await expect(page.getByTestId('trigger-list')).toContainText('weekly-notes');
  });
}

test('a linked computer\'s triggers list, save there and read times in its time zone', async ({ page }) => {
  const nextRun = Date.parse('2099-01-05T00:00:00Z');
  const remote = { ...reads.build,
    'orchestration-sessions:list': { success: true, data: { sessions: [{ ...session('s1', 'Backup rotation', ['b2']), triggers: [triggerFixture('t1', 'weekly-notes')] }] } },
    'orchestration-sessions:preview-schedule': { success: true, data: { ok: true, scheduleText: '', nextRunAtMs: nextRun, nextRunsAtMs: [nextRun], zone: 'Asia/Tokyo' } },
  };
  await openAllMachines(page, 'light', { extra: { machineConnections: { machines, reads: { ...reads, build: remote } } } });
  await sessionRows(page).filter({ hasText: 'Backup rotation' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Triggers…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Times are in Tokyo time, where this Session runs.');
  await dialog.getByRole('button', { name: 'New trigger' }).click();
  await dialog.getByTestId('trigger-message').fill('Rotate the backups.');
  await dialog.getByLabel('When').fill('jan 5 at 9am');
  await expect(dialog).toContainText('January 5 at 9:00 AM');
  await dialog.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(dialog.getByTestId('trigger-list')).toBeVisible();
  const runs = await page.evaluate(() => {
    // SAFETY: installElectronApiMock installs this controller before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getMachineRuns: () => Array<{ machineId: string; command: MachineCommand }> } };
    return mockWindow.__paneTestElectronMock.getMachineRuns();
  });
  // 9:00 AM in Tokyo is midnight UTC.
  expect(runs.at(-1)).toMatchObject({ machineId: 'build', command: { type: 'session-timer', action: 'save-trigger', sessionId: 's1', request: { at: expect.stringMatching(/-01-05T00:00:00\.000Z$/) } } });
});

test('a linked computer that can\'t preview a schedule still takes the trigger, and its refusal shows', async ({ page }) => {
  const older = { ...reads.build,
    'orchestration-sessions:list': { success: true, data: { sessions: [{ ...session('s1', 'Backup rotation', ['b2']), triggers: [triggerFixture('t1', 'weekly-notes')] }] } },
    'orchestration-sessions:preview-schedule': { success: false, error: 'No Pane daemon command registered for channel: orchestration-sessions:preview-schedule' },
  };
  await openAllMachines(page, 'light', { extra: {
    machineConnections: { machines, reads: { ...reads, build: older } },
    machineRunAnswers: { build: { 'session-timer': { success: false, error: 'Triggers are full on this computer.' } } },
  } });
  await sessionRows(page).filter({ hasText: 'Backup rotation' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Triggers…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'New trigger' }).click();
  await dialog.getByTestId('trigger-message').fill('Rotate the backups.');
  await dialog.getByLabel('When').fill('weekdays at 9am');
  const schedule = dialog.getByRole('button', { name: 'Schedule', exact: true });
  await expect(schedule).toBeEnabled();
  // Past the moment the preview is asked: still no next runs, no error, and still open to save.
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installElectronApiMock installs this controller before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getMachineReads: () => Array<{ channel: string }> } };
    return mockWindow.__paneTestElectronMock.getMachineReads().filter(({ channel }) => channel === 'orchestration-sessions:preview-schedule').length;
  })).toBeGreaterThanOrEqual(2);
  await expect(dialog.getByTestId('trigger-when-reading')).toContainText('Every weekday at 9:00 AM');
  await expect(dialog.getByTestId('trigger-when-reading')).not.toContainText(/next|registered/);
  await expect(schedule).toBeEnabled();
  // It would drop a limit, so one is refused here rather than lost.
  await dialog.getByLabel('When').fill('weekdays at 9am, 4 times');
  await expect(dialog.getByRole('alert')).toContainText('Update Pane there first.');
  await expect(schedule).toBeDisabled();
  await dialog.getByLabel('When').fill('weekdays at 9am');
  await schedule.click();
  await expect(dialog.getByRole('alert')).toHaveText('Triggers are full on this computer.');
});

test('a read-only linked computer\'s triggers can be read, and Enter sends nothing', async ({ page }) => {
  const watched = machines.map(machine => machine.id === 'build' ? { ...machine, access: 'read' as const } : machine);
  const build = { ...reads.build, 'orchestration-sessions:list': { success: true, data: { sessions: [{ ...session('s1', 'Backup rotation', ['b2']), triggers: [triggerFixture('t1', 'weekly-notes')] }] } } };
  await openAllMachines(page, 'light', { extra: { machineConnections: { machines: watched, reads: { ...reads, build } } } });
  await sessionRows(page).filter({ hasText: 'Backup rotation' }).getByTestId('session-trigger').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('switch')).toBeHidden();
  await dialog.getByRole('button', { name: /^weekly-notes/ }).click();
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeHidden();
  await dialog.getByLabel('When').fill('jan 5 at 9am');
  await dialog.getByLabel('When').press('Enter');
  await expect(dialog.getByTestId('trigger-form')).toBeVisible();
  expect(await page.evaluate(() => {
    // SAFETY: installElectronApiMock installs this controller before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getMachineRuns: () => Array<{ command: MachineCommand }> } };
    return mockWindow.__paneTestElectronMock.getMachineRuns().filter(({ command }) => command.type === 'session-timer' && command.action === 'save-trigger');
  })).toEqual([]);
});

test('a changed profile shows no dot, and the row\'s tooltip and label say it (T-63)', async ({ page }) => {
  const changed = { ...reads, build: { ...reads.build, 'orchestration-sessions:list': { success: true, data: { sessions: [
    { ...session('s1', 'Backup rotation', ['b2']), agentProfile: { ref: 'greenfield/orchestrator', hash: 'h' }, agentProfileChanged: true },
  ] } } } };
  await openAllMachines(page, 'light', { extra: { machineConnections: { machines, reads: changed }, initialConfig: PROFILES_ON } });
  const row = sessionRows(page).filter({ hasText: 'Backup rotation' });
  await expect(row.getByRole('button', { name: 'Session Backup rotation on build-box. Profile changed since this Session took it: right-click › Reload profile', exact: true })).toBeVisible();
  await expect(row.locator('.rounded-full.bg-status-warning')).toHaveCount(0);
  await row.hover();
  await expect(page.getByTestId('row-note-profile-changed')).toBeVisible();
});

for (const { zoom, sidebar } of ROW_MARK_VIEWS) {
  test(`Session rows' counts line up (zoom ${zoom}, sidebar ${sidebar})`, async ({ browser }, testInfo) => {
    const page = await browser.newPage({ viewport: { width: Math.round(1280 / zoom), height: Math.round(1000 / zoom) }, deviceScaleFactor: 2 * zoom });
    await page.addInitScript(width => localStorage.setItem('pane-sidebar-width', String(width)), sidebar);
    const triggers = [triggerFixture('t1', 'weekly-notes')];
    const paneIds = Array.from({ length: 17 }, (_, index) => `w${index}`);
    const panes = paneIds.map(id => pane(id, `task-${id}`, 1, '2026-10-30T09:00:00Z'));
    const row = (id: string, name: string, paneCount = 0, rest: JsonObject = {}) => ({ ...session(id, name, paneIds.slice(0, paneCount)), ...onOrchestrator, ...rest });
    const local = { ...lists([project(1, 'acme-web', panes)], [
      row('m1', 'Spring sale launch', 3, { isPinned: true }),
      row('m2', 'Checkout copy'),
      row('m3', 'Search tuning', 17, { triggers }),
      row('m4', 'Invoice export', 3),
      row('m5', 'Price import'),
      row('m6', 'Login page', 2, { triggers }),
      row('m7', 'Release notes', 0, { triggers }),
    ]), 'orchestration-sessions:activity-list': { success: true, data: ['m5', 'm6'].map(sessionId => ({ sessionId, state: 'working', workingPanes: 0 })) } };
    const build = lists([project(2, 'infra', [pane('b2', 'terraform-upgrade', 2, '2026-10-30T08:40:00Z')])], [{ ...session('r1', 'Backup rotation', ['b2']), ...onOrchestrator }]);
    const notifySnapshot = { settings: notifyFixture().settings, history: [], items: [
      ...waitingApprovals({ id: 'm4', name: 'Invoice export' }, 1), ...waitingApprovals({ id: 'm5', name: 'Price import' }, 12), ...waitingApprovals({ id: 'm6', name: 'Login page' }, 2, true),
    ] };
    // build-box is read-only here, so its row also has the eye that says so.
    const watched = machines.map(machine => machine.id === 'build' ? { ...machine, access: 'read' as const } : machine);
    await openAllMachines(page, 'light', { open: false, extra: { machineConnections: { machines: watched, reads: { ...reads, local, build } }, notifySnapshot, initialConfig: PROFILES_ON } });
    const rows = sessionRows(page);
    await expect(rows).toHaveCount(8);
    await expect(rows.getByTestId('session-approvals-count')).toHaveText(['1', '12', '2']);
    await expect(rows.getByRole('button', { name: /1 approval updated and ready again/ })).toHaveCount(1);
    await expect(rows.locator('[data-testid="session-activity-icon"][data-state="working"]')).toHaveCount(2);
    await expect(rows.getByTestId('session-trigger')).toHaveCount(3);
    await page.locator('.pane-sidebar-list').evaluate((el) => { el.scrollTop = 0; });
    await page.mouse.move(900, 600);
    await page.screenshot({ path: testInfo.outputPath('row-marks.png'), clip: { x: 0, y: 0, width: sidebar + 8, height: 800 } });
    const counts = await countColumns(rows);
    expect(counts).toHaveLength(6);
    expect(new Set(counts), `counts at ${counts.join(', ')}`).toHaveProperty('size', 1);
    await page.close();
  });
}

for (const profilesOn of [false, true]) {
  test(`New, the rows under it and the Sessions are evenly spaced, with the same edges, in All machines (Profiles ${profilesOn ? 'on' : 'off'})`, async ({ page }) => {
    const local = lists([project(1, 'acme-web', [])], ['Spring sale launch', 'Checkout copy', 'Search tuning', 'Invoice export', 'Price import'].map((name, index) => ({ ...session(`e${index}`, name, []), isPinned: index < 2 })));
    await openAllMachines(page, 'light', { open: false, extra: { machineConnections: { machines, reads: { ...reads, local } }, notifySnapshot: { ...notifyFixture(), items: [] }, initialConfig: { ...PROFILES_ON, sessionProfilesEnabled: profilesOn } } });
    await expect(sessionRows(page)).toHaveCount(6);
    await expect(page.getByTestId('approvals-nav')).toBeVisible();
    await expectEvenRows(page);
  });
}

// D-526: with Profiles on, a Session row has no machine bar and names its machine with its mark at the right
// end, as in build 19; with Profiles off it has the faint machine bar (D-122).
for (const scheme of ['light', 'dark'] as const) {
  test(`with Profiles on, a Session row has no machine bar and shows its machine mark on the right, idle, working and hovered (T-63, D-526, ${scheme})`, async ({ page }, testInfo) => {
    const working = { ...reads, build: { ...reads.build, 'orchestration-sessions:activity-list': { success: true, data: [{ sessionId: 's1', state: 'working', workingPanes: 0 }] } } };
    await openAllMachines(page, scheme, { extra: { machineConnections: { machines, reads: working }, initialConfig: PROFILES_ON } });
    const rows = sessionRows(page);
    await expect(rows).toHaveCount(2);
    for (const row of await rows.all()) {
      await expect(row).not.toHaveClass(/pane-machine-bar/);
      await expect(row).not.toHaveAttribute('style', /--pane-machine-color/);
      expect(await row.evaluate(el => getComputedStyle(el, '::before').content)).toBe('none');
      await expect(row.getByTestId('machine-row-mark')).toBeVisible();
    }
    await expect(rows.filter({ hasText: 'Backup rotation' }).getByTestId('machine-row-mark')).toHaveAttribute('aria-label', 'on build-box');
    // Idle, working, hovered and selected: the mark stays at the end until the actions take its place on hover.
    const row = rows.filter({ hasText: 'Backup rotation' });
    const mark = row.getByTestId('machine-row-mark');
    await page.mouse.move(900, 600);
    await row.screenshot({ path: testInfo.outputPath(`c-row-working-${scheme}.png`) });
    await rows.filter({ hasText: 'Spring sale launch' }).screenshot({ path: testInfo.outputPath(`c-row-idle-${scheme}.png`) });
    await row.hover();
    await expect(mark).toBeHidden();
    await expect(row.getByTestId('all-machines-row-actions')).toHaveCSS('opacity', '1');
    await row.screenshot({ path: testInfo.outputPath(`c-row-hovered-${scheme}.png`) });
    // Hover and selected use the sidebar's own shades, as the Sessions sidebar does.
    await expect(row).toHaveClass(/hover:bg-surface-hover/);
  });
}

// D-526 (M-1484): with Profiles on, Pane rows have no machine bar either.
for (const scheme of ['light', 'dark'] as const) {
  test(`with Profiles on, a Pane row has no machine bar and shows its machine mark on the right, which its actions replace on hover (T-63, D-526, ${scheme})`, async ({ page }, testInfo) => {
    await openAllMachines(page, scheme, { extra: { initialConfig: PROFILES_ON } });
    const rows = page.getByTestId('all-machines-pane-row');
    await expect(rows.first()).toBeVisible();
    await expect(page.getByTestId('all-machines-sidebar').locator('.pane-machine-bar')).toHaveCount(0);
    for (const row of await rows.all()) {
      await expect(row).not.toHaveAttribute('style', /--pane-machine-color/);
      expect(await row.evaluate(el => getComputedStyle(el, '::before').content)).toBe('none');
      await expect(row.getByTestId('machine-row-mark')).toHaveCount(1);
    }
    const row = rows.filter({ hasText: 'load-test-checkout' });
    const mark = row.getByTestId('machine-row-mark');
    await expect(mark).toHaveAttribute('aria-label', 'on build-box');
    await page.mouse.move(900, 600);
    await expect(mark).toBeVisible();
    await row.hover();
    await expect(mark).toBeHidden();
    const actions = row.getByTestId('all-machines-row-actions');
    await expect(actions).toHaveCSS('opacity', '1');
    expect(await layoutBox(actions)).toEqual(await layoutBox(row.getByTestId('all-machines-machine-label')));
    await expect(row).toHaveClass(/hover:bg-surface-hover/);
    await page.screenshot({ path: testInfo.outputPath(`c-pane-rows-${scheme}.png`), clip: { x: 0, y: 200, width: 352, height: 460 } });
    // The Pane rows under an open Session have no bar either.
    await sessionRows(page).filter({ hasText: 'Spring sale launch' }).hover();
    await page.getByRole('button', { name: 'Expand Spring sale launch', exact: true }).click();
    const under = page.locator('[data-row-key]').filter({ has: sessionRows(page).filter({ hasText: 'Spring sale launch' }) }).getByTestId('all-machines-pane-row');
    await expect(under).toHaveCount(2);
    for (const nested of await under.all()) await expect(nested.getByTestId('machine-row-mark')).toHaveCount(1);
    await expect(page.getByTestId('all-machines-sidebar').locator('.pane-machine-bar')).toHaveCount(0);
    await page.mouse.move(900, 600);
    await page.screenshot({ path: testInfo.outputPath(`c-session-open-${scheme}.png`), clip: { x: 0, y: 200, width: 352, height: 300 } });
  });
}

// Pinned Sessions sit in their own Pinned section above Sessions, so no Session row shows a pin (D-641). A pinned
// Pane, which has no section of its own, keeps its pin. Rows are 36px with 14.5px names, 3px apart (D-640).
test('pinned Sessions sit under Pinned above Sessions with no pin on their rows; a pinned Pane keeps its pin (D-640, D-641)', async ({ page }) => {
  const pinned = (id: string, name: string, paneIds: string[]) => ({ ...session(id, name, paneIds), isPinned: true });
  const local = lists(
    [project(1, 'acme-web', [{ ...pane('a1', 'fix-checkout-race', 1, '2026-10-30T09:10:00Z'), isFavorite: true }, pane('a2', 'add-dark-mode', 1, '2026-10-30T09:00:00Z')])],
    [pinned('s1', 'Spring sale launch', ['a1', 'a2']), pinned('s3', 'Waiting on you', []), session('s4', 'Loose ends', [])],
  );
  const notifySnapshot = { settings: notifyFixture().settings, history: [], items: [
    { id: 'q-pin', ui: 'approve' as const, title: 'Apply migration?', source: { name: 'checkout', agent: 'Claude', session: { id: 's3', name: 'Waiting on you' } }, state: 'waiting' as const, createdAt: Date.now() },
  ] };
  await openAllMachines(page, 'light', { extra: { machineConnections: { machines, reads: { ...reads, local } }, notifySnapshot, initialConfig: PROFILES_ON } });
  const row = (name: string) => sessionRows(page).filter({ hasText: name });
  const header = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(row('Waiting on you').getByTestId('session-approvals-count')).toHaveText('1');

  // The offline machine's line takes focus on load, which scrolls the list; measure from its top.
  await page.locator('.pane-sidebar-list').evaluate((el) => { el.scrollTop = 0; });
  const pinnedTop = (await layoutBox(header('Pinned'))).y;
  const sessionsTop = (await layoutBox(header('Sessions'))).y;
  for (const name of ['Spring sale launch', 'Waiting on you']) {
    const y = (await layoutBox(row(name))).y;
    expect(y).toBeGreaterThan(pinnedTop);
    expect(y).toBeLessThan(sessionsTop);
  }
  expect((await layoutBox(row('Loose ends'))).y).toBeGreaterThan(sessionsTop);
  await expect(sessionRows(page).getByRole('img', { name: 'Pinned' })).toHaveCount(0);
  // The machine mark follows the badge with only the row's gap; the mark is the 18px row mark.
  const badgeBox = await layoutBox(row('Waiting on you').getByTestId('session-approvals-count'));
  const labelBox = await layoutBox(row('Waiting on you').getByTestId('all-machines-machine-label'));
  expect(labelBox.x - (badgeBox.x + badgeBox.width)).toBeLessThan(10);
  expect((await layoutBox(row('Loose ends').getByTestId('machine-mark'))).width).toBe(18);
  // Claude's proportions: 36px rows 3px apart, 14.5px names.
  const first = await layoutBox(row('Spring sale launch'));
  const second = await layoutBox(row('Waiting on you'));
  expect(first.height).toBe(36);
  expect(second.y - (first.y + first.height)).toBe(3);
  await expect(row('Loose ends').getByText('Loose ends')).toHaveCSS('font-size', '14.5px');

  // Pinning stays in the row's menu; the pinned Session offers Unpin.
  await row('Waiting on you').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Unpin' })).toBeVisible();
  await page.keyboard.press('Escape');

  await row('Spring sale launch').hover();
  await page.getByRole('button', { name: 'Expand Spring sale launch', exact: true }).click();
  const nested = page.locator('[data-row-key]').filter({ has: row('Spring sale launch') }).getByTestId('all-machines-pane-row');
  await expect(nested.filter({ hasText: 'fix-checkout-race' }).getByRole('img', { name: 'Pinned' })).toBeVisible();
  await expect(nested.filter({ hasText: 'add-dark-mode' }).getByRole('img', { name: 'Pinned' })).toHaveCount(0);
});

test('with Profiles off, Session and Pane rows show their machine\'s bar, with no machine mark (T-63, D-526, D-122)', async ({ page }) => {
  await openAllMachines(page);
  for (const row of await page.getByTestId('all-machines-pane-row').all()) {
    await expect(row).toHaveClass(/pane-machine-bar/);
    await expect(row).toHaveAttribute('style', /--pane-machine-color/);
    await expect(row.getByTestId('all-machines-machine-label')).toHaveCount(0);
  }
  for (const row of await sessionRows(page).all()) {
    await expect(row).toHaveClass(/pane-machine-bar/);
    await expect(row).toHaveAttribute('style', /--pane-machine-color/);
    await expect(row.getByTestId('all-machines-machine-label')).toHaveCount(0);
  }
});

test('a working Session with approvals waiting reads spinner, then badge, with its actions at the end (T-63)', async ({ page }) => {
  const working = { ...reads, local: { ...reads.local, 'orchestration-sessions:activity-list': { success: true, data: [{ sessionId: 's1', state: 'working', workingPanes: 0 }] } } };
  const notifySnapshot = { settings: notifyFixture().settings, history: [], items: [
    { id: 'q-row', ui: 'approve' as const, title: 'Apply migration?', source: { name: 'checkout', agent: 'Claude', session: { id: 's1', name: 'Spring sale launch' } }, state: 'waiting' as const, createdAt: Date.now() },
  ] };
  await openAllMachines(page, 'light', { extra: { machineConnections: { machines, reads: working }, notifySnapshot, initialConfig: PROFILES_ON } });
  const row = sessionRows(page).filter({ hasText: 'Spring sale launch' });
  const badge = row.getByTestId('session-approvals-count');
  await expect(badge).toHaveText('1');
  const spinnerBox = await layoutBox(row.getByTestId('session-activity-icon'));
  const badgeBox = await layoutBox(badge);
  const actionsBox = await layoutBox(row.getByTestId('all-machines-row-actions'));
  expect(spinnerBox.x + spinnerBox.width).toBeLessThanOrEqual(badgeBox.x);
  expect(spinnerBox.x + spinnerBox.width).toBeLessThanOrEqual(actionsBox.x);
  expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(actionsBox.x + actionsBox.width);
});

test('switching to All machines opens no project, and what you open is remembered across a relaunch', async ({ page, browser }) => {
  // Two app starts (the relaunch included): 12.5 s on a CI runner (run 44466821062).
  test.setTimeout(60_000);
  await openAllMachines(page, 'light', { open: false });
  for (const name of PROJECTS) await expect(page.getByRole('button', { name: `Expand project ${name}` })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('all-machines-pane-row')).toHaveCount(0);
  // No Pane opened by itself.
  await expect(page.getByTestId('window-title-bar-label').filter({ hasText: /fix-checkout-race|load-test-checkout|add-dark-mode/ })).toHaveCount(0);

  await page.getByRole('button', { name: 'Expand project infra' }).click();
  await page.getByRole('button', { name: 'Expand Backup rotation' }).click();
  // Leave All machines for one machine, then come back.
  await page.getByRole('button', { name: 'Showing all machines. Switch machine' }).click();
  await page.getByRole('menuitemradio', { name: /studio-mac/ }).click();
  await page.getByRole('button', { name: /Switch machine/ }).click();
  await page.getByRole('menuitemradio', { name: /All machines/ }).click();
  await expect(page.getByRole('button', { name: 'Collapse project infra' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Collapse Backup rotation' })).toBeVisible();

  const relaunched = await browser.newPage();
  await openAllMachines(relaunched, 'light', { open: false, preferences: await (await mock(page)).evaluate(api => api.getPreferences()) });
  await expect(relaunched.getByRole('button', { name: 'Collapse project infra' })).toBeVisible();
  await expect(relaunched.getByRole('button', { name: 'Collapse Backup rotation' })).toBeVisible();
  for (const name of ['acme-web', 'pane', 'blog']) await expect(relaunched.getByRole('button', { name: `Expand project ${name}` })).toBeVisible();
  await relaunched.close();
});

test('two computers keep their own arrangement: a drag saves on this computer only and survives a relaunch', async ({ page, browser }) => {
  // Three app starts (another computer and a relaunch): 17.2 s on a CI runner (run 44466821062).
  test.setTimeout(60_000);
  await openAllMachines(page);
  // Drag build-box's Session above this computer's; move a Pane down with Alt+Down.
  await sessionRows(page).filter({ hasText: 'Backup rotation' }).dragTo(sessionRows(page).filter({ hasText: 'Spring sale launch' }), { targetPosition: { x: 20, y: 2 } });
  await expect(sessionRows(page)).toHaveText([/Backup rotation/, /Spring sale launch/]);
  await page.getByRole('button', { name: 'fix-checkout-race on studio-mac' }).focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(projectRows(page, 'acme-web')).toHaveText([/add-dark-mode/, /fix-checkout-race/, /load-test-checkout/]);
  await expect(page.getByRole('button', { name: 'fix-checkout-race on studio-mac' })).toBeFocused();

  expect(JSON.parse(await savedLayout(page) ?? '{}')).toMatchObject({
    sessions: ['build:s1', 'local:s1'],
    panes: { 'name:acme-web': ['local:a2', 'local:a1', 'build:a1'] },
  });
  // Nothing was sent to any machine: their own orders are unchanged.
  expect(await (await mock(page)).evaluate(api => api.getMachineRuns())).toEqual([]);

  // Another computer with no arrangement of its own starts from each machine's order.
  const other = await browser.newPage();
  await openAllMachines(other);
  await expect(sessionRows(other)).toHaveText([/Spring sale launch/, /Backup rotation/]);
  await expect(projectRows(other, 'acme-web')).toHaveText([/fix-checkout-race/, /add-dark-mode/, /load-test-checkout/]);
  await other.close();

  const relaunched = await browser.newPage();
  await openAllMachines(relaunched, 'light', { preferences: await (await mock(page)).evaluate(api => api.getPreferences()) });
  await expect(sessionRows(relaunched)).toHaveText([/Backup rotation/, /Spring sale launch/]);
  await expect(projectRows(relaunched, 'acme-web')).toHaveText([/add-dark-mode/, /fix-checkout-race/, /load-test-checkout/]);
  await relaunched.close();
});

test('before anything is dragged, a new Session or Pane on another machine still lands first', async ({ page }) => {
  await openAllMachines(page);
  await expect(sessionRows(page)).toHaveText([/Spring sale launch/, /Backup rotation/]);
  await expect(projectRows(page, 'acme-web')).toHaveText([/fix-checkout-race/, /add-dark-mode/, /load-test-checkout/]);

  const fresh = { ...pane('a9', 'new-pane-on-build', 1, '2026-10-30T10:00:00Z'), createdAt: '2026-10-30T10:00:00Z' };
  const nightly = { ...session('s2', 'Nightly rebuild', []), createdAt: '2026-10-30T10:00:00Z' };
  await (await mock(page)).evaluate((api, build) => {
    api.emitMachineEvent({ type: 'event', machineId: 'build', channel: 'session:created', args: [] }, { build });
    api.emitMachineEvent({ type: 'event', machineId: 'build', channel: 'orchestration-sessions:changed', args: [] }, { build });
  }, {
    'sessions:get-all-with-projects': { success: true, data: [
      project(1, 'acme-web', [fresh, pane('a1', 'load-test-checkout', 1, '2026-10-30T08:30:00Z')]),
      project(2, 'infra', [pane('b2', 'terraform-upgrade', 2, '2026-10-30T08:40:00Z')]),
    ] },
    'orchestration-sessions:list': { success: true, data: { sessions: [nightly, session('s1', 'Backup rotation', ['b2'])] } },
  });

  await expect(sessionRows(page)).toHaveText([/Nightly rebuild/, /Spring sale launch/, /Backup rotation/]);
  await expect(projectRows(page, 'acme-web')).toHaveText([/new-pane-on-build/, /fix-checkout-race/, /add-dark-mode/, /load-test-checkout/]);
});

test('a new Session or Pane lands first in its list and every other row keeps its place', async ({ page }) => {
  await openAllMachines(page);
  await page.getByRole('button', { name: 'Session Backup rotation on build-box' }).focus();
  await page.keyboard.press('Alt+ArrowUp');
  await page.getByRole('button', { name: 'load-test-checkout on build-box' }).focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(sessionRows(page)).toHaveText([/Backup rotation/, /Spring sale launch/]);
  await expect(projectRows(page, 'acme-web')).toHaveText([/fix-checkout-race/, /load-test-checkout/, /add-dark-mode/]);

  const fresh = { ...pane('a9', 'new-pane-on-build', 1, '2026-10-30T10:00:00Z'), createdAt: '2026-10-30T10:00:00Z' };
  const nightly = { ...session('s2', 'Nightly rebuild', []), createdAt: '2026-10-30T10:00:00Z' };
  await (await mock(page)).evaluate((api, build) => {
    api.emitMachineEvent({ type: 'event', machineId: 'build', channel: 'session:created', args: [] }, { build });
    api.emitMachineEvent({ type: 'event', machineId: 'build', channel: 'orchestration-sessions:changed', args: [] }, { build });
  }, {
    'sessions:get-all-with-projects': { success: true, data: [
      project(1, 'acme-web', [fresh, pane('a1', 'load-test-checkout', 1, '2026-10-30T08:30:00Z')]),
      project(2, 'infra', [pane('b2', 'terraform-upgrade', 2, '2026-10-30T08:40:00Z')]),
    ] },
    'orchestration-sessions:list': { success: true, data: { sessions: [nightly, session('s1', 'Backup rotation', ['b2'])] } },
  });

  await expect(sessionRows(page)).toHaveText([/Nightly rebuild/, /Backup rotation/, /Spring sale launch/]);
  await expect(projectRows(page, 'acme-web')).toHaveText([/new-pane-on-build/, /fix-checkout-race/, /load-test-checkout/, /add-dark-mode/]);
});

for (const scheme of ['light', 'dark'] as const) test(`one project row per repository, with a mark for each machine it is on (${scheme})`, async ({ page }, testInfo) => {
  await openAllMachines(page, scheme, { open: false });
  // build-box cloned acme-web under another folder name; parsa-devbox has a different repository
  // with the same folder name; travel-laptop runs an older Pane, so its projects carry no identity.
  await (await mock(page)).evaluate((api, reads) => {
    for (const [machineId, answers] of Object.entries(reads)) {
      api.emitMachineEvent({ type: 'event', machineId, channel: 'project:list-changed', args: [] }, { [machineId]: answers });
    }
  }, {
    local: { 'sessions:get-all-with-projects': { success: true, data: [project(1, 'acme-web', [pane('a1', 'fix-checkout-race', 1, '2026-10-30T09:10:00Z')], 'github.com/acme/web')] } },
    build: { 'sessions:get-all-with-projects': { success: true, data: [
      project(1, 'web-checkout', [pane('a1', 'load-test-checkout', 1, '2026-10-30T08:30:00Z')], 'github.com/acme/web'),
      project(2, 'infra', [pane('b2', 'terraform-upgrade', 2, '2026-10-30T08:40:00Z')], 'github.com/acme/infra'),
    ] } },
    devbox: { 'sessions:get-all-with-projects': { success: true, data: [project(1, 'acme-web', [pane('d1', 'fork-sync', 1, '2026-10-30T08:20:00Z')], 'github.com/someone/acme-web')] } },
    travel: { 'sessions:get-all-with-projects': { success: true, data: [project(4, 'infra', [pane('t1', 'trip-notes', 4, '2026-10-30T07:00:00Z')])] } },
  });

  const projects = page.getByTestId('all-machines-project');
  await expect(projects.getByTestId('all-machines-project-machines')).toHaveCount(3);
  await expect(projects.getByTestId('all-machines-project-machines').nth(0)).toHaveAccessibleName('On studio-mac, build-box');
  await expect(projects.getByTestId('all-machines-project-machines').nth(1)).toHaveAccessibleName('On build-box, travel-laptop');
  await expect(projects.getByTestId('all-machines-project-machines').nth(2)).toHaveAccessibleName('On parsa-devbox');

  await projects.nth(0).getByRole('button', { name: 'Expand project acme-web' }).click();
  expect(await projects.nth(0).getByTestId('all-machines-pane-row').locator('[data-row-open]').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')?.replace(/, reconnecting$|\. .*$/, ''))))
    .toEqual(['fix-checkout-race on studio-mac', 'load-test-checkout on build-box']);
  await page.screenshot({ path: testInfo.outputPath(`all-machines-repositories-${scheme}.png`) });
});

test('row actions run on the row\'s own machine without switching', async ({ page }) => {
  await openAllMachines(page);
  await page.getByRole('button', { name: 'load-test-checkout on build-box' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Pin' }).click();

  await expect.poll(async () => (await mock(page)).evaluate(api => api.getMachineRuns()))
    .toEqual([{ machineId: 'build', command: { type: 'pin', target: { kind: 'pane', id: 'a1' }, pinned: true } }]);
  await expect(page.getByRole('button', { name: 'Showing all machines. Switch machine' })).toBeVisible();
});

test('Archive from a row menu asks first, names the machine, and runs there only when confirmed', async ({ page }) => {
  await openAllMachines(page);
  const row = page.getByRole('button', { name: 'load-test-checkout on build-box' });
  const dialog = page.getByRole('dialog', { name: 'Archive load-test-checkout?' });
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(dialog).toContainText('On build-box:');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  // The menu item that opened the dialog is gone, so focus returns to the row.
  await expect(row).toBeFocused();
  expect(await (await mock(page)).evaluate(api => api.getMachineRuns())).toEqual([]);

  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(dialog.getByRole('button', { name: 'Archive', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await mock(page)).evaluate(api => api.getMachineRuns()))
    .toEqual([{ machineId: 'build', command: { type: 'archive', target: { kind: 'pane', id: 'a1' } } }]);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`Switch to chat on a Session runs on its own machine, after showing what it will skip (${scheme})`, async ({ page }, testInfo) => {
    const tab = (panelId: string, paneName: string, title: string) => ({ panelId, paneName, title });
    const busy = { kind: 'busy', reason: 'Claude is in the middle of a turn. Nothing was switched.' };
    const plain = { kind: 'no-conversation', reason: 'Pane isn\'t sure which conversation this tab is on (Codex reports its conversation ID only when it exits). Switch it from its tab\'s menu to pick one' };
    const shell = { kind: 'not-agent', reason: 'Only a terminal tab running Claude or Codex can switch to chat. Nothing was switched.' };
    const items = [
      tab('s1-c', 'Session', 'Claude'), tab('p-1', 'terraform-upgrade', 'Claude'), tab('p-2', 'terraform-upgrade', 'Review'),
      tab('p-3', 'terraform-upgrade', 'Codex'), { ...tab('p-4', 'terraform-upgrade', 'QA'), skip: busy },
      { ...tab('p-5', 'terraform-upgrade', 'Codex 2'), skip: plain }, { ...tab('p-6', 'terraform-upgrade', 'Terminal'), skip: shell },
    ];
    await openAllMachines(page, scheme, { extra: { machineRunAnswers: { build: {
      'preview-switch-to-chat': { sessionId: 's1', items },
      'switch-to-chat': { sessionId: 's1', items: items.map(item => ({ ...item, result: item.skip ? 'skipped' : 'switched' })) },
    } } } });

    await sessionRows(page).filter({ hasText: 'Backup rotation' }).click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Switch to chat…' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`all-machines-session-menu-${scheme}.png`) });
    await page.getByRole('menuitem', { name: 'Switch to chat…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Switch Session to chat' });
    await expect(dialog).toContainText('Will switch (4)');
    await expect(dialog).toContainText('Will skip (3)');
    await expect(dialog).toContainText('no saved conversation: ');
    await page.screenshot({ path: testInfo.outputPath(`all-machines-session-switch-confirm-${scheme}.png`) });
    await dialog.getByRole('button', { name: 'Switch 4 tabs' }).click();

    await expect(dialog.getByTestId('session-switch-summary')).toHaveText('4 switched, 3 skipped: busy, no saved conversation, not an agent');
    await page.screenshot({ path: testInfo.outputPath(`all-machines-session-switch-summary-${scheme}.png`) });
    expect(await (await mock(page)).evaluate(api => api.getMachineRuns())).toEqual([
      { machineId: 'build', command: { type: 'preview-switch-to-chat', sessionId: 's1' } },
      { machineId: 'build', command: { type: 'switch-to-chat', sessionId: 's1', panelIds: ['s1-c', 'p-1', 'p-2', 'p-3'] } },
    ]);
  });
}

for (const scheme of ['light', 'dark'] as const) {
  test(`Move to machine… Hand off with a note asks a Session's agent on its own machine to hand it off (${scheme})`, async ({ page }, testInfo) => {
    await openAllMachines(page, scheme);
    await sessionRows(page).filter({ hasText: 'Backup rotation' }).click({ button: 'right' });
    const item = page.getByRole('menuitem', { name: 'Move to machine…' });
    await expect(item).toBeVisible();
    await expect(item).not.toHaveAttribute('aria-disabled', 'true');
    await page.screenshot({ path: testInfo.outputPath(`all-machines-session-move-menu-${scheme}.png`) });
    await item.click();

    // build-box runs the Session, so it is left out; this computer is a target because the Session lives elsewhere.
    const dialog = page.getByRole('dialog', { name: 'Move Session to another machine' });
    await expect(dialog).toContainText('Move “Backup rotation”');
    // A whole-Session move runs on build-box too; the note handoff keeps asking its agent.
    await dialog.getByRole('button', { name: 'Hand off with a note…' }).click();
    await expect(dialog).toContainText('Hand off “Backup rotation” with a note');
    await expect(dialog.getByRole('radio')).toHaveCount(3);
    await expect(dialog.getByRole('radio', { name: 'studio-mac' })).toBeEnabled();
    await expect(dialog.getByRole('radio', { name: 'parsa-devbox' })).toBeEnabled();
    await expect(dialog.getByRole('radio', { name: 'travel-laptop' })).toBeDisabled();
    await expect(dialog.getByRole('radio', { name: 'build-box' })).toHaveCount(0);
    await dialog.getByRole('radio', { name: 'parsa-devbox' }).check({ force: true });
    await page.screenshot({ path: testInfo.outputPath(`all-machines-session-move-dialog-${scheme}.png`) });
    await dialog.getByRole('button', { name: 'Ask the agent to hand off' }).click();
    await expect(dialog).toHaveCount(0);

    const runs = await (await mock(page)).evaluate(api => api.getMachineRuns());
    expect(runs.filter(run => run.command.type === 'submit-to-agent')).toEqual([{ machineId: 'build', command: {
      type: 'submit-to-agent',
      panelId: 's1-c',
      input: 'Hand this Session off to claude on parsa-devbox. Use the handoff skill: write the note from `runpane handoff --template`, '
        + 'check it with `--dry-run`, then run `runpane handoff "claude on parsa-devbox" --note-file <note>` from this Session\'s folder. '
        + 'Don\'t push anything. Tell me the Session it created.',
    } }]);
  });
}

test('Move to machine… is offered on a Pane\'s menu never, and on an offline machine\'s Session only disabled, with the reason', async ({ page }) => {
  await openAllMachines(page, 'light', { extra: { machineConnections: { machines, reads: {
    ...reads,
    travel: lists([project(4, 'blog', [pane('t1', 'trip-notes', 4, '2026-10-30T07:00:00Z')])], [session('s9', 'Trip planning', [])]),
  } } } });
  await page.getByRole('button', { name: 'load-test-checkout on build-box' }).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Rename Pane…' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Move to machine…' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // travel-laptop has been offline for days, so its Session is under its line.
  await page.getByRole('button', { name: /^Expand travel-laptop, offline since / }).click();
  await sessionRows(page).filter({ hasText: 'Trip planning' }).click({ button: 'right' });
  const item = page.getByRole('menuitem', { name: 'Move to machine…' });
  await expect(item).toHaveAttribute('aria-disabled', 'true');
  await expect(item).toHaveText('Move to machine…travel-laptop is offline.');
  await item.click({ force: true });
  await expect(page.getByRole('dialog', { name: 'Move Session to another machine' })).toHaveCount(0);
  expect((await (await mock(page)).evaluate(api => api.getMachineRuns())).filter(run => run.command.type === 'submit-to-agent')).toEqual([]);
});

test('a Session with nothing that can switch still shows Switch to chat, disabled with why (D-337)', async ({ page }, testInfo) => {
  await openAllMachines(page, 'light', { extra: { machineRunAnswers: { build: {
    'preview-switch-to-chat': { sessionId: 's1', items: [
      { panelId: 'p-4', paneName: 'terraform-upgrade', title: 'QA', skip: { kind: 'busy', reason: 'Claude is in the middle of a turn.' } },
      { panelId: 'p-5', paneName: 'terraform-upgrade', title: 'Codex 2', skip: { kind: 'no-conversation', reason: 'Pane isn\'t sure which conversation.' } },
      { panelId: 'p-6', paneName: 'terraform-upgrade', title: 'Terminal', skip: { kind: 'not-agent', reason: 'Not an agent.' } },
    ] },
  } } } });
  await sessionRows(page).filter({ hasText: 'Backup rotation' }).click({ button: 'right' });
  const item = page.getByTestId('session-switch-to-chat');
  await expect(item).toHaveText('Switch to chat…Nothing to switch: 1 busy, 1 no saved conversation');
  await expect(item).toHaveAttribute('aria-disabled', 'true');
  await page.screenshot({ path: testInfo.outputPath('all-machines-switch-nothing.png') });
  // Playwright waits for an aria-disabled item to enable; the click must still do nothing.
  await item.click({ force: true });
  await expect(page.getByRole('dialog', { name: 'Switch Session to chat' })).toHaveCount(0);
  expect(await (await mock(page)).evaluate(api => api.getMachineRuns().map(run => run.command.type))).toEqual(['preview-switch-to-chat']);
});

test('a Session on a machine with chat tabs off names that machine (D-337)', async ({ page }) => {
  await openAllMachines(page, 'light', { extra: { machineRunAnswers: { build: {
    'preview-switch-to-chat': { sessionId: 's1', items: [
      { panelId: 'p-1', paneName: 'terraform-upgrade', title: 'Claude', skip: { kind: 'other', reason: 'Chat tabs are turned off on this machine.' } },
    ] },
  } } } });
  await sessionRows(page).filter({ hasText: 'Backup rotation' }).click({ button: 'right' });
  await expect(page.getByTestId('session-switch-to-chat')).toHaveText('Switch to chat…Chat tabs are off on build-box');
  // Only this window's own host can be turned on from here.
  await expect(page.getByRole('menuitem', { name: 'Turn on chat tabs' })).toHaveCount(0);
});

test('a Session on the machine the app is on reads like the Sessions sidebar: this machine, with Turn on (D-337)', async ({ page }, testInfo) => {
  await openAllMachines(page, 'light', { extra: { initialConfig: { appearanceMode: 'system', chatTabsEnabled: false } } });
  await sessionRows(page).filter({ hasText: 'Spring sale launch' }).click({ button: 'right' });
  await expect(page.getByTestId('session-switch-to-chat')).toHaveText('Switch to chat…Chat tabs are off on this machine');
  await expect(page.getByRole('menuitem', { name: 'Turn on chat tabs' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('all-machines-this-machine-off.png') });
  // Read here, as the Sessions sidebar does, not sent to a machine.
  expect(await (await mock(page)).evaluate(api => api.getMachineRuns().map(run => run.command.type))).toEqual([]);
  await page.keyboard.press('Escape');

  // From the keyboard, Turn on closes the menu and hands focus back to the button that opened it.
  const actions = page.getByRole('button', { name: 'Actions for Spring sale launch' });
  await actions.focus();
  await page.keyboard.press('Enter');
  // With no pointer, the menu opens under the button, not in the window's corner.
  const button = await actions.boundingBox();
  const menu = await page.getByRole('menu').boundingBox();
  expect(button && menu && Math.abs(menu.x - button.x) < 24 && Math.abs(menu.y - (button.y + button.height)) < 24).toBe(true);
  await page.getByRole('menuitem', { name: 'Turn on chat tabs' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Turn on chat tabs' })).toHaveCount(0);
  await expect(actions).toBeFocused();
});

const farmProfile = (ref: string, harness: string, hidden = false) => ({ ref, plugin: ref.split('/')[0], version: '1.0.0', harness, hidden });
const onOrchestrator = { agentProfile: { ref: 'greenfield/orchestrator', hash: 'h' }, agentProfileChanged: true };
/** This computer's and build-box's Session both run a profile that changed; each machine has its own list. */
const profileReads = {
  ...reads,
  local: {
    ...lists([], [{ ...session('s1', 'Spring sale launch', []), ...onOrchestrator }]),
    'chat-tab:profiles': { profiles: [farmProfile('pane/claude', 'claude', true), farmProfile('greenfield/orchestrator', 'claude'), farmProfile('greenfield/planner', 'claude'), farmProfile('greenfield/reviewer', 'codex')] },
  },
  build: {
    ...reads.build, ...lists([project(1, 'acme-web', []), project(2, 'infra', [])], [{ ...session('s1', 'Backup rotation', []), ...onOrchestrator }]),
    'chat-tab:profiles': { profiles: [farmProfile('pane/claude', 'claude', true), farmProfile('greenfield/orchestrator', 'claude'), farmProfile('infra/operator', 'claude'), farmProfile('infra/auditor', 'codex')] },
  },
};
const switchedTo = (ref: string, agent: string, effect: string) => ({
  success: true, data: { session: { ...session('s1', 'Spring sale launch', []), agent, agentProfile: { ref, hash: 'n' } }, previous: { agent: 'claude', ref: 'greenfield/orchestrator' }, effect, applied: 'now' },
});
const openWithProfiles = (page: Page, answer: JsonValue, config: JsonObject = PROFILES_ON, scheme: 'light' | 'dark' = 'light', build: { profileChanges?: boolean; profileChangesLoginOff?: boolean; answers?: Record<string, JsonValue> } = {}) => openAllMachines(page, scheme, { extra: {
  machineConnections: { machines: machines.map(machine => machine.id === 'build' ? { ...machine, profileChanges: build.profileChanges, profileChangesLoginOff: build.profileChangesLoginOff } : machine), reads: profileReads }, machineRunAnswers: {
    local: { 'switch-profile': answer, 'reload-profile': { success: true, data: {} } },
    build: { 'preview-switch-to-chat': { sessionId: 's1', items: [{ panelId: 's1-c', paneName: 'Session', title: 'Claude' }] }, ...build.answers },
  }, initialConfig: config,
} });
const profileRuns = async (page: Page) => (await (await mock(page)).evaluate(api => api.getMachineRuns())).filter(run => /profile/.test(run.command.type));

for (const scheme of ['light', 'dark'] as const) {
  test(`a Session on this computer switches its profile from a right-click, with Undo, and reloads it from the ⋯ button (T-218, ${scheme})`, async ({ page }, testInfo) => {
    await openWithProfiles(page, switchedTo('greenfield/planner', 'claude', 'kept'), PROFILES_ON, scheme);
    const row = sessionRows(page).filter({ hasText: 'Spring sale launch' });
    await row.click({ button: 'right' });
    await expect(page.getByTestId('session-profile-blocked')).toHaveCount(0);
    await page.getByTestId('session-switch-profile').click();
    const submenu = page.getByTestId('session-switch-profile-menu');
    await expect(submenu.getByTestId('session-switch-choice-profile:greenfield/orchestrator')).toHaveAttribute('aria-checked', 'true');
    await expect(submenu.getByTestId('session-switch-choice-profile:greenfield/reviewer')).toContainText('new conversation');
    await page.screenshot({ path: testInfo.outputPath(`all-machines-profile-local-${scheme}.png`) });
    await submenu.getByTestId('session-switch-choice-profile:greenfield/planner').click();

    const toast = page.getByRole('status').filter({ hasText: 'Spring sale launch now runs Greenfield planner · conversation kept' });
    await expect(toast).toBeVisible();
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(toast).toHaveCount(0);
    await expect.poll(() => profileRuns(page)).toEqual([
      { machineId: 'local', command: { type: 'switch-profile', sessionId: 's1', request: { ref: 'greenfield/planner', agent: 'claude', expect: { agent: 'claude', ref: 'greenfield/orchestrator', effect: 'kept' } } } },
      { machineId: 'local', command: { type: 'switch-profile', sessionId: 's1', request: { ref: 'greenfield/orchestrator', agent: 'claude', expect: { agent: 'claude', ref: 'greenfield/planner', effect: 'kept' } } } },
    ]);

    await row.hover();
    await page.getByRole('button', { name: 'Actions for Spring sale launch' }).click();
    const reload = page.getByTestId('session-reload-profile');
    await expect(reload).toHaveAttribute('aria-disabled', 'false');
    await reload.click();
    await expect.poll(async () => (await profileRuns(page)).at(-1)).toEqual({ machineId: 'local', command: { type: 'reload-profile', sessionId: 's1', request: { expect: { agent: 'claude', ref: 'greenfield/orchestrator' } } } });
  });

  test(`a Session on another computer with an older Pane shows both profile items disabled, with why and what to do (T-218, ${scheme})`, async ({ page }, testInfo) => {
    await openWithProfiles(page, { success: true }, PROFILES_ON, scheme);
    const row = sessionRows(page).filter({ hasText: 'Backup rotation' });
    await row.hover();
    await page.getByRole('button', { name: 'Actions for Backup rotation' }).click();
    const reason = 'This Session runs on build-box, and its profile changes only there. Open Pane on build-box and right-click the Session.';
    for (const id of ['session-switch-profile', 'session-reload-profile']) {
      const item = page.getByTestId(id);
      await expect(item).toHaveAttribute('aria-disabled', 'true');
      await expect(item).toHaveAccessibleDescription(reason);
      await item.click({ force: true });
    }
    await expect(page.getByTestId('session-profile-blocked')).toHaveText(reason);
    await expect(page.getByTestId('session-switch-profile-menu')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`all-machines-profile-remote-${scheme}.png`) });
    expect(await profileRuns(page)).toEqual([]);
  });
}

const menuOfBackupRotation = (page: Page) => sessionRows(page).filter({ hasText: 'Backup rotation' }).click({ button: 'right' });

for (const scheme of ['light', 'dark'] as const) {
  test(`a Session on the owner's other computer lists that computer's profiles, and switches, undoes and reloads there (T-220, ${scheme})`, async ({ page }, testInfo) => {
    await openWithProfiles(page, { success: true }, PROFILES_ON, scheme, { profileChanges: true, answers: {
      'switch-profile': switchedTo('infra/operator', 'claude', 'kept'), 'reload-profile': { success: true, data: {} },
    } });
    await menuOfBackupRotation(page);
    await expect(page.getByTestId('session-profile-blocked')).toHaveCount(0);
    await page.getByTestId('session-switch-profile').click();
    const submenu = page.getByTestId('session-switch-profile-menu');
    await expect(submenu.getByText('Profiles on build-box')).toBeVisible();
    // build-box's own list: this computer's planner is not on it.
    await expect(submenu.getByTestId('session-switch-choice-profile:infra/operator')).toBeVisible();
    await expect(submenu.getByTestId('session-switch-choice-profile:greenfield/planner')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`all-machines-profile-other-${scheme}.png`) });
    await submenu.getByTestId('session-switch-choice-profile:infra/operator').click();
    await page.getByRole('status').filter({ hasText: 'Backup rotation now runs' }).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await profileRuns(page)).length).toBe(2);
    await menuOfBackupRotation(page);
    await page.getByTestId('session-reload-profile').click();
    await expect.poll(() => profileRuns(page)).toEqual([
      { machineId: 'build', command: { type: 'switch-profile', sessionId: 's1', request: { ref: 'infra/operator', agent: 'claude', expect: { agent: 'claude', ref: 'greenfield/orchestrator', effect: 'kept' } } } },
      { machineId: 'build', command: { type: 'switch-profile', sessionId: 's1', request: { ref: 'greenfield/orchestrator', agent: 'claude', expect: { agent: 'claude', ref: 'infra/operator', effect: 'kept' } } } },
      { machineId: 'build', command: { type: 'reload-profile', sessionId: 's1', request: { expect: { agent: 'claude', ref: 'greenfield/orchestrator' } } } },
    ]);
  });

  test(`a new conversation on the owner's other computer always asks first, naming the computer and the provider (T-220, ${scheme})`, async ({ page }, testInfo) => {
    await openWithProfiles(page, { success: true }, PROFILES_ON, scheme, { profileChanges: true, answers: {
      'switch-profile': { success: false, error: 'Backup rotation changed since you chose Infra auditor. The Session was not switched.' },
    } });
    const sheet = page.getByRole('dialog', { name: 'Start a new Codex conversation?' });
    for (const choice of ['profile:infra/auditor', 'agent:codex']) {
      await menuOfBackupRotation(page);
      await page.getByTestId('session-switch-profile').click();
      await page.getByTestId(`session-switch-choice-${choice}`).click();
      await expect(sheet).toContainText('so a new one starts on build-box and is given this transcript to read first.This Session runs on build-box. Codex (OpenAI) on build-box gets the transcript.');
      await page.screenshot({ path: testInfo.outputPath(`all-machines-profile-confirm-${scheme}.png`) });
      await sheet.getByRole('button', { name: 'Cancel' }).click();
      await expect(sheet).toHaveCount(0);
    }
    expect(await profileRuns(page)).toEqual([]);

    await menuOfBackupRotation(page);
    await page.getByTestId('session-switch-profile').click();
    await page.getByTestId('session-switch-choice-profile:infra/auditor').click();
    await sheet.getByRole('button', { name: 'Switch', exact: true }).click();
    await expect(page.getByText(/Backup rotation did not switch to .*changed since you chose Infra auditor/)).toBeVisible();
    expect(await profileRuns(page)).toEqual([
      { machineId: 'build', command: { type: 'switch-profile', sessionId: 's1', request: { ref: 'infra/auditor', agent: 'codex', expect: { agent: 'claude', ref: 'greenfield/orchestrator', effect: 'new-conversation' } } } },
    ]);
  });
}

test('an open Switch profile list closes, and the reason shows, when the computer stops taking changes (T-220)', async ({ page }) => {
  await openWithProfiles(page, { success: true }, PROFILES_ON, 'light', { profileChanges: true });
  const allow = async (profileChanges: boolean | undefined) => (await mock(page)).evaluate((api, states) => api.emitMachineEvent({ type: 'machines', machines: states }),
    machines.map(machine => machine.id === 'build' ? { ...machine, profileChanges } : machine));
  const item = page.getByTestId('session-switch-profile');
  const submenu = page.getByTestId('session-switch-profile-menu');
  await menuOfBackupRotation(page);
  for (const answer of [false, undefined]) {
    await item.click();
    await expect(submenu).toBeVisible();
    await allow(answer);
    await expect(submenu).toHaveCount(0);
    await expect(page.getByTestId('session-profile-blocked')).toBeVisible();
    await expect(item).toBeFocused();
    await allow(true);
    // It doesn't open again by itself.
    await expect(page.getByTestId('session-profile-blocked')).toHaveCount(0);
    await expect(submenu).toHaveCount(0);
  }
  expect(await profileRuns(page)).toEqual([]);
});

test('a computer that doesn\'t know this one as its owner\'s keeps both items disabled, and says how to change that (T-220)', async ({ page }) => {
  await openWithProfiles(page, { success: true }, PROFILES_ON, 'light', { profileChanges: false });
  await menuOfBackupRotation(page);
  for (const id of ['session-switch-profile', 'session-reload-profile']) {
    await expect(page.getByTestId(id)).toHaveAttribute('aria-disabled', 'true');
    await page.getByTestId(id).click({ force: true });
  }
  await expect(page.getByTestId('session-profile-blocked')).toHaveText('build-box doesn\'t know this computer as yours, so this Session\'s profile changes only there. If both are yours: on build-box, open Settings › Remote Access › Computers, expand the computer you\'re using now and choose This is my computer. Then restart Pane here.');
  await expect(page.getByTestId('session-switch-profile-menu')).toHaveCount(0);
  expect(await profileRuns(page)).toEqual([]);
});

test('a refused Tailscale login says a computer there is turned off, and to mark this one (T-220)', async ({ page }) => {
  await openWithProfiles(page, { success: true }, PROFILES_ON, 'light', { profileChanges: false, profileChangesLoginOff: true });
  await menuOfBackupRotation(page);
  for (const id of ['session-switch-profile', 'session-reload-profile']) await expect(page.getByTestId(id)).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('session-profile-blocked')).toContainText('build-box has This is my computer turned off for one of its computers, so your Tailscale login alone can\'t change profiles there. If both are yours: on build-box, open Settings');
});

// Both computers have a Session s1: a call sent to the computer the window shows would change the wrong one.
test('with the window on another computer, this computer\'s Session still lists, switches, undoes and reloads here (T-218)', async ({ page }) => {
  await openWithProfiles(page, switchedTo('greenfield/planner', 'claude', 'kept'));
  await page.getByRole('button', { name: 'Session Backup rotation on build-box' }).click();
  await expect.poll(() => page.evaluate(async () => (await window.electronAPI.config.get()).data?.remoteDaemon?.client)).toMatchObject({ mode: 'remote', activeProfileId: 'build' });

  const row = sessionRows(page).filter({ hasText: 'Spring sale launch' });
  await row.click({ button: 'right' });
  await page.getByTestId('session-switch-profile').click();
  await page.getByTestId('session-switch-choice-profile:greenfield/planner').click();
  const profileReadsFrom = (await (await mock(page)).evaluate(api => api.getMachineReads())).filter(read => read.channel === 'chat-tab:profiles').map(read => read.machineId);
  expect([...new Set(profileReadsFrom)]).toEqual(['local']);

  await page.getByRole('status').filter({ hasText: 'Spring sale launch now runs Greenfield planner' }).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await profileRuns(page)).length).toBe(2);
  await row.hover();
  await page.getByRole('button', { name: 'Actions for Spring sale launch' }).click();
  await page.getByTestId('session-reload-profile').click();
  await expect.poll(async () => (await profileRuns(page)).map(run => [run.machineId, run.command.type])).toEqual([
    ['local', 'switch-profile'], ['local', 'switch-profile'], ['local', 'reload-profile'],
  ]);
});

test('a switch that starts a new conversation asks first in All machines, and a refusal says why (T-218)', async ({ page }) => {
  await openWithProfiles(page, { success: false, error: 'Claude is still replying. The Session was not switched.' });
  const choose = async () => {
    await sessionRows(page).filter({ hasText: 'Spring sale launch' }).click({ button: 'right' });
    await page.getByTestId('session-switch-profile').click();
    await page.getByTestId('session-switch-choice-profile:greenfield/reviewer').click();
  };
  const dialog = page.getByRole('dialog', { name: 'Start a new Codex conversation?' });
  await choose();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await profileRuns(page)).toEqual([]);

  await choose();
  await dialog.getByRole('button', { name: 'Switch', exact: true }).click();
  await expect(page.getByText('Spring sale launch did not switch to Greenfield reviewer. Claude is still replying. The Session was not switched.')).toBeVisible();
  expect((await profileRuns(page)).map(run => run.machineId)).toEqual(['local']);
});

test('with Profiles off, a Session\'s menu in All machines has no profile items (T-218)', async ({ page }) => {
  await openWithProfiles(page, { success: true }, { appearanceMode: 'system' });
  for (const name of ['Spring sale launch', 'Backup rotation']) {
    await sessionRows(page).filter({ hasText: name }).click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Rename Session…' })).toBeVisible();
    await expect(page.getByTestId('session-switch-profile')).toHaveCount(0);
    await expect(page.getByTestId('session-reload-profile')).toHaveCount(0);
    await expect(page.getByTestId('session-profile-blocked')).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
});

test('allowing a permission from the row menu shows what the agent will run on that machine first', async ({ page }, testInfo) => {
  await openAllMachines(page);
  const request = { id: 'req-1', sessionId: 'a1', toolName: 'Bash', input: { command: 'rm -rf /srv/releases' }, timestamp: 1 };
  await (await mock(page)).evaluate((api, build) => api.emitMachineEvent(
    { type: 'event', machineId: 'build', channel: 'permission:request', args: [] },
    { build },
  ), { 'permission:getPending': { success: true, data: [request] } });
  // The first read of build-box's pending requests, then the one this event asks for.
  await expect.poll(async () => (await mock(page)).evaluate(api => api.getMachineReads()
    .filter(read => read.machineId === 'build' && read.channel === 'permission:getPending').length)).toBe(2);

  await page.getByRole('button', { name: 'load-test-checkout on build-box' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Allow Bash…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('rm -rf /srv/releases');
  await expect(dialog).toContainText('load-test-checkout on build-box');
  expect(await (await mock(page)).evaluate(api => api.getMachineRuns())).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('all-machines-permission-light.png') });
  await dialog.getByRole('button', { name: 'Allow' }).click();

  await expect.poll(async () => (await mock(page)).evaluate(api => api.getMachineRuns())).toEqual([{
    machineId: 'build',
    command: { type: 'answer-permission', requestId: 'req-1', response: { behavior: 'allow', updatedInput: { command: 'rm -rf /srv/releases' } } },
  }]);
});

test('a pinned Pane shows its pin at rest and sorts first in its project', async ({ page }, testInfo) => {
  await openAllMachines(page);
  const pinned = { ...pane('a1', 'load-test-checkout', 1, '2026-10-30T08:30:00Z'), isFavorite: true };
  await (await mock(page)).evaluate((api, build) => api.emitMachineEvent(
    { type: 'event', machineId: 'build', channel: 'session:updated', args: [] },
    { build },
  ), { 'sessions:get-all-with-projects': { success: true, data: [project(1, 'acme-web', [pinned])] } });

  await expect(projectRows(page, 'acme-web').first().getByRole('button', { name: /^load-test-checkout on build-box/ })).toBeVisible();
  await expect(projectRows(page, 'acme-web').first().getByRole('img', { name: 'Pinned' })).toBeVisible();
  await expect(projectRows(page, 'acme-web').getByRole('img', { name: 'Pinned' })).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath('all-machines-pinned-light.png') });
});

function launchWithRemotePane() {
  const launch = session('s1', 'Spring sale launch', ['a2', 'a1']);
  const associations = [launch.associations[0], { ...launch.associations[1], machine: { id: 'build', label: 'build-box' } }];
  return lists(reads.local['sessions:get-all-with-projects'].data, [{ ...launch, associations }]);
}

test('expanding a Session shows and opens its remote Pane on the member machine', async ({ page }, testInfo) => {
  const local = launchWithRemotePane();
  await openAllMachines(page, 'light', { open: false, extra: { machineConnections: { machines, reads: { ...reads, local } } } });
  const parent = sessionRows(page).filter({ hasText: 'Spring sale launch' });
  await parent.getByRole('button', { name: 'Expand Spring sale launch' }).click();
  const members = page.locator('[data-row-key]').filter({ has: parent }).getByTestId('all-machines-pane-row');
  await expect(members).toHaveCount(2);
  await expect(members.first().getByRole('button', { name: 'add-dark-mode on studio-mac' })).toBeVisible();
  const remote = members.last().getByRole('button', { name: 'load-test-checkout on build-box' });
  await expect(remote).toBeVisible();
  const tint = (row: Locator) => row.evaluate(el => getComputedStyle(el, '::after').backgroundColor);
  expect(await tint(members.last())).toBe(await tint(sessionRows(page).filter({ hasText: 'Backup rotation' })));
  expect(await tint(members.last())).not.toBe(await tint(parent));
  await remote.click();
  await expect.poll(async () => (await mock(page)).evaluate(api => api.getNavigationMemory('build')))
    .toEqual({ view: 'sessions', projectId: null, paneId: 'a1' });
  await (await mock(page)).evaluate(api => api.emitRemoteDaemonResyncRequested({ hostChanged: true }));
  await expect(remote).toHaveAttribute('aria-current', 'page');
  await page.mouse.move(600, 650);
  await page.getByTestId('all-machines-sidebar').screenshot({ path: testInfo.outputPath('remote-session-member.png') });
});

test('opening a Pane on another machine switches to it, opens the Pane and keeps the sidebar in All machines', async ({ page }, testInfo) => {
  await asMac(page);
  await openAllMachines(page);
  await page.getByRole('button', { name: 'load-test-checkout on build-box' }).click();
  // The switch leaves the Pane in build-box's navigation memory; main's host-change resync restores it.
  await expect.poll(async () => (await mock(page)).evaluate(api => api.getNavigationMemory('build')))
    .toEqual({ view: 'sessions', projectId: null, paneId: 'a1' });
  await (await mock(page)).evaluate(api => api.emitRemoteDaemonResyncRequested({ hostChanged: true }));

  await expect(page.getByTestId('window-title-bar-machine')).toHaveText('on build-box');
  await expect(page.getByTestId('window-title-bar-label')).toContainText('load-test-checkout');
  await expect(page.getByTestId('all-machines-sidebar')).toBeVisible();
  await expect(page.getByRole('button', { name: 'load-test-checkout on build-box' })).toHaveAttribute('aria-current', 'page');
  await page.screenshot({ path: testInfo.outputPath('all-machines-opened-light.png') });
});

for (const scheme of ['light', 'dark'] as const) test(`opening a Pane on an offline machine says it is offline (${scheme})`, async ({ page }, testInfo) => {
  await asMac(page);
  await openAllMachines(page, scheme);
  await page.getByRole('button', { name: 'trip-notes on travel-laptop' }).click();

  await expect(page.getByTestId('machine-offline-view')).toContainText('travel-laptop is offline');
  await expect(page.getByTestId('machine-offline-view')).toContainText('It stopped answering at 9:14');
  await expect(page.getByTestId('window-title-bar-label')).toHaveText(/trip-notes\s*on travel-laptop/);
  await page.screenshot({ path: testInfo.outputPath(`all-machines-offline-${scheme}.png`) });
});

for (const scheme of ['light', 'dark'] as const) test(`search in All machines finds a Pane on another machine, labelled with it (${scheme})`, async ({ page }, testInfo) => {
  await openAllMachines(page, scheme);
  await page.getByRole('button', { name: 'Search all machines' }).click();
  await page.getByRole('combobox', { name: 'Search' }).fill('windows-inst');

  await expect(page.getByRole('option', { name: /windows-installer.*on parsa-devbox/ })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath(`all-machines-search-${scheme}.png`) });
});

for (const scheme of ['light', 'dark'] as const) test(`the machine menu marks All machines as chosen (${scheme})`, async ({ page }, testInfo) => {
  await openAllMachines(page, scheme);
  await expect(projectRows(page, 'acme-web')).toHaveCount(3);
  await page.screenshot({ path: testInfo.outputPath(`all-machines-sidebar-${scheme}.png`) });
  await page.getByRole('button', { name: 'Showing all machines. Switch machine' }).click();
  await expect(page.getByRole('menuitemradio', { name: /All machines/ })).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: testInfo.outputPath(`all-machines-menu-${scheme}.png`) });
});

// D-770: Autopilot was removed, so All machines has no Autopilot row.
for (const scheme of ['light', 'dark'] as const) test(`All machines has Approvals and no Autopilot row (${scheme})`, async ({ page }) => {
  await openAllMachines(page, scheme, { extra: { notifySnapshot: notifyFixture() } });
  const sidebar = page.getByTestId('all-machines-sidebar');
  await expect(sidebar.getByTestId('approvals-nav')).toBeVisible();
  await expect(sidebar.getByTestId('autopilot-nav')).toHaveCount(0);
});

// P6, journey 10, D-41/D-42, D-122: in All machines a row shows its machine as a faint bar, with no mark taking its width.
for (const scheme of ['light', 'dark'] as const) test(`each row shows its machine's colour in a bar, with its actions over its right end (${scheme})`, async ({ page }, testInfo) => {
  await openAllMachines(page, scheme);
  const tripNotes = page.getByTestId('all-machines-pane-row').filter({ hasText: 'trip-notes' });
  await expect(page.getByTestId('all-machines-sidebar').getByTestId('machine-row-mark')).toHaveCount(0);
  await expect(tripNotes).toHaveClass(/pane-machine-bar/);
  // Each machine's rows have a bar in its own colour, and no wash.
  const bars = await page.getByTestId('all-machines-session-row').evaluateAll(rows => rows.map(row => getComputedStyle(row, '::after').backgroundColor));
  expect(new Set(bars).size).toBe(2);
  for (const bar of bars) expect(bar).not.toBe('rgba(0, 0, 0, 0)');
  for (const row of await page.getByTestId('all-machines-session-row').all()) await expect(row).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  // The actions button is 18px, over the row's right end, and shows on hover.
  const actions = tripNotes.getByRole('button', { name: 'Actions for trip-notes' });
  await expect(actions).toHaveCSS('opacity', '0');
  await tripNotes.hover();
  await expect(actions).toHaveCSS('opacity', '1');
  expect(await actions.boundingBox()).toMatchObject({ width: 18, height: 18 });
  // Project rows still show one bare letter per machine.
  await expect(page.getByTestId('all-machines-project-machines').first()).toHaveText('SB');
  await page.screenshot({ path: testInfo.outputPath(`p6-all-machines-${scheme}.png`), clip: { x: 0, y: 0, width: 720, height: 700 } });

  // Focusing the actions button (Tab from the row) names the machine and its OS.
  await page.mouse.move(600, 650);
  await page.getByRole('button', { name: /^trip-notes on travel-laptop\. travel-laptop is offline since/ }).focus();
  await page.keyboard.press('Tab');
  await expect(actions).toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveText('travel-laptop · macOS · offline');
  await page.screenshot({ path: testInfo.outputPath(`p6-all-machines-tooltip-${scheme}.png`), clip: { x: 0, y: 0, width: 720, height: 700 } });
});

test('the switcher\'s pencil changes a machine\'s letter and colour on this computer, kept across a relaunch until reset', async ({ page, browser }, testInfo) => {
  await openAllMachines(page);
  await page.getByRole('button', { name: 'Showing all machines. Switch machine' }).click();
  await expect(page.getByRole('menuitemradio', { name: /travel-laptop/ }).getByTestId('machine-mark')).toHaveText('T');
  await page.getByRole('menuitemradio', { name: /travel-laptop/ }).hover();
  await page.getByRole('button', { name: 'Change the mark for travel-laptop' }).click();
  const popover = page.getByRole('dialog', { name: 'Mark for travel-laptop' });
  await expect(popover.getByLabel('Letter for travel-laptop')).toBeFocused();
  await popover.getByLabel('Letter for travel-laptop').fill('tl');
  await popover.getByRole('radio', { name: 'Lime' }).click();
  await expect(popover.getByRole('radio', { name: 'Lime' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('menuitemradio', { name: /travel-laptop/ }).getByTestId('machine-mark')).toHaveText('TL');
  await page.screenshot({ path: testInfo.outputPath('p6-switcher-popover-light.png'), clip: { x: 0, y: 0, width: 720, height: 700 } });
  const saved = await (await mock(page)).evaluate(api => api.getConfig().machineMarks ?? null);
  expect(saved).toEqual({ 'travel-laptop': { letters: 'TL', color: 'Lime' } });

  // Escape closes the popover first, then the menu.
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(page.getByRole('menu', { name: 'Agents run on' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('all-machines-pane-row').filter({ hasText: 'trip-notes' })).toHaveAttribute('style', /--pane-machine-color: var\(--color-machine-4\)/);

  // A relaunch on this computer keeps it; Reset to automatic brings back T.
  const relaunched = await browser.newPage();
  await openAllMachines(relaunched, 'light', { extra: { initialConfig: { appearanceMode: 'system', machineMarks: saved } } });
  await expect(relaunched.getByTestId('all-machines-pane-row').filter({ hasText: 'trip-notes' })).toHaveAttribute('style', /--pane-machine-color: var\(--color-machine-4\)/);
  await relaunched.getByRole('button', { name: 'Showing all machines. Switch machine' }).click();
  await relaunched.getByRole('menuitemradio', { name: /travel-laptop/ }).hover();
  await relaunched.getByRole('button', { name: 'Change the mark for travel-laptop' }).click();
  await relaunched.getByRole('button', { name: 'Reset to automatic' }).click();
  await expect(relaunched.getByRole('menuitemradio', { name: /travel-laptop/ }).getByTestId('machine-mark')).toHaveText('T');
  expect(await (await mock(relaunched)).evaluate(api => api.getConfig().machineMarks ?? null)).toEqual({});
  await relaunched.close();
});

test('typing a digit in the mark editor\'s letter field sets the mark instead of picking a machine', async ({ page }) => {
  await openAllMachines(page);
  await page.getByRole('button', { name: 'Showing all machines. Switch machine' }).click();
  await page.getByRole('menuitemradio', { name: /travel-laptop/ }).hover();
  await page.getByRole('button', { name: 'Change the mark for travel-laptop' }).click();
  const popover = page.getByRole('dialog', { name: 'Mark for travel-laptop' });
  const field = popover.getByLabel('Letter for travel-laptop');
  await expect(field).toBeFocused();
  // 1 would pick this computer and 2 build-box while the switcher is open.
  await page.keyboard.type('A1');
  await expect(field).toHaveValue('A1');
  await expect(popover).toBeVisible();
  await expect(page.getByRole('menu', { name: 'Agents run on' })).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: /travel-laptop/ }).getByTestId('machine-mark')).toHaveText('A1');
  expect(await (await mock(page)).evaluate(api => api.getConfig().machineMarks ?? null)).toEqual({ 'travel-laptop': { letters: 'A1' } });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Showing all machines. Switch machine' })).toBeVisible();
  await expect(page.getByTestId('all-machines-sidebar')).toBeVisible();
});

test('the mark editor rings a colour another machine shows and names it, and still lets it be picked (D-46)', async ({ page }) => {
  await openAllMachines(page);
  await page.getByRole('button', { name: 'Showing all machines. Switch machine' }).click();
  await page.getByRole('menuitemradio', { name: /travel-laptop/ }).hover();
  await page.getByRole('button', { name: 'Change the mark for travel-laptop' }).click();
  const popover = page.getByRole('dialog', { name: 'Mark for travel-laptop' });
  // build-box's colour says whose it is, in its name and its tooltip; travel-laptop's own does not.
  const taken = popover.getByRole('radio', { name: /, used by B$/ });
  await expect(taken).toHaveCount(1);
  await expect(taken).toHaveAttribute('title', 'Used by B');
  await expect(taken).toHaveAttribute('aria-checked', 'false');
  await expect(popover.getByRole('radio', { checked: true })).not.toHaveAccessibleName(/used by/);
  await expect(popover.getByTestId('machine-mark-used')).toHaveText('Ringed: used by another machine');
  // Picking it anyway is allowed: the list settles the clash (a pick keeps its colour over an automatic one).
  const color = (await taken.getAttribute('aria-label'))?.split(',')[0] ?? '';
  await taken.click();
  await expect(popover.getByRole('radio', { name: color, exact: true })).toHaveAttribute('aria-checked', 'true');
  expect(await (await mock(page)).evaluate(api => api.getConfig().machineMarks ?? null)).toEqual({ 'travel-laptop': { color } });
});

// P6, journey 9: machines by key.
test('⌘⌥O opens the switcher, 0 picks All machines and a digit picks that machine; ⌃⌘0 goes back and forth', async ({ page }) => {
  await openAllMachines(page);
  await page.keyboard.press('ControlOrMeta+Alt+o');
  await expect(page.getByRole('menu', { name: 'Agents run on' })).toBeVisible();
  // The switcher lists All machines, then this computer (1), build-box (2), …
  await page.keyboard.press('2');
  await expect(page.getByRole('menu', { name: 'Agents run on' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Agents run on build-box. Switch machine' })).toBeVisible();

  await page.keyboard.press('ControlOrMeta+Alt+o');
  await page.keyboard.press('0');
  await expect(page.getByTestId('all-machines-sidebar')).toBeVisible();

  // All machines ⇄ the machine it was showing.
  const toggleAll = process.platform === 'darwin' ? 'Meta+Control+0' : 'Control+Alt+Shift+0';
  await page.keyboard.press(toggleAll);
  await expect(page.getByTestId('all-machines-sidebar')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Agents run on build-box. Switch machine' })).toBeVisible();
  await page.keyboard.press(toggleAll);
  await expect(page.getByTestId('all-machines-sidebar')).toBeVisible();
});

test('next and previous machine step through the switcher order and skip an offline machine', async ({ page }) => {
  await openAllMachines(page);
  const next = process.platform === 'darwin' ? 'Meta+Control+BracketRight' : 'Control+Alt+Shift+BracketRight';
  const previous = process.platform === 'darwin' ? 'Meta+Control+BracketLeft' : 'Control+Alt+Shift+BracketLeft';
  const label = (name: string) => page.getByRole('button', { name: `Agents run on ${name}. Switch machine` });
  await page.keyboard.press(next);
  await expect(label('studio-mac')).toBeVisible();
  await page.keyboard.press(next);
  await expect(label('build-box')).toBeVisible();
  await page.keyboard.press(next);
  await expect(label('parsa-devbox')).toBeVisible();
  // travel-laptop is offline, so next wraps to this computer.
  await page.keyboard.press(next);
  await expect(label('studio-mac')).toBeVisible();
  await page.keyboard.press(previous);
  await expect(label('parsa-devbox')).toBeVisible();
});

// Arrow keys open chat Sessions (T-87) in All machines too (T-116): this computer's rows show at
// once; another machine's rows keep Enter until the mirror (T-116 PR 6) can show them.
const mixedReads = {
  ...reads,
  local: lists(
    [project(1, 'acme-web', [pane('a1', 'fix-checkout-race', 1, '2026-10-30T09:10:00Z')])],
    [session('s1', 'Spring sale launch', ['a1']), session('s2', 'Release notes', [])],
  ),
};

const cursorRows = (page: Page) => page.locator('[data-testid="all-machines-session-row"] [data-sidebar-item][data-row-open]');

test('arrow keys show this computer\'s Sessions at once in All machines; another machine\'s row keeps Enter, and passing it switches nothing (T-116)', async ({ page }) => {
  await openAllMachines(page, 'light', { open: false, extra: { machineConnections: { machines, reads: mixedReads } } });
  await expect(sessionRows(page)).toHaveCount(3);
  const rows = cursorRows(page);
  const labels = await rows.evaluateAll(buttons => buttons.map(button => ({ label: button.getAttribute('aria-label'), cursor: button.getAttribute('data-session-cursor') })));
  // One predicate decides it: this computer's rows carry the cursor, build-box's does not.
  expect(labels.filter(row => row.cursor !== null).map(row => row.cursor).sort()).toEqual(['s1', 's2']);
  expect(labels.find(row => row.label?.endsWith('on build-box'))?.cursor).toBeNull();

  // Walk every Session row with ↓ and back with ↑: focus moves each press, whatever machine the row is on,
  // and a row of this computer's opens the Sessions view to show it while focus stays in the sidebar.
  // (This mock serves no Session to show: the Electron switch benchmark checks what paints, T-116.)
  await rows.first().focus();
  await expect(page.getByText('Choose a Session')).toHaveCount(0);
  // A Sessions API that records each call by name: the local rows' peeks show it is used,
  // and a rest on a remote row must add no select or open.
  await page.evaluate(() => {
    const calls: string[] = [];
    // The Sessions list comes back empty, as at startup: the cursor reads this computer's rows from the All machines read.
    interface SessionAnswer { sessions?: never[]; selectedSessionId?: undefined; view?: null; panels?: never[]; layout?: null }
    const emptyList: SessionAnswer = { sessions: [], selectedSessionId: undefined };
    const answer = (name: string, data: SessionAnswer) => async () => { calls.push(name); return { success: true, data }; };
    Object.assign(window, { __sessionCalls: calls });
    Object.assign(window.electronAPI, { orchestrationSessions: {
      list: answer('list', emptyList), select: answer('select', emptyList),
      open: answer('open', { view: null, panels: [], layout: null }), peek: answer('peek', { view: null, panels: [], layout: null }),
    } });
  });
  // SAFETY: the evaluate above defines __sessionCalls as a string array before any read.
  const takeSessionCalls = () => page.evaluate(() => (window as typeof window & { __sessionCalls: string[] }).__sessionCalls.splice(0));
  let restedOnRemote = false;
  for (const [key, index] of [['ArrowDown', 1], ['ArrowDown', 2], ['ArrowUp', 1], ['ArrowUp', 0]] as const) {
    await page.keyboard.press(key);
    await expect(rows.nth(index)).toBeFocused();
    if (labels[index].cursor) {
      // This computer's row shows at once: the Sessions view, and one read-only peek, from the All machines read.
      await expect(page.getByText('Choose a Session')).toBeVisible();
      await expect.poll(takeSessionCalls).toContain('peek');
    } else {
      // Resting past the 1 s settle on build-box's row: the cursor just lands; nothing settles, selects or opens (D-6).
      await page.waitForTimeout(1_100);
      expect((await takeSessionCalls()).filter(name => name !== 'list'), 'a rest on another machine\'s row asks for nothing').toEqual([]);
      await expect(rows.nth(index)).toBeFocused();
      restedOnRemote = true;
    }
  }
  expect(restedOnRemote, 'the walk passed build-box\'s row').toBe(true);
  // Passing over build-box's row asked nothing of build-box and left the window on this computer.
  expect(await (await mock(page)).evaluate(api => ({ runs: api.getMachineRuns(), memory: api.getNavigationMemory('build') }))).toEqual({ runs: [], memory: null });
  await expect(page.getByRole('button', { name: 'Showing all machines. Switch machine' })).toBeVisible();

  // Enter on build-box's row still opens it there, as before.
  await page.getByRole('button', { name: 'Session Backup rotation on build-box' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await mock(page)).evaluate(api => api.getNavigationMemory('build')))
    .toEqual({ view: 'pane-chat', projectId: null, paneId: null, orchestrationSessionId: 's1' });
});

test('with "Arrow keys open chat Sessions" off, no All machines row follows the cursor (T-116)', async ({ page }) => {
  await openAllMachines(page, 'light', { open: false, extra: { machineConnections: { machines, reads: mixedReads }, initialConfig: { appearanceMode: 'system', arrowKeysOpenSessions: false } } });
  await expect(sessionRows(page)).toHaveCount(3);
  await expect(page.locator('[data-testid="all-machines-session-row"] [data-session-cursor]')).toHaveCount(0);
  // The arrows only move the cursor, as before.
  await cursorRows(page).first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(cursorRows(page).nth(1)).toBeFocused();
  await expect(page.getByTestId('pane-chat-agent-badge')).toHaveCount(0);
});

for (const profilesOn of [false, true]) {
  test(`the All machines spinner opens its tooltip with Profiles ${profilesOn ? 'on' : 'off'}, and takes a click itself (T-163)`, async ({ page }) => {
    // Both workers are busy. The Session host counts only its own worker in the tooltip.
    const working = {
      ...reads,
      local: {
        ...launchWithRemotePane(),
        'orchestration-sessions:activity-list': { success: true, data: [{ sessionId: 's1', state: 'working', workingPanes: 1 }] },
      },
      build: { ...reads.build, 'panels:agent-statuses': { success: true, data: [{ panelId: 'remote', sessionId: 'a1', state: 'working', reason: null }] } },
    };
    await openAllMachines(page, 'light', { extra: { machineConnections: { machines, reads: working }, initialConfig: profilesOn ? PROFILES_ON : { appearanceMode: 'system' } } });
    await (await mock(page)).evaluate((api, local) => {
      api.emitMachineEvent({ type: 'event', machineId: 'local', channel: 'panel:agentStatus', args: [] }, { local });
    }, { 'panels:agent-statuses': { success: true, data: [{ panelId: 'w', sessionId: 'a2', state: 'working', reason: null }] } });
    const row = sessionRows(page).filter({ hasText: 'Spring sale launch' });
    const icon = row.getByTestId('session-activity-icon');
    await expect(icon).toHaveAttribute('data-state', 'working');
    await icon.hover();
    await expect(page.getByRole('tooltip')).toHaveText('1 agent workingadd-dark-mode');
    // Nothing covers the spinner: the click lands on it (its onClick is the row's own open), not on another element.
    await icon.click();
  });
}

// D-122: a row shows its machine only as a faint bar on its leading edge, with no wash, and every row's
// hover and selected shape has the same corners, so a row where one machine's rows meet another's is
// never rounded unlike its neighbours. The checks read what is drawn, whichever layer draws it: the
// row's ::before when it has one (the wash main drew), else the row itself.
for (const scheme of ['light', 'dark'] as const) test(`a row shows its machine as a faint bar only, and every row has the same corners, at a machine boundary too (${scheme})`, async ({ page }, testInfo) => {
  const several = {
    ...reads,
    local: lists(reads.local['sessions:get-all-with-projects'].data, [session('s1', 'Spring sale launch', ['a1']), session('s2', 'Checkout copy', ['a2']), session('s3', 'Pricing page', [])]),
    build: lists(reads.build['sessions:get-all-with-projects'].data, [session('s1', 'Backup rotation', ['b2']), session('s2', 'Log retention', [])]),
    devbox: lists(reads.devbox['sessions:get-all-with-projects'].data, [session('s1', 'Installer signing', ['d1']), session('s2', 'Windows paths', [])]),
  };
  await openAllMachines(page, scheme, { open: false, extra: { machineConnections: { machines, reads: several } } });
  const rows = sessionRows(page);
  await expect(rows).toHaveCount(7);
  const row = (name: string) => rows.filter({ hasText: name });
  const sidebar = page.getByTestId('all-machines-sidebar');
  const shot = (name: string) => sidebar.screenshot({ path: testInfo.outputPath(`machine-bar-${name}-${scheme}.png`) });
  // What the row draws behind its text: its fill and its four corners.
  const drawn = (target: Locator) => target.evaluate((el) => {
    const before = getComputedStyle(el, '::before');
    const layer = before.content !== 'none' && before.content !== 'normal' ? before : getComputedStyle(el);
    return {
      fill: layer.backgroundColor,
      corners: [layer.borderTopLeftRadius, layer.borderTopRightRadius, layer.borderBottomRightRadius, layer.borderBottomLeftRadius].join(' '),
    };
  });
  const NONE = 'rgba(0, 0, 0, 0)';
  const ROUND = '6px 6px 6px 6px';

  // At rest no row is washed: nothing is drawn behind any row.
  await page.mouse.move(900, 600);
  await shot('list');
  for (const each of await rows.all()) expect((await drawn(each)).fill).toBe(NONE);

  // Hover draws the same shape on every row: on the last of this computer's rows, where build-box's
  // start, and on the first of build-box's, exactly as on a row in the middle of a machine's run.
  await row('Checkout copy').hover();
  const midRun = await drawn(row('Checkout copy'));
  expect(midRun.fill).not.toBe(NONE);
  expect(midRun.corners).toBe(ROUND);
  for (const name of ['Pricing page', 'Backup rotation', 'Log retention', 'Spring sale launch', 'Windows paths']) {
    await row(name).hover();
    expect(await drawn(row(name))).toEqual(midRun);
  }
  await row('Pricing page').hover();
  await shot('hover-boundary');

  // A selected row at a machine boundary is a full rounded shape too.
  await row('Pricing page').click();
  await expect(row('Pricing page')).toHaveAttribute('data-sidebar-selected', 'true');
  await page.mouse.move(900, 600);
  const selected = await drawn(row('Pricing page'));
  expect(selected.fill).not.toBe(NONE);
  expect(selected.corners).toBe(ROUND);
  await shot('selected');
  await row('Backup rotation').hover();
  await shot('selected-and-hover');

  // The bar is the machine's colour at a tenth of its strength, under the row's open button.
  for (const each of await rows.all()) {
    expect(await each.evaluate(el => getComputedStyle(el, '::after').backgroundColor)).toMatch(/0\.1\)$/);
    expect(await each.evaluate(el => getComputedStyle(el, '::after').zIndex)).toBe('-1');
  }
});

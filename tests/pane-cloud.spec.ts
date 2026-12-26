import { expect, test, type Page } from '@playwright/test';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import type { PaneCloudChange, PaneCloudMark, PaneCloudState } from '../shared/types/paneCloud';
import type { SessionGroup } from '../shared/types/sessionGroups';

const session = (id: string, name: string, groupId?: string, cloud?: PaneCloudMark) => ({
  id, name, agent: 'claude', internalSessionId: `${id}-internal`, panelIds: { claude: `${id}-c`, codex: `${id}-x`, cursor: `${id}-u` },
  goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [], activity: [], revision: 1, associations: [],
  createdAt: '2026-12-16T08:00:00Z', updatedAt: '2026-12-16T09:00:00Z', ...(groupId && { groupId }), ...(cloud && { cloud }),
});
const group = (id: string, name: string, position: number, color: string, to: string | null): SessionGroup =>
  ({ id, name, position, icon: { kind: 'letter', letter: name[0] }, color, updatedAt: 1, save: { to, at: 1 } });

const SESSIONS = [
  session('pay', 'Pay button charges twice', 'storefront', { organization: 'acme', state: 'saved' }),
  session('search', 'Search is slow', 'storefront', { organization: 'acme', state: 'waiting', reason: 'can’t reach the history service', missing: ['what runs on mini'] }),
  session('cards', 'Holiday card photos', 'personal'),
  session('trip', 'Plan the trip', 'personal'),
  session('chart', 'Chart export', 'storefront', { organization: 'acme', state: 'off', reason: 'it has a Pane in Clinic, which is never saved to Pane Cloud' }),
];

/** One computer, with a host in the page that decides as main does: it refuses what starts saving until it is confirmed. */
async function openCloud(page: Page, state: Partial<PaneCloudState> = {}) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installElectronApiMock(page, {
    platform: 'darwin',
    initialConfig: { appearanceMode: 'light', sessionProfilesEnabled: true, sessionGroupsEnabled: true, paneCloudEnabled: state.on !== false, paneCloudService: 'https://history.example' },
  });
  await page.addInitScript(({ sessions, groups, initial }: { sessions: ReturnType<typeof session>[]; groups: SessionGroup[]; initial: PaneCloudState }) => {
    let cloud = initial;
    const calls: string[] = [];
    const listeners = new Set<() => void>();
    const changed = () => listeners.forEach(tell => tell());
    const ok = <T,>(data: T) => Promise.resolve({ success: true, data: structuredClone(data) });
    const ask = (names: string[]) => Promise.resolve({ success: false, error: 'asked first', code: 'ERR_PANE_CLOUD_ASK', ask: { organization: 'acme', sessions: names } });
    const move = (ids: string[], to: string | null) => {
      for (const one of sessions) if (ids.includes(one.id)) {
        delete one.cloud;
        if (to) one.cloud = { organization: to, state: 'saved' };
      }
    };
    Object.assign(window, { cloudCalls: calls, cloudState: (next: Partial<PaneCloudState>) => { cloud = { ...cloud, ...next }; changed(); } });
    Object.assign(window.electronAPI, {
      orchestrationSessions: { ...window.electronAPI.orchestrationSessions, list: () => ok({ sessions }) },
      sessionGroups: {
        list: () => ok(groups),
        assign: (ids: string[], groupId: string | null, confirmed?: boolean) => {
          const to = groups.find(item => item.id === groupId)?.save?.to ?? null;
          const starting = sessions.filter(one => ids.includes(one.id) && to && one.cloud?.organization !== to);
          if (starting.length > 0 && !confirmed) return ask(starting.map(one => one.name));
          calls.push(`move ${ids.join()} ${groupId}`);
          move(ids, to);
          return ok({ group: null, sessionIds: ids });
        },
      },
      paneCloud: {
        state: () => ok(cloud),
        change: (change: PaneCloudChange, confirmed: boolean) => {
          if (change.kind === 'answer') {
            calls.push(`${change.yes ? 'yes' : 'no'} ${change.sessions.join()} ${change.organization}`);
            cloud = { ...cloud, ask: change.yes || !cloud.ask ? undefined : { ...cloud.ask, fresh: false } };
          }
          if (change.kind === 'keep') { calls.push(`keep ${change.sessions.join()}`); cloud = { ...cloud, stopped: [] }; }
          if (change.kind !== 'rule') { changed(); return ok([]); }
          const members = sessions.filter(one => (one.groupId ?? null) === change.group);
          if (change.to && !confirmed) return ask(members.map(one => one.name));
          calls.push(`rule ${change.group} ${change.to}`);
          for (const item of groups) if (item.id === change.group) item.save = { to: change.to, at: 2 };
          if (change.group === null) cloud = { ...cloud, noGroup: change.to };
          changed();
          return ok([]);
        },
        signIn: () => { cloud = { ...cloud, signIn: { url: 'https://github.com/login/device', code: 'ABCD-1234' } }; changed(); return ok(cloud); },
        signOut: () => { cloud = { ...cloud, signedIn: undefined, signIn: undefined }; changed(); return ok(cloud); },
        deleteSaved: (ids: string[], organization: string) => { calls.push(`delete ${ids.join()} ${organization}`); return ok([]); },
      },
    });
    const listen = (tell: () => void) => { listeners.add(tell); return () => listeners.delete(tell); };
    const events = window.electronAPI.events;
    Object.assign(window.electronAPI, { events: new Proxy(events, { get: (target, name: keyof typeof events) => name === 'onPaneCloudChanged' || name === 'onSessionGroupsChanged' ? listen : target[name] }) });
  }, {
    sessions: SESSIONS,
    groups: [group('storefront', 'Storefront', 0, '#3c7aa8', 'acme'), group('personal', 'Personal', 1, '#4b8467', null)],
    initial: { on: true, available: true, signedIn: { login: 'maya-example', organizations: ['acme'] }, noGroup: null, neverProjects: [], ...state },
  });
  await gotoApp(page);
}

// SAFETY: openCloud's page script defines both before the app loads.
const calls = (page: Page) => page.evaluate(() => (window as Window & { cloudCalls?: string[] }).cloudCalls);
// SAFETY: as above.
const setState = (page: Page, next: Partial<PaneCloudState>) => page.evaluate(value => (window as Window & { cloudState?: (next: Partial<PaneCloudState>) => void }).cloudState?.(value), next);
const row = (page: Page, name: string) => page.locator('[data-sidebar-row]').filter({ hasText: name });

test('the cloud after a name tells the truth about each Session, and a Session that isn’t saved has none', async ({ page }) => {
  await openCloud(page);
  const words = (name: string) => row(page, name).getByTestId('session-cloud');
  await expect(words('Pay button')).toHaveAttribute('aria-label', 'Saved to Acme. Everyone there can read it.');
  await expect(words('Search is slow')).toHaveAttribute('aria-label', 'Waiting to save to Acme: can’t reach the history service. Not included: what runs on mini.');
  await expect(words('Chart export')).toHaveAttribute('aria-label', 'Not saved to Acme: it has a Pane in Clinic, which is never saved to Pane Cloud.');
  await expect(words('Holiday card')).toHaveCount(0);
  await words('Pay button').hover();
  await expect(page.getByRole('tooltip')).toContainText('Saved to Acme. Everyone there can read it.');
});

test('moving a Session into a saving group asks first, and No leaves it where it is', async ({ page }) => {
  await openCloud(page);
  const move = () => row(page, 'Holiday card').getByRole('button', { name: /^Open Session/ }).dragTo(page.getByTestId('session-group-tile-storefront'));
  await move();
  const dialog = page.getByRole('dialog', { name: 'Save “Holiday card photos” to Acme?' });
  await expect(dialog).toContainText('Everything said before is included.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(await calls(page)).toEqual([]);
  await move();
  await dialog.getByRole('button', { name: 'Move and save' }).click();
  await expect.poll(() => calls(page)).toEqual(['move cards storefront']);
});

test('moving a Session out happens at once, then offers to delete what was saved', async ({ page }) => {
  await openCloud(page);
  await row(page, 'Pay button').getByRole('button', { name: /^Open Session/ }).dragTo(page.getByTestId('session-group-tile-personal'));
  const dialog = page.getByRole('dialog', { name: '“Pay button charges twice” is no longer saved to Acme' });
  await expect(dialog).toBeVisible();
  expect(await calls(page)).toEqual(['move pay personal']);
  await dialog.getByRole('button', { name: 'Delete what was saved' }).click();
  await expect(dialog).toBeHidden();
  expect(await calls(page)).toEqual(['move pay personal', 'delete pay acme']);
});

test('Sessions a rule from another computer would save are listed first, once, and Settings keeps the way back', async ({ page }) => {
  await openCloud(page, { ask: { organization: 'acme', sessions: [{ id: 'cards', name: 'Holiday card photos' }, { id: 'trip', name: 'Plan the trip (archived)' }], fresh: true } });
  const dialog = page.getByRole('dialog', { name: 'Save 2 Sessions to Acme?' });
  await expect(dialog.getByRole('listitem')).toHaveText(['Holiday card photos', 'Plan the trip (archived)']);
  await expect(dialog).toContainText('Nothing is sent before you say yes.');
  await dialog.getByRole('button', { name: 'Not now' }).click();
  await expect.poll(() => calls(page)).toEqual(['no cards,trip acme']);
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: /^Privacy/ }).click();
  await page.getByRole('button', { name: 'Review' }).click();
  await dialog.getByRole('button', { name: 'Save to Acme' }).click();
  await expect.poll(() => calls(page)).toEqual(['no cards,trip acme', 'yes cards,trip acme']);
  await expect(page.getByRole('button', { name: 'Review' })).toHaveCount(0);
});

test('a Session that a never-saved project took out offers to delete what was sent', async ({ page }) => {
  await openCloud(page, { stopped: [{ id: 'chart', name: 'Chart export', organization: 'acme' }] });
  const dialog = page.getByRole('dialog', { name: '“Chart export” is no longer saved to Acme' });
  await dialog.getByRole('button', { name: 'Keep it' }).click();
  await expect.poll(() => calls(page)).toEqual(['keep chart']);
  await expect(dialog).toBeHidden();
});

test('a group’s page says its rule, and changing it lists the Sessions that start being saved', async ({ page }) => {
  await openCloud(page);
  await page.getByTestId('session-group-tile-personal').getByRole('tab').click();
  await page.getByTestId('session-group-tile-personal').getByRole('tab').click();
  const rule = page.getByTestId('session-group-page').getByTestId('save-rule');
  await expect(rule).toHaveText('Not saved');
  await rule.click();
  await page.getByRole('menuitem', { name: /Saved to Acme/ }).or(page.getByRole('menuitemradio', { name: /Saved to Acme/ })).click();
  const dialog = page.getByRole('dialog', { name: 'Save Personal’s Sessions to Acme?' });
  await expect(dialog.getByRole('listitem')).toHaveText(['Holiday card photos', 'Plan the trip']);
  await dialog.getByRole('button', { name: 'Save to Acme' }).click();
  await expect(rule).toHaveText('Saved to Acme');
  expect(await calls(page)).toEqual(['rule personal acme']);
});

test('Settings › Privacy shows the code to enter on GitHub, then who is signed in', async ({ page }) => {
  await openCloud(page, { signedIn: undefined });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: /^Privacy/ }).click();
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await expect(page.getByTestId('pane-cloud-code')).toContainText('ABCD-1234');
  await setState(page, { signIn: undefined, signedIn: { login: 'maya-example', organizations: ['acme'] } });
  await expect(page.getByText('Signed in as maya-example. You belong to Acme.')).toBeVisible();
  await expect(page.getByTestId('pane-cloud-code')).toHaveCount(0);
});

test('with the switch off nothing speaks of it, and it isn’t offered when Agent Farm can’t save', async ({ page }) => {
  await openCloud(page, { on: false, available: false });
  await page.getByTestId('session-group-tile-storefront').getByRole('tab').click();
  await page.getByTestId('session-group-tile-storefront').getByRole('tab').click();
  await expect(page.getByTestId('session-group-page')).toBeVisible();
  await expect(page.getByTestId('save-rule')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  for (const category of [/^Privacy/, /^Advanced/]) {
    await page.getByRole('button', { name: category }).click();
    await expect(page.getByRole('dialog').getByText('Pane Cloud', { exact: true })).toHaveCount(0);
  }
});

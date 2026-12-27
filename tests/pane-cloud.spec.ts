import { expect, test, type Page } from '@playwright/test';
import { buildSync } from 'esbuild';
import { approvalPageResponse, registerApprovalPage } from '../main/src/services/approvalPageRules';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import type { PaneCloudAsk, PaneCloudChange, PaneCloudMark, PaneCloudState, SavedFileRequest, SavedMessage, SavedMessagesRequest, SavedSearchRequest, SavedSession, SavedSessionRequest } from '../shared/types/paneCloud';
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

const MAYA = { id: 'person-1', login: 'maya-example', organizations: ['acme'] };
const NAMES = [{ key: 'acme', name: 'Acme' }];
/** Someone else can have a login Maya had, so whose it is goes by the id. */
const savedSession = (id: string, name: string, login: string): SavedSession =>
  ({ id, name, owner: { id: login === 'maya-example' ? MAYA.id : 'person-2', login: MAYA.login, name: login === 'maya-example' ? 'Maya Okafor' : 'Omar Haddad' }, computer: 'omar-desktop', started_at: '2026-11-12T09:00:00Z', ended_at: '2026-11-14T09:00:00Z' });
/** What Acme saved: a long conversation whose words, and a page, try to load a picture from outside. */
const SAVED = {
  sessions: [savedSession('mine', 'Empty cart page', 'maya-example'), savedSession('refund', 'Refund button does nothing', 'omar-example'), savedSession('gone', 'Old idea', 'omar-example')],
  messages: Array.from({ length: 300 }, (_, number): SavedMessage => ({
    number, role: number % 2 ? 'assistant' : 'user', at: '2026-11-12T09:00:00Z',
    text: number === 201 ? 'It is **refunded twice** on a retry. ![chart](https://outside.example/chart.png)' : `Message ${number}.`,
  })),
  notes: '# Notes',
  page: '<style>#good:active{display:none}</style><h1>Refund report</h1><img src="https://outside.example/page.png"><a href="https://outside.example/leave">Leave</a><a href="https://outside.example/other"><svg width="300" height="60"><a id="good" href="https://outside.example/shown"><rect width="300" height="60"/></a></svg></a><script>document.body.textContent = "ran"</script>',
};

const PAGES = '/stand-in-page/';

/**
 * Chromium has no <webview>: an iframe stands in for it. What it shows is what main
 * serves (approvalPageRules), and Pane's own preload runs in it and reports as it does in the app.
 */
async function standInForWebviews(page: Page) {
  await page.exposeFunction('registerPage', (html: string) => registerApprovalPage(html));
  await page.route(`**${PAGES}*`, async route => {
    const answer = approvalPageResponse(`pane-page://${new URL(route.request().url()).pathname.slice(PAGES.length)}/`);
    await route.fulfill({ status: answer.status, headers: Object.fromEntries(answer.headers), body: await answer.text() });
  });
  const [preload] = buildSync({ entryPoints: ['main/src/approvalPagePreload.ts'], bundle: true, write: false, format: 'iife', external: ['electron'] }).outputFiles;
  await page.addInitScript(`if (location.pathname.startsWith('${PAGES}')) { const require = () => ({ ipcRenderer: { sendToHost: (channel, ...args) => parent.postMessage({ channel, args }, '*') } }); ${preload.text} }`);
  await page.addInitScript(pages => {
    if (window !== window.top) return;
    window.electronAPI.approvalPages = {
      // SAFETY: exposed above, before the app loads.
      register: html => (window as Window & { registerPage?: (html: string) => Promise<string> }).registerPage!(html),
      release: async () => undefined,
    };
    const create = document.createElement.bind(document);
    // SAFETY: returns what the real createElement returns, with the methods of a <webview> the page uses.
    document.createElement = ((tag: string, options?: ElementCreationOptions) => {
      const element = create(tag, options);
      if (tag !== 'webview') return element;
      const frame = create('iframe');
      frame.style.cssText = 'flex:1;width:100%;border:0';
      element.append(frame);
      window.addEventListener('message', event => { if (event.source === frame.contentWindow) element.dispatchEvent(Object.assign(new Event('ipc-message'), event.data)); });
      const set = element.setAttribute.bind(element);
      element.setAttribute = (name: string, value: string) => {
        set(name, value);
        if (name === 'src') frame.src = `${pages}${value.split('/')[2]}`;
      };
      return Object.assign(element, { executeJavaScript: async () => undefined, insertCSS: async () => '', removeInsertedCSS: async () => undefined });
    }) as typeof document.createElement;
  }, PAGES);
}

/** One computer, with a host in the page that decides as main does: it refuses what starts saving until it is confirmed. */
async function openCloud(page: Page, state: Partial<PaneCloudState> = {}, saved: Partial<typeof SAVED> = {}, out: NonNullable<PaneCloudAsk['out']> = []) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installElectronApiMock(page, {
    platform: 'darwin',
    initialConfig: { appearanceMode: 'light', sessionProfilesEnabled: true, sessionGroupsEnabled: true, paneCloudService: 'https://history.example' },
  });
  await page.addInitScript(({ sessions, groups, initial, saved, outOf }: { outOf: NonNullable<PaneCloudAsk['out']>; sessions: ReturnType<typeof session>[]; groups: SessionGroup[]; initial: PaneCloudState; saved: typeof SAVED }) => {
    let cloud = initial;
    const calls: string[] = [];
    const listeners = new Set<() => void>();
    const changed = () => listeners.forEach(tell => tell());
    const ok = <T,>(data: T) => Promise.resolve({ success: true, data: structuredClone(data) });
    const refuse = (ask: PaneCloudAsk) => Promise.resolve({ success: false, error: 'asked first', code: 'ERR_PANE_CLOUD_ASK', ask });
    const question = (starting: ReturnType<typeof session>[], organization = 'acme'): PaneCloudAsk => ({ organization, sessions: starting.map(({ id, name }) => ({ id, name })) });
    /** As main: only the same question sent back is a yes to it. */
    const said = (yes: PaneCloudAsk[] | undefined, ask: PaneCloudAsk) => yes?.some(item => JSON.stringify(item) === JSON.stringify(ask)) === true;
    const move = (ids: string[], to: string | null) => {
      for (const one of sessions) if (ids.includes(one.id)) {
        delete one.cloud;
        if (to) one.cloud = { organization: to, state: 'saved' };
      }
    };
    Object.assign(window, { cloudSessions: sessions, cloudCalls: calls, cloudState: (next: Partial<PaneCloudState>) => { cloud = { ...cloud, ...next }; changed(); } });
    Object.assign(window.electronAPI, {
      openExternal: (url: string) => { calls.push(`open ${url}`); return ok(undefined); },
      orchestrationSessions: { ...window.electronAPI.orchestrationSessions, list: () => ok({ sessions }) },
      sessionGroups: {
        list: () => ok(groups),
        create: ({ name }: { name: string }) => { const made: SessionGroup = { ...groups[0], id: 'new', name, position: 9, save: undefined }; groups.push(made); return ok(made); },
        assign: (ids: string[], groupId: string | null, yes?: PaneCloudAsk[]) => {
          const to = groups.find(item => item.id === groupId)?.save?.to ?? null;
          const starting = sessions.filter(one => ids.includes(one.id) && to && one.cloud?.organization !== to);
          if (starting.length > 0 && !said(yes, question(starting))) return refuse(question(starting));
          calls.push(`move ${ids.join()} ${groupId}`);
          move(ids, to);
          return ok({ group: null, sessionIds: ids });
        },
      },
      paneCloud: {
        state: () => ok(cloud),
        change: (change: PaneCloudChange, yes?: PaneCloudAsk[]) => {
          if (change.kind === 'answer') {
            calls.push(`${change.yes ? 'yes' : 'no'} ${change.sessions.join()} ${change.organization}`);
            cloud = { ...cloud, asks: change.yes ? [] : cloud.asks?.map(ask => ({ ...ask, fresh: false })) };
          }
          if (change.kind === 'keep') { calls.push(`keep ${change.sessions.join()}`); cloud = { ...cloud, stopped: [] }; }
          if (change.kind !== 'rule') { changed(); return ok([]); }
          const members = sessions.filter(one => one.groupId === change.group);
          const ask = { ...question(members.filter(one => one.id !== 'trip' || !outOf.length), change.to ?? undefined), ...(outOf.length > 0 && { out: outOf }) };
          if (change.to && !said(yes, ask)) return refuse(ask);
          calls.push(`rule ${change.group} ${change.to}`);
          for (const item of groups) if (item.id === change.group) item.save = { to: change.to, at: 2 };
          cloud = { ...cloud, agreed: [...cloud.agreed.filter(id => id !== change.group), ...change.to ? [change.group] : []] };
          move(members.map(one => one.id), change.to);
          window.dispatchEvent(new CustomEvent('orchestration-sessions-changed', { detail: { sessionId: '', kind: 'updated', selectionChanged: false } }));
          changed();
          return ok([]);
        },
        signIn: () => { cloud = { ...cloud, signIn: { url: 'https://github.com/login/device', code: 'ABCD-1234' } }; changed(); return ok(cloud); },
        signOut: () => { cloud = { ...cloud, signedIn: undefined, signIn: undefined }; changed(); return ok(cloud); },
        deleteSaved: (ids: string[], organization: string) => { calls.push(`delete ${ids.join()} ${organization}`); return ok(cloud.signedIn && ids[0] !== 'kept' ? [] : ids); },
        sessions: () => ok({ sessions: saved.sessions, next: null }),
        search: ({ q }: SavedSearchRequest) => {
          const number = saved.messages.findIndex(message => message.text.includes(q));
          return ok({ results: number < 0 ? [] : [{ session: saved.sessions[1], matches: [{ kind: 'message', conversation: 'lead', number, snippet: `… ${q} …`, marks: [[2, 2 + q.length]] }] }], next: null });
        },
        // `broken` stands for anything Pane fails to draw.
        session: ({ session }: SavedSessionRequest) => session === 'broken' ? ok({ conversations: [], files: null }) : session === 'gone' ? Promise.resolve({ success: false, error: 'gone', code: 'ERR_PANE_CLOUD_GONE' }) : ok({
          conversations: [{ id: 'lead', kind: 'orchestrator', name: 'Lead', started_at: '2026-11-12T09:00:00Z', first: 0, next: saved.messages.length }],
          files: [{ id: 'page', path: 'report.html', size: 90 }, { id: 'notes', path: 'notes.md', size: 90 }],
        }),
        messages: ({ from, limit }: SavedMessagesRequest) => ok({ messages: saved.messages.slice(from, from + limit), next: Math.min(saved.messages.length, from + limit) }),
        file: ({ file }: SavedFileRequest) => ok(file.id === 'page' ? { kind: 'html', html: saved.page } : file.id === 'notes' ? { kind: 'text', text: saved.notes } : { kind: 'file', size: file.size }),
      },
    });
    const listen = (tell: () => void) => { listeners.add(tell); return () => listeners.delete(tell); };
    const events = window.electronAPI.events;
    Object.assign(window.electronAPI, { events: new Proxy(events, { get: (target, name: keyof typeof events) => name === 'onPaneCloudChanged' || name === 'onSessionGroupsChanged' ? listen : target[name] }) });
  }, {
    sessions: SESSIONS,
    outOf: out,
    saved: { ...SAVED, ...saved },
    groups: [group('storefront', 'Storefront', 0, '#3c7aa8', 'acme'), group('personal', 'Personal', 1, '#4b8467', null)],
    initial: { available: true, agreed: ['storefront'], signedIn: MAYA, names: NAMES, neverProjects: [], ...state },
  });
  await gotoApp(page);
}

// SAFETY: openCloud's page script defines both before the app loads.
const calls = (page: Page) => page.evaluate(() => (window as Window & { cloudCalls?: string[] }).cloudCalls);
// SAFETY: as above.
const setState = (page: Page, next: Partial<PaneCloudState>) => page.evaluate(value => (window as Window & { cloudState?: (next: Partial<PaneCloudState>) => void }).cloudState?.(value), next);
const panel = (page: Page) => page.getByTestId('group-cloud');
const toggle = (page: Page) => panel(page).getByRole('switch');
const cloudRow = (page: Page) => page.getByTestId('session-group-page').getByRole('button', { name: /^Pane Cloud/ });
/** A group's page, with Pane Cloud open beside it. */
async function openPanel(page: Page, groupId: string) {
  await pickTile(page, groupId);
  await pickTile(page, groupId);
  await cloudRow(page).click();
}
const pickTile = (page: Page, groupId: string) => page.getByTestId(`session-group-tile-${groupId}`).getByRole('tab').click();
const row = (page: Page, name: string) => page.locator('[data-sidebar-row]').filter({ hasText: name });

test('the cloud after a name tells the truth about each Session, and a Session that isn’t saved has none', async ({ page }) => {
  await openCloud(page);
  await pickTile(page, 'storefront');
  const words = (name: string) => row(page, name).getByTestId('session-cloud');
  await expect(words('Pay button')).toHaveAttribute('aria-label', 'Saved to Acme. Everyone there can read it.');
  await expect(words('Search is slow')).toHaveAttribute('aria-label', 'Waiting to save to Acme: can’t reach the history service. Not included: what runs on mini.');
  await expect(words('Chart export')).toHaveAttribute('aria-label', 'Not saved to Acme: it has a Pane in Clinic, which is never saved to Pane Cloud.');
  await words('Pay button').hover();
  await expect(page.getByRole('tooltip')).toContainText('Saved to Acme. Everyone there can read it.');
  await pickTile(page, 'personal');
  await expect(row(page, 'Holiday card')).toBeVisible();
  await expect(words('Holiday card')).toHaveCount(0);
});

test('moving a Session into a saving group asks first, and No leaves it where it is', async ({ page }) => {
  await openCloud(page);
  await pickTile(page, 'personal');
  const move = () => row(page, 'Holiday card').getByRole('button', { name: /^Open Session/ }).dragTo(page.getByTestId('session-group-tile-storefront'));
  await move();
  const dialog = page.getByRole('dialog', { name: 'Save “Holiday card photos” to Acme?' });
  await expect(dialog).toContainText('Everything said before is included.');
  await expect(dialog).toContainText('An older conversation resumed there is saved from its start.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(await calls(page)).toEqual([]);
  await move();
  await dialog.getByRole('button', { name: 'Move and save' }).click();
  await expect.poll(() => calls(page)).toEqual(['move cards storefront']);
});

test('Move to group in a Session’s menu asks first and offers to delete, as dropping it on a tile does', async ({ page }) => {
  await openCloud(page);
  const pick = async (name: string, group: string) => {
    await row(page, name).getByRole('button', { name: /^Open Session/ }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move to group' }).click();
    await page.getByRole('menuitemradio', { name: group }).click();
  };
  await pickTile(page, 'personal');
  await pick('Holiday card', 'Storefront');
  await page.getByRole('dialog', { name: 'Save “Holiday card photos” to Acme?' }).getByRole('button', { name: 'Move and save' }).click();
  await expect.poll(() => calls(page)).toEqual(['move cards storefront']);
  await pickTile(page, 'storefront');
  await pick('Pay button', 'Personal');
  await expect(page.getByRole('dialog', { name: '“Pay button charges twice” is no longer saved to Acme' })).toBeVisible();
  expect(await calls(page)).toEqual(['move cards storefront', 'move pay personal']);
});

test('a list that changed while the question was open is asked again', async ({ page }) => {
  await openCloud(page);
  await openPanel(page, 'personal');
  await toggle(page).click();
  const dialog = page.getByRole('dialog', { name: 'Save Personal’s Sessions to Acme?' });
  await expect(dialog.getByRole('listitem')).toHaveText(['Holiday card photos', 'Plan the trip']);
  await page.evaluate(() => {
    // SAFETY: openCloud's page script defines it before the app loads.
    const here = window as Window & { cloudSessions?: { id: string; groupId?: string }[] };
    here.cloudSessions?.forEach(one => { if (one.id === 'chart') one.groupId = 'personal'; });
  });
  await dialog.getByRole('button', { name: 'Save to Acme' }).click();
  await expect(dialog.getByRole('listitem')).toHaveText(['Holiday card photos', 'Plan the trip', 'Chart export']);
  expect(await calls(page)).toEqual([]);
  await dialog.getByRole('button', { name: 'Save to Acme' }).click();
  await expect.poll(() => calls(page)).toEqual(['rule personal acme']);
});

test('a new group starts as not saved, and says so', async ({ page }) => {
  await openCloud(page);
  await page.getByTestId('session-group-new').click();
  await page.getByLabel('Group name').fill('Orders');
  await expect(page.getByTestId('new-group-dialog')).toContainText('Its Sessions aren’t saved to Pane Cloud.');
  await page.getByRole('button', { name: 'Create group' }).click();
  await expect(cloudRow(page)).toContainText('Not saved');
  expect(await calls(page)).toEqual([]);
});

test('organizations go by their key and show their name as given: two alike stay apart, and an unknown one shows no key', async ({ page }) => {
  await openCloud(page, { signedIn: { ...MAYA, organizations: ['acme', 'org-2'] }, names: [...NAMES, { key: 'org-2', name: 'Acme' }] });
  await expect(page.getByTestId('cloud-nav')).toHaveText(['AAcme', 'AAcme']);
  await openPanel(page, 'personal');
  await panel(page).getByRole('combobox', { name: 'Organization' }).click();
  await page.getByRole('option', { name: 'Acme' }).nth(1).click();
  expect(await calls(page)).toEqual([]);
  await toggle(page).click();
  await page.getByRole('dialog', { name: 'Save Personal’s Sessions to Acme?' }).getByRole('button', { name: 'Save to Acme' }).click();
  await expect.poll(() => calls(page)).toEqual(['rule personal org-2']);
  await setState(page, { names: [{ key: 'acme', name: 'acme labs' }] });
  await expect(page.getByTestId('cloud-nav').first()).toHaveText('aacme labs');
  await expect(cloudRow(page)).toContainText('Saved to an organization');
  await expect(page.locator('body')).not.toContainText('org-2');
});

test('signed in while the service can’t say who that is isn’t shown as signed out', async ({ page }) => {
  await openCloud(page, { signedIn: undefined, signIn: { checking: true } });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: /^Privacy/ }).click();
  await expect(page.getByText('Signed in. Waiting for Pane Cloud')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with GitHub' })).toHaveCount(0);
  await expect(page.getByText('Sessions in no group')).toHaveCount(0);
});

test('a delete that didn’t happen says others can still read it', async ({ page }) => {
  await openCloud(page, { signedIn: undefined, stopped: [{ id: 'chart', name: 'Chart export', organization: 'acme' }] });
  const dialog = page.getByRole('dialog', { name: '“Chart export” is no longer saved to Acme' });
  await dialog.getByRole('button', { name: 'Delete what was saved' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Not deleted: others can still read it.');
});

test('moving a Session out happens at once, then offers to delete what was saved', async ({ page }) => {
  await openCloud(page);
  await pickTile(page, 'storefront');
  await row(page, 'Pay button').getByRole('button', { name: /^Open Session/ }).dragTo(page.getByTestId('session-group-tile-personal'));
  const dialog = page.getByRole('dialog', { name: '“Pay button charges twice” is no longer saved to Acme' });
  await expect(dialog).toBeVisible();
  expect(await calls(page)).toEqual(['move pay personal']);
  await dialog.getByRole('button', { name: 'Delete what was saved' }).click();
  await expect(dialog).toBeHidden();
  expect(await calls(page)).toEqual(['move pay personal', 'delete pay acme']);
});

test('Sessions a rule from another computer would save are listed first, once, and the group’s page keeps the way back', async ({ page }) => {
  await openCloud(page, { asks: [{ organization: 'acme', sessions: [{ id: 'cards', name: 'Holiday card photos' }, { id: 'trip', name: 'Plan the trip (archived)' }], fresh: true }] });
  const dialog = page.getByRole('dialog', { name: 'Save 2 Sessions to Acme?' });
  await expect(dialog.getByRole('listitem')).toHaveText(['Holiday card photos', 'Plan the trip (archived)']);
  await expect(dialog).toContainText('Nothing is sent before you say yes.');
  await dialog.getByRole('button', { name: 'Not now' }).click();
  await expect.poll(() => calls(page)).toEqual(['no cards,trip acme']);
  await expect(dialog).toBeHidden();
  await openPanel(page, 'storefront');
  await panel(page).getByRole('button', { name: 'Review' }).click();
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

test('a group’s page says whether it is saved, and turning it on lists the Sessions that start being saved', async ({ page }) => {
  await openCloud(page);
  await expect(page.getByTestId('session-group-tile-storefront').getByTestId('session-group-cloud')).toBeVisible();
  await expect(page.getByTestId('session-group-tile-personal').getByTestId('session-group-cloud')).toHaveCount(0);
  await openPanel(page, 'personal');
  await expect(cloudRow(page)).toContainText('Not saved');
  await expect(panel(page)).toContainText('Before anything is sent, Pane lists the Sessions and who can read them.');
  await toggle(page).click();
  const dialog = page.getByRole('dialog', { name: 'Save Personal’s Sessions to Acme?' });
  await expect(dialog.getByRole('listitem')).toHaveText(['Holiday card photos', 'Plan the trip']);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(toggle(page)).not.toBeChecked();
  expect(await calls(page)).toEqual([]);
  await toggle(page).click();
  await dialog.getByRole('button', { name: 'Save to Acme' }).click();
  await expect(toggle(page)).toBeChecked();
  await expect(cloudRow(page)).toContainText('Saved to Acme, 2 Sessions');
  await expect(panel(page)).toContainText('Sessions you start here are saved too.');
  expect(await calls(page)).toEqual(['rule personal acme']);
});

test('beside the page each Session says whether it is saved and why not, and turning it off offers to delete', async ({ page }) => {
  await openCloud(page);
  await openPanel(page, 'storefront');
  await expect(cloudRow(page)).toContainText('Saved to Acme, 1 Session, 1 waiting, 1 left out');
  await expect(panel(page).getByRole('listitem')).toHaveText([
    'Pay button charges twiceSaved',
    'Search is slowcan’t reach the history serviceNot included: what runs on miniWaiting',
    'Chart exportLeft out: it has a Pane in Clinic, which is never saved to Pane CloudNot saved',
  ]);
  await toggle(page).click();
  await expect(page.getByRole('dialog', { name: '2 Sessions are no longer saved to Acme' })).toBeVisible();
  expect(await calls(page)).toEqual(['rule storefront null']);
  await page.getByRole('button', { name: 'Keep it' }).click();
  await expect(cloudRow(page)).toContainText('Not saved');
});

test('someone signed out signs in beside the page, and the question opens by itself', async ({ page }) => {
  await openCloud(page, { signedIn: undefined, agreed: [] });
  await openPanel(page, 'personal');
  await expect(panel(page)).toContainText('You sign in here first.');
  await toggle(page).click();
  const form = panel(page).getByRole('form', { name: 'Sign in to Pane Cloud' });
  await expect(form.getByLabel('Service address')).toHaveValue('https://history.example');
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(form).toHaveCount(0);
  await toggle(page).click();
  await form.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await expect(panel(page).getByTestId('pane-cloud-code')).toContainText('ABCD-1234');
  await panel(page).getByRole('button', { name: 'Open GitHub' }).click();
  expect(await calls(page)).toEqual(['open https://github.com/login/device']);
  await setState(page, { signIn: undefined, signedIn: MAYA });
  const dialog = page.getByRole('dialog', { name: 'Save Personal’s Sessions to Acme?' });
  await dialog.getByRole('button', { name: 'Save to Acme' }).click();
  await expect(cloudRow(page)).toContainText('Saved to Acme, 2 Sessions');
  expect(await calls(page)).toEqual(['open https://github.com/login/device', 'rule personal acme']);
});

test('after signing in, someone in several organizations picks one first; a sign-in that failed says why', async ({ page }) => {
  await openCloud(page, { signedIn: undefined, agreed: [] });
  await openPanel(page, 'personal');
  await toggle(page).click();
  await setState(page, { signIn: { error: 'the code ran out' } });
  await expect(panel(page).getByRole('alert')).toHaveText('Not signed in: the code ran out');
  await setState(page, { signIn: undefined, signedIn: { ...MAYA, organizations: ['acme', 'globex'] }, names: [...NAMES, { key: 'globex', name: 'Globex' }] });
  await panel(page).getByRole('combobox', { name: 'Organization' }).click();
  await page.getByRole('option', { name: 'Globex' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await toggle(page).click();
  await page.getByRole('dialog', { name: 'Save Personal’s Sessions to Globex?' }).getByRole('button', { name: 'Save to Globex' }).click();
  await expect.poll(() => calls(page)).toEqual(['rule personal globex']);
});

test('a saving group says when sign-in ended, when the service can’t be reached, and when it was turned on elsewhere', async ({ page }) => {
  await openCloud(page, { signedIn: undefined });
  await openPanel(page, 'storefront');
  await expect(cloudRow(page)).toContainText('Sign in to save to Acme');
  await expect(panel(page).getByRole('form', { name: 'Sign in to Pane Cloud' })).toContainText('Nothing is sent from this computer until you do.');
  await setState(page, { signedIn: MAYA, unreachable: true });
  await expect(cloudRow(page)).toContainText('Saved to Acme, which can’t be reached now');
  await expect(panel(page).getByRole('status')).toContainText('It keeps trying');
  await setState(page, { unreachable: undefined, agreed: [] });
  await expect(panel(page)).toContainText('Pane asks about each Session you start on this computer.');
  await panel(page).getByRole('button', { name: 'Save new ones without asking' }).click();
  await page.getByRole('dialog', { name: 'Save Storefront’s Sessions to Acme?' }).getByRole('button', { name: 'Save to Acme' }).click();
  await expect.poll(() => calls(page)).toEqual(['rule storefront acme']);
  await panel(page).getByRole('button', { name: 'See what Acme sees' }).click();
  await expect(page.getByTestId('cloud-page')).toBeVisible();
  await expect(page.getByTestId('session-group-page')).toHaveCount(0);
});

test('the question says who can read it, now or later, and which Session stays out and why', async ({ page }) => {
  await openCloud(page, {}, {}, [{ name: 'Plan the trip', reason: 'it has a Pane in Clinic, which is never saved to Pane Cloud' }]);
  await openPanel(page, 'personal');
  await toggle(page).click();
  const dialog = page.getByRole('dialog', { name: 'Save Personal’s Sessions to Acme?' });
  await expect(dialog).toContainText('Everyone in Acme, now or later, will be able to read them');
  await expect(dialog).toContainText('Agent Farm’s record of each launch, which names this computer, your user name, folders and the agent’s account email');
  await expect(dialog).toContainText('Agents in Sessions saved to Acme can search them too.');
  await expect(dialog).toContainText('This starts with “Holiday card photos”.');
  await expect(dialog).toContainText('“Plan the trip” stays out: it has a Pane in Clinic, which is never saved to Pane Cloud.');
});

test('Settings › Privacy shows the code to enter on GitHub, then who is signed in', async ({ page }) => {
  await openCloud(page, { signedIn: undefined });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: /^Privacy/ }).click();
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await expect(page.getByTestId('pane-cloud-code')).toContainText('ABCD-1234');
  await setState(page, { signIn: undefined, signedIn: MAYA });
  await expect(page.getByText('Signed in as maya-example. You belong to Acme.')).toBeVisible();
  await expect(page.getByTestId('pane-cloud-code')).toHaveCount(0);
});

test('nothing speaks of it when Agent Farm can’t save', async ({ page }) => {
  await openCloud(page, { available: false });
  await page.getByTestId('session-group-tile-storefront').getByRole('tab').click();
  await page.getByTestId('session-group-tile-storefront').getByRole('tab').click();
  await expect(page.getByTestId('session-group-page')).toBeVisible();
  await expect(cloudRow(page)).toHaveCount(0);
  await expect(page.getByTestId('session-group-cloud')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  for (const category of [/^Privacy/, /^Advanced/]) {
    await page.getByRole('button', { name: category }).click();
    await expect(page.getByRole('dialog').getByText('Pane Cloud', { exact: true })).toHaveCount(0);
  }
});

test('an organization’s page finds a phrase, opens the conversation there and reads on, and nothing in it loads or runs', async ({ page }) => {
  const outside = new Set<string>();
  page.on('request', request => { if (request.url().includes('outside.example')) outside.add(request.url()); });
  // Named, but stopped by the page's policy before anything was sent.
  page.on('requestfailed', request => { if (request.failure()?.errorText === 'csp') outside.delete(request.url()); });
  await openCloud(page);
  await standInForWebviews(page);
  await page.reload();
  await page.getByTestId('cloud-nav').click();
  const rows = page.getByTestId('cloud-row');
  await expect(rows).toHaveCount(3);
  await page.getByRole('searchbox').fill('refunded twice');
  await expect(rows).toHaveCount(1);
  await rows.click();
  const conversation = page.getByRole('region', { name: 'Saved conversation' });
  await expect(conversation.getByText('refunded twice')).toBeInViewport();
  await expect(conversation.getByText('[chart]')).toBeVisible();
  await expect.poll(async () => { await conversation.evaluate(box => { box.scrollTop = 0; }); return conversation.getByText('Message 0.', { exact: true }).isVisible(); }).toBe(true);
  await expect.poll(async () => { await conversation.evaluate(box => { box.scrollTop = box.scrollHeight; }); return conversation.getByText('Message 299.', { exact: true }).isVisible(); }).toBe(true);

  await page.getByRole('tab', { name: 'Files 2' }).click();
  const file = page.frameLocator('[data-testid="saved-page"] iframe');
  await expect(file.getByRole('heading', { name: 'Refund report' })).toBeVisible();
  await file.getByRole('link', { name: 'Leave' }).hover();
  await expect(page.getByTestId('link-popover')).toContainText('https://outside.example/leave');
  await file.getByRole('heading', { name: 'Refund report' }).hover();
  await expect(page.getByTestId('link-popover')).toHaveCount(0);
  // A link hidden while the button is down leaves the click to another one, which doesn't open.
  const shown = (await file.locator('#good').boundingBox())!;
  await page.mouse.move(shown.x + 150, shown.y + 30);
  await expect(page.getByTestId('link-popover')).toContainText('https://outside.example/shown');
  await page.mouse.down();
  await expect(file.locator('#good')).toBeHidden();
  await page.mouse.up();
  await file.getByRole('link', { name: 'Leave' }).click();
  await file.getByRole('link', { name: 'Leave' }).press('Enter');
  await expect.poll(() => calls(page)).toEqual(['open https://outside.example/leave', 'open https://outside.example/leave']);
  await expect(file.getByRole('heading', { name: 'Refund report' })).toBeVisible();
  expect([...outside]).toEqual([]);
});

test('whatever a saved text holds, it is shown, the found words are marked and Pane goes on working', async ({ page }) => {
  const said = ['>'.repeat(3000), '- '.repeat(50_000), `${'İ'.repeat(30)} İstanbul ofisi zzrefund`, `${'[a](https://a.example/) '.repeat(4000)}`];
  await openCloud(page, {}, {
    messages: [
      ...said.flatMap((text, index): SavedMessage[] => [
        { number: index * 2, role: 'user', at: '2026-11-12T09:00:00Z', text: `Question ${index}` },
        { number: index * 2 + 1, role: 'assistant', at: '2026-11-12T09:00:00Z', text },
      ]),
      { number: 8, role: 'user', at: '2026-11-12T09:00:00Z', text: '[From Autopilot] Approve the release' },
      { number: 9, role: 'user', at: '2026-11-12T09:00:00Z', text: '[From Pane] New events: run runpane next' },
    ],
    notes: '[a](https://a.example/) '.repeat(60_000),
  });
  await page.getByTestId('cloud-nav').click();
  await page.getByRole('searchbox').fill('zzrefund');
  await expect(page.getByTestId('cloud-row')).toHaveCount(1);
  await page.getByTestId('cloud-row').click();
  const conversation = page.getByRole('region', { name: 'Saved conversation' });
  await expect(conversation.getByText('zzrefund')).toBeInViewport();
  expect(await page.evaluate(() => [...(CSS.highlights.get('pane-saved-match') ?? [])].map(range => range.toString()))).toContain('zzrefund');
  await expect(conversation.getByText('>'.repeat(3000))).toBeAttached();
  await expect(conversation.locator('.chat-user').getByText('[From Autopilot] Approve the release')).toBeAttached();
  await expect(conversation.locator('.chat-user').getByText('[From Pane] New events: run runpane next')).toBeAttached();
  await page.getByRole('tab', { name: 'Files 2' }).click();
  await page.getByRole('button', { name: /notes\.md/ }).click();
  await expect(page.getByTestId('saved-file').getByText('[a](https://a.example/) [a]')).toBeVisible();
});

test('a saved Session Pane fails to draw says so, and the rest of the page goes on', async ({ page }) => {
  await openCloud(page, {}, { sessions: [savedSession('broken', 'Strange one', 'omar-example'), ...SAVED.sessions] });
  await page.getByTestId('cloud-nav').click();
  await page.getByTestId('cloud-row').filter({ hasText: 'Strange one' }).click();
  await expect(page.getByText('Pane can’t show this Session.')).toBeVisible();
  await page.getByRole('button', { name: 'Close it' }).click();
  await expect(page.getByText('Pick a Session to read it here.')).toBeVisible();
  await page.getByTestId('cloud-row').filter({ hasText: 'Refund button' }).click();
  await expect(page.getByText('Message 0.', { exact: true })).toBeVisible();
});

test('only your own saved Session can be deleted, after a question; one deleted meanwhile says so and goes', async ({ page }) => {
  await openCloud(page);
  await page.getByTestId('cloud-nav').click();
  const rows = page.getByTestId('cloud-row');
  const remove = page.getByRole('button', { name: 'Delete for everyone' });
  await rows.filter({ hasText: 'Refund button' }).click();
  await expect(page.getByText('Message 0.', { exact: true })).toBeVisible();
  await expect(remove).toHaveCount(0);
  await rows.filter({ hasText: 'Empty cart' }).click();
  await remove.click();
  expect(await calls(page)).toEqual([]);
  await page.getByRole('dialog', { name: 'Delete “Empty cart page” for everyone?' }).getByRole('button', { name: 'Delete for everyone' }).click();
  await expect(rows.filter({ hasText: 'Empty cart' })).toHaveCount(0);
  expect(await calls(page)).toEqual(['delete mine acme']);
  await rows.filter({ hasText: 'Old idea' }).click();
  await expect(page.getByTestId('cloud-problem')).toContainText('someone deleted it');
  await expect(rows).toHaveCount(1);
});

test('a Session the service did not delete stays, and the question says others can still read it', async ({ page }) => {
  await openCloud(page, {}, { sessions: [savedSession('kept', 'Empty cart page', 'maya-example')] });
  await page.getByTestId('cloud-nav').click();
  await page.getByTestId('cloud-row').click();
  await page.getByRole('button', { name: 'Delete for everyone' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete “Empty cart page” for everyone?' });
  await dialog.getByRole('button', { name: 'Delete for everyone' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Not deleted: Pane Cloud didn’t confirm it, so others can still read it.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('cloud-row')).toHaveCount(1);
});

test('an organization has a row only while signed in to Pane Cloud', async ({ page }) => {
  await openCloud(page);
  await page.getByTestId('cloud-nav').click();
  await expect(page.getByTestId('cloud-page')).toBeVisible();
  await setState(page, { signedIn: undefined });
  await expect(page.getByTestId('cloud-nav')).toHaveCount(0);
  await setState(page, { available: false });
  await expect(page.getByTestId('cloud-page')).toHaveCount(0);
});

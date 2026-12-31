import { expect, test, type Page } from '@playwright/test';
import { dropRemoteConnection, emitRemoteHostEvent, openConnectedRemotePwa, reloadRemotePwa, restoreRemoteConnection } from './remotePwaMock';

// The Remote Pane PWA sidebar has Pinned, Sessions, Repositories and Archived
// sections over the connected host's state.

const paneRow = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`^${name}`) });

test('a phone creates a Session from the drawer and lands in its agent chat', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openConnectedRemotePwa(page);

  await page.getByRole('button', { name: 'Open remote panes' }).click();
  await page.getByRole('button', { name: 'New Session' }).click();
  const sheet = page.getByRole('dialog', { name: 'Create Session' });
  // The host reports which agents it can run and which one is its default.
  await expect(sheet.getByRole('radio', { name: 'Codex' })).toBeChecked();
  await expect(sheet.getByRole('radio', { name: 'Cursor' })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Create Session' }).click();

  await expect(sheet).toBeHidden();
  await expect(page.getByRole('tab', { name: 'Codex', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Open remote panes' }).click();
  await expect(page.getByRole('group', { name: 'Sessions' }).getByRole('button', { name: 'Open Session New chat' })).toBeVisible();
});

test('Start pinned puts a new Session in Pinned and is remembered on this device', async ({ page }) => {
  await openConnectedRemotePwa(page);
  const sheet = page.getByRole('dialog', { name: 'Create Session' });
  await page.getByRole('button', { name: 'New Session' }).click();
  await expect(sheet.getByRole('checkbox', { name: 'Start pinned' })).not.toBeChecked();
  await sheet.getByLabel('Session name (optional)').fill('Pinned at birth');
  await sheet.getByText('Start pinned', { exact: true }).click();
  await sheet.getByRole('button', { name: 'Create Session' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('group', { name: 'Pinned' }).getByRole('button', { name: 'Open Session Pinned at birth' })).toBeVisible();

  await reloadRemotePwa(page);
  await page.getByRole('button', { name: 'New Session' }).click();
  await expect(sheet.getByRole('checkbox', { name: 'Start pinned' })).toBeChecked();
});

test('New Pane without a repository starts in the default repository and keeps the picker', async ({ page }) => {
  await openConnectedRemotePwa(page);
  await page.getByRole('button', { name: 'New Pane', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'New Pane' });
  await expect(sheet.getByRole('combobox', { name: 'Repository' })).toHaveValue('1');
  await expect(sheet.getByRole('combobox', { name: 'Repository' })).toBeEnabled();
});

test('a pane opens on the tab that is active on the host', async ({ page }) => {
  await openConnectedRemotePwa(page, { activePanelIndex: 1 });
  await expect(page.getByRole('tab', { name: 'shell', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('pinned Sessions and pinned panes share the Pinned section', async ({ page }) => {
  await openConnectedRemotePwa(page, { orchestrationSessionNames: ['Release prep'] });
  const pinned = page.getByRole('group', { name: 'Pinned' });

  await page.getByRole('button', { name: 'Pin Session Release prep' }).click();
  await expect(pinned.getByRole('button', { name: 'Open Session Release prep' })).toBeVisible();
  await page.getByRole('group', { name: 'Repositories' }).getByRole('button', { name: 'Pin pane' }).first().click();
  // Pinned panes keep their own name and show the repository beside it, as on desktop.
  await expect(pinned.getByRole('button', { name: /^scrub Sentry request bodies/ })).toContainText('pane');
  await pinned.getByRole('button', { name: 'Open Session Release prep' }).click();
  await expect(page.getByRole('tab', { name: 'Claude', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('a phone opens a Session by tapping its icon, not only its name', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openConnectedRemotePwa(page, { orchestrationSessionNames: ['Release prep'] });

  await page.getByRole('button', { name: 'Open remote panes' }).click();
  const row = page.getByRole('group', { name: 'Sessions' }).getByRole('button', { name: 'Open Session Release prep' });
  const box = await row.locator('xpath=..').boundingBox();
  if (!box) throw new Error('Session row has no box');
  // The leading chat icon of a Session without Panes, at the row's left edge.
  await page.mouse.click(box.x + 20, box.y + box.height / 2);
  await expect(page.getByRole('tab', { name: 'Claude', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('a phone shows that a Session has a question waiting, before and after its list opens', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openConnectedRemotePwa(page, { orchestrationSessionNames: ['Release prep', 'Billing'] });
  await expect(page.getByRole('button', { name: 'Open remote panes', exact: true })).toBeVisible();

  const asked = { id: 'q-1', ui: 'approve', title: 'Ship the release?', state: 'waiting', createdAt: 1 };
  const session = { id: '__orchestration_session_mock-0__', name: 'Release prep', paneId: '__orchestration_session_mock-0__' };
  const items = [
    { ...asked, source: { name: 'Release prep', agent: 'Claude', session } },
    // From a Pane in no Session: no Session's row shows it, so the button doesn't count it.
    { ...asked, id: 'q-2', source: { name: 'docs', agent: 'Claude' } },
  ];
  await page.route('http://anim-pane.test/**', async route => {
    if (route.request().postDataJSON()?.channel !== 'notify:remote-snapshot') { await route.fallback(); return; }
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, result: { machine: 'studio', epoch: 'e-1', revision: 1, enabled: true, items, queue: items.map(item => item.id), hidden: [] } }),
    });
  });
  await emitRemoteHostEvent(page, 'notify:shared-changed');

  await page.getByRole('button', { name: 'Open remote panes, 1 approval waiting' }).click();
  const sessions = page.getByRole('group', { name: 'Sessions' });
  await expect(sessions.getByLabel('1 approval waiting', { exact: true })).toHaveCount(1);
  await expect(sessions.getByRole('button', { name: 'Open Session Release prep' }).locator('xpath=..').getByLabel('1 approval waiting', { exact: true })).toBeVisible();
});

const archiveSession = async (page: Page, name: string) => {
  await page.getByRole('button', { name: `More actions for ${name}` }).click();
  await page.getByRole('menuitem', { name: 'Archive Session' }).click();
};

test('a pane opens on the host\'s active tab only when the phone can show it, with desktop-only tabs last', async ({ page }) => {
  await openConnectedRemotePwa(page, {
    panelTitles: ['Notes', 'claude', 'Explorer', 'shell'],
    panelTypes: ['notes', 'terminal', 'explorer', 'terminal'],
    activePanelIndex: 0,
  });
  await expect(page.getByRole('tab')).toHaveText(['claude', 'Explorer', 'shell', 'Notes']);
  await expect(page.getByRole('tab', { name: 'claude', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('the Diff tab shows the branch\'s changes read-only, each file opening to its patch', async ({ page }) => {
  await openConnectedRemotePwa(page, {
    panelTitles: ['claude', 'Diff'],
    panelTypes: ['terminal', 'diff'],
    activePanelIndex: 1,
  });
  await expect(page.getByRole('tab', { name: 'Diff', exact: true })).toHaveAttribute('aria-selected', 'true');
  const diff = page.getByTestId('remote-diff');
  await expect(diff).toContainText('1 file');
  await expect(diff).toContainText('vs main');
  await diff.getByRole('button', { name: /src\/app\.ts/ }).click();
  await expect(diff).toContainText('+const answer = 42;');
  await expect(diff).toContainText('-const answer = 41;');
  await expect(page.getByText('panels are visible in desktop Pane')).toHaveCount(0);

  // The file is still open after a look at another tab.
  await page.getByRole('tab', { name: 'claude', exact: true }).click();
  await expect(diff).toHaveCount(0);
  await page.getByRole('tab', { name: 'Diff', exact: true }).click();
  await expect(diff).toContainText('+const answer = 42;');
});

test('a phone\'s list of panes opens where it was scrolled to', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await openConnectedRemotePwa(page, { sessionNames: Array.from({ length: 30 }, (_, pane) => `pane-${pane}`) });
  const row = page.getByRole('dialog').getByRole('button', { name: /pane-25/ }).first();
  await page.getByRole('button', { name: 'Open remote panes' }).click();
  await row.scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: 'Close remote panes' }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: 'Open remote panes' }).click();
  await expect(row).toBeInViewport();
});

test('archiving a Session from its row menu asks first and can be undone from the toast', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openConnectedRemotePwa(page, { orchestrationSessionNames: ['Release prep'] });
  await page.getByRole('button', { name: 'Open remote panes' }).click();

  // Dismissing the confirm keeps the Session.
  page.once('dialog', dialog => { expect(dialog.message()).toBe('Archive Session "Release prep"? Its Panes are archived too, except ones with work in progress. Undo brings back only the Session.'); void dialog.dismiss(); });
  await archiveSession(page, 'Release prep');
  await expect(page.getByRole('group', { name: 'Sessions' }).getByRole('button', { name: 'Open Session Release prep' })).toBeVisible();

  page.once('dialog', dialog => void dialog.accept());
  await archiveSession(page, 'Release prep');
  await expect(page.getByRole('button', { name: 'Open Session Release prep' })).toHaveCount(0);
  await page.getByRole('status').filter({ hasText: 'Archived Release prep' }).getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('group', { name: 'Sessions' }).getByRole('button', { name: 'Open Session Release prep' })).toBeVisible();
});

test('reopening keeps the last host through an outage and Disconnect returns to the connect form', async ({ page }) => {
  await openConnectedRemotePwa(page);
  await reloadRemotePwa(page);
  await expect(page.getByRole('tablist', { name: 'Remote tool panels' })).toBeVisible();

  const health = 'http://anim-pane.test/remote/browser/health';
  await page.route(health, route => route.abort());
  await reloadRemotePwa(page);
  // Startup failure keeps the selected host and its bounded recovery cycle.
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
  await page.unroute(health);
  await expect(page.getByRole('tablist', { name: 'Remote tool panels' })).toBeVisible({ timeout: 25_000 });
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await reloadRemotePwa(page);
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
});

test('archived Sessions and panes are restored from the Archived section', async ({ page }) => {
  page.on('dialog', dialog => void dialog.accept());
  await openConnectedRemotePwa(page, { orchestrationSessionNames: ['Release prep'] });

  await archiveSession(page, 'Release prep');
  await expect(page.getByRole('button', { name: 'Open Session Release prep' })).toHaveCount(0);
  await page.getByRole('group', { name: 'Repositories' }).getByRole('button', { name: 'Archive pane' }).first().click();
  await expect(paneRow(page, 'scrub Sentry request bodies')).toHaveCount(0);

  await page.getByRole('button', { name: /^Archived/ }).click();
  await page.getByRole('button', { name: 'Restore Session Release prep' }).click();
  await expect(page.getByRole('group', { name: 'Sessions' }).getByRole('button', { name: 'Open Session Release prep' })).toBeVisible();
  await page.getByRole('button', { name: 'Restore scrub Sentry request bodies' }).click();

  await expect(page.getByRole('group', { name: 'Repositories' }).getByRole('button', { name: /^scrub Sentry request bodies/ })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Archived' })).toContainText('Nothing archived');
});

test('collapsed sections stay collapsed on this device after a reload', async ({ page }) => {
  await openConnectedRemotePwa(page);
  await page.getByRole('button', { name: 'Repositories', exact: true }).click();
  await expect(paneRow(page, 'scrub Sentry request bodies')).toBeHidden();

  await reloadRemotePwa(page);
  await expect(page.getByRole('button', { name: 'Repositories', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'Sessions', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(paneRow(page, 'scrub Sentry request bodies')).toBeHidden();
});

test('changes made on the host while the connection was down appear when it returns', async ({ page }) => {
  const host = await openConnectedRemotePwa(page, { orchestrationSessionNames: ['Release prep'] });
  await expect(paneRow(page, 'server-side funnel events')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open Session Release prep' })).toBeVisible();

  await dropRemoteConnection(page);
  // Events from these changes never reach the PWA: its stream is down.
  host.panes = host.panes.filter(pane => pane.name !== 'server-side funnel events');
  host.sessions[0].archived = true;
  await restoreRemoteConnection(page);

  await expect(paneRow(page, 'server-side funnel events')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open Session Release prep' })).toHaveCount(0);
});

test('Back past a Session still opening keeps the Pane it lands on', async ({ page }) => {
  await openConnectedRemotePwa(page, { orchestrationSessionNames: ['Release prep'] });
  const paneTab = page.getByRole('tab', { name: 'shell', exact: true });
  const sessionTab = page.getByRole('tab', { name: 'Claude', exact: true });
  // SAFETY: the PWA writes its history entries as `{ paneRemote: { view } }`.
  const historyView = () => page.evaluate(() => (window.history.state as { paneRemote?: { view: string | null } } | null)?.paneRemote?.view);
  const back = () => page.evaluate(() => new Promise<void>(resolve => {
    window.addEventListener('popstate', () => resolve(), { once: true });
    window.history.back();
  }));

  // History: Pane A, Session S, Pane A.
  await expect(paneTab).toBeVisible();
  await page.getByRole('button', { name: 'Open Session Release prep' }).click();
  await expect(sessionTab).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('group', { name: 'Repositories' }).getByRole('button', { name: /^scrub Sentry request bodies/ }).click();
  await expect(paneTab).toBeVisible();
  await expect.poll(historyView).toBe('pane:anim-remote-0');

  // Hold Session S's next open until both Backs have landed.
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('http://anim-pane.test/**', async (route) => {
    if (route.request().postData()?.includes('"orchestration-sessions:get"')) await held;
    await route.fallback();
  });
  const sessionOpened = page.waitForResponse(response => response.request().postData()?.includes('"orchestration-sessions:get"') ?? false);

  await back();
  await back();
  release();
  await sessionOpened;
  await page.waitForTimeout(300);

  await expect(paneTab).toBeVisible();
  await expect(sessionTab).toHaveCount(0);
  expect(await historyView()).toBe('pane:anim-remote-0');
});

test('a Session shows its recorded blockers on its row and above its chat', async ({ page }) => {
  const host = await openConnectedRemotePwa(page, { orchestrationSessionNames: ['Release prep'] });
  host.sessions[0].blockers = ['Waiting on the signing certificate'];
  await page.getByRole('button', { name: 'Refresh remote sessions' }).click();

  const row = page.getByRole('group', { name: 'Sessions' }).getByRole('button', { name: 'Open Session Release prep' });
  await expect(row).toContainText('Blocked: Waiting on the signing certificate');
  await row.click();
  await expect(page.getByRole('region', { name: 'Blockers' })).toContainText('Waiting on the signing certificate');
});

/** Gives each mock Session one Pane, so its row has a chevron and nested Pane rows. */
async function openWithSessionPanes(page: Page) {
  const host = await openConnectedRemotePwa(page, { orchestrationSessionNames: ['Release prep', 'Billing fix'] });
  host.sessions[0].associations = [{ paneId: 'anim-remote-1', panelIds: [], attachedAt: new Date(0).toISOString() }];
  host.sessions[1].associations = [{ paneId: 'anim-remote-2', panelIds: [], attachedAt: new Date(0).toISOString() }];
  await page.getByRole('button', { name: 'Refresh remote sessions' }).click();
  return host;
}

const sessionsGroup = (page: Page) => page.getByRole('group', { name: 'Sessions' });
const sessionToggle = (page: Page, name: string) => sessionsGroup(page).getByRole('button', { name: new RegExp(`^(Show|Hide) panes in ${name}$`) });

test('Sessions start collapsed and this device remembers which ones were opened', async ({ page }) => {
  await openWithSessionPanes(page);
  const releaseToggle = sessionToggle(page, 'Release prep');
  const billingToggle = sessionToggle(page, 'Billing fix');

  await expect(releaseToggle).toHaveAccessibleName('Show panes in Release prep');
  await expect(releaseToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(billingToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(sessionsGroup(page).getByRole('button', { name: /^server-side funnel events/ })).toBeHidden();
  await expect(sessionsGroup(page).getByRole('button', { name: /^sms opt-in consent at signup/ })).toBeHidden();

  // Opening a Session does not expand it; only the chevron does.
  await sessionsGroup(page).getByRole('button', { name: 'Open Session Release prep' }).click();
  await expect(page.getByRole('tab', { name: 'Claude', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(releaseToggle).toHaveAttribute('aria-expanded', 'false');

  await releaseToggle.click();
  await expect(releaseToggle).toHaveAccessibleName('Hide panes in Release prep');
  await expect(releaseToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(sessionsGroup(page).getByRole('button', { name: /^server-side funnel events/ })).toBeVisible();

  await reloadRemotePwa(page);
  await expect(releaseToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(sessionsGroup(page).getByRole('button', { name: /^server-side funnel events/ })).toBeVisible();
  await expect(billingToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(sessionsGroup(page).getByRole('button', { name: /^sms opt-in consent at signup/ })).toBeHidden();
  // Stored per host, by Session id alone.
  expect(await page.evaluate(() => window.localStorage.getItem('pane.remotePwa.expandedSessions@anim-host')))
    .toBe(JSON.stringify(['__orchestration_session_mock-0__']));

  // Pinning the Session shows it open under Pinned too.
  await page.getByRole('button', { name: 'Pin Session Release prep' }).click();
  await expect(page.getByRole('group', { name: 'Pinned' }).getByRole('button', { name: 'Hide panes in Release prep' })).toHaveAttribute('aria-expanded', 'true');
});

test('another host\'s opened Sessions do not open this host\'s', async ({ page }) => {
  // The mock serves one host, so this stands in for switching hosts: the other host's choice is stored under its own key.
  await page.addInitScript(() => {
    window.localStorage.setItem('pane.remotePwa.expandedSessions@other-host', JSON.stringify(['__orchestration_session_mock-0__']));
  });
  await openWithSessionPanes(page);
  await expect(sessionToggle(page, 'Release prep')).toHaveAttribute('aria-expanded', 'false');
});

test('the Session toggle still works for the visit when storage is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    const { getItem, setItem } = Storage.prototype;
    Storage.prototype.getItem = function (key: string) {
      if (key.startsWith('pane.remotePwa.expandedSessions')) throw new DOMException('Storage disabled', 'SecurityError');
      return getItem.call(this, key);
    };
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith('pane.remotePwa.expandedSessions')) throw new DOMException('Storage disabled', 'SecurityError');
      setItem.call(this, key, value);
    };
  });
  await openWithSessionPanes(page);
  const releaseToggle = sessionToggle(page, 'Release prep');
  await expect(releaseToggle).toHaveAttribute('aria-expanded', 'false');
  await releaseToggle.click();
  await expect(releaseToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(sessionsGroup(page).getByRole('button', { name: /^server-side funnel events/ })).toBeVisible();
  await releaseToggle.click();
  await expect(releaseToggle).toHaveAttribute('aria-expanded', 'false');
});

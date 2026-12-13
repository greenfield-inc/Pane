import { expect, test, type Page } from '@playwright/test';
import type { NotifyCommand, NotifyItem, NotifySnapshot } from '../shared/types/notify';
import type { JsonObject, JsonValue } from '../shared/validation/boundaryDecoder';
import type { MachineState } from '../shared/types/machineConnections';
import { installElectronApiMock, gotoApp } from './electronApiMock';
import { notifyFixture, secretFixture } from './fixtures/notifySnapshot';
import type { PaneSecretsOverview, PaneSecretSummary } from '../shared/types/paneSecrets';

const project = {
  id: 1,
  name: 'bloom-mono',
  path: '/tmp/bloom-mono',
  active: true,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const pane = (id: string, name: string) => ({
  id,
  name,
  projectId: 1,
  worktreePath: `/tmp/${name}`,
  prompt: '',
  status: 'stopped',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastActivity: '2026-01-01T00:00:00.000Z',
  output: [],
  jsonMessages: [],
  permissionMode: 'ignore',
  toolType: 'none',
  archived: false,
  isHidden: false,
  isFavorite: false,
});

interface NotifyMock {
  getNotifyCommands(): NotifyCommand[];
  getConfigUpdates(): JsonObject[];
  emitNotifySnapshot(snapshot: NotifySnapshot): void;
  emitNotifyNavigate(target: 'inbox' | 'settings' | { approval: string }): void;
}

async function boot(
  page: Page,
  snapshot: NotifySnapshot = notifyFixture(),
  initialConfig: JsonObject = {},
  paneSecrets?: Partial<PaneSecretsOverview>,
  initialPanels: JsonObject[] = [],
  initialLayout: JsonObject | null = null,
  machineConnections?: { machines: MachineState[]; reads: Record<string, Record<string, JsonValue>> },
) {
  await installElectronApiMock(page, {
    machineConnections,
    initialConfig,
    paneSecrets,
    initialPanels,
    initialLayout,
    rememberPaneLayouts: initialLayout !== null,
    initialProjects: [project],
    initialSessions: [pane('pane-auth', 'auth-refactor'), pane('pane-billing', 'billing-migration'), pane('pane-sms', 'sms-retry')],
    initialUiState: { expandedProjects: [1], repositoriesSectionExpanded: true },
    notifySnapshot: snapshot,
  });
  await gotoApp(page);
  await expect(page.getByTestId('sidebar').first()).toBeVisible({ timeout: 30_000 });
}

type MockWindow = typeof window & { __paneTestElectronMock: NotifyMock };

// SAFETY: installElectronApiMock installs these test-only IPC controls on the page.
const commands = (page: Page) => page.evaluate(() => (window as MockWindow).__paneTestElectronMock.getNotifyCommands());
// SAFETY: installElectronApiMock installs these test-only IPC controls on the page.
const configUpdates = (page: Page) => page.evaluate(() => (window as MockWindow).__paneTestElectronMock.getConfigUpdates());

test.describe('Approvals in the main window', () => {
  test('the sidebar row counts what waits, Panes and Sessions say Waiting, and nothing covers the work', async ({ page }) => {
    // Main says the strip would show inside Pane: Approvals draws no strip or docked card there.
    await boot(page, { ...notifyFixture(), stripSurface: 'pane' });
    const badge = page.getByTestId('approvals-nav');
    await expect(badge).toHaveAccessibleName('Approvals, 3 waiting');
    await expect(badge).toContainText('3');
    // The row sits in the sidebar's top list, below Loops (below Autopilot when it is on); the title bar keeps only the machine pill.
    await expect(page.locator('[data-testid="loops-nav"] + [data-testid="approvals-nav"]')).toHaveCount(1);
    await expect(page.getByTestId('notify-nav')).toHaveCount(0);
    await expect(page.getByTestId('notify-in-pane-strip')).toHaveCount(0);
    await expect(page.getByTestId('notify-dock')).toHaveCount(0);

    const row = (name: string) => page.locator('.group\\/session', { hasText: name });
    await expect(row('auth-refactor')).toContainText('Waiting');
    await expect(row('billing-migration')).toContainText('Waiting');
    await expect(row('sms-retry')).not.toContainText('Waiting');
  });

  test('Approvals groups by Session by default, opens the selected item in the column beside the list, and answers it', async ({ page }) => {
    await boot(page);
    await page.getByTestId('approvals-nav').click();
    const queue = page.getByTestId('approvals-queue');
    await expect(queue.getByRole('heading', { name: 'Approvals' })).toBeVisible();
    await expect(queue.getByRole('tab', { name: 'Waiting 3' })).toHaveAttribute('aria-selected', 'true');
    // By Session until the person picks another sort.
    await expect(queue.getByTestId('approvals-group')).toHaveText([/Launch\s*1/, /Not in a Session\s*2/]);
    await queue.getByTestId('approvals-sort').click();
    const bySession = page.getByRole('menuitemradio', { name: 'By Session' });
    await expect(bySession).toHaveAttribute('aria-checked', 'true');
    await bySession.click();

    // The first waiting item opens in the column beside the list (P4); the list stays compact rows.
    await expect(queue.getByTestId('approvals-selected')).toHaveCount(0);
    const column = page.getByTestId('approval-column');
    await expect(column.getByTestId('approval-title')).toHaveText('Which session store should the refactor use?');
    await expect(column.getByTestId('approval-pager')).toHaveText('1 of 3');
    // Decide first, then Explainer, each reference, and the chat where it was asked (D-224).
    await expect(column.getByTestId('approval-tab')).toHaveText(['Decide', 'Explainer', 'plan.html', 'PR #812', "auth-refactor's tab"]);
    // Nothing starts picked, recommended or not, and Send waits for a pick (D-385).
    await expect(column.locator('[role="radio"][aria-checked="true"]')).toHaveCount(0);
    await expect(column.getByTestId('approval-send')).toBeDisabled();
    if (process.env.PANE_VERIFY_DIR) await column.screenshot({ path: `${process.env.PANE_VERIFY_DIR}/approval-column-open.png` });
    await column.getByRole('radio', { name: /Keep Redis/ }).click();
    // The person's own pick survives paging away and back.
    await queue.getByTestId('approvals-row').filter({ hasText: 'Apply migration 0042' }).click();
    await expect(column.getByTestId('approval-title')).toHaveText('Apply migration 0042 to staging?');
    await expect(column.locator('[role="radio"][aria-checked="true"]')).toHaveCount(0);
    await queue.getByTestId('approvals-row').filter({ hasText: 'Which session store' }).click();
    await expect(column.getByRole('radio', { name: /Keep Redis/ })).toHaveAttribute('aria-checked', 'true');
    if (process.env.PANE_VERIFY_DIR) await column.screenshot({ path: `${process.env.PANE_VERIFY_DIR}/approval-column-restored.png` });
    await column.getByTestId('approval-send').click();

    await queue.getByTestId('approvals-row').filter({ hasText: 'Apply migration 0042' }).click();
    await expect(column.getByTestId('approval-title')).toHaveText('Apply migration 0042 to staging?');
    await column.getByRole('radio', { name: /Approve/ }).click();
    await column.getByTestId('approval-send').click();
    await expect.poll(() => commands(page)).toEqual([
      { type: 'answer', id: 'q-options', answer: { picks: ['Keep Redis'] }, version: 1 },
      { type: 'answer', id: 'q-approve', answer: { picks: ['Approve'] }, version: 1 },
    ]);

    await queue.getByRole('tab', { name: /Done today/ }).click();
    const rows = queue.getByTestId('approvals-row');
    await expect(rows.filter({ hasText: 'Retry backoff' })).toContainText('→ Exponential');
    await expect(rows.filter({ hasText: 'Lint rule question' })).toContainText('Expired');
    await expect(rows.filter({ hasText: 'PR #812 checks passed' })).toContainText('Update');
  });

  test('Dismiss opens the next approval without answering this one, which stays in the list (T-88)', async ({ page }, testInfo) => {
    await boot(page);
    await page.getByTestId('approvals-nav').click();
    const queue = page.getByTestId('approvals-queue');
    const column = page.getByTestId('approval-column');
    await expect(column.getByTestId('approval-title')).toHaveText('Which session store should the refactor use?');
    const dismiss = column.getByRole('button', { name: 'Dismiss' });
    await expect(dismiss).toBeVisible();
    await expect(dismiss).toHaveText('Dismiss');
    await dismiss.click();

    // Nothing answered: it only leaves the floating strip, and the next approval down the list opens.
    await expect(column.getByTestId('approval-title')).toHaveText('Apply migration 0042 to staging?');
    await expect.poll(() => commands(page)).toEqual([{ type: 'dismiss', id: 'q-options' }]);
    await page.screenshot({ path: testInfo.outputPath('t88-07-page-next-after-dismiss.png') });
    await expect(queue.getByRole('tab', { name: 'Waiting 3' })).toHaveAttribute('aria-selected', 'true');
    await expect(queue.getByTestId('approvals-row').filter({ hasText: 'Which session store' })).toHaveCount(1);

    // Picking a row opens it again.
    await queue.getByTestId('approvals-row').filter({ hasText: 'Which session store' }).click();
    await expect(column.getByTestId('approval-title')).toHaveText('Which session store should the refactor use?');
  });

  test('Dismiss with the keyboard opens the next approval with focus inside it (T-88)', async ({ page }) => {
    await boot(page);
    await page.getByTestId('approvals-nav').click();
    const column = page.getByTestId('approval-column');
    await expect(column.getByTestId('approval-title')).toHaveText('Which session store should the refactor use?');
    await column.getByRole('button', { name: 'Dismiss' }).focus();
    await page.keyboard.press('Enter');
    await expect(column.getByTestId('approval-title')).toHaveText('Apply migration 0042 to staging?');
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="approval-column"]')))).toBe(true);
  });

  test("an Autopilot answer is overridden with a pick and Send, and its notes don't hide Send behind Details", async ({ page }) => {
    const fixture = notifyFixture();
    const [options] = fixture.items;
    await boot(page, {
      ...fixture,
      items: [...fixture.items, { ...options, id: 'q-overridable', title: 'Which cache should staging use?', state: 'answered', answerSummary: 'Postgres table', answeredBy: { by: 'autopilot', because: 'D-22' } }],
    });
    await page.getByTestId('approvals-nav').click();
    const queue = page.getByTestId('approvals-queue');
    await queue.getByRole('tab', { name: /Done today/ }).click();
    await queue.getByTestId('approvals-row').filter({ hasText: 'Which cache should staging use?' }).click();
    const selected = page.getByTestId('approval-column');
    await selected.getByRole('button', { name: 'Override' }).click();
    await expect(selected.getByRole('button', { name: 'Details' })).toHaveCount(0);
    await expect(selected.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await selected.getByRole('button', { name: /Keep Redis/ }).click();
    expect((await commands(page)).filter(command => command.type === 'override')).toEqual([]);
    await selected.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => commands(page)).toContainEqual({ type: 'override', id: 'q-overridable', answer: { choice: 'Keep Redis' } });
  });

  test('an option that needs words opens its own box, and what is unsent survives a reload', async ({ page }) => {
    const fixture = notifyFixture();
    const change = { ...fixture, items: fixture.items.map(item => item.id === 'q-options' ? { ...item, choices: [...(item.choices ?? []), { label: 'Change something', needsText: true }, { label: 'Ask someone else', needsText: true }] } : item) };
    await boot(page, change);
    await page.getByTestId('approvals-nav').click();
    const column = page.getByTestId('approval-column');
    await expect(column.getByTestId('approval-option-words')).toHaveCount(0);
    await column.getByRole('radio', { name: /Change something/ }).click();
    const words = column.getByTestId('approval-option-words-text');
    await expect(words).toBeFocused();
    await expect(column.getByTestId('approval-send')).toBeDisabled();
    await expect(column.getByTestId('approval-option-send')).toBeDisabled();
    await words.fill('Use SQLite on the laptop build');
    await expect(column.getByTestId('approval-option-send')).toBeEnabled();
    expect(await commands(page)).toEqual([]);

    // Another option's box starts empty; the words stay with the option they were written for.
    await column.getByRole('radio', { name: /Ask someone else/ }).click();
    await expect(words).toHaveValue('');
    await expect(column.getByTestId('approval-option-send')).toBeDisabled();
    await column.getByRole('radio', { name: /Change something/ }).click();
    await expect(words).toHaveValue('Use SQLite on the laptop build');

    await page.reload();
    await page.getByTestId('approvals-nav').click();
    await expect(column.getByRole('radio', { name: /Change something/ })).toHaveAttribute('aria-checked', 'true');
    await expect(words).toHaveValue('Use SQLite on the laptop build');
    await column.getByTestId('approval-option-send').click();
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-options', answer: { picks: ['Change something'], text: 'Use SQLite on the laptop build' }, version: 1 }]);
  });

  test("a group's header holds its name, count and Archive all on one row", async ({ page }) => {
    await boot(page);
    await page.getByTestId('approvals-nav').click();
    const header = page.getByTestId('approvals-queue').getByTestId('approvals-group').filter({ hasText: 'Not in a Session' });
    await header.hover();
    await header.getByTestId('approvals-group-menu').click();
    await page.getByRole('menuitem', { name: 'Archive all' }).click();
    await expect(page.getByTestId('approvals-queue').getByTestId('approvals-row')).toHaveCount(1);
  });

  test('a worker item shows its Pane in the column\'s origin tab', async ({ page }) => {
    await boot(page);
    await page.getByTestId('approvals-nav').click();
    await page.getByTestId('approval-tab').filter({ hasText: "auth-refactor's tab" }).click();
    const beside = page.getByTestId('approvals-origin');
    await expect(beside).toContainText('Pane');
    await expect(beside).toContainText('auth-refactor');
  });

  const remoteApproval = () => {
    const fixture = notifyFixture();
    const [options] = fixture.items;
    const remote = { ...options, id: 'mini:q-remote', machineId: 'mini', machine: 'qa-mini', title: 'Approve the plan draft?', links: [{ label: 'Plan draft', path: '/work/bundle/plan.html' }] };
    const machines: MachineState[] = [
      { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
      { id: 'mini', label: 'qa-mini', kind: 'remote', status: 'online', offlineSince: null },
    ];
    return { snapshot: { ...fixture, items: [remote, ...fixture.items.slice(1)] }, machines };
  };

  test('another machine\'s approval opens its linked file here, "on <machine>"', async ({ page }) => {
    const { snapshot, machines } = remoteApproval();
    const plan = { kind: 'html', path: '/work/bundle/plan.html', html: '<!doctype html><body style="font:15px system-ui;padding:24px"><h1>Plan draft</h1><p>Served by qa-mini.</p></body>' };
    await boot(page, snapshot, {}, undefined, [], null, { machines, reads: { mini: { 'autopilot:read-doc': plan } } });
    await page.getByTestId('approvals-nav').click();
    const column = page.getByTestId('approval-column');
    await expect(column.getByTestId('approval-title')).toHaveText('Approve the plan draft?');
    await column.getByTestId('approval-tab').filter({ hasText: 'Plan draft' }).click();
    const file = column.getByTestId('approval-machine-file');
    await expect(file).toContainText('Plan draft· on qa-mini');
    await expect(file.getByTestId('approvals-machine-page')).toHaveAttribute('srcdoc', /Served by qa-mini/);
    await expect(column).not.toContainText('open it there');
  });

  /** Q-1 in this card's own Session, in another Session, and on a saved machine (T-56). */
  const sharedQ1 = (withOwn: boolean) => {
    const fixture = notifyFixture();
    const [options] = fixture.items;
    const launch = options.source.session;
    const grain = { id: 'session-grain', name: 'Firecracker Grain', paneId: 'session-grain-pane' };
    const linking = { ...options, id: 'q-link', title: 'Q-2: Ship the refactor after the store change?', links: [{ label: 'Q-1', approval: 'Q-1' }] };
    const otherSession = { ...options, id: 'q-grain', title: 'Q-1: Merge the Grain fix first?', source: { ...options.source, paneId: 'pane-sms', panelId: 'panel-sms', name: 'sms-retry', session: grain }, links: [] };
    const otherMachine = { ...options, id: 'mini:q-1', machineId: 'mini', machine: 'qa-mini', title: 'Q-1: Turn on phone-number accounts?', source: { ...options.source, session: launch }, links: [] };
    const own = { ...options, id: 'q-own', title: 'Q-1: Which database for the session store?', links: [] };
    const machines: MachineState[] = [
      { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
      { id: 'mini', label: 'qa-mini', kind: 'remote', status: 'online', offlineSince: null },
    ];
    const items = [linking, otherSession, otherMachine, ...(withOwn ? [own] : [])];
    return { snapshot: { ...fixture, items }, machines };
  };

  for (const todosEnabled of [true, false]) {
    test(`a Q-1 link opens the linking card's own Q-1, not another Session's or machine's (To-dos ${todosEnabled ? 'on' : 'off'})`, async ({ page }) => {
      const { snapshot, machines } = sharedQ1(true);
      await boot(page, snapshot, { todosEnabled }, undefined, [], null, { machines, reads: {} });
      await page.getByTestId('approvals-nav').click();
      const column = page.getByTestId('approval-column');
      await page.getByTestId('approvals-queue').getByTestId('approvals-row').filter({ hasText: 'Q-2: Ship the refactor' }).click();
      await expect(column.getByTestId('approval-title')).toHaveText('Q-2: Ship the refactor after the store change?');
      await column.getByTestId('approval-tab').filter({ hasText: /^Q-1$/ }).click();
      await column.getByRole('button', { name: 'Open it here' }).click();
      await expect(column.getByTestId('approval-back')).toBeVisible();
      await expect(column.getByTestId('approval-title')).toHaveText('Q-1: Which database for the session store?');
      if (process.env.PANE_VERIFY_DIR) await column.screenshot({ path: `${process.env.PANE_VERIFY_DIR}/qn-link-own-${todosEnabled ? 'on' : 'off'}.png` });
    });
  }

  test("a Q-1 link says so when only another Session and another machine have a Q-1", async ({ page }) => {
    const { snapshot, machines } = sharedQ1(false);
    await boot(page, snapshot, {}, undefined, [], null, { machines, reads: {} });
    await page.getByTestId('approvals-nav').click();
    const column = page.getByTestId('approval-column');
    await page.getByTestId('approvals-queue').getByTestId('approvals-row').filter({ hasText: 'Q-2: Ship the refactor' }).click();
    await column.getByTestId('approval-tab').filter({ hasText: /^Q-1$/ }).click();
    await expect(column.getByTestId('approval-link-missing')).toContainText("Q-1 isn't here any more. Pane looks for Q-1 only among this Session's approvals");
    await expect(column.getByRole('button', { name: 'Open it here' })).toHaveCount(0);
    if (process.env.PANE_VERIFY_DIR) await column.screenshot({ path: `${process.env.PANE_VERIFY_DIR}/qn-link-missing.png` });
  });

  test('another machine\'s file says so with Retry when that machine doesn\'t answer, and Retry reads again', async ({ page }) => {
    const { snapshot, machines } = remoteApproval();
    // No document comes back: what an unreachable machine looks like to the column.
    await boot(page, snapshot, {}, undefined, [], null, { machines, reads: { mini: { 'autopilot:read-doc': { success: false } } } });
    await page.getByTestId('approvals-nav').click();
    const column = page.getByTestId('approval-column');
    await column.getByTestId('approval-tab').filter({ hasText: 'Plan draft' }).click();
    await expect(column.getByTestId('approvals-doc-failed')).toContainText("Couldn't reach qa-mini");
    // SAFETY: installElectronApiMock installs these test-only IPC controls on the page.
    const docReads = () => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: { getMachineReads(): Array<{ machineId: string; channel: string }> } })
      .__paneTestElectronMock.getMachineReads().filter((read) => read.channel === 'autopilot:read-doc'));
    const before = (await docReads()).length;
    expect(before).toBeGreaterThan(0);
    await column.getByTestId('approvals-doc-retry').click();
    // Retry asks the same machine again.
    await expect.poll(async () => (await docReads()).length).toBeGreaterThan(before);
    expect((await docReads()).every((read) => read.machineId === 'mini')).toBe(true);
    await expect(column.getByTestId('approvals-doc-failed')).toContainText("Couldn't reach qa-mini");
  });

  test("a worker item shows its Pane on the asking tab, not the tab the Pane last showed", async ({ page }) => {
    const tab = (id: string, title: string, active: boolean) => ({
      id, sessionId: 'pane-auth', type: 'logs', title,
      state: { isActive: active, hasBeenViewed: true },
      metadata: { createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:00:00.000Z', position: active ? 1 : 0 },
    });
    // panel-auth asked (the fixture's source); panel-other is the tab this Pane remembers as shown.
    const remembered = { version: 1, root: { type: 'group', id: 'g1', panelIds: ['panel-auth', 'panel-other'], activePanelId: 'panel-other' }, focusedGroupId: 'g1' };
    await boot(page, notifyFixture(), {}, undefined, [tab('panel-auth', 'Asking tab', false), tab('panel-other', 'Other tab', true)], remembered);
    // Visit the Pane and leave it on the other tab, so this desktop remembers that tab.
    await page.locator('.group\\/session', { hasText: 'auth-refactor' }).first().click();
    await page.getByRole('tab', { name: /Other tab/ }).click();
    await expect(page.getByRole('tab', { name: /Other tab/ })).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: 'Home' }).first().click();

    await page.getByTestId('approvals-nav').click();
    await page.getByTestId('approval-tab').filter({ hasText: "auth-refactor's tab" }).click();
    const beside = page.getByTestId('approvals-origin');
    await expect(beside.getByRole('tab', { name: /Asking tab/ })).toHaveAttribute('aria-selected', 'true');
  });

  test('a suggestion fills the one reply box and waits for Send; typed text goes as a reply', async ({ page }) => {
    await boot(page);
    await page.getByTestId('approvals-nav').click();
    await page.getByTestId('approvals-row').filter({ hasText: 'release headline' }).click();
    const column = page.getByTestId('approval-column');
    await column.getByRole('button', { name: /Notify is here/ }).click();
    const field = column.getByTestId('approval-reply-box');
    await expect(field).toHaveValue('Notify is here');
    expect(await commands(page)).toEqual([]);

    await field.press('End');
    await field.pressSequentially(' in 2.5');
    await column.getByTestId('approval-send').click();
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-ask', answer: { picks: [], text: 'Notify is here in 2.5' }, version: 1 }]);
  });

  test('says nothing waits in one line, and main can open it', async ({ page }) => {
    const empty = { ...notifyFixture(), items: [], queue: [], strip: null, stripSurface: null };
    await boot(page, empty);
    await expect(page.getByTestId('approvals-nav')).toHaveAccessibleName('Approvals');
    await expect(page.getByTestId('approvals-nav')).toHaveText('Approvals');
    // SAFETY: installElectronApiMock installs these test-only IPC controls on the page.
    await page.evaluate(() => (window as MockWindow).__paneTestElectronMock.emitNotifyNavigate('inbox'));
    await expect(page.getByTestId('notify-empty')).toHaveText('Nothing is waiting on you.');
  });

  test('the Approvals row clicked again returns to the view you left', async ({ page }) => {
    await boot(page);
    await page.getByRole('button', { name: 'Loops' }).first().click();
    await page.getByTestId('approvals-nav').click();
    await expect(page.getByTestId('approvals-queue')).toBeVisible();
    await expect(page.getByTestId('approvals-nav')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('approvals-nav').click();
    await expect(page.getByTestId('approvals-queue')).toHaveCount(0);
    await expect(page.getByTestId('approvals-nav')).toHaveAttribute('aria-pressed', 'false');
  });

  test('F-15: words typed while Send is pending stay in the box once the send is accepted; only what was sent is cleared', async ({ page }) => {
    const snapshot = notifyFixture();
    snapshot.items = snapshot.items.filter(item => item.id === 'q-options');
    snapshot.queue = ['q-options'];
    await boot(page, snapshot);
    await page.getByTestId('approvals-nav').click();
    const column = page.getByTestId('approval-column');
    const reply = column.getByTestId('approval-reply-box');
    await reply.fill('Send only the first sentence.');
    // A slow Send: main takes the command and answers only when the test says so.
    await page.evaluate(() => {
      // SAFETY: test-only fields this test sets on the page's window, read back below.
      const held = window as typeof window & { heldCommand?: unknown; acceptSend?: () => void };
      window.electronAPI.notify.run = async (command) => {
        held.heldCommand = command;
        await new Promise<void>(resolve => { held.acceptSend = resolve; });
      };
    });
    await column.getByTestId('approval-send').click();
    await expect(column.getByTestId('approval-send')).toBeDisabled();
    await reply.fill('These words were never sent.');
    // SAFETY: heldCommand is set by the held notify.run above.
    expect(await page.evaluate(() => (window as typeof window & { heldCommand?: unknown }).heldCommand)).toMatchObject({ type: 'answer', answer: { text: 'Send only the first sentence.' } });
    // SAFETY: acceptSend is set by the held notify.run above.
    await page.evaluate(() => (window as typeof window & { acceptSend?: () => void }).acceptSend?.());
    await expect(reply).toHaveValue('These words were never sent.');
    await expect(column.getByTestId('approval-send')).toBeEnabled();
  });

  test('F-15: with nothing changed while Send was pending, an accepted send clears the box', async ({ page }) => {
    const snapshot = notifyFixture();
    snapshot.items = snapshot.items.filter(item => item.id === 'q-options');
    snapshot.queue = ['q-options'];
    await boot(page, snapshot);
    await page.getByTestId('approvals-nav').click();
    const column = page.getByTestId('approval-column');
    const reply = column.getByTestId('approval-reply-box');
    await reply.fill('Keep Redis, but only for now.');
    await column.getByTestId('approval-send').click();
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-options', answer: { picks: [''], text: 'Keep Redis, but only for now.' }, version: 1 }]);
    // Nothing else waits, so Approvals goes back to where you were (T-156); opened again, the box is empty.
    await expect(page.getByTestId('approval-sent-toast')).toBeVisible();
    await expect(page.getByTestId('approvals-queue')).toHaveCount(0);
    await page.getByTestId('approvals-nav').click();
    await page.getByTestId('approvals-queue').getByTestId('approvals-row').filter({ hasText: 'Which session store' }).click();
    await expect(reply).toHaveValue('');
  });
});

test.describe('Approvals newest first, one after another (T-88)', () => {
  // SAFETY: installElectronApiMock installs these test-only IPC controls on the page.
  const emit = (page: Page, snapshot: NotifySnapshot) => page.evaluate((next) => (window as MockWindow).__paneTestElectronMock.emitNotifySnapshot(next), snapshot);
  const focusInColumn = (page: Page) => page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="approval-column"]')));

  test('lists the newest first, and the keyboard answers one approval after another, then goes back (T-156)', async ({ page }, testInfo) => {
    const snapshot = notifyFixture();
    snapshot.items = snapshot.items.filter(item => item.state === 'waiting');
    snapshot.queue = snapshot.items.map(item => item.id);
    await page.addInitScript(() => localStorage.setItem('pane-approvals-sort', 'recent'));
    await boot(page, snapshot);
    await page.getByTestId('approvals-nav').click();
    const rows = page.getByTestId('approvals-queue').getByTestId('approvals-row');
    await expect(rows).toHaveCount(3);
    // Newest on top: asked 2, 6 and 11 minutes ago.
    await expect(rows.nth(0)).toContainText('Which session store should the refactor use?');
    await expect(rows.nth(1)).toContainText('Apply migration 0042 to staging?');
    await expect(rows.nth(2)).toContainText('What should the 2.5 release headline say?');
    const column = page.getByTestId('approval-column');
    await expect(column.getByTestId('approval-title')).toHaveText('Which session store should the refactor use?');
    await page.screenshot({ path: testInfo.outputPath('t88-01-page-newest-first.png') });

    // 2 picks the second option; ⌘↩ sends.
    await column.getByRole('radio', { name: /Postgres table/ }).focus();
    await page.keyboard.press('2');
    await expect(column.getByRole('radio', { name: /Keep Redis/ })).toHaveAttribute('aria-checked', 'true');
    await expect(column.getByRole('radio', { name: /Keep Redis/ })).toBeFocused();
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-options', answer: { picks: ['Keep Redis'] }, version: 1 }]);
    const [options, approve, ask] = snapshot.items;
    await emit(page, { ...snapshot, items: [{ ...options, state: 'sent', answerSummary: 'Keep Redis' }, approve, ask], queue: [approve.id, ask.id] });

    // The next one opens by itself, focus inside it, saying what was sent and how many are left.
    await expect(column.getByTestId('approval-title')).toHaveText('Apply migration 0042 to staging?');
    await expect(column.getByTestId('approval-sent-before')).toContainText('Sent “Keep Redis” to auth-refactor');
    await expect(column.getByTestId('approval-sent-before')).toContainText('2 left');
    await expect.poll(() => focusInColumn(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('t88-02-page-next-after-send.png') });

    await page.keyboard.press('1');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => commands(page)).toHaveLength(2);
    await emit(page, { ...snapshot, items: [{ ...options, state: 'answered', answerSummary: 'Keep Redis' }, { ...approve, state: 'sent', answerSummary: 'Approved' }, ask], queue: [ask.id] });

    // A free-text question: focus goes to the reply box, and digits typed there are text, not picks.
    await expect(column.getByTestId('approval-title')).toHaveText('What should the 2.5 release headline say?');
    await expect(column.getByTestId('approval-reply-box')).toBeFocused();
    await page.keyboard.type('Pane 2.5: answer 1 approval after another');
    await expect(column.getByTestId('approval-reply-box')).toHaveValue('Pane 2.5: answer 1 approval after another');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => commands(page)).toHaveLength(3);
    await emit(page, { ...snapshot, items: [{ ...options, state: 'answered' }, { ...approve, state: 'answered' }, { ...ask, state: 'sent', answerSummary: 'Pane 2.5: answer 1 approval after another' }], queue: [] });

    // None left: straight back to where you were, and a toast says what was sent to whom (T-156).
    await expect(page.getByTestId('approvals-queue')).toHaveCount(0);
    await expect(page.getByTestId('approval-sent-toast')).toContainText('Sent “Pane 2.5: answer 1 approval after another” to docs-changelog');
    await page.screenshot({ path: testInfo.outputPath('t156-03-page-back-with-toast.png') });
  });

  test('↩ picks the option with focus, and only ↩ on the picked one sends (D-13)', async ({ page }) => {
    await bootWaiting(page);
    const column = page.getByTestId('approval-column');
    const option = (name: RegExp) => column.getByRole('radio', { name });
    await option(/Postgres table/).focus();
    await page.keyboard.press('Enter');
    await expect(option(/Postgres table/)).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('j');
    await page.keyboard.press('Enter');
    await expect(option(/Keep Redis/)).toHaveAttribute('aria-checked', 'true');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-options', answer: { picks: ['Keep Redis'] }, version: 1 }]);
  });

  test('⇧↩ picks the recommended option, ↩ sends it and the next approval opens with focus kept (T-88)', async ({ page }, testInfo) => {
    const snapshot = await bootWaiting(page);
    const column = page.getByTestId('approval-column');
    await expect(column.getByTestId('approval-title')).toHaveText('Which session store should the refactor use?');
    await expect(column.getByTestId('approval-recommended')).toHaveText(/^Recommended · (⇧↩|Shift\+Enter) picks$/);
    await page.screenshot({ path: testInfo.outputPath('t88-shift-01-page-chip.png') });
    await column.getByRole('radio', { name: /Keep Redis/ }).focus();
    await page.keyboard.press('Shift+Enter');
    await expect(column.getByRole('radio', { name: /Postgres table/ })).toHaveAttribute('aria-checked', 'true');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-options', answer: { picks: ['Postgres table'] }, version: 1 }]);
    const [options, approve, ask] = snapshot.items;
    await emit(page, { ...snapshot, items: [{ ...options, state: 'sent', answerSummary: 'Postgres table' }, approve, ask], queue: [approve.id, ask.id] });
    await expect(column.getByTestId('approval-title')).toHaveText('Apply migration 0042 to staging?');
    await expect(column.getByTestId('approval-sent-before')).toContainText('Sent “Postgres table” to auth-refactor');
    await expect.poll(() => focusInColumn(page)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('t88-shift-02-page-next.png') });
    // Approve or Deny recommends neither, so ⇧↩ picks nothing and says so.
    await page.keyboard.press('Shift+Enter');
    await expect(column.getByTestId('approval-reply-hint')).toContainText('Nothing here is recommended');
    expect(await commands(page)).toHaveLength(1);
  });

  test('a held ↩ acts once: its repeats never send the pick or answer the next card (T-88)', async ({ page }) => {
    const snapshot = notifyFixture();
    const [options, approve, ask] = snapshot.items.filter(item => item.state === 'waiting');
    // The second card has a recommendation too, so a repeat could answer it.
    const second = { ...approve, ui: 'options' as const, choices: [{ label: 'Apply it', recommended: true }, { label: 'Wait for QA' }] };
    snapshot.items = [options, second, ask];
    snapshot.queue = snapshot.items.map(item => item.id);
    await page.addInitScript(() => localStorage.setItem('pane-approvals-sort', 'recent'));
    await boot(page, snapshot);
    await page.getByTestId('approvals-nav').click();
    const column = page.getByTestId('approval-column');
    await expect(column.getByTestId('approval-title')).toHaveText('Which session store should the refactor use?');
    await column.getByRole('radio', { name: /Keep Redis/ }).focus();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await expect(column.getByRole('radio', { name: /Keep Redis/ })).toHaveAttribute('aria-checked', 'true');
    expect(await commands(page)).toEqual([]);
    await page.keyboard.up('Enter');
    await page.keyboard.down('Enter');
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-options', answer: { picks: ['Keep Redis'] }, version: 1 }]);
    await emit(page, { ...snapshot, items: [{ ...options, state: 'sent', answerSummary: 'Keep Redis' }, second, ask], queue: [second.id, ask.id] });
    await expect(column.getByTestId('approval-title')).toHaveText('Apply migration 0042 to staging?');
    await expect.poll(() => focusInColumn(page)).toBe(true);
    // Still held: the key repeats on the card it moved on to, and nothing is sent.
    for (let at = 0; at < 3; at += 1) await page.keyboard.down('Enter');
    await page.waitForTimeout(300);
    expect(await commands(page)).toHaveLength(1);
    await expect(column.getByTestId('approval-title')).toHaveText('Apply migration 0042 to staging?');
    // Let go, then fresh presses pick and send.
    await page.keyboard.up('Enter');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.press('Enter');
    await expect.poll(() => commands(page)).toEqual([
      { type: 'answer', id: 'q-options', answer: { picks: ['Keep Redis'] }, version: 1 },
      { type: 'answer', id: 'q-approve', answer: { picks: ['Apply it'] }, version: 1 },
    ]);
  });

  /** The fixture's three waiting cards, with Most recent: q-options (2m), q-approve (6m), q-ask (11m). */
  async function bootWaiting(page: Page) {
    const snapshot = notifyFixture();
    snapshot.items = snapshot.items.filter(item => item.state === 'waiting');
    snapshot.queue = snapshot.items.map(item => item.id);
    await page.addInitScript(() => localStorage.setItem('pane-approvals-sort', 'recent'));
    await boot(page, snapshot);
    await page.getByTestId('approvals-nav').click();
    return snapshot;
  }

  /** Main takes the next command and answers only when the test calls `acceptSend`. */
  const holdNextCommand = (page: Page) => page.evaluate(() => {
    // SAFETY: test-only fields this test sets on the page's window.
    const held = window as typeof window & { acceptSend?: () => void };
    const run = window.electronAPI.notify.run;
    window.electronAPI.notify.run = async (command) => {
      window.electronAPI.notify.run = run;
      await new Promise<void>(resolve => { held.acceptSend = resolve; });
      return run(command);
    };
  });
  // SAFETY: acceptSend is set by holdNextCommand above.
  const acceptSend = (page: Page) => page.evaluate(() => (window as typeof window & { acceptSend?: () => void }).acceptSend?.());

  test('review M-1: two Dismisses in a row end all caught up, never back on the first card', async ({ page }) => {
    const snapshot = notifyFixture();
    snapshot.items = snapshot.items.filter(item => item.id === 'q-options' || item.id === 'q-approve');
    snapshot.queue = snapshot.items.map(item => item.id);
    await page.addInitScript(() => localStorage.setItem('pane-approvals-sort', 'recent'));
    await boot(page, snapshot);
    await page.getByTestId('approvals-nav').click();
    const column = page.getByTestId('approval-column');
    const [options, approve] = snapshot.items;
    await expect(column.getByTestId('approval-title')).toHaveText(options.title);
    await column.getByRole('button', { name: 'Dismiss' }).click();
    await expect(column.getByTestId('approval-title')).toHaveText(approve.title);
    // Main stamps the dismissal; the card still waits in Approvals.
    await emit(page, { ...snapshot, items: [{ ...options, dismissedAt: Date.now() }, approve] });
    await column.getByRole('button', { name: 'Dismiss' }).click();
    // Dismissing answers nothing: Approvals stays, with no card open.
    await expect(column).toHaveCount(0);
    await expect.poll(() => commands(page)).toEqual([{ type: 'dismiss', id: 'q-options' }, { type: 'dismiss', id: 'q-approve' }]);
    // Both still listed, to pick by hand.
    await expect(page.getByTestId('approvals-queue').getByTestId('approvals-row')).toHaveCount(2);
  });

  test('D-121: Close, with a reason or none, moves on from the last card to the one above it and from a middle card to the one below', async ({ page }) => {
    const snapshot = await bootWaiting(page);
    const [options, approve, ask] = snapshot.items;
    const column = page.getByTestId('approval-column');
    const rows = page.getByTestId('approvals-queue').getByTestId('approvals-row');
    const form = column.getByTestId('notify-close-form');
    const closed = (item: NotifyItem, reason = ''): NotifyItem => ({ ...item, state: 'expired', closed: { by: 'you', reason, at: Date.now() } });
    // The last card, 3 of 3, closed with a reason: the one above it opens, not the top one.
    await rows.nth(2).click();
    await expect(column.getByTestId('approval-pager')).toHaveText('3 of 3');
    await column.getByTestId('approval-close-item').click();
    await form.getByRole('textbox').fill('handled it myself');
    await form.getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(() => commands(page)).toEqual([{ type: 'close', id: 'q-ask', reason: 'handled it myself' }]);
    await emit(page, { ...snapshot, items: [options, approve, closed(ask, 'handled it myself')], queue: [options.id, approve.id] });
    await expect(column.getByTestId('approval-title')).toHaveText(approve.title);
    await expect(column.getByTestId('approval-pager')).toHaveText('2 of 2');
    await expect(column.getByTestId('approval-sent-before')).toHaveCount(0);

    // A middle card closed with no reason: the one below it opens.
    const fresh: NotifyItem = { ...options, id: 'q-fresh', title: 'Q-14: Rename the export job?', createdAt: Date.now() };
    await emit(page, { ...snapshot, items: [fresh, options, approve, closed(ask)], queue: [fresh.id, options.id, approve.id] });
    await rows.nth(1).click();
    await expect(column.getByTestId('approval-pager')).toHaveText('2 of 3');
    await expect(column.getByTestId('approval-title')).toHaveText(options.title);
    await column.getByTestId('approval-close-item').click();
    await form.getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(() => commands(page)).toHaveLength(2);
    expect((await commands(page))[1]).toEqual({ type: 'close', id: 'q-options' });
    await emit(page, { ...snapshot, items: [fresh, closed(options), approve, closed(ask)], queue: [fresh.id, approve.id] });
    await expect(column.getByTestId('approval-title')).toHaveText(approve.title);
    await expect(column.getByTestId('approval-pager')).toHaveText('2 of 2');
  });

  test('D-121: a refused Close keeps the card, its form and the reason typed', async ({ page }) => {
    const snapshot = await bootWaiting(page);
    const [options] = snapshot.items;
    const column = page.getByTestId('approval-column');
    await page.evaluate(() => {
      const run = window.electronAPI.notify.run;
      window.electronAPI.notify.run = async (command) => {
        window.electronAPI.notify.run = run;
        if (command.type === 'close') throw new Error('The machine went offline.');
        return run(command);
      };
    });
    await column.getByTestId('approval-close-item').click();
    const form = column.getByTestId('notify-close-form');
    await form.getByRole('textbox').fill('handled it myself');
    await form.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Could not close this approval' })).toBeVisible();
    await page.getByRole('button', { name: 'Close modal' }).click();
    await expect(column.getByTestId('approval-title')).toHaveText(options.title);
    await expect(form.getByRole('textbox')).toHaveValue('handled it myself');
  });

  test('D-121: a plain card’s own Close (a secret request, the last card) moves on to the card above it', async ({ page }) => {
    const base = secretFixture();
    const secret = { ...base.items[0], createdAt: Date.now() - 30 * 60_000 };
    const waiting = base.items.slice(1).filter(item => item.state === 'waiting');
    const snapshot: NotifySnapshot = { ...base, items: [...waiting, secret], queue: [...waiting.map(item => item.id), secret.id], strip: null };
    await page.addInitScript(() => localStorage.setItem('pane-approvals-sort', 'recent'));
    await boot(page, snapshot);
    await page.getByTestId('approvals-nav').click();
    const column = page.getByTestId('approval-column');
    const rows = page.getByTestId('approvals-queue').getByTestId('approvals-row');
    await rows.nth(3).click();
    await expect(column.getByTestId('approval-pager')).toHaveText('4 of 4');
    await column.getByTestId('notify-close').click();
    await column.getByTestId('notify-close-form').getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(() => commands(page)).toEqual([{ type: 'close', id: 'q-secret' }]);
    await emit(page, { ...snapshot, items: [...waiting, { ...secret, state: 'expired', closed: { by: 'you', reason: '', at: Date.now() } }], queue: waiting.map(item => item.id) });
    await expect(column.getByTestId('approval-pager')).toHaveText('3 of 3');
    await expect(column.getByTestId('approval-title')).toHaveText(waiting[2].title);
  });

  test('review M-1: a refused Dismiss leaves the card open to try again', async ({ page }) => {
    await bootWaiting(page);
    const column = page.getByTestId('approval-column');
    await page.evaluate(() => {
      const run = window.electronAPI.notify.run;
      window.electronAPI.notify.run = async (command) => {
        if (command.type === 'dismiss') throw new Error('The machine went offline.');
        return run(command);
      };
    });
    await column.getByRole('button', { name: 'Dismiss' }).click();
    await page.waitForTimeout(500);
    await expect(column.getByTestId('approval-title')).toHaveText('Which session store should the refactor use?');
  });

  test('T-156: the last Send goes back; Undo on its toast opens the approval again in Approvals', async ({ page }, testInfo) => {
    const snapshot = notifyFixture();
    snapshot.items = snapshot.items.filter(item => item.id === 'q-options');
    snapshot.queue = ['q-options'];
    await page.setViewportSize({ width: 900, height: 800 });
    await boot(page, snapshot);
    await page.getByTestId('approvals-nav').click();
    const column = page.getByTestId('approval-column');
    await column.getByRole('radio', { name: /Keep Redis/ }).focus();
    await page.keyboard.press('2');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    const [options] = snapshot.items;
    await emit(page, { ...snapshot, items: [{ ...options, state: 'sent', answerSummary: 'Keep Redis' }], queue: [] });
    const toast = page.getByTestId('approval-sent-toast');
    await expect(toast).toContainText('Sent “Keep Redis” to');
    await expect(page.getByTestId('approvals-queue')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('t156-08-narrow-toast.png') });
    await toast.getByTestId('approval-sent-toast-undo').click();
    await expect.poll(() => commands(page)).toContainEqual({ type: 'undo', id: 'q-options' });
    await emit(page, snapshot);
    await expect(column.getByTestId('approval-title')).toHaveText(options.title);
  });

  test('Undo beside "Sent … to" takes the answer back and shows that approval again', async ({ page }) => {
    const snapshot = await bootWaiting(page);
    const [options, approve, ask] = snapshot.items;
    const column = page.getByTestId('approval-column');
    await column.getByRole('radio', { name: /Keep Redis/ }).focus();
    await page.keyboard.press('2');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect.poll(() => commands(page)).toHaveLength(1);
    await emit(page, { ...snapshot, items: [{ ...options, state: 'sent', answerSummary: 'Keep Redis' }, approve, ask], queue: [approve.id, ask.id] });
    await expect(column.getByTestId('approval-title')).toHaveText(approve.title);

    await column.getByTestId('approval-sent-undo').click();

    await expect.poll(() => commands(page)).toContainEqual({ type: 'undo', id: options.id });
    await emit(page, snapshot);
    await expect(column.getByTestId('approval-title')).toHaveText(options.title);
    await expect(column.getByTestId('approval-sent-before')).toHaveCount(0);
  });

  test('review S-2: a Send that returns late moves on through the list as it is then', async ({ page }) => {
    const snapshot = await bootWaiting(page);
    const [options, approve, ask] = snapshot.items;
    const column = page.getByTestId('approval-column');
    await column.getByRole('radio', { name: /Keep Redis/ }).focus();
    await page.keyboard.press('2');
    await holdNextCommand(page);
    await page.keyboard.press('ControlOrMeta+Enter');
    // While it sends: the card below is answered on the phone, and a new one arrives on top.
    const fresh = { ...approve, id: 'q-fresh', title: 'Q-14: Rename the export job?', createdAt: Date.now() };
    await emit(page, { ...snapshot, items: [fresh, { ...options, state: 'sent', answerSummary: 'Keep Redis' }, { ...approve, state: 'answered', answerSummary: 'Approved' }, ask], queue: ['q-fresh', 'q-ask'] });
    await acceptSend(page);
    // Below the sent card, past the one answered elsewhere: the oldest still waiting.
    await expect(column.getByTestId('approval-title')).toHaveText(ask.title);
    await expect(column.getByTestId('approval-sent-before')).toContainText('2 left');
  });

  test('review S-3: a Send that returns after the person moved focus elsewhere leaves it there', async ({ page }) => {
    await bootWaiting(page);
    const column = page.getByTestId('approval-column');
    await column.getByRole('radio', { name: /Keep Redis/ }).focus();
    await page.keyboard.press('2');
    await holdNextCommand(page);
    await page.keyboard.press('ControlOrMeta+Enter');
    // The person goes on to something else while it sends.
    const elsewhere = page.getByTestId('approvals-sort');
    await elsewhere.focus();
    await acceptSend(page);
    await expect(column.getByTestId('approval-title')).toHaveText('Apply migration 0042 to staging?');
    await page.waitForTimeout(300);
    await expect(elsewhere).toBeFocused();
  });
});

test.describe('Notify secret requests', () => {
  test('a secret is typed masked, saved once, and cleared from the card; Decline declines', async ({ page }) => {
    await boot(page, secretFixture(true));
    // The secret waits first, so Approvals opens it in the column beside the list.
    await page.getByTestId('approvals-nav').click();
    const column = page.getByTestId('approval-column');
    // The column names the request by its title; the masked field and the kept-out line make it a secret.
    await expect(column.getByTestId('approval-title')).toHaveText('Stripe test secret key');
    await expect(column).toContainText('Kept out of chat.');
    await expect(column).toContainText("Run the webhook integration tests against Stripe's test mode.");
    await expect(column).toContainText('Saves as Pane secret stripe/STRIPE_SECRET_KEY · replaces the saved value');
    const field = column.getByPlaceholder('Type the secret');
    await expect(field).toHaveAttribute('type', 'password');
    await expect(column.getByRole('button', { name: 'Save securely' })).toBeDisabled();

    // Digits go into the field; the card has no number-key shortcuts.
    await field.click();
    await field.pressSequentially('sk_test_123');
    await expect(column.getByRole('button', { name: 'Save securely' })).toBeEnabled();
    expect(await commands(page)).toEqual([]);
    // The host can't save it: main keeps the card waiting with the reason on it, and refuses the
    // command, so the column stays on the card (D-121) and says why where the destination was.
    const failed = secretFixture(true);
    failed.items[0] = { ...failed.items[0], secretError: 'The login keychain is locked. Nothing was saved. Unlock it and save again.' };
    await page.evaluate((snapshot) => {
      // SAFETY: installElectronApiMock installs these test-only IPC controls on the page.
      const mock = (window as MockWindow).__paneTestElectronMock;
      const run = window.electronAPI.notify.run;
      window.electronAPI.notify.run = async (command) => {
        window.electronAPI.notify.run = run;
        await run(command);
        mock.emitNotifySnapshot(snapshot);
        throw new Error('The login keychain is locked.');
      };
    }, failed);
    await column.getByRole('button', { name: 'Save securely' }).click();
    await expect.poll(() => commands(page)).toEqual([{ type: 'answer', id: 'q-secret', answer: { text: 'sk_test_123' }, version: 1 }]);
    await expect(field).toHaveValue('');
    await page.getByRole('button', { name: 'Close modal' }).click();
    await expect(column.getByTestId('approval-title')).toHaveText('Stripe test secret key');
    await expect(column.getByRole('alert')).toHaveText('The login keychain is locked. Nothing was saved. Unlock it and save again.');
    await expect(column).not.toContainText('Saves as Pane secret');

    // Decline is accepted: it declines, and the column moves on to the next approval (D-121).
    await field.pressSequentially('typed then declined');
    await column.getByRole('button', { name: 'Decline' }).click();
    await expect.poll(async () => (await commands(page)).at(-1)).toEqual({ type: 'answer', id: 'q-secret', answer: { approved: false }, version: 1 });
    await expect(column.getByTestId('approval-title')).toHaveText('Apply migration 0042 to staging?');
  });

  test('the inbox history says where a secret was saved, never its value', async ({ page }) => {
    const snapshot = secretFixture();
    snapshot.items[0] = { ...snapshot.items[0], state: 'answered', answerSummary: 'Saved as stripe/STRIPE_SECRET_KEY', resolvedAt: Date.now() };
    snapshot.queue.shift();
    snapshot.strip = null;
    await boot(page, snapshot);
    await page.getByTestId('approvals-nav').click();
    const queue = page.getByTestId('approvals-queue');
    await queue.getByRole('tab', { name: /Done today/ }).click();
    await expect(queue.getByTestId('approvals-row').filter({ hasText: 'Stripe test secret key' })).toContainText('→ Saved as stripe/STRIPE_SECRET_KEY');
  });
});

test.describe('Settings → Secrets', () => {
  const secrets: PaneSecretSummary[] = [
    { project: 'stripe', name: 'STRIPE_SECRET_KEY', updatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(), machine: 'mac-studio' },
    { project: 'qa', name: 'UIVERIFY', updatedAt: new Date(Date.now() - 3_600_000).toISOString(), machine: 'parsa-devbox' },
  ];
  const openSecrets = async (page: Page) => {
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await expect(page.getByTestId('settings-page')).toBeVisible();
    await page.getByRole('button', { name: 'Secrets', exact: true }).click();
  };
  // SAFETY: installElectronApiMock installs these test-only IPC controls on the page.
  const secretCalls = (page: Page) => page.evaluate(() => (window as typeof window & { __paneTestElectronMock: { getPaneSecretCalls(): JsonObject[] } }).__paneTestElectronMock.getPaneSecretCalls());

  /** Picks `item` in a secret's ⋯ menu. */
  const more = async (page: Page, address: string, item: string) => {
    await page.getByRole('button', { name: `More for ${address}` }).click();
    await page.getByRole('menuitem', { name: item }).click();
  };

  test('the key at the bottom of the sidebar opens Settings on Secrets', async ({ page }) => {
    await boot(page, notifyFixture(), {}, { secrets });
    await page.getByTestId('sidebar-footer').getByRole('button', { name: 'Secrets', exact: true }).click();
    await expect(page.getByTestId('settings-page').getByRole('heading', { name: 'Secrets', exact: true })).toBeVisible();
    await expect(page.locator('[data-secret="qa/UIVERIFY"]')).toBeVisible();
  });

  test('search filters the list by name and website, and says when nothing matches', async ({ page }) => {
    const set = { updatedAt: new Date(Date.now() - 3_600_000).toISOString(), machine: 'mac-studio' };
    await boot(page, notifyFixture(), {}, {
      secrets: [
        { project: 'bank', name: 'PIN', sites: ['https://login.bank.example'], ...set },
        { project: 'stripe', name: 'STRIPE_SECRET_KEY', ...set },
        { project: 'stripe', name: 'WEBHOOK_TOKEN', ...set },
      ],
      references: [{ project: 'shop', name: 'ADMIN', reference: 'op://Dev/Shop/admin', startSites: ['https://admin.shop.example'], ...set }],
      // A row shows its three latest fills; the fourth is not shown, so it is not searched.
      loginUses: ['dashboard', 'billing', 'connect', 'archive'].map((sub, index) => (
        { project: 'stripe', name: 'STRIPE_SECRET_KEY', site: `https://${sub}.stripe.example`, agent: 'Claude', pane: 'payments', at: new Date(Date.now() - (index + 1) * 60_000).toISOString(), machine: 'mac-studio' }
      )),
    });
    await openSecrets(page);
    const search = page.getByRole('searchbox', { name: 'Search secrets' });
    const listed = () => page.locator('[data-secret]').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-secret')));

    await search.fill('webhook');
    await expect.poll(listed).toEqual(['stripe/WEBHOOK_TOKEN']);
    await search.fill('Login.Bank');
    await expect.poll(listed).toEqual(['bank/PIN']);
    await search.fill('admin.shop.example');
    await expect.poll(listed).toEqual(['shop/ADMIN']);

    await search.fill('Connect.Stripe');
    await expect.poll(listed).toEqual(['stripe/STRIPE_SECRET_KEY']);
    await search.fill('archive.stripe');
    await expect(page.getByText('No secrets match “archive.stripe”.')).toBeVisible();

    await search.fill('paypal');
    await expect(page.getByText('No secrets match “paypal”.')).toBeVisible();
    expect(await listed()).toEqual([]);

    await search.fill('');
    await expect.poll(listed).toEqual(['bank/PIN', 'shop/ADMIN', 'stripe/STRIPE_SECRET_KEY', 'stripe/WEBHOOK_TOKEN']);
  });

  test('lists secrets by project, and adds, replaces and deletes them', async ({ page }) => {
    await boot(page, notifyFixture(), {}, { secrets, storage: { kind: 'keychain', encrypted: true } });
    await openSecrets(page);
    await expect(page.getByText('Any agent on your machines can use these, in a command or to sign in to a website. Values are never shown again.')).toBeVisible();
    await expect(page.getByTestId('pane-secrets-unencrypted')).toHaveCount(0);
    const row = (address: string) => page.locator(`[data-secret="${address}"]`);
    await expect(row('stripe/STRIPE_SECRET_KEY')).toContainText('Any website · set 2 days ago');
    await expect(row('qa/UIVERIFY')).toContainText('Any website · set 1 hour ago');

    await row('qa/UIVERIFY').getByRole('button', { name: 'Edit' }).click();
    await row('qa/UIVERIFY').getByLabel('New value for qa/UIVERIFY').fill('new-value');
    await row('qa/UIVERIFY').getByRole('button', { name: 'Save' }).click();
    await expect(row('qa/UIVERIFY')).toContainText('set just now');

    await more(page, 'stripe/STRIPE_SECRET_KEY', 'Delete');
    await expect(row('stripe/STRIPE_SECRET_KEY')).toContainText('Delete stripe/STRIPE_SECRET_KEY from all your machines?');
    await row('stripe/STRIPE_SECRET_KEY').getByRole('group').getByRole('button', { name: 'Delete' }).click();
    await expect(row('stripe/STRIPE_SECRET_KEY')).toHaveCount(0);

    await page.getByRole('button', { name: 'Add secret' }).click();
    await page.getByLabel('Secret project').fill('openai');
    await page.getByLabel('Secret name').fill('OPENAI_API_KEY');
    await page.getByLabel('Secret value').fill('sk-proj');
    await page.getByRole('button', { name: 'Save securely' }).click();
    await expect(row('openai/OPENAI_API_KEY')).toBeVisible();
    expect(await secretCalls(page)).toEqual([
      { action: 'edit', project: 'qa', name: 'UIVERIFY', newValue: true },
      { action: 'delete', project: 'stripe', name: 'STRIPE_SECRET_KEY' },
      { action: 'set', project: 'openai', name: 'OPENAI_API_KEY' },
    ]);
  });

  test('saves a website, keeps a secret to it and lets it go again, and shows who filled it, where and when', async ({ page }) => {
    const now = Date.now();
    const set = { updatedAt: new Date(now - 3_600_000).toISOString(), machine: 'mac-studio' };
    await boot(page, notifyFixture(), {}, {
      secrets: [
        { project: 'bank', name: 'PIN', sites: ['https://bank.example'], ...set },
        { project: 'shop', name: 'PASSWORD', ...set },
      ],
      references: [{ project: 'shop', name: 'ADMIN', reference: 'op://Dev/Shop/admin', startSites: ['https://admin.shop.example'], ...set }],
      loginUses: [{ project: 'bank', name: 'PIN', site: 'https://bank.example', agent: 'Claude', pane: 'billing', at: new Date(now - 300_000).toISOString(), machine: 'parsa-devbox' }],
    });
    await openSecrets(page);
    const row = (address: string) => page.locator(`[data-secret="${address}"]`);
    const site = (address: string) => row(address).getByTestId('pane-secret-site');
    await expect(site('bank/PIN')).toHaveText('Only on https://bank.example · set 1 hour ago');
    await expect(row('bank/PIN').getByTestId('pane-secret-use')).toHaveText('Claude in billing filled it on https://bank.example on parsa-devbox 5 minutes ago');
    await expect(site('shop/PASSWORD')).toHaveText('Any website · set 1 hour ago');
    await expect(site('shop/ADMIN')).toHaveText('Starts at https://admin.shop.example · set 1 hour ago');
    // A strict secret's value goes to no command, 1Password's included.
    await page.getByRole('button', { name: 'More for bank/PIN' }).click();
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Move to 1Password' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    // The website and the strict switch stay hidden until a website is wanted.
    const edit = (address: string) => page.getByRole('button', { name: `Edit ${address}` }).click();
    const save = (address: string) => row(address).getByRole('button', { name: 'Save', exact: true });
    await edit('shop/PASSWORD');
    const website = page.getByLabel('Website for shop/PASSWORD', { exact: true });
    const strict = page.getByRole('switch', { name: 'Only on this website for shop/PASSWORD' });
    await expect(website).toHaveCount(0);
    await expect(strict).toHaveCount(0);
    await page.getByRole('switch', { name: 'Save a website for shop/PASSWORD' }).click();
    await expect(strict).toHaveAttribute('aria-checked', 'false');
    await website.fill('http://shop.example');
    await expect(row('shop/PASSWORD')).toContainText('"http://shop.example" can\'t be saved as a website.');
    await expect(save('shop/PASSWORD')).toBeDisabled();
    await website.fill('shоp.example');
    // A lookalike shows as the address it really is.
    await expect(row('shop/PASSWORD')).toContainText('Saved as https://xn--shp-ted.example');
    await website.fill('shop.example/login https://shop.example:8443');
    await expect(row('shop/PASSWORD')).toContainText('Saved as https://shop.example https://shop.example:8443');
    await save('shop/PASSWORD').click();
    await expect(site('shop/PASSWORD')).toContainText('Starts at https://shop.example, https://shop.example:8443');

    await edit('shop/PASSWORD');
    await strict.click();
    await expect(row('shop/PASSWORD')).toContainText("Commands can't use it, and only you can change it.");
    await save('shop/PASSWORD').click();
    await expect(site('shop/PASSWORD')).toContainText('Only on https://shop.example, https://shop.example:8443');

    await edit('bank/PIN');
    await page.getByRole('switch', { name: 'Only on this website for bank/PIN' }).click();
    await save('bank/PIN').click();
    await expect(site('bank/PIN')).toContainText('Starts at https://bank.example');

    // A 1Password secret gets the same form, with no value to type.
    await edit('shop/ADMIN');
    await expect(page.getByLabel('New value for shop/ADMIN')).toHaveCount(0);
    await page.getByRole('switch', { name: 'Save a website for shop/ADMIN' }).click();
    await save('shop/ADMIN').click();
    await expect(site('shop/ADMIN')).toContainText('Any website');

    await page.getByRole('button', { name: 'Add secret' }).click();
    await page.getByLabel('Secret project').fill('shop');
    await page.getByLabel('Secret name').fill('PIN');
    await page.getByLabel('Secret value').fill('0000');
    await page.getByRole('switch', { name: 'Save a website for the new secret' }).click();
    await page.getByLabel('Website for the new secret', { exact: true }).fill('shop.example');
    await page.getByRole('button', { name: 'Save securely' }).click();
    await expect(site('shop/PIN')).toContainText('Starts at https://shop.example');
    const both = ['https://shop.example', 'https://shop.example:8443'];
    expect(await secretCalls(page)).toEqual([
      { action: 'edit', project: 'shop', name: 'PASSWORD', website: { sites: both, strict: false, was: { sites: [], strict: false } } },
      { action: 'edit', project: 'shop', name: 'PASSWORD', website: { sites: both, strict: true, was: { sites: both, strict: false } } },
      { action: 'edit', project: 'bank', name: 'PIN', website: { sites: ['https://bank.example'], strict: false, was: { sites: ['https://bank.example'], strict: true } } },
      { action: 'edit', project: 'shop', name: 'ADMIN', website: { sites: [], strict: false, was: { sites: ['https://admin.shop.example'], strict: false } } },
      { action: 'set', project: 'shop', name: 'PIN', website: { sites: ['https://shop.example'], strict: false } },
    ]);
  });

  test('keeps a change made elsewhere while a secret is being edited', async ({ page }) => {
    const set = { project: 'shop', name: 'PASSWORD', updatedAt: new Date().toISOString(), machine: 'mac-studio' };
    await boot(page, notifyFixture(), {}, { secrets: [set] });
    await openSecrets(page);
    const row = page.locator('[data-secret="shop/PASSWORD"]');
    const strict = page.getByRole('switch', { name: 'Only on this website for shop/PASSWORD' });
    const website = page.getByLabel('Website for shop/PASSWORD', { exact: true });
    const value = page.getByLabel('New value for shop/PASSWORD');
    const save = row.getByRole('button', { name: 'Save', exact: true });
    const elsewhere = (secret: PaneSecretSummary, announce: boolean) => page.evaluate(([next, tell]) =>
      // SAFETY: boot() installed the mock, whose syncPaneSecrets takes exactly these arguments.
      (window as typeof window & { __paneTestElectronMock: { syncPaneSecrets(secrets: PaneSecretSummary[], announce: boolean): void } }).__paneTestElectronMock.syncPaneSecrets([next], tell), [secret, announce] as const);

    // Made strict elsewhere while only a value is typed: the form follows, and only the value is sent.
    await page.getByRole('button', { name: 'Edit shop/PASSWORD' }).click();
    await value.fill('0000');
    await elsewhere({ ...set, sites: ['https://shop.example'] }, true);
    await expect(strict).toHaveAttribute('aria-checked', 'true');
    await save.click();
    await expect(value).toHaveCount(0);
    expect(await secretCalls(page)).toEqual([{ action: 'edit', project: 'shop', name: 'PASSWORD', newValue: true }]);

    // Changed elsewhere after the person touched the website: nothing is saved, and the form shows what is saved now.
    await page.getByRole('button', { name: 'Edit shop/PASSWORD' }).click();
    await value.fill('1111');
    await strict.click();
    await elsewhere({ ...set, sites: ['https://new.shop.example'] }, false);
    await save.click();
    await expect(page.getByRole('alert')).toContainText('shop/PASSWORD was changed somewhere else in the meantime. Nothing was saved.');
    await expect(website).toHaveValue('https://new.shop.example');
    await expect(strict).toHaveAttribute('aria-checked', 'true');
    await expect(value).toHaveValue('1111');
    await expect(row.getByTestId('pane-secret-site')).toContainText('Only on https://new.shop.example');
  });

  test('adds a 1Password reference over a typed secret, leases it to the machines picked, and ends the lease', async ({ page }) => {
    const now = new Date().toISOString();
    await boot(page, notifyFixture(), {}, {
      secrets: [{ project: 'stripe', name: 'STRIPE_SECRET_KEY', updatedAt: now, machine: 'mac-studio' }],
      references: [{ project: 'stripe', name: 'DATABASE_URL', reference: 'op://Dev/Neon/url', updatedAt: now, machine: 'mac-studio' }],
      machines: [
        { id: 'local', name: 'This computer', online: true, refusal: null, memoryOnly: false },
        { id: 'devbox', name: 'parsa-devbox', online: true, refusal: null, memoryOnly: true },
        { id: 'old-mac', name: 'old-mac', online: true, refusal: 'old-mac runs a Pane too old for leases. Update Pane there.', memoryOnly: false },
      ],
    });
    await openSecrets(page);
    const reference = (address: string) => page.locator(`[data-testid="pane-secret-reference-row"][data-secret="${address}"]`);
    await expect(reference('stripe/DATABASE_URL')).toContainText('from 1Password');
    await expect(reference('stripe/DATABASE_URL')).toContainText('no lease');
    await page.getByRole('button', { name: 'More for stripe/STRIPE_SECRET_KEY' }).click();
    await expect(page.getByRole('menuitem', { name: 'Move to 1Password' })).toBeDisabled();
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Add from 1Password' }).click();
    await page.getByLabel('Reference project').fill('stripe');
    await page.getByLabel('Reference name').fill('STRIPE_SECRET_KEY');
    await page.getByLabel('1Password reference').fill('Dev/Stripe/credential');
    await expect(page.getByText('A 1Password reference looks like op://vault/item/field.', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add reference' })).toBeDisabled();
    await page.getByLabel('1Password reference').fill('op://Dev/Stripe/credential');
    await page.getByRole('button', { name: 'Add reference' }).click();
    // The name is a typed secret: adding the reference deletes it everywhere, so it asks first.
    const replace = page.getByRole('group', { name: 'Replace stripe/STRIPE_SECRET_KEY' });
    await expect(replace).toContainText('stripe/STRIPE_SECRET_KEY is a typed secret. Adding this reference deletes the typed value on every machine.');
    await replace.getByRole('button', { name: 'Replace' }).click();
    await expect(reference('stripe/STRIPE_SECRET_KEY')).toContainText('op://Dev/Stripe/credential');

    await page.getByRole('button', { name: 'Start lease' }).click();
    const form = page.getByRole('form', { name: 'Start lease for stripe' });
    await expect(form.getByLabel('This computer')).toBeChecked();
    await expect(form.getByLabel('old-mac')).toBeDisabled();
    await expect(form).toContainText('old-mac runs a Pane too old for leases. Update Pane there.');
    await expect(form).toContainText('Held in memory: ends if Pane restarts there.');
    await expect(form).toContainText('Lasts 24 hours');
    await form.getByLabel('DATABASE_URL').uncheck();
    await form.getByLabel('parsa-devbox').check();
    await form.getByRole('button', { name: 'Start lease' }).click();
    await expect(page.getByTestId('pane-secrets-lease-result')).toContainText('on This computer, parsa-devbox.');
    await expect(reference('stripe/STRIPE_SECRET_KEY')).toContainText('leased until');
    await expect(reference('stripe/DATABASE_URL')).toContainText('no lease');

    const lease = page.getByTestId('pane-secret-lease');
    await expect(lease).toContainText('On This computer, parsa-devbox (in memory)');
    await expect(page.getByText('A command already running keeps the values it started with.')).toBeVisible();
    await lease.getByRole('button', { name: 'End now' }).click();
    await expect(lease).toHaveCount(0);
    expect(await secretCalls(page)).toEqual([
      { action: 'setReference', project: 'stripe', name: 'STRIPE_SECRET_KEY', reference: 'op://Dev/Stripe/credential' },
      { action: 'startLease', request: { project: 'stripe', names: ['STRIPE_SECRET_KEY'], references: { STRIPE_SECRET_KEY: 'op://Dev/Stripe/credential', DATABASE_URL: 'op://Dev/Neon/url' }, machines: ['local', 'devbox'] } },
      { action: 'endLease', leaseId: 'lease-1' },
    ]);
  });

  test('says when this host stores values unencrypted', async ({ page }) => {
    await boot(page, notifyFixture(), {}, { secrets: [], storage: { kind: 'file', encrypted: false } });
    await openSecrets(page);
    await expect(page.getByTestId('pane-secrets-unencrypted')).toHaveText('Stored unencrypted on this host (no OS keyring).');
    await expect(page.getByText('No secrets yet.')).toBeVisible();
    await expect(page.getByRole('searchbox', { name: 'Search secrets' })).toHaveCount(0);
  });
});

test.describe('Settings → Approvals', () => {
  const openApprovalsSettings = async (page: Page) => {
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await expect(page.getByTestId('settings-page')).toBeVisible();
    await page.getByRole('button', { name: 'Approvals', exact: true }).click();
  };

  test('shows the defaults and saves Show outside Pane', async ({ page }) => {
    await boot(page);
    await openApprovalsSettings(page);
    await expect(page.getByRole('switch', { name: 'Approvals' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('switch', { name: 'Show outside Pane' })).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByRole('radio', { name: 'Bottom center' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('switch', { name: 'Sound' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('combobox', { name: 'Updates hide after' })).toContainText('6 seconds');
    const instructionFiles = page.getByTestId('notify-instructions-file');
    await expect(instructionFiles.filter({ hasText: 'Claude Code' })).toContainText('Written');
    await expect(instructionFiles.filter({ hasText: 'Codex' })).toContainText('Not found');

    await page.getByRole('switch', { name: 'Show outside Pane' }).click();
    await expect(page.getByRole('switch', { name: 'Show outside Pane' })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('radio', { name: 'Top right' }).click();
    await expect.poll(() => configUpdates(page)).toEqual([
      { notify: { showOutsidePane: true } },
      { notify: { position: 'top-right' } },
    ]);
  });

  test('shows a change made from the tray and saves only the edited setting', async ({ page }) => {
    await boot(page);
    await openApprovalsSettings(page);
    const fromTray = notifyFixture();
    fromTray.settings.showOutsidePane = true;
    // SAFETY: installElectronApiMock installs these test-only IPC controls on the page.
    await page.evaluate((snapshot) => (window as MockWindow).__paneTestElectronMock.emitNotifySnapshot(snapshot), fromTray);
    await expect(page.getByRole('switch', { name: 'Show outside Pane' })).toHaveAttribute('aria-checked', 'true');

    await page.getByRole('radio', { name: 'Top right' }).click();
    await expect.poll(() => configUpdates(page)).toEqual([{ notify: { position: 'top-right' } }]);
  });

  test('greys out every child setting while Approvals are off', async ({ page }) => {
    await boot(page, notifyFixture(), { notify: { enabled: false } });
    await openApprovalsSettings(page);
    await expect(page.getByRole('switch', { name: 'Approvals' })).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByRole('switch', { name: 'Show outside Pane' })).toBeDisabled();
    await expect(page.getByRole('radio', { name: 'Top right' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Change' })).toBeDisabled();
    await expect(page.getByRole('combobox', { name: 'Updates hide after' })).toBeDisabled();
    await expect(page.getByRole('switch', { name: 'Sound' })).toBeDisabled();
  });

  test('Show cards on lists this computer and each saved machine that answered, and saves the pick for every machine', async ({ page }) => {
    const machines: MachineState[] = [
      { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null, installId: '6f1c2a40-0000-4000-8000-00000000mac1' },
      { id: 'profile-box', label: 'build-box', kind: 'remote', status: 'online', offlineSince: null, installId: '9a7e5c21-0000-4000-8000-0000000b0x01' },
      { id: 'profile-old', label: 'old-laptop', kind: 'remote', status: 'online', offlineSince: null },
    ];
    await boot(page, notifyFixture(), {}, undefined, [], null, { machines, reads: {} });
    await openApprovalsSettings(page);
    const picker = page.getByRole('combobox', { name: 'Show cards on' });
    await expect(picker).toContainText('Whichever computer is in use');
    await expect(page.getByTestId('notify-cards-on-note')).toHaveCount(0);

    await picker.click();
    await expect(page.getByRole('option')).toHaveText(['Whichever computer is in use', 'This computer (qa-macbook)', 'build-box', 'old-laptop (needs a newer Pane)']);
    await expect(page.getByRole('option', { name: 'old-laptop (needs a newer Pane)' })).toHaveAttribute('aria-disabled', 'true');
    await page.getByRole('option', { name: 'build-box' }).click();
    await expect.poll(() => configUpdates(page)).toEqual([
      { notify: { cardsOn: { id: '9a7e5c21-0000-4000-8000-0000000b0x01', name: 'build-box' } } },
    ]);
  });

  test('Show cards on says why this computer still pops up cards, or doesn\'t', async ({ page }) => {
    const pickedElsewhere = { id: 'c3d4-0000-4000-8000-000000000b00', name: 'qa-mini' };
    const snapshot = notifyFixture();
    snapshot.settings.cardsOn = pickedElsewhere;
    await boot(page, snapshot);
    await openApprovalsSettings(page);
    // A machine picked on another computer and not saved here shows by the name it was picked with.
    await expect(page.getByRole('combobox', { name: 'Show cards on' })).toContainText('qa-mini');
    const note = page.getByTestId('notify-cards-on-note');
    const lines: Array<[NotifySnapshot['cardsOn'], string]> = [
      [{ kind: 'elsewhere', name: 'qa-mini' }, "Cards pop up on qa-mini. They're still listed here."],
      [{ kind: 'not-added', name: 'qa-mini' }, "qa-mini hasn't added this computer, so this computer's cards still pop up here. Add this computer on qa-mini to move them."],
      [{ kind: 'not-connected', name: 'qa-mini' }, "qa-mini isn't connected, so cards pop up here for now."],
    ];
    for (const [cardsOn, text] of lines) {
      // SAFETY: installElectronApiMock installs these test-only IPC controls on the page.
      await page.evaluate((next) => (window as MockWindow).__paneTestElectronMock.emitNotifySnapshot(next), { ...snapshot, cardsOn });
      await expect(note).toHaveText(text);
    }
  });

  test('says when the shortcut is taken or floating cards are unavailable', async ({ page }) => {
    await boot(page, { ...notifyFixture(), shortcutRegistered: false, showOutsideSupported: false });
    await openApprovalsSettings(page);
    await expect(page.getByRole('alert')).toContainText('Another app is using');
    await expect(page.getByText('Unavailable on native Wayland')).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Show outside Pane' })).toBeDisabled();
  });
});

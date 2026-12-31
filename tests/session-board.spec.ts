import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyItem, type NotifySnapshot } from '../shared/types/notify';
import type { PanelActivationRequest } from '../shared/types/panels';
import { gotoApp } from './electronApiMock';
import { dismissStartupDialogs, installSessionsFixture, paneFixture, sessionFixture, type UiOverviewFacts, type UiPaneOverviewFixture } from './orchestrationSessionsFixture';

const SHOP = 'shop';
const MINUTE = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();

const member = (paneId: string, name: string, state: UiPaneOverviewFixture['panels'][number]['state'], more: Partial<UiPaneOverviewFixture> = {}): UiPaneOverviewFixture => ({
  paneId, name, branch: `feature/${paneId}`, archived: false, missing: false,
  panels: [{ panelId: `${paneId}-agent`, title: 'Claude', state, initialized: true }], ...more,
});
const pull = (number: number, more: Partial<NonNullable<UiPaneOverviewFixture['pr']>> = {}): NonNullable<UiPaneOverviewFixture['pr']> =>
  ({ number, url: `https://github.com/acme/shop/pull/${number}`, state: 'open', ...more });
const moved = (paneId: string, kind: 'working' | 'idle', minutes: number) =>
  ({ id: `${paneId}-${kind}`, kind, message: `Agent state changed to ${kind}.`, at: ago(minutes), source: 'agent' as const, paneId, panelId: `${paneId}-agent` });

const SHOP_PANES: UiPaneOverviewFixture[] = [
  member('search', 'order-search', 'idle', { pr: pull(809, { checks: 'passed', openedAt: ago(400) }) }),
  member('reorder', 'Reorder button', 'working', { pr: pull(812, { checks: 'passed', openedAt: ago(300) }) }),
  member('tax', 'Tax rounding fix', 'idle', { pr: pull(818, { checks: 'pending', openedAt: ago(9) }) }),
  member('emails', 'Receipt emails', 'idle', {
    pr: pull(815, { checks: 'failed', openedAt: ago(54) }),
    report: { state: 'failed', reportedAt: ago(38), panelId: 'emails-agent', summary: 'The agent stopped. Its email test failed three times.' },
  }),
  member('gift', 'Gift cards', 'idle'),
  member('address', 'Address book', 'working'),
  member('hours', 'Store hours', 'idle', { pr: pull(801, { state: 'merged', endedAt: ago(140) }) }),
];
const SHOP_FACTS: UiOverviewFacts = {
  previousOpenedAt: ago(90),
  activity: [moved('address', 'working', 6), moved('tax', 'idle', 9), moved('reorder', 'working', 12),
    { id: 'emails-report', kind: 'report', message: 'Worker reported failed: PR #815.', at: ago(38), source: 'agent', paneId: 'emails', panelId: 'emails-agent' }],
  statusFile: {
    items: [{ name: 'Order search', paneId: 'search', step: 'merge' }, { name: 'Address book', paneId: 'address', step: 'plan' }],
    done: [],
    decisions: [{ id: 'D-2', item: 'Gift cards', answer: 'Sold in fixed amounts', by: 'You', when: '10:12' }],
    pages: [{ label: 'Order page plan', link: 'https://example.com/plan', group: 'Plan and decisions' }],
  },
};

const question = (id: string, title: string, paneId: string, minutes: number): NotifyItem => ({
  id, ui: 'options', title, state: 'waiting', createdAt: Date.now() - minutes * MINUTE,
  choices: [{ label: 'Yes', recommended: true }, { label: 'No' }],
  source: { name: paneId, agent: 'Claude', paneId, panelId: `${paneId}-agent`, session: { id: SHOP, name: 'Shop · Order page launch', paneId: 'shop-chat' } },
});
const snapshot = (items: NotifyItem[]): NotifySnapshot => ({
  settings: { ...DEFAULT_NOTIFY_SETTINGS }, items, queue: items.filter(item => item.state === 'waiting').map(item => item.id), hidden: [], strip: null, stripSurface: null,
  pausedUntil: null, shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [],
});

async function openBoard(page: Page, options: { panes?: UiPaneOverviewFixture[]; facts?: UiOverviewFacts; items?: NotifyItem[] } = {}) {
  const panes = options.panes ?? SHOP_PANES;
  await page.emulateMedia({ colorScheme: 'dark' });
  await installSessionsFixture(page, [
    sessionFixture(SHOP, 'Shop · Order page launch', 'Launch the new order page.', '', ago(600), panes.map(pane => ({ paneId: pane.paneId, panelIds: [], attachedAt: ago(500) }))),
  ], panes.map(pane => paneFixture(pane.paneId, pane.name)), {
    overviewPanes: { [SHOP]: panes }, overviewFacts: { [SHOP]: options.facts ?? SHOP_FACTS },
    notifySnapshot: snapshot(options.items ?? []),
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId(`orchestration-session-${SHOP}`).click();
  await page.getByRole('button', { name: 'Show details', exact: true }).click();
  const board = page.getByTestId('session-board');
  await expect(board).toBeVisible();
  return board;
}

const send = (page: Page, items: NotifyItem[]) => page.evaluate(next => {
  // SAFETY: installElectronApiMock installs this controller before the app loads.
  const controls = window as typeof window & { __paneTestElectronMock: { emitNotifySnapshot(value: NotifySnapshot): void } };
  controls.__paneTestElectronMock.emitNotifySnapshot(next);
}, snapshot(items));

test.describe('the live board in a Session Overview', () => {
  test('keeps remote workers under the Session and below its status page', async ({ page }, testInfo) => {
    const machine = { id: 'vm', label: 'build-box', state: 'unreachable' as const, stale: true };
    const worker = member('build', 'Linux build', 'unknown', { machine, panels: [], branch: undefined });
    await installSessionsFixture(page, [
      sessionFixture(SHOP, 'Release checks', '', '', ago(600), [
        { paneId: 'build', name: worker.name, machine, panelIds: [], attachedAt: ago(500) },
      ]),
    ], [paneFixture('build', 'Unrelated local work')], { overviewPanes: { [SHOP]: [worker] }, initialConfig: { sessionProfilesEnabled: true } });
    await gotoApp(page);
    await dismissStartupDialogs(page);
    await expect(page.getByTestId('session-approvals-slot')).toHaveText('1');
    await page.evaluate(() => {
      const invoke = window.electronAPI.invoke;
      window.electronAPI.invoke = (channel: string, ...args: unknown[]) => {
        if (channel === 'file:exists') return Promise.resolve(true);
        if (channel === 'file:getPath') return Promise.resolve({ success: true, url: 'file:///session/index.html' });
        return invoke(channel, ...args);
      };
    });
    await page.getByRole('button', { name: 'Expand Release checks Panes' }).click();
    const row = page.getByRole('button', { name: /^Linux build on build-box\. .*can’t reach build-box/ });
    await expect(row).toBeVisible();
    await expect(row).toBeDisabled();
    await page.getByTestId(`orchestration-session-${SHOP}`).click();
    await page.getByRole('button', { name: 'Show details', exact: true }).click();
    await page.getByRole('button', { name: 'Show status page' }).click();
    await expect(page.locator('webview[src="file:///session/index.html"]')).toBeVisible();
    await expect(page.getByText(/On build-box.*unreachable \(stale\)/)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('remote-members.png') });
    await page.getByRole('button', { name: 'Detach', exact: true }).click();
    await expect(row).toHaveCount(0);
  });

  test('shows each piece of work, its step and who it waits on', async ({ page }) => {
    const board = await openBoard(page, { items: [question('search-q', 'Ready to merge #809. Checks and review passed.', 'search', 130), question('gift-q', 'Can one gift card pay for two orders?', 'gift', 42)] });
    const row = (name: string) => board.getByTestId('session-board-row').filter({ hasText: name });
    await expect(board.getByTestId('session-board-row')).toHaveCount(6);
    await expect(row('Order search').locator('[data-at="now"]')).toHaveText('Waiting on you');
    await expect(row('Order search')).toContainText('2 h 10 min');
    await expect(row('Reorder button').locator('[data-at="now"]')).toHaveText('Agent working');
    await expect(row('Tax rounding fix').locator('[data-at="now"]')).toHaveText('Waiting on GitHub');
    await expect(row('Receipt emails').locator('[data-at="now"]')).toHaveText('Stuck');
    await expect(row('Gift cards')).toContainText('No PR yet');
    await expect(page.getByTestId('session-overview').getByText('Live, 1 of 7 done', { exact: true })).toBeVisible();

    const stuck = board.getByRole('region', { name: 'Stuck' });
    await expect(stuck).toContainText('The agent stopped. Its email test failed three times.');
    await expect(stuck.getByRole('button', { name: 'Look at Receipt emails' })).toBeVisible();
    await expect(board.getByRole('region', { name: 'Since you last looked' }).getByRole('listitem')).toHaveText([
      /Tax rounding fix: pull request #818 opened/, /Receipt emails: the agent reported a failure/, /Gift cards: asked you a question/, /Receipt emails: pull request #815 opened/,
    ]);
  });

  test('a new approval appears under Waiting on you, and leaves once answered', async ({ page }) => {
    // Room for the approval that opens beside the chat and the sidebar both.
    await page.setViewportSize({ width: 1440, height: 900 });
    const board = await openBoard(page);
    const waiting = board.getByRole('region', { name: 'Waiting on you' });
    await expect(waiting).toHaveCount(0);
    const asked = question('gift-q', 'Can one gift card pay for two orders?', 'gift', 0);
    await send(page, [asked]);
    await expect(waiting).toContainText('Gift cards');
    await send(page, [{ ...asked, state: 'answered', resolvedAt: Date.now(), answerSummary: 'Yes' }]);
    await expect(waiting).toHaveCount(0);
  });

  test('Open shows the approval’s card', async ({ page }) => {
    const board = await openBoard(page, { items: [question('gift-q', 'Can one gift card pay for two orders?', 'gift', 42)] });
    await board.getByRole('button', { name: 'Open: Can one gift card pay for two orders?' }).click();
    await expect(page.getByTestId('approval-title')).toHaveText('Can one gift card pay for two orders?');
  });

  test('a Session whose agent writes nothing still shows its work', async ({ page }) => {
    const board = await openBoard(page, { facts: { activity: SHOP_FACTS.activity } });
    await expect(board.getByTestId('session-board-row').filter({ hasText: 'order-search' })).toContainText('#809');
    await expect(board.getByTestId('session-board-row').filter({ hasText: 'Address book' }).locator('[data-at="now"]')).toHaveText('Agent working');
    await expect(board.getByRole('region', { name: 'Since you last looked' })).toHaveCount(0);
    await expect(board.locator('summary').filter({ hasText: 'Pages' })).toHaveCount(0);
  });

  test('fits the sidebar at its narrowest and its widest: nothing runs off the side and every control is inside it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const board = await openBoard(page, { items: [question('gift-q', 'Can one gift card pay for two orders?', 'gift', 42)] });
    const sidebar = page.getByRole('complementary', { name: 'Session overview' });
    const separator = sidebar.getByRole('separator', { name: 'Resize Session sidebar' });
    const spills = () => sidebar.evaluate(aside => {
      const { left, right } = aside.getBoundingClientRect();
      return [...aside.querySelectorAll('button, summary, p, h2, h3, table')].filter(node => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && (box.left < left - 1 || box.right > right + 1);
      }).map(node => node.textContent);
    });
    for (const summary of await board.locator('summary').all()) await summary.click();

    await separator.focus();
    await page.keyboard.press('Home');
    await expect.poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0)).toBe(240);
    await expect(board.getByText('Merge · #809', { exact: false })).toBeVisible();
    // A row keeps only the dot of its step, and the name keeps a line of its own above the controls.
    await expect(board.getByTestId('session-board-row').first().locator('.session-board-dot:visible')).toHaveCount(1);
    const header = sidebar.getByTestId('session-overview-header');
    const name = await header.getByRole('heading').evaluate(heading => ({ cut: heading.scrollWidth - heading.clientWidth }));
    expect(name.cut).toBe(0);
    expect(await spills()).toEqual([]);
    expect(await board.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);

    await separator.focus();
    await page.keyboard.press('End');
    await expect.poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0)).toBeGreaterThan(600);
    await expect(board.getByRole('columnheader', { name: 'Merge' })).toBeVisible();
    expect(await spills()).toEqual([]);
  });

  const giftCard = question('gift-q', 'Can one gift card pay for two orders?', 'gift', 42);
  const openGiftCard = (page: Page) => page.getByTestId('session-board').getByRole('button', { name: `Open: ${giftCard.title}` }).click();
  const widthOf = async (target: ReturnType<Page['getByTestId']>) => Math.round((await target.boundingBox())?.width ?? 0);

  test('an approval beside a wide sidebar leaves the chat its room and the sidebar whole', async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await openBoard(page, { items: [giftCard] });
    const sidebar = page.getByRole('complementary', { name: 'Session overview' });
    await sidebar.getByRole('separator', { name: 'Resize Session sidebar' }).focus();
    await page.keyboard.press('End');
    await expect.poll(() => widthOf(sidebar)).toBeGreaterThan(500);
    const wide = await widthOf(sidebar);
    const stage = page.locator('[data-expand-stage]');
    const chat = stage.locator('[data-focus-region="main"]');
    const inside = async () => {
      const [outer, inner] = [await stage.boundingBox(), await sidebar.boundingBox()];
      return Boolean(outer && inner && inner.x + inner.width <= outer.x + outer.width + 1);
    };

    await openGiftCard(page);
    const approval = page.getByTestId('session-approval-overlay');
    await expect(approval.getByTestId('approval-title')).toHaveText(giftCard.title);
    await expect.poll(() => widthOf(chat)).toBeGreaterThanOrEqual(319);
    expect(await widthOf(approval)).toBeGreaterThanOrEqual(360);
    expect(await widthOf(sidebar)).toBeGreaterThanOrEqual(240);
    expect(await inside()).toBe(true);

    // Too narrow for all three: the sidebar waits, and asking for it closes the approval.
    await page.setViewportSize({ width: 1100, height: 900 });
    await expect(sidebar).toBeHidden();
    await expect.poll(() => widthOf(chat)).toBeGreaterThanOrEqual(319);
    await page.getByRole('button', { name: 'Show details', exact: true }).click();
    await expect(approval).toHaveCount(0);
    await expect(sidebar).toBeVisible();
    expect(await inside()).toBe(true);

    // The width the person chose comes back.
    await page.setViewportSize({ width: 1400, height: 900 });
    await expect.poll(() => widthOf(sidebar)).toBe(wide);
  });

  test('opening an approval or a tab from a maximized Overview shows it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openBoard(page, { items: [giftCard] });
    const maximize = async () => {
      await page.getByRole('tab', { name: 'Overview', exact: true }).focus();
      await page.keyboard.down('ControlOrMeta');
      await page.keyboard.press('k');
      await page.keyboard.press('m');
      await page.keyboard.up('ControlOrMeta');
      await expect(page.getByTestId('restore-region')).toBeVisible();
    };
    await maximize();
    await openGiftCard(page);
    await expect(page.getByTestId('restore-region')).toHaveCount(0);
    await expect(page.getByTestId('session-approval-overlay').getByTestId('approval-title')).toBeVisible();
    // Again, with the same approval already open underneath.
    await maximize();
    await openGiftCard(page);
    await expect(page.getByTestId('restore-region')).toHaveCount(0);
    // A page opened beside the chat asks for its tab the same way as any other.
    await maximize();
    await page.evaluate(() => {
      // SAFETY: installElectronApiMock adds this control before the app loads.
      const mock = (window as typeof window & { __paneTestElectronMock: { emitPanelActivation(request: PanelActivationRequest): void } }).__paneTestElectronMock;
      mock.emitPanelActivation({ sessionId: '__orchestration_session_shopterminal__', panelId: '__orchestration_panel_shop_claude' });
    });
    await expect(page.getByTestId('restore-region')).toHaveCount(0);
  });

  test('the Overview reads again when it is shown, not a minute later', async ({ page }) => {
    const board = await openBoard(page);
    // The agent rewrites its status file: no event reaches the window.
    const rewrite = (panes: UiPaneOverviewFixture[]) => page.evaluate(([id, next]) => {
      // SAFETY: installSessionsFixture adds this control before the app loads.
      const mock = (window as typeof window & { __paneTestElectronMock: { setOrchestrationOverviewPanes(id: string, panes: UiPaneOverviewFixture[]): void } }).__paneTestElectronMock;
      mock.setOrchestrationOverviewPanes(id, next);
    }, [SHOP, panes] as const);
    await expect(board).toContainText('Gift cards');
    await page.getByRole('button', { name: 'Hide details', exact: true }).click();
    await rewrite([member('gift', 'Loyalty points', 'working')]);
    await page.getByRole('button', { name: 'Show details', exact: true }).click();
    await expect(board).toContainText('Loyalty points');
    await page.getByRole('tab', { name: 'Changes', exact: true }).click();
    await rewrite([member('gift', 'Store credit', 'working')]);
    await page.getByRole('tab', { name: 'Overview', exact: true }).click();
    await expect(board).toContainText('Store credit');
  });
});

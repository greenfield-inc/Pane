import { expect, test, type Page } from '@playwright/test';
import { gotoApp } from './electronApiMock';
import { notifyFixture } from './fixtures/notifySnapshot';
import { installSessionsFixture, sessionFixture } from './orchestrationSessionsFixture';
import { standInForWebviews } from './webviewStandIn';
import type { NotifyItem, NotifySnapshot } from '../shared/types/notify';
import type { JsonValue } from '../shared/validation/boundaryDecoder';

/**
 * A card's web page stays open while the person is elsewhere, in the real renderer. Chromium has no
 * <webview>, so an iframe stands in for it: like the real one, it loads again when it moves in the DOM.
 * The real one is approval-web-page-electron.spec.ts.
 */

const SHOTS = process.env.PANE_WEB_PAGE_SHOTS;
const at = '2026-12-20T09:00:00.000Z';
const release = sessionFixture('s-release', 'Release work', '', '', at);
const source = { paneId: release.internalSessionId, panelId: release.panelIds.claude, name: 'Release work', agent: 'Claude', session: { id: release.id, name: release.name, paneId: release.internalSessionId, orchestrator: true } };
const ADDRESS = 'https://shop.example/account';
const STYLE = '<style>body{font:16px/1.6 system-ui;margin:0;padding:28px 34px;background:#fff;color:#1c1f24}input{font:inherit;padding:8px;width:280px}.dark body{background:#1b1e25;color:#e4e7ec}.dark a{color:#8ab8ff}</style>';
const WEB = {
  [ADDRESS]: { title: 'Sign in', html: `${STYLE}<h1>Sign in to the shop</h1><p><a id="in" href="https://shop.example/orders">Continue</a></p>` },
  'https://shop.example/orders': { title: 'Orders', html: `${STYLE}<h1>Orders</h1><p>Signed in as the demo shop.</p><p><input id="note" placeholder="Search orders"></p><div style="height:1600px"></div>` },
  'https://shop.example/new': { title: 'New address', html: `${STYLE}<h1>New address</h1>` },
};
const card = (id: string, title: string, links: NotifyItem['links'], createdAt: number): NotifyItem => ({ id, ui: 'approve', title, state: 'waiting', createdAt, originKind: 'orchestrator', source, links });
const first = card('q-1', 'Q-1: Approve the shop page', [{ label: 'Shop', url: ADDRESS }, { label: 'PR #12', url: 'https://github.com/example/shop/pull/12' }], Date.parse(at) + 1000);
const second = card('q-2', 'Q-2: Approve the colours', [], Date.parse(at));
const snapshot = (items: NotifyItem[]): NotifySnapshot => ({ ...notifyFixture(), items, queue: items.map((item) => item.id) });

type MockWindow = typeof window & { __paneTestElectronMock: Record<string, (...args: JsonValue[]) => JsonValue> };
const setItems = (page: Page, items: NotifyItem[]) => page.evaluate((next) => {
  // SAFETY: installElectronApiMock defines these test-only controls, and a snapshot is JSON.
  (window as MockWindow).__paneTestElectronMock.emitNotifySnapshot(next as never);
}, snapshot(items));

const web = (page: Page) => page.getByTestId('card-web-page');
const inPage = (page: Page) => web(page).first().frameLocator('webview iframe');

async function start(page: Page, theme = 'light-rounded') {
  await installSessionsFixture(page, [release], [], { notifySnapshot: snapshot([first, second]), initialConfig: { appearanceMode: 'fixed', theme } });
  await page.addInitScript(standInForWebviews, { web: WEB, outdated: false, answers: {} });
  await page.setViewportSize({ width: 1600, height: 900 });
  await gotoApp(page);
}

const reference = (page: Page, label: string) => page.getByTestId('approval-reference').filter({ hasText: label });

/** Opens the card's web link on the Approvals screen and signs in: the page's second address, typed text, scrolled. */
async function signIn(page: Page) {
  await page.getByTestId('approvals-nav').click();
  await page.getByText(first.title).first().click();
  await page.getByTestId('approval-tab').filter({ hasText: 'Files' }).click();
  await inPage(page).locator('#in').click();
  await expect(page.getByTestId('approval-web-page')).toContainText('Orders· shop.example');
  await inPage(page).locator('#note').fill('late parcels');
  await inPage(page).locator('html').evaluate((root) => { root.scrollTop = 120; });
  await web(page).locator('webview').evaluate((element) => { element.dataset.mark = 'same'; });
}

/** The page as signIn left it, over its place in the card. */
async function expectKept(page: Page) {
  await expect(web(page).first()).toHaveAttribute('data-shown', 'true');
  await expect(web(page).locator('webview[data-mark="same"]')).toHaveCount(1);
  await expect(web(page).locator('webview').first()).toHaveAttribute('data-muted', 'false');
  await expect(inPage(page).locator('#note')).toHaveValue('late parcels');
  expect(await inPage(page).locator('html').evaluate((root) => root.scrollTop)).toBe(120);
  await expect(page.getByTestId('approval-web-page')).toContainText('Orders· shop.example');
  await expect(page.getByTestId('approval-page-back')).toBeEnabled();
  await expect.poll(async () => {
    const [slot, drawn] = [await page.getByTestId('approval-web-slot').boundingBox(), await web(page).first().boundingBox()];
    return JSON.stringify(slot) === JSON.stringify(drawn);
  }).toBe(true);
}

async function expectHidden(page: Page) {
  await expect(web(page)).toHaveCount(1);
  await expect(web(page)).toHaveAttribute('data-shown', 'false');
  await expect(web(page)).toHaveAttribute('inert', '');
  await expect(web(page)).toBeHidden();
  await expect(web(page).locator('webview')).toHaveAttribute('data-muted', 'true');
}

test('a card\'s web page is the same page after another tab, another card, another view, and expanding', async ({ page }) => {
  await start(page);
  await signIn(page);
  await expectKept(page);

  await page.getByTestId('approval-tab').filter({ hasText: 'Decide' }).click();
  await expectHidden(page);
  await page.getByTestId('approval-tab').filter({ hasText: 'Files' }).click();
  await expectKept(page);

  await page.getByRole('button', { name: 'Next approval' }).click();
  await expect(page.getByTestId('approval-title')).toHaveText(second.title);
  await expectHidden(page);
  await page.getByRole('button', { name: 'Previous approval' }).click();
  await page.getByTestId('approval-tab').filter({ hasText: 'Files' }).click();
  await expectKept(page);

  await page.getByTestId('approval-tabs').getByTestId('expand-tab').click();
  await expect(page.getByTestId('expandable-region')).toHaveAttribute('data-expanded', 'true');
  await expectKept(page);
  // Nothing of the column is drawn over the page, and its bar can be reached.
  expect(await page.evaluate(() => document.elementFromPoint(900, 500)?.closest('[data-testid="card-web-page"]') !== null)).toBe(true);
  await page.getByTestId('expanded-bar').getByTestId('expand-tab').click();
  await expectKept(page);

  // The same card beside its Session: the same page, not a second one.
  await page.getByTestId(`orchestration-session-${release.id}`).click();
  await expectHidden(page);
  if (await page.getByTestId('approval-column').count() === 0) await page.getByTestId('session-approvals-button').click();
  await expect(page.getByTestId('approval-title')).toHaveText(first.title);
  await page.getByTestId('approval-tab').filter({ hasText: 'Files' }).click();
  await expectKept(page);
  await page.getByTestId('approval-column-close').click();
  await expectHidden(page);

  await page.getByTestId('approvals-nav').click();
  await expectKept(page);
  await page.getByTestId('approval-page-back').click();
  await expect(inPage(page).locator('h1')).toHaveText('Sign in to the shop');
  await page.getByTestId('approval-page-forward').click();
  await expect(inPage(page).locator('h1')).toHaveText('Orders');
});

test('Refresh and a new address start the page again; an answered card lets it go; a PR keeps no bar', async ({ page }) => {
  await start(page);
  await signIn(page);
  await reference(page, 'Shop').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Refresh' }).click();
  await expect(inPage(page).locator('h1')).toHaveText('Sign in to the shop');
  await expect(web(page)).toHaveCount(1);
  await expect(page.getByTestId('approval-page-back')).toBeDisabled();

  await setItems(page, [{ ...first, links: [{ label: 'Shop', url: 'https://shop.example/new' }, first.links![1]] }, second]);
  await expect(inPage(page).locator('h1')).toHaveText('New address');
  await expect(web(page)).toHaveCount(1);

  await setItems(page, [first, second]);
  await expect(inPage(page).locator('h1')).toHaveText('Sign in to the shop');
  await reference(page, 'PR #12').click();
  await expect(web(page)).toHaveCount(2);
  await expect(page.getByTestId('approval-web-page')).toHaveCount(0);
  await expect(page.getByTestId('approval-web-slot')).toBeVisible();

  // Answered, Approvals moves on to the next card: nobody looks at either page.
  await setItems(page, [{ ...first, state: 'answered' }, second]);
  await expect(page.getByTestId('approval-title')).toHaveText(second.title);
  await expect(web(page)).toHaveCount(0);
});

test('⌘F opens over the web page, and not for one left hidden', async ({ page }) => {
  await start(page);
  await signIn(page);
  const bar = page.getByRole('search', { name: 'Find in tab' });
  await page.getByTestId('approval-page-name').click();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(web(page).getByRole('search', { name: 'Find in tab' })).toBeVisible();
  await expect(bar.getByRole('textbox', { name: 'Find' })).toBeFocused();
  await page.getByTestId('approval-tab').filter({ hasText: 'Decide' }).click();
  await expect(web(page).getByRole('search')).toHaveCount(0);
  await bar.getByRole('textbox', { name: 'Find' }).fill('late parcels');
  await expect(bar).toContainText('0 of 0');
});

for (const theme of ['light-rounded', 'graphite']) {
  test(`the web page tab in ${theme}`, async ({ page }) => {
    test.skip(!SHOTS, 'pictures for the PR');
    await start(page, theme);
    await signIn(page);
    await page.waitForTimeout(500);
    await page.getByTestId('approval-column').screenshot({ path: `${SHOTS}/after-${theme}.png` });
  });
}

import { expect, test, type Page } from '@playwright/test';
import type { AgentAccount, AgentAccountStatus } from '../shared/types/agentAccounts';
import { gotoApp } from './electronApiMock';
import { dismissStartupDialogs, installSessionsFixture, sessionFixture } from './orchestrationSessionsFixture';

const account = (vendor: AgentAccount['vendor'], slug: string, name: string, isDefault = false): AgentAccount => ({ id: `${vendor}/${slug}`, vendor, name, isDefault, folder: `/made/up/${vendor}/${slug}` });
const ORIGINAL = [account('claude', 'main', 'personal', true), account('codex', 'main', 'personal', true)];
const STATUSES = {
  'claude/main': { state: 'signed-in', plan: 'Max', week: { leftPercent: 4, resets: 'Dec 25, 9pm' } },
  'claude/work': { state: 'signed-in', plan: 'Pro', week: { leftPercent: 62, resets: 'Dec 28, 9am' } },
  'claude/side': { state: 'signed-out' },
  'codex/main': { state: 'signed-in', plan: 'Plus' },
} satisfies Record<string, AgentAccountStatus>;

async function open(page: Page, accounts: AgentAccount[], theme = 'light-rounded') {
  await installSessionsFixture(page, [sessionFixture('shop', 'Shop launch', '', '', '2026-12-20T10:00:00.000Z')], [], { initialConfig: { theme } });
  await page.addInitScript(({ list, statuses }) => {
    let current = list;
    const answer = <T,>(data: T) => Promise.resolve({ success: true, data });
    Object.assign(window.electronAPI, { accounts: {
      list: () => answer(current),
      status: (id: string) => answer(Object.entries(statuses).find(([known]) => known === id)?.[1] ?? { state: 'signed-out' }),
      add: (vendor: 'claude' | 'codex', name: string) => {
        const added = { id: `${vendor}/${name}` as const, vendor, name, isDefault: false, folder: `/made/up/${vendor}/${name}` };
        current = [...current, added];
        return answer(added);
      },
      setDefault: (id: string) => {
        const vendor = id.split('/')[0];
        current = current.map(item => item.vendor === vendor ? { ...item, isDefault: item.id === id } : item);
        return answer(true);
      },
      signIn: (id: string) => {
        document.body.dataset.signIn = id;
        return Promise.resolve({ success: false, error: 'The mock opens no tab' });
      },
    } });
  }, { list: accounts, statuses: STATUSES });
  await gotoApp(page);
  await dismissStartupDialogs(page);
}

const openMenu = async (page: Page) => {
  await page.getByTestId('orchestration-session-shop').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
};

test('someone with one login per tool sees no Account item', async ({ page }) => {
  await open(page, ORIGINAL);
  await openMenu(page);
  await expect(page.getByTestId('session-account')).toHaveCount(0);
});

test('a Session uses another account, and the title bar says so until it goes back to the default', async ({ page }) => {
  // Linux has no title bar to show the chip in.
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' }));
  await open(page, [...ORIGINAL, account('claude', 'work', 'work'), account('claude', 'side', 'side project')]);
  await page.getByTestId('orchestration-session-shop').click();
  // The Session's terminal takes focus once it is ready, which would take it from an open menu.
  await expect(page.locator('.xterm-helper-textarea').first()).toBeFocused();
  await openMenu(page);
  await page.getByTestId('session-account').click();
  const menu = page.getByTestId('session-account-menu');
  await expect(menu.getByRole('menuitemradio', { name: /default/ })).toBeFocused();
  await expect(menu.getByRole('menuitemradio', { name: /side project/ })).toHaveAttribute('aria-disabled', 'true');
  // Only Claude has a second account, so only Claude is offered.
  await expect(menu).not.toContainText('ChatGPT');
  await menu.getByRole('menuitemradio', { name: /side project/ }).click({ force: true });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitemradio', { name: /work/ }).click();
  await expect(page.getByTestId('session-account-chip')).toHaveText('Claude · work');

  await openMenu(page);
  await page.getByTestId('session-account').press('ArrowRight');
  await expect(menu.getByRole('menuitemradio', { name: /work/ })).toHaveAttribute('aria-checked', 'true');
  await menu.getByRole('menuitemradio', { name: /default/ }).click();
  await expect(page.getByTestId('session-account-chip')).toHaveCount(0);
});

test('Settings lists the accounts, adds one by name and makes another the default', async ({ page }) => {
  await open(page, [...ORIGINAL, account('claude', 'work', 'work')]);
  await page.keyboard.press('ControlOrMeta+Comma');
  await page.getByRole('button', { name: 'Accounts', exact: true }).click();
  const row = page.locator('[data-account="claude/work"]');
  await expect(row).toContainText('62% left');
  await row.getByRole('button', { name: 'Make default' }).click();
  await expect(row).toContainText('Default on');
  await expect(page.locator('[data-account="claude/main"]')).not.toContainText('Default on');

  await page.getByRole('button', { name: 'Add a ChatGPT account' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a ChatGPT account' });
  await dialog.getByLabel('Name it').fill('Personal');
  await expect(dialog).toContainText('already');
  await expect(dialog.getByRole('button', { name: 'Open sign-in tab' })).toBeDisabled();
  await dialog.getByLabel('Name it').fill('team');
  await dialog.getByRole('button', { name: 'Open sign-in tab' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-sign-in', 'codex/team');
});

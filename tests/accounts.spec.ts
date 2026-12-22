import { expect, test, type Page } from '@playwright/test';
import type { AgentAccount, AgentAccountStatus } from '../shared/types/agentAccounts';
import type { JsonObject } from '../shared/validation/boundaryDecoder';
import { gotoApp } from './electronApiMock';
import { dismissStartupDialogs, installSessionsFixture, sessionFixture, type SessionFixtureOptions } from './orchestrationSessionsFixture';

const account = (vendor: AgentAccount['vendor'], slug: string, name: string, isDefault = false): AgentAccount => ({ id: `${vendor}/${slug}`, vendor, name, isDefault, folder: `/made/up/${vendor}/${slug}` });
const ORIGINAL = [account('claude', 'main', 'personal', true), account('codex', 'main', 'personal', true)];
const from = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const STATUSES = {
  'claude/main': { state: 'signed-in', plan: 'Max', limitsAt: from(0), fiveHour: { leftPercent: 35, resetsAt: from(2) }, week: { leftPercent: 4, resetsAt: from(55) } },
  'claude/work': { state: 'signed-in', plan: 'Pro', limitsAt: from(0), fiveHour: { leftPercent: 80, resetsAt: from(4) }, week: { leftPercent: 62, resetsAt: from(140) } },
  'claude/side': { state: 'signed-out' },
  'codex/main': { state: 'signed-in', plan: 'Plus' },
} satisfies Record<string, AgentAccountStatus>;

async function open(page: Page, accounts: AgentAccount[], theme = 'light-rounded', profiles?: boolean, fixture: SessionFixtureOptions = {}) {
  await installSessionsFixture(page, [sessionFixture('shop', 'Shop launch', '', '', '2026-12-20T10:00:00.000Z')], [], { initialConfig: { theme, ...(profiles !== undefined && { sessionProfilesEnabled: profiles }) }, ...fixture });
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
  // The default has 4% of its week left, so the title bar names it too, in amber.
  const chip = page.getByTestId('session-account-chip');
  await expect(chip).toHaveText('Claude · personal· 4% of week left');
  await expect(chip).toHaveAttribute('data-low', '');
  await chip.click();
  await expect(menu).toContainText('personal: 4% of the week left until');
  await expect(menu).toContainText('A running agent keeps its account until you restart it.');
  await menu.getByRole('menuitem', { name: 'Use Claude · work' }).click();
  await expect(chip).toHaveText('Claude · work');
  await expect(chip).not.toHaveAttribute('data-low', '');
});

const createInput = (page: Page) => page.evaluate(() => {
  // SAFETY: installSessionsFixture adds this control before the app loads.
  const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationCreateInputs: () => JsonObject[] } };
  return mockWindow.__paneTestElectronMock.getOrchestrationCreateInputs()[0];
});

for (const profiles of [true, false]) {
  test(`New Session ${profiles ? 'page' : 'dialog'}: names the default, suggests the account with the most left, and creates on it once tapped`, async ({ page }) => {
    await open(page, [...ORIGINAL, account('claude', 'work', 'work'), account('claude', 'side', 'side project')], 'light-rounded', profiles);
    await page.getByTestId('new-orchestration-session').click();
    const field = page.getByTestId('new-session-account');
    const button = page.getByTestId('new-session-account-button');
    await expect(button).toContainText('Claude · personal');
    await expect(button).toContainText('The default on this');
    await expect(button).toContainText('35% left');
    await expect(field.getByTestId('account-suggestion')).toContainText('personal: 4% of the week left until');
    await expect(field.getByTestId('account-suggestion')).toContainText('work has the most left to use now (62% of the week).');
    // Escape closes the list, not New Session.
    await button.click();
    const list = page.getByRole('menu', { name: 'Claude account' });
    await expect(list.getByRole('menuitemradio', { name: /side project/ })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await field.getByRole('button', { name: 'Use Claude · work' }).click();
    await expect(button).toContainText('Chosen for this Session');
    await expect(field.getByTestId('account-suggestion')).toHaveCount(0);
    await page.getByRole('button', { name: profiles ? 'Create session' : 'Create Session', exact: true }).click();
    await expect.poll(() => createInput(page)).toMatchObject({ agent: 'claude', accounts: { claude: 'claude/work' } });
  });
}

test('a linked computer uses its own accounts and limits, and an older Pane there shows them without a choice', async ({ page }) => {
  const remote = (id: string) => ({ id, label: id, kind: 'remote' as const, status: 'online' as const, offlineSince: null });
  const reads = (runtimes: JsonObject, status: JsonObject) => ({
    'chat-tab:profiles': { profiles: [] }, 'orchestration-sessions:list': { success: true, data: { sessions: [] } },
    'orchestration-sessions:runtimes': { success: true, data: { distributions: [], chatTabs: true, ...runtimes } },
    'accounts:list': { success: true, data: [{ ...account('claude', 'main', 'studio', true) }, { ...account('claude', 'work', 'work') }] },
    'accounts:status': { success: true, data: status },
  });
  await open(page, [...ORIGINAL, account('claude', 'work', 'work')], 'light-rounded', true, {
    machineConnections: {
      machines: [{ id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null }, remote('build-box'), remote('old-box')],
      reads: {
        'build-box': reads({ accountChoice: true }, { state: 'signed-in', limitsAt: from(0), fiveHour: { leftPercent: 71, resetsAt: from(3) }, week: { leftPercent: 48, resetsAt: from(90) } }),
        'old-box': reads({}, { state: 'signed-in', week: { leftPercent: 33, resets: 'Dec 28, 9am' } }),
      },
    },
    machines: { machineRunAnswers: { 'build-box': { 'create-session': { success: true, data: { session: { id: 'remote-session' } } } } } },
  });
  const runOn = async (name: string) => {
    await page.getByRole('button', { name: 'Run on', exact: true }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
  };
  await page.getByTestId('new-orchestration-session').click();
  const button = page.getByTestId('new-session-account-button');
  await page.getByRole('button', { name: 'Use Claude · work' }).click();
  await runOn('old-box');
  await expect(button).toContainText('33% left');
  await expect(button).toContainText('unknown');
  await expect(button).toBeDisabled();
  await expect(page.getByTestId('new-session-account')).toContainText('Update Pane on old-box');
  await runOn('build-box');
  // What was picked for this computer isn't carried over.
  await expect(button).toContainText('Claude · studio');
  await expect(button).toContainText('The default on build-box');
  await expect(button).toContainText('71% left');
  await button.click();
  await page.getByRole('menuitemradio', { name: /Claude · work/ }).click();
  await page.getByTestId('create-new-submit').click();
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installElectronApiMock installs this controller before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getMachineRuns: () => Array<{ machineId: string; command: JsonObject }> } };
    return mockWindow.__paneTestElectronMock.getMachineRuns();
  })).toContainEqual({ machineId: 'build-box', command: { type: 'create-session', input: expect.objectContaining({ accounts: { claude: 'claude/work' } }) } });
});

test('New Session offers no account with one login per tool, and sends none', async ({ page }) => {
  await open(page, ORIGINAL, 'light-rounded', true);
  await page.getByTestId('new-orchestration-session').click();
  await expect(page.getByTestId('create-new-submit')).toBeVisible();
  await expect(page.getByTestId('new-session-account')).toHaveCount(0);
  await page.getByTestId('create-new-submit').click();
  await expect.poll(() => createInput(page)).toBeTruthy();
  expect(await createInput(page)).not.toHaveProperty('accounts');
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

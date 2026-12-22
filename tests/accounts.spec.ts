import { expect, test, type Page } from '@playwright/test';
import type { AccountSignIn, AgentAccount, AgentAccountStatus } from '../shared/types/agentAccounts';
import { normalizeRemoteDaemonConfig, type RemoteDaemonConfig } from '../shared/types/remoteDaemon';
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

const LINK = 'https://claude.ai/oauth/authorize?made-up=1';
const PROMPT = `Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n\u001b[94m${LINK}\u001b[39m\r\nPaste code here if prompted > `;

declare global {
  interface Window {
    /** The mock's running sign-in: a test sets what the tool does next and reads what reached it. */
    signInMock: { next: Partial<AccountSignIn>; first: Partial<AccountSignIn>; started: string[]; stopped: string[]; typed: string; tabs: string[]; opened: string[]; changed: () => void };
    letItStart?: () => void;
  }
}

async function open(page: Page, accounts: AgentAccount[], theme = 'light-rounded', session: Partial<Parameters<typeof installSessionsFixture>[1][number]> = {}, config: { remoteDaemon?: RemoteDaemonConfig } = {}) {
  await installSessionsFixture(page, [{ ...sessionFixture('shop', 'Shop launch', '', '', '2026-12-20T10:00:00.000Z'), ...session }], [], { initialConfig: { theme, ...config } });
  await page.addInitScript(({ list, statuses }) => {
    let current = list;
    const listeners = new Set<() => void>();
    const mock: Window['signInMock'] = { next: {}, first: {}, started: [], stopped: [], typed: '', tabs: [], opened: [], changed: () => listeners.forEach(listener => listener()) };
    window.signInMock = mock;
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
        mock.changed();
        return answer(true);
      },
      signIn: (id: string) => {
        mock.tabs.push(id);
        return Promise.resolve({ success: false, error: 'The mock opens no tab' });
      },
      startSignIn: (id: string, elsewhere: boolean) => {
        mock.started.push(`${id}${elsewhere ? ' elsewhere' : ''}`);
        return answer({ run: `run-${mock.started.length}`, state: 'starting', output: '', next: 0, ...mock.first });
      },
      readSignIn: (run: string, from: number) => {
        const output = mock.next.output ?? '';
        return answer({ run, state: 'starting', ...mock.next, output: output.slice(from), next: output.length });
      },
      typeInSignIn: (_run: string, data: string) => { mock.typed += data; return answer({}); },
      stopSignIn: (run: string) => { mock.stopped.push(run); return answer({}); },
      forTab: () => answer({ id: 'claude/side' }),
    }, openExternal: (url: string) => { mock.opened.push(url); return answer(true); } });
    const { events } = window.electronAPI;
    // The mock answers every event name itself, so a plain assignment to it would never be read.
    window.electronAPI.events = new Proxy(events, { get: (_target, name: keyof typeof events) => name === 'onAccountsChanged'
      ? (callback: () => void) => { listeners.add(callback); return () => listeners.delete(callback); }
      : events[name] });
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
  await expect(dialog.getByRole('button', { name: 'Continue to sign in' })).toBeDisabled();
  await dialog.getByLabel('Name it').fill('team');
  await dialog.getByRole('button', { name: 'Continue to sign in' }).click();
  await expect(page.getByRole('dialog', { name: 'Sign in to Codex: team' })).toContainText('Starting');
  // The person stays in Settings.
  await expect(page.locator('[data-setting-id="accounts"]')).toBeAttached();
  expect(await page.evaluate(() => window.signInMock.started)).toEqual(['codex/team']);
});

const SIDE = [...ORIGINAL, account('claude', 'side', 'side project')];
const signInFromSettings = async (page: Page) => {
  await page.keyboard.press('ControlOrMeta+Comma');
  await page.getByRole('button', { name: 'Accounts', exact: true }).click();
  await page.locator('[data-account="claude/side"]').getByRole('button', { name: /^Sign in on/ }).click();
  return page.getByRole('dialog', { name: /side project|Claude Code/ });
};
const next = (page: Page, view: Partial<AccountSignIn>) => page.evaluate(value => { window.signInMock.next = value; }, view);

test('the sign-in dialog keeps the tool\'s prompt folded, and a pasted code goes only into it', async ({ page }) => {
  await open(page, SIDE);
  const dialog = await signInFromSettings(page);
  await next(page, { state: 'waiting', link: LINK, output: PROMPT });
  await expect(dialog).toContainText('Waiting for your browser');
  await expect(dialog.getByTestId('account-sign-in-terminal')).toHaveCount(0);
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Paste a code instead' }).click();
  const prompt = dialog.getByRole('textbox', { name: /own sign-in/ });
  await expect(prompt).toBeFocused();
  await expect(dialog.getByTestId('account-sign-in-terminal')).toContainText('Paste code here');
  await prompt.evaluate(element => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'made-up-code');
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }));
  });
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.signInMock.typed)).toBe('made-up-code\r');
  await dialog.getByRole('button', { name: 'Open browser again' }).click();
  expect(await page.evaluate(() => window.signInMock.opened)).toEqual([LINK]);

  await next(page, { state: 'done', output: PROMPT, status: { state: 'signed-in', plan: 'Pro', login: { email: 'alex@kite.example' } } });
  await expect(dialog).toContainText('alex@kite.example · Pro plan');
  await dialog.getByRole('button', { name: /default$/ }).click();
  await expect(page.locator('[data-account="claude/side"]')).toContainText('Default on');
});

test('Cancel ends the sign-in and says so on the account', async ({ page }) => {
  await open(page, SIDE);
  const dialog = await signInFromSettings(page);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-account="claude/side"]')).toContainText('Sign-in cancelled');
  expect(await page.evaluate(() => window.signInMock.stopped)).toEqual(['run-1']);
});

test('each way a sign-in can end offers the next step', async ({ page }) => {
  await open(page, SIDE);
  const dialog = await signInFromSettings(page);
  await next(page, { state: 'same-login', sameAs: 'claude/main', status: { state: 'signed-in', login: { email: 'alex@mail.example' } } });
  await expect(dialog).toContainText('That\'s the login Claude · personal already uses');
  await expect(dialog.getByRole('button', { name: 'Keep it anyway' })).toBeVisible();
  await next(page, { state: 'too-long' });
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog).toContainText('No answer from your browser for 10 minutes');
  await next(page, { state: 'not-installed' });
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.getByRole('button', { name: 'Open Anthropic\'s install guide' })).toBeVisible();
  await next(page, { state: 'failed', output: 'Invalid code' });
  await dialog.getByRole('button', { name: 'Check again' }).click();
  await expect(dialog.getByTestId('account-sign-in-terminal')).toContainText('Invalid code');
  await next(page, { state: 'waiting', link: LINK, output: PROMPT, earlier: { email: 'alex@kite.example' } });
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog).toContainText('Sign in with alex@kite.example again');
  await dialog.getByRole('button', { name: 'Do it in a terminal tab' }).click();
  await expect.poll(() => page.evaluate(() => window.signInMock.tabs)).toEqual(['claude/side']);
  expect(await page.evaluate(() => window.signInMock.stopped.length)).toBe(5);
});

test('on a linked computer the prompt is open from the start, and the page opens in this browser', async ({ page }) => {
  const remoteDaemon = normalizeRemoteDaemonConfig({ client: { mode: 'remote', activeProfileId: 'studio', profiles: [], computers: [{ id: 'studio', label: 'studio-mac', routes: [{ id: 'lan:studio', kind: 'lan', source: 'link', baseUrl: 'http://192.0.2.7:42137', token: 'made-up' }] }] } });
  await open(page, SIDE, 'light-rounded', {}, { remoteDaemon });
  await page.keyboard.press('ControlOrMeta+Comma');
  await page.getByRole('button', { name: 'Accounts', exact: true }).click();
  await next(page, { state: 'waiting', link: LINK, output: PROMPT });
  await page.locator('[data-account="claude/side"]').getByRole('button', { name: /^Sign in on/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign in to Claude Code: side project on studio-mac' });
  await expect(dialog.getByTestId('account-sign-in-terminal')).toContainText('Paste code here');
  expect(await page.evaluate(() => window.signInMock.started)).toEqual(['claude/side elsewhere']);
  await dialog.getByRole('button', { name: 'Open sign-in in this browser' }).click();
  expect(await page.evaluate(() => window.signInMock.opened)).toEqual([LINK]);
});

test('a Session whose account is signed out says so, signs in over it and starts by itself', async ({ page }) => {
  await page.addInitScript(() => {
    let signedIn = false;
    window.letItStart = () => { signedIn = true; };
    document.addEventListener('DOMContentLoaded', () => {
      const invoke = window.electronAPI.invoke;
      window.electronAPI.invoke = (channel, ...args) => channel === 'panels:initialize' && !signedIn
        ? Promise.reject(new Error('Error invoking remote method \'daemon:invoke\': Error [ACCOUNT_SIGNED_OUT]: The account isn\'t signed in.'))
        : invoke(channel, ...args);
    });
  });
  await open(page, SIDE, 'light-rounded', { accounts: { claude: 'claude/side' } });
  await page.getByTestId('orchestration-session-shop').click();
  const card = page.getByTestId('account-signed-out');
  await expect(card).toContainText('Claude · side project isn\'t signed in on');
  await card.getByRole('button', { name: 'Use another account' }).click();
  await expect(page.getByRole('menuitem', { name: 'Claude · personal' })).toBeVisible();
  await page.keyboard.press('Escape');
  await card.getByRole('button', { name: 'Sign in…' }).click();
  await expect(page.getByRole('dialog', { name: 'Sign in to Claude Code: side project' })).toBeVisible();
  await page.evaluate(() => { window.letItStart?.(); window.signInMock.changed(); });
  await expect(card).toHaveCount(0);
  await expect(page.locator('.xterm-screen').first()).toBeAttached();
});

import { expect, test, type Page } from '@playwright/test';
import type { AccountSignIn, AgentAccount, AgentAccountStatus, StoppedSession } from '../shared/types/agentAccounts';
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
  'claude/spare': { state: 'signed-in', plan: 'Max', limitsAt: from(0), week: { leftPercent: 0, resetsAt: from(24 * 9) } },
  'claude/mute': { state: 'signed-in', plan: 'Pro' },
  'codex/main': { state: 'signed-in', plan: 'Plus' },
  'codex/team': { state: 'signed-in', plan: 'Business' },
} satisfies Record<string, AgentAccountStatus>;

const LINK = 'https://claude.ai/oauth/authorize?made-up=1';
const PROMPT = `Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n\u001b[94m${LINK}\u001b[39m\r\nPaste code here if prompted > `;

declare global {
  interface Window {
    /** The mock's running sign-in: a test sets what the tool does next and reads what reached it. */
    /** Accounts whose tool still works on its answer, until `answerNow`. */
    slowAccounts?: string[];
    answerNow?: () => void;
    signInMock: { next: Partial<AccountSignIn>; first: Partial<AccountSignIn>; started: string[]; stopped: string[]; typed: string; tabs: string[]; opened: string[]; leftBehind: string[]; changed: () => void; refusesTab?: boolean };
    letItStart?: () => void;
    /** The Sessions at a usage limit, what each click on their notice asked for, and why the next one is refused. */
    limitMock: { stopped: StoppedSession[]; asked: Array<{ sessions: string[]; account: string }>; refuse?: string; changed: () => void };
  }
}

const stop = (sessionId: string, name: string, minutesAgo: number, account: AgentAccount['id'] = 'claude/main'): StoppedSession => ({ sessionId, name, vendor: account.startsWith('claude') ? 'claude' : 'codex', account, at: from(-minutesAgo / 60), resetsAt: from(2) });
/** Sessions stop at the limit while the window is open. */
const stopSessions = (page: Page, stopped: StoppedSession[]) => page.evaluate(list => { window.limitMock.stopped = list; window.limitMock.changed(); }, stopped);

async function open(page: Page, accounts: AgentAccount[], theme = 'light-rounded', profiles?: boolean, fixture: SessionFixtureOptions = {}, session: Partial<Parameters<typeof installSessionsFixture>[1][number]> = {}) {
  await installSessionsFixture(page, [{ ...sessionFixture('shop', 'Shop launch', '', '', '2026-12-20T10:00:00.000Z'), ...session }], [], { initialConfig: { theme, ...(profiles !== undefined && { sessionProfilesEnabled: profiles }) }, ...fixture });
  await page.addInitScript(({ list, statuses }) => {
    let current = list;
    const listeners = new Set<() => void>();
    const mock: Window['signInMock'] = { next: {}, first: {}, started: [], stopped: [], typed: '', tabs: [], opened: [], leftBehind: [], changed: () => listeners.forEach(listener => listener()) };
    window.signInMock = mock;
    const limitListeners = new Set<() => void>();
    const limit: Window['limitMock'] = { stopped: [], asked: [], changed: () => limitListeners.forEach(listener => listener()) };
    window.limitMock = limit;
    const answer = <T,>(data: T) => Promise.resolve({ success: true, data });
    Object.assign(window.electronAPI, { accounts: {
      list: () => answer(current),
      status: async (id: string) => {
        if (window.slowAccounts?.includes(id)) await new Promise<void>(resolve => { window.answerNow = resolve; });
        return answer(Object.entries(statuses).find(([known]) => known === id)?.[1] ?? { state: 'signed-out' });
      },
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
      stopSignIn: (run: string, keep?: boolean) => { mock.stopped.push(`${run}${keep ? ' keep' : ''}`); return answer({}); },
      leftBehind: () => answer(mock.leftBehind),
      stopped: () => answer(limit.stopped),
      continueOn: (sessions: Array<{ sessionId: string }>, account: string) => {
        limit.asked.push({ sessions: sessions.map(session => session.sessionId), account });
        const { refuse } = limit;
        if (!refuse) limit.stopped = limit.stopped.filter(item => !sessions.some(session => session.sessionId === item.sessionId));
        return answer(sessions.map(({ sessionId }) => refuse ? { sessionId, error: refuse } : { sessionId }));
      },
      forTab: () => mock.refusesTab ? Promise.resolve({ success: false, error: 'Only this computer\'s owner can see its accounts.' }) : answer({ id: 'claude/side' }),
    }, openExternal: (url: string) => { mock.opened.push(url); return answer(true); } });
    const { events } = window.electronAPI;
    // The mock answers every event name itself, so a plain assignment to it would never be read.
    window.electronAPI.events = new Proxy(events, { get: (_target, name: keyof typeof events) => {
      const heard = name === 'onAccountsChanged' ? listeners : name === 'onAccountsStopped' ? limitListeners : undefined;
      return heard ? (callback: () => void) => { heard.add(callback); return () => heard.delete(callback); } : events[name];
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
  await expect(menu.getByRole('menuitemradio', { name: /personal/ })).toBeFocused();
  await expect(menu.getByRole('menuitemradio', { name: 'personal 4% left' })).toHaveAttribute('aria-checked', 'true');
  await expect(menu.getByRole('menuitemradio', { name: 'work has the most 62% left' })).toBeVisible();
  await expect(menu.getByRole('menuitemradio', { name: 'side project Not signed in' })).toBeVisible();
  await expect(menu.getByRole('menuitemradio', { name: /side project/ })).toHaveAttribute('aria-disabled', 'true');
  // Only Claude has a second account, so only Claude is offered.
  await expect(menu).not.toContainText('ChatGPT');
  await menu.getByRole('menuitemradio', { name: /side project/ }).click({ force: true });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitemradio', { name: /work/ }).click();
  await expect(page.getByTestId('session-account-chip')).toHaveText('work·62% left');
  // No agent of the Session runs, so there is nothing to say about the switch.
  await expect(page.getByText('New agents use')).toHaveCount(0);

  await openMenu(page);
  await page.getByTestId('session-account').press('ArrowRight');
  await expect(menu.getByRole('menuitemradio', { name: /work/ })).toHaveAttribute('aria-checked', 'true');
  await menu.getByRole('menuitemradio', { name: /personal/ }).click();
  // The default has 4% of its week left, so the title bar names it too, in amber.
  const chip = page.getByTestId('session-account-chip');
  await expect(chip).toHaveText('personal·4% left');
  await page.evaluate(() => { window.signInMock.leftBehind = ['claude/main', 'claude/main']; });
  await chip.click();
  await menu.getByRole('menuitemradio', { name: /work/ }).click();
  await expect(chip).toHaveText('work·62% left');
  const notice = page.getByRole('status').filter({ hasText: 'New agents use work' });
  await expect(notice).toContainText('2 running agents stay on personal until you restart them.');
  await notice.getByRole('button', { name: 'Undo' }).click();
  await expect(chip).toHaveText('personal·4% left');
  await expect(notice).toHaveCount(0);
});

test('with two or more accounts the title bar names the default in use, with what is left when that is known', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' }));
  await open(page, [account('claude', 'work', 'work', true), account('claude', 'side', 'side project')]);
  await page.getByTestId('orchestration-session-shop').click();
  const chip = page.getByTestId('session-account-chip');
  await expect(chip).toHaveText('work·62% left');
  await page.evaluate(() => window.electronAPI.accounts.setDefault('claude/side'));
  await expect(chip).toHaveText('side project');
});

test('the menu and Settings say of every account what is left, that it is being checked, or that it is not known, without choosing it', async ({ page }) => {
  await page.addInitScript(() => { window.slowAccounts = ['claude/spare']; });
  await open(page, [...ORIGINAL, account('claude', 'spare', 'spare'), account('claude', 'mute', 'studio')]);
  await openMenu(page);
  await page.getByTestId('session-account').click();
  const menu = page.getByTestId('session-account-menu');
  await expect(menu.getByRole('menuitemradio', { name: 'personal 4% left' })).toHaveAttribute('aria-checked', 'true');
  await expect(menu.getByRole('menuitemradio', { name: 'spare Checking…' })).toBeVisible();
  await expect(menu.getByRole('menuitemradio', { name: 'studio Not known' })).toBeVisible();
  if (process.env.PANE_VERIFY_DIR) await page.screenshot({ path: `${process.env.PANE_VERIFY_DIR}/accounts-menu-1.png` });
  await page.evaluate(() => window.answerNow?.());
  await expect(menu.getByRole('menuitemradio', { name: /^spare Blocked until / })).toBeVisible();
  await expect(menu.getByRole('menuitemradio', { name: /personal/ })).toHaveAttribute('aria-checked', 'true');
  if (process.env.PANE_VERIFY_DIR) await page.screenshot({ path: `${process.env.PANE_VERIFY_DIR}/accounts-menu-2.png` });

  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+Comma');
  await page.getByRole('button', { name: 'Accounts', exact: true }).click();
  await expect(page.locator('[data-account="claude/spare"]')).toContainText('Blocked until');
  await expect(page.locator('[data-account="claude/mute"]')).toContainText('Not known');
  if (process.env.PANE_VERIFY_DIR) await page.screenshot({ path: `${process.env.PANE_VERIFY_DIR}/accounts-settings.png` });
});

const createInput = (page: Page) => page.evaluate(() => {
  // SAFETY: installSessionsFixture adds this control before the app loads.
  const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationCreateInputs: () => JsonObject[] } };
  return mockWindow.__paneTestElectronMock.getOrchestrationCreateInputs()[0];
});

for (const profiles of [true, false]) {
  test(`New Session ${profiles ? 'page' : 'dialog'}: says what is left of the default, marks the account that has the most, and creates on it once tapped`, async ({ page }) => {
    await open(page, [...ORIGINAL, account('claude', 'work', 'work'), account('claude', 'side', 'side project')], 'light-rounded', profiles);
    await page.getByTestId('new-orchestration-session').click();
    const button = page.getByRole('button', { name: 'Claude account: personal, 4% left' });
    // Escape closes the list, not New Session.
    await button.click();
    const list = page.getByRole('menu', { name: 'Claude account' });
    await expect(list.getByRole('menuitemradio', { name: /side project/ })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await button.click();
    await list.getByRole('menuitemradio', { name: 'work has the most 62% left' }).click();
    await expect(page.getByRole('button', { name: 'Claude account: work, 62% left' })).toBeVisible();
    await page.getByRole('button', { name: profiles ? 'Create session' : 'Create Session', exact: true }).click();
    await expect.poll(() => createInput(page)).toMatchObject({ agent: 'claude', accounts: { claude: 'claude/work' } });
  });
}

test('in a narrow window a long account name moves below the computer instead of over it', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 700 });
  await open(page, [{ ...ORIGINAL[0], name: 'Harbour Street bakery and cafe, spring' }, account('claude', 'work', 'work')], 'light-rounded', true);
  await page.getByTestId('new-orchestration-session').click();
  await expect(page.getByTestId('new-session-account')).toContainText('4% left');
  const row = page.getByTestId('create-new-under-row');
  const [run, used, line] = [await row.getByRole('button', { name: 'Run on' }).boundingBox(), await page.getByTestId('new-session-account').boundingBox(), await row.boundingBox()];
  if (!run || !used || !line) throw new Error('the line is not shown');
  expect(used.x >= run.x + run.width || used.y >= run.y + run.height).toBe(true);
  expect(used.x + used.width).toBeLessThanOrEqual(line.x + line.width);
});

test('a linked computer uses its own accounts and limits, and an older Pane there offers no choice', async ({ page }) => {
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
  const button = page.getByTestId('new-session-account');
  await button.click();
  await page.getByRole('menuitemradio', { name: /^work/ }).click();
  await runOn('old-box');
  // It doesn't say when it asked, so its number isn't trusted.
  await expect(button).toHaveText('Claude account: studio. Update Pane on old-box to choose another account here.');
  await expect(page.getByRole('button', { name: /^Claude account/ })).toHaveCount(0);
  await runOn('build-box');
  // What was picked for this computer isn't carried over.
  await expect(button).toHaveText('studio·48% left');
  await button.click();
  await page.getByRole('menuitemradio', { name: /^work/ }).click();
  await page.getByTestId('create-new-submit').click();
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installElectronApiMock installs this controller before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getMachineRuns: () => Array<{ machineId: string; command: JsonObject }> } };
    return mockWindow.__paneTestElectronMock.getMachineRuns();
  })).toContainEqual({ machineId: 'build-box', command: { type: 'create-session', input: expect.objectContaining({ accounts: { claude: 'claude/work' } }) } });
});

test('with one login per tool New Session says what is left, offers no choice and sends none', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' }));
  await open(page, ORIGINAL, 'light-rounded', true);
  await page.getByTestId('new-orchestration-session').click();
  await expect(page.getByTestId('create-new-submit')).toBeVisible();
  await expect(page.getByTestId('new-session-account')).toHaveText('Claude account: 4% of the week left');
  await expect(page.getByRole('button', { name: /^Claude account/ })).toHaveCount(0);
  await page.getByTestId('orchestration-session-shop').click();
  await expect(page.getByTestId('session-account-chip')).toHaveText('Claude account: 4% of the week left');
  await page.getByTestId('new-orchestration-session').click();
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
  const [work, personal] = [row.getByRole('button', { name: 'work' }).first(), page.locator('[data-account="claude/main"]').getByRole('button', { name: 'personal' }).first()];
  await expect(personal).toHaveAttribute('aria-pressed', 'true');
  await work.click();
  await expect(work).toHaveAttribute('aria-pressed', 'true');
  await expect(personal).toHaveAttribute('aria-pressed', 'false');
  // Easy to tap by accident, so it says what changed and takes it back.
  const notice = page.getByRole('status').filter({ hasText: 'New agents use work' });
  await notice.getByRole('button', { name: 'Undo' }).click();
  await expect(personal).toHaveAttribute('aria-pressed', 'true');
  await expect(notice).toHaveCount(0);
  expect(await page.evaluate(() => window.signInMock.started)).toEqual([]);

  await page.getByRole('button', { name: 'Add account to ChatGPT' }).click();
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
  await page.locator('[data-account="claude/side"]').getByRole('button', { name: 'Sign in to side project' }).click();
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
  await expect(page.locator('[data-account="claude/side"]').getByRole('button', { name: 'side project' }).first()).toHaveAttribute('aria-pressed', 'true');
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
  const remoteDaemon = { client: { mode: 'remote', activeProfileId: 'studio', profiles: [], computers: [{ id: 'studio', label: 'studio-mac', routes: [{ id: 'lan:studio', kind: 'lan', source: 'link', baseUrl: 'http://192.0.2.7:42137', token: 'made-up' }] }] } };
  await open(page, SIDE, 'light-rounded', undefined, { initialConfig: { remoteDaemon } });
  await page.keyboard.press('ControlOrMeta+Comma');
  await page.getByRole('button', { name: 'Accounts', exact: true }).click();
  await next(page, { state: 'waiting', link: LINK, output: PROMPT });
  await page.locator('[data-account="claude/side"]').getByRole('button', { name: 'Sign in to side project' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign in to Claude Code: side project on studio-mac' });
  await expect(dialog.getByTestId('account-sign-in-terminal')).toContainText('Paste code here');
  expect(await page.evaluate(() => window.signInMock.started)).toEqual(['claude/side elsewhere']);
  await dialog.getByRole('button', { name: 'Open sign-in in this browser' }).click();
  expect(await page.evaluate(() => window.signInMock.opened)).toEqual([LINK]);
});

const refuseToStart = (page: Page) => page.addInitScript(() => {
  let signedIn = false;
  window.letItStart = () => { signedIn = true; };
  document.addEventListener('DOMContentLoaded', () => {
    const invoke = window.electronAPI.invoke;
    window.electronAPI.invoke = (channel, ...args) => channel === 'panels:initialize' && !signedIn
      ? Promise.reject(new Error('Error invoking remote method \'daemon:invoke\': Error [ACCOUNT_SIGNED_OUT]: The account isn\'t signed in.'))
      : invoke(channel, ...args);
  });
});

test('a Session whose account can\'t be read keeps the reason and Retry', async ({ page }) => {
  await refuseToStart(page);
  await open(page, SIDE);
  await page.evaluate(() => { window.signInMock.refusesTab = true; });
  await page.getByTestId('orchestration-session-shop').click();
  await expect(page.getByText('Terminal could not load: The account isn\'t signed in.')).toBeVisible();
  await page.evaluate(() => window.letItStart?.());
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('Terminal could not load')).toHaveCount(0);
});

test('a Session whose account is signed out says so, signs in over it and starts by itself', async ({ page }) => {
  await refuseToStart(page);
  await open(page, SIDE, 'light-rounded', undefined, {}, { accounts: { claude: 'claude/side' } });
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

test.describe('an account that runs out', () => {
  const WORK = account('claude', 'work', 'work');
  const SIDE = account('claude', 'side', 'side project');

  test('is one notice for every Session it stopped, and one click sets them all going on the next account', async ({ page }) => {
    await open(page, [...ORIGINAL, WORK, SIDE], 'light-rounded', true);
    const notice = page.getByTestId('used-up-notice');
    await expect(notice).toHaveCount(0);
    await stopSessions(page, [stop('shop', 'Shop launch', 3), stop('farm', 'Farm', 2), stop('docs', 'Docs', 1)]);
    await expect(notice).toHaveCount(1);
    await expect(notice).toContainText('Claude \u00b7 personal is used up until');
    await expect(notice).toContainText('3 Sessions stopped before they were finished: Shop launch, Farm, Docs.');
    await expect(page.getByTestId('used-up-what')).toHaveText('Starts a new chat in Codex that reads the old one first.');
    // Nothing moves until the person asks.
    expect(await page.evaluate(() => window.limitMock.asked)).toEqual([]);
    await notice.getByRole('button', { name: 'Go on with ChatGPT \u00b7 personal' }).click();
    await expect(notice).toHaveCount(0);
    expect(await page.evaluate(() => window.limitMock.asked)).toEqual([{ sessions: ['shop', 'farm', 'docs'], account: 'codex/main' }]);
  });

  test('offers another Claude account of the person\'s in the list, and as the button without Profiles', async ({ page }) => {
    await open(page, [...ORIGINAL, WORK], 'light-rounded', true);
    await stopSessions(page, [{ ...stop('shop', 'Shop launch', 1), others: 1 }]);
    const notice = page.getByTestId('used-up-notice');
    // Another agent takes only the Session's lead chat; its workers' chats can only go to an account of theirs.
    await expect(page.getByTestId('used-up-what')).toHaveText('Starts a new chat in Codex that reads the old one first. 1 more stopped tab stays as it is.');
    await stopSessions(page, [{ ...stop('shop', 'Shop launch', 1), others: 3 }]);
    await notice.getByRole('button', { name: 'Other choices' }).click();
    const other = page.getByRole('menuitem', { name: /Claude \u00b7 work/ });
    await expect(other).toContainText('62% of the week left. The chat goes on there, or in a new one that reads it first. 3 more stopped tabs go along.');
    await other.click();
    await expect.poll(() => page.evaluate(() => window.limitMock.asked)).toEqual([{ sessions: ['shop'], account: 'claude/work' }]);
  });

  test('never offers a second ChatGPT account: OpenAI\'s terms forbid getting around a limit', async ({ page }) => {
    await open(page, [...ORIGINAL, account('codex', 'team', 'team'), WORK], 'light-rounded', false);
    await stopSessions(page, [stop('shop', 'Shop launch', 1, 'codex/main')]);
    const notice = page.getByTestId('used-up-notice');
    await expect(notice).toContainText('ChatGPT \u00b7 personal is used up until');
    await expect(page.getByTestId('used-up-what')).toHaveText('Nothing else can go on now. To go on with Claude Code, turn on Profiles in Settings \u203a Advanced.');
    await expect(notice).not.toContainText('team');
  });

  test('takes a Session back from Claude only to the ChatGPT account it uses', async ({ page }) => {
    await open(page, [...ORIGINAL, account('codex', 'team', 'team')], 'light-rounded', true, {}, { accounts: { codex: 'codex/team' } });
    await stopSessions(page, [stop('shop', 'Shop launch', 3), stop('farm', 'Farm', 2), stop('docs', 'Docs', 1)]);
    const notice = page.getByTestId('used-up-notice');
    await expect(notice.getByRole('button', { name: 'Go on with ChatGPT \u00b7 personal' })).toBeEnabled();
    await expect(page.getByTestId('used-up-what')).toHaveText('Starts a new chat in Codex that reads the old one first. Shop launch stays: it uses another ChatGPT account.');
    await notice.getByRole('button', { name: 'Other choices' }).click();
    const team = page.getByRole('menuitem', { name: /ChatGPT \u00b7 team/ });
    await expect(team).toContainText('Farm, Docs stay: they use another ChatGPT account.');
    await team.click();
    await expect.poll(() => page.evaluate(() => window.limitMock.asked)).toEqual([{ sessions: ['shop'], account: 'codex/team' }]);
    // The others still wait, for the account they use.
    await expect(notice).toContainText('2 Sessions stopped');
    await notice.getByRole('button', { name: 'Go on with ChatGPT \u00b7 personal' }).click();
    await expect.poll(() => page.evaluate(() => window.limitMock.asked)).toEqual([{ sessions: ['shop'], account: 'codex/team' }, { sessions: ['farm', 'docs'], account: 'codex/main' }]);
  });

  test('offers only accounts that can go on, and the Accounts page when there is none', async ({ page }) => {
    await open(page, [...ORIGINAL, SIDE, account('claude', 'spare', 'spare')], 'light-rounded', false);
    await stopSessions(page, [stop('shop', 'Shop launch', 1)]);
    const notice = page.getByTestId('used-up-notice');
    await expect(notice).toContainText('Nothing else can go on now.');
    await expect(notice.getByRole('button', { name: /Go on/ })).toHaveCount(0);
    await notice.getByRole('button', { name: 'Open Accounts' }).click();
    await expect(page.getByRole('heading', { name: 'Accounts' }).first()).toBeVisible();
  });

  test('stays away with one login per tool and nothing to go on with, where the chat already says it all', async ({ page }) => {
    await open(page, ORIGINAL, 'light-rounded', false);
    await stopSessions(page, [stop('shop', 'Shop launch', 1)]);
    await page.waitForTimeout(500);
    await expect(page.getByTestId('used-up-notice')).toHaveCount(0);
  });

  test('stays quiet after Not now, until the person\'s own message stops at the limit again', async ({ page }) => {
    await open(page, [...ORIGINAL, WORK]);
    await page.getByTestId('orchestration-session-shop').click();
    await stopSessions(page, [stop('shop', 'Shop launch', 1)]);
    const notice = page.getByTestId('used-up-notice');
    await notice.getByRole('button', { name: 'Not now' }).click();
    await expect(notice).toHaveCount(0);
    // A worker's report stops the one on screen again, and another Session stops by itself: the person has said not now.
    await stopSessions(page, [stop('shop', 'Shop launch', -1), stop('farm', 'Farm', -1)]);
    await page.waitForTimeout(500);
    await expect(notice).toHaveCount(0);
    await stopSessions(page, [{ ...stop('shop', 'Shop launch', -1), person: true }, stop('farm', 'Farm', -1)]);
    await expect(notice).toContainText('Shop launch stopped before it was finished.');
  });

  // The Sessions can run on another computer, and its clock stamps their stops.
  for (const [clock, minutesAgo] of [['ahead', -5], ['behind', 5]] as const) {
    test(`takes Not now for the stop on screen when that computer's clock is ${clock}`, async ({ page }) => {
      await open(page, [...ORIGINAL, WORK]);
      await stopSessions(page, [{ ...stop('shop', 'Shop launch', minutesAgo), person: true }]);
      const notice = page.getByTestId('used-up-notice');
      await notice.getByRole('button', { name: 'Not now' }).click();
      await expect(notice).toHaveCount(0);
      // The person's next message stops a minute later.
      await stopSessions(page, [{ ...stop('shop', 'Shop launch', minutesAgo - 1), person: true }]);
      await expect(notice).toContainText('Shop launch stopped before it was finished.');
    });
  }

  test('says why a Session could not go on, and keeps the notice', async ({ page }) => {
    await open(page, [...ORIGINAL, WORK]);
    await stopSessions(page, [stop('shop', 'Shop launch', 1)]);
    await page.evaluate(() => { window.limitMock.refuse = 'Claude \u00b7 work is used up too, so this Session wasn\'t moved.'; });
    await page.getByRole('button', { name: 'Go on with Claude \u00b7 work' }).click();
    await expect(page.getByText('Shop launch: Claude \u00b7 work is used up too')).toBeVisible();
  });
});

import { expect, test, type Page } from '@playwright/test';
import type { AccountSignIn, AgentAccount, AgentAccountStatus } from '../shared/types/agentAccounts';
import type { MachineCommand, MachineConnectionsEvent, MachineState } from '../shared/types/machineConnections';
import type { JsonObject, JsonValue } from '../shared/validation/boundaryDecoder';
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
  'codex/main': { state: 'signed-in', plan: 'Plus', login: { email: 'alex@mail.example' } },
} satisfies Record<string, AgentAccountStatus>;

const LINK = 'https://claude.ai/oauth/authorize?made-up=1';
const PROMPT = `Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n\u001b[94m${LINK}\u001b[39m\r\nPaste code here if prompted > `;

declare global {
  interface Window {
    /** The mock's running sign-in: a test sets what the tool does next and reads what reached it. */
    sessionGroupsHere?: object[];
    /** Accounts whose tool still works on its answer, until `answerNow`. */
    slowAccounts?: string[];
    answerNow?: () => void;
    signInMock: { next: Partial<AccountSignIn>; first: Partial<AccountSignIn>; started: string[]; stopped: string[]; typed: string; tabs: string[]; opened: string[]; leftBehind: string[]; changed: () => void; refusesTab?: boolean };
    letItStart?: () => void;
    /** The other computers' accounts, as `machines:read` and `machines:run` answer them; changed by what the page sends. */
    computerAccounts: Record<string, ComputerAccounts>;
    /** What the page sent: `computer action id-or-run`. */
    accountRuns: string[];
  }
}

interface ComputerAccounts {
  accounts: AgentAccount[];
  statuses: Record<string, AgentAccountStatus>;
  /** A Pane from before `accounts:own:*`. */
  older?: boolean;
  /** That computer can't prove this one is its owner's. */
  refuses?: boolean;
  /** What the running sign-in says when asked. */
  signIn?: Partial<AccountSignIn>;
}

async function open(page: Page, accounts: AgentAccount[], theme = 'light-rounded', profiles?: boolean, fixture: SessionFixtureOptions = {}, session: Partial<Parameters<typeof installSessionsFixture>[1][number]> = {}, others: Record<string, ComputerAccounts> = {}) {
  await installSessionsFixture(page, [{ ...sessionFixture('shop', 'Shop launch', '', '', '2026-12-20T10:00:00.000Z'), ...session }], [], { ...fixture, initialConfig: { theme, ...(profiles !== undefined && { sessionProfilesEnabled: profiles }), ...fixture.initialConfig } });
  await page.addInitScript(({ list, statuses, others }) => {
    window.computerAccounts = others;
    window.accountRuns = [];
    // SAFETY: installElectronApiMock installs this controller before the app loads.
    const emitChanged = (machineId: string) => (window as typeof window & { __paneTestElectronMock: { emitMachineEvent(event: MachineConnectionsEvent): void } }).__paneTestElectronMock.emitMachineEvent({ type: 'event', machineId, channel: 'accounts:changed', args: [] });
    let current = list;
    const listeners = new Set<() => void>();
    const mock: Window['signInMock'] = { next: {}, first: {}, started: [], stopped: [], typed: '', tabs: [], opened: [], leftBehind: [], changed: () => { listeners.forEach(listener => listener()); emitChanged('local'); } };
    window.signInMock = mock;
    /** What a finished sign-in left its account at. */
    const signedIn = new Map<string, AgentAccountStatus>();
    const answer = <T,>(data: T) => Promise.resolve({ success: true, data });
    if (window.sessionGroupsHere) Object.assign(window.electronAPI, { sessionGroups: { list: () => answer(window.sessionGroupsHere) } });
    Object.assign(window.electronAPI, { accounts: {
      list: () => answer(current),
      status: async (id: string) => {
        if (window.slowAccounts?.includes(id)) await new Promise<void>(resolve => { window.answerNow = resolve; });
        return answer(signedIn.get(id) ?? Object.entries(statuses).find(([known]) => known === id)?.[1] ?? { state: 'signed-out' });
      },
      add: (vendor: 'claude' | 'codex', name: string) => {
        const added = { id: `${vendor}/${name}` as const, vendor, name, isDefault: false, folder: `/made/up/${vendor}/${name}` };
        current = [...current, added];
        mock.changed();
        return answer(added);
      },
      setDefault: (id: string) => {
        const vendor = id.split('/')[0];
        current = current.map(item => item.vendor === vendor ? { ...item, isDefault: item.id === id } : item);
        mock.changed();
        return answer({ id });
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
        const { status } = mock.next;
        if (mock.next.state === 'done' && status) signedIn.set(mock.started.at(-1)?.split(' ')[0] ?? '', status);
        const output = mock.next.output ?? '';
        return answer({ run, state: 'starting', ...mock.next, output: output.slice(from), next: output.length });
      },
      typeInSignIn: (_run: string, data: string) => { mock.typed += data; return answer({}); },
      stopSignIn: (run: string, keep?: boolean) => { mock.stopped.push(`${run}${keep ? ' keep' : ''}`); return answer({}); },
      leftBehind: () => answer(mock.leftBehind),
      forTab: () => mock.refusesTab ? Promise.resolve({ success: false, error: 'Only this computer\'s owner can see its accounts.' }) : answer({ id: 'claude/side' }),
    }, openExternal: (url: string) => { mock.opened.push(url); return answer(true); } });
    const { events } = window.electronAPI;
    // The mock answers every event name itself, so a plain assignment to it would never be read.
    window.electronAPI.events = new Proxy(events, { get: (_target, name: keyof typeof events) => name === 'onAccountsChanged'
      ? (callback: () => void) => { listeners.add(callback); return () => listeners.delete(callback); }
      : events[name] });

    // Settings > Accounts asks every computer over machines:*, this one too.
    const { machines } = window.electronAPI;
    const refuse = (code: string) => Promise.reject(new Error(`Error invoking remote method 'machines:read': Error [${code}]: Refused.`));
    // SAFETY: the page decodes every answer itself, so the mock's answers need no more than their JSON.
    const result = async (machineId: string, data: Promise<object>) => ({ machineId, data: await data as JsonValue });
    const read: typeof machines.read = (machineId, channel, args) => {
      if (!channel.startsWith('accounts:')) return machines.read(machineId, channel, args);
      // SAFETY: the page sends `{ id }`, or nothing for a list.
      const { id } = (args?.[0] ?? { id: 'claude/main' }) as { id: AgentAccount['id'] };
      const api = window.electronAPI.accounts!;
      if (machineId === 'local') return result(machineId, channel.endsWith('list') ? api.list() : api.status(id));
      const there = window.computerAccounts[machineId];
      if (!there) return machines.read(machineId, channel, args);
      if (channel.startsWith('accounts:own:') && there.older) return refuse('ERR_UNKNOWN_CHANNEL');
      if (channel.startsWith('accounts:own:') && there.refuses) return refuse('ERR_ACCOUNTS_OWN_COMPUTER_REQUIRED');
      return result(machineId, answer(channel.endsWith('list') ? there.accounts : there.statuses[id] ?? { state: 'signed-out' }));
    };
    const run: typeof machines.run = (machineId, command: MachineCommand) => {
      if (command.type !== 'account') return machines.run(machineId, command);
      const { action } = command;
      // SAFETY: the page builds these requests; the mock reads only the fields each action has.
      const request = command.request as { id: `claude/${string}`; name: string; vendor: 'claude' | 'codex'; run: string; data: string; from: number; elsewhere: boolean; keep?: boolean };
      window.accountRuns.push(`${machineId} ${action} ${request.id ?? request.run ?? request.name}`);
      if (machineId === 'local') {
        const api = window.electronAPI.accounts!;
        switch (action) {
          case 'add': return result(machineId, request.id ? answer({ id: request.id }) : api.add(request.vendor, request.name));
          case 'set-default': return result(machineId, api.setDefault(request.id));
          case 'left-behind': return result(machineId, api.leftBehind(request.id));
          case 'sign-in-start': return result(machineId, api.startSignIn(request.id, request.elsewhere));
          case 'sign-in-read': return result(machineId, api.readSignIn(request.run, request.from));
          case 'sign-in-type': return result(machineId, api.typeInSignIn(request.run, request.data));
          case 'sign-in-stop': return result(machineId, api.stopSignIn(request.run, request.keep));
          default: return result(machineId, answer({ id: request.id }));
        }
      }
      const there = window.computerAccounts[machineId];
      if (action === 'add' && !there.accounts.some(item => item.id === request.id)) there.accounts.push({ id: request.id, vendor: request.vendor, name: request.name, isDefault: false, folder: `/made/up/${request.id}` });
      if (action === 'rename') there.accounts = there.accounts.map(item => item.id === request.id ? { ...item, name: request.name } : item);
      if (action === 'remove') there.accounts = there.accounts.filter(item => item.id !== request.id);
      if (action === 'set-default') there.accounts = there.accounts.map(item => item.vendor === request.id.split('/')[0] ? { ...item, isDefault: item.id === request.id } : item);
      if (['add', 'rename', 'remove', 'set-default'].includes(action)) emitChanged(machineId);
      if (action === 'left-behind') return result(machineId, answer([]));
      if (action === 'sign-in-start') return result(machineId, answer({ run: request.id, state: 'starting', output: '', next: 0 }));
      if (action === 'sign-in-read') {
        const view = { state: 'starting', ...there.signIn };
        if (view.state === 'done' && view.status) there.statuses[request.run] = view.status;
        const output = view.output ?? '';
        return result(machineId, answer({ run: request.run, ...view, output: output.slice(request.from), next: output.length }));
      }
      return result(machineId, answer({ id: request.id }));
    };
    window.electronAPI.machines = { ...machines, read, run };
  }, { list: accounts, statuses: STATUSES, others });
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

test('a Session shows its group\'s account, and picking that one leaves it following the group', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
    const group = { id: 'client', name: 'Client', icon: { kind: 'letter', letter: 'C' }, color: '#3c7aa8', position: 0, updatedAt: 1, permissions: { accounts: { chosen: { claude: 'claude/work' }, at: 1 } } };
    window.sessionGroupsHere = [group];
  });
  await open(page, [...ORIGINAL, account('claude', 'work', 'work')], 'light-rounded', undefined, {}, { groupId: 'client' });
  await page.getByTestId('orchestration-session-shop').click();
  const chip = page.getByTestId('session-account-chip');
  await expect(chip).toHaveText('work·62% left');
  const menu = page.getByTestId('session-account-menu');
  const pick = async (name: RegExp) => { await chip.click(); await menu.getByRole('menuitemradio', { name }).click(); };
  // The computer's default is a choice of its own here.
  await pick(/personal/);
  await expect(chip).toHaveText('personal·4% left');
  await pick(/work/);
  await expect(chip).toHaveText('work·62% left');
  const saved = await page.evaluate(async () => (await window.electronAPI.orchestrationSessions.list()).data?.sessions[0].accounts);
  expect(saved).toEqual({});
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
  await page.evaluate(() => { window.slowAccounts = []; window.answerNow?.(); });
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

  await page.getByRole('button', { name: 'Add account' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add an account' });
  // With one computer there is none to choose.
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);
  await dialog.getByRole('radio', { name: 'ChatGPT' }).click();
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
  await refuseToStart(page);
  await open(page, SIDE, 'light-rounded', undefined, { initialConfig: { remoteDaemon } }, { accounts: { claude: 'claude/side' } });
  await next(page, { state: 'waiting', link: LINK, output: PROMPT });
  await page.getByTestId('orchestration-session-shop').click();
  await page.getByTestId('account-signed-out').getByRole('button', { name: 'Sign in…' }).click();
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

const EMAIL = (email: string, more: Partial<AgentAccountStatus> = {}): AgentAccountStatus => ({ state: 'signed-in', plan: 'Max', login: { email }, limitsAt: from(0), week: { leftPercent: 70, resetsAt: from(90) }, ...more });
const computer = (id: string, more: Partial<MachineState> = {}): MachineState => ({ id, label: id, kind: 'remote', status: 'online', offlineSince: null, mine: true, ...more });
const LOCAL: MachineState = { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null };
const saved = (id: string) => ({ id, label: id, routes: [{ id: `lan:${id}`, kind: 'lan' as const, source: 'link' as const, baseUrl: `http://192.0.2.7:42137/${id}`, token: 'made-up' }] });
/** This computer and `machines`, with `others`' accounts on them. */
const openComputers = (page: Page, accounts: AgentAccount[], machines: MachineState[], others: Record<string, ComputerAccounts>, theme?: string) => open(page, accounts, theme, undefined, {
  machineConnections: { machines: [LOCAL, ...machines], reads: {} },
  initialConfig: { remoteDaemon: { client: { mode: 'local', activeProfileId: null, profiles: [], computers: machines.map(({ id }) => saved(id)) } } },
}, {}, others);
const openAccounts = async (page: Page) => {
  await page.keyboard.press('ControlOrMeta+Comma');
  await page.getByRole('button', { name: 'Accounts', exact: true }).click();
};
const on = (page: Page, id: string) => page.locator(`[data-computer="${id}"]`);
const shot = async (page: Page, name: string) => { if (process.env.PANE_VERIFY_DIR) await page.screenshot({ path: `${process.env.PANE_VERIFY_DIR}/${name}.png` }); };
const STUDIO = (): ComputerAccounts => ({
  accounts: [account('claude', 'main', 'main', true), account('claude', 'work', 'work'), account('codex', 'main', 'main', true)],
  statuses: { 'claude/main': EMAIL('sam@studio.example'), 'claude/work': { state: 'signed-out' }, 'codex/main': EMAIL('alex@mail.example', { plan: 'Plus' }) },
});

test('Settings lists every computer\'s accounts under its name, this one first, and what each may do there', async ({ page }) => {
  await openComputers(page, [...ORIGINAL, account('claude', 'work', 'work')], [
    computer('studio-mini'), computer('old-mini'), computer('away-mini', { status: 'offline', offlineSince: 1 }), computer('watched-mini', { access: 'read' }), computer('team-mini', { mine: false }), computer('unsure-mini'),
  ], { 'studio-mini': STUDIO(), 'old-mini': { ...STUDIO(), older: true }, 'team-mini': STUDIO(), 'unsure-mini': { ...STUDIO(), refuses: true } });
  await openAccounts(page);
  await expect(page.locator('[data-computer]').first()).toHaveAttribute('data-computer', 'local');
  const studio = on(page, 'studio-mini');
  // The same name is another login there, so the email says which.
  await expect(studio.locator('[data-account="claude/main"]').getByTestId('account-email')).toHaveText('sam@studio.example');
  await expect(on(page, 'local').locator('[data-account="codex/main"]').getByTestId('account-email')).toHaveText('alex@mail.example');
  await expect(studio.getByRole('button', { name: 'Sign in to work on studio-mini' })).toBeVisible();

  const old = on(page, 'old-mini');
  await expect(old).toContainText('Update Pane on old-mini to change these');
  await expect(old.locator('[data-account="claude/work"]')).toContainText('Not signed in');
  await expect(old.getByRole('button', { name: /^(Sign in|Actions|Make)/ })).toHaveCount(0);
  await expect(old.getByRole('button', { name: /work/ })).toBeDisabled();
  await expect(on(page, 'away-mini')).toContainText('Its accounts show here when it’s back.');
  await expect(on(page, 'watched-mini')).toContainText('You can only view this computer');
  await expect(on(page, 'team-mini')).toContainText('If it is yours, turn on This is my computer');
  await expect(on(page, 'unsure-mini')).toContainText('It doesn’t know this computer as yours.');
  for (const id of ['away-mini', 'watched-mini', 'team-mini', 'unsure-mini']) await expect(on(page, id).getByTestId('account-row')).toHaveCount(0);
  await shot(page, 'computers');
});

test('a change on another computer goes to that one, and says so', async ({ page }) => {
  await openComputers(page, ORIGINAL, [computer('studio-mini')], { 'studio-mini': { ...STUDIO(), statuses: { ...STUDIO().statuses, 'claude/work': EMAIL('alex@kite.example') } } });
  await openAccounts(page);
  const work = on(page, 'studio-mini').locator('[data-account="claude/work"]');
  await work.getByRole('button', { name: /work/ }).first().click();
  await expect(work.getByRole('button', { name: /work/ }).first()).toHaveAttribute('aria-pressed', 'true');
  const notice = page.getByRole('status').filter({ hasText: 'New agents on studio-mini use work' });
  await notice.getByRole('button', { name: 'Undo' }).click();
  await expect(on(page, 'studio-mini').locator('[data-account="claude/main"]').getByRole('button', { name: /main/ }).first()).toHaveAttribute('aria-pressed', 'true');
  const menu = work.getByRole('button', { name: 'Actions for Claude · work on studio-mini' });
  await menu.click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('kite');
  await page.keyboard.press('Enter');
  await expect(work).toContainText('kite');
  await menu.or(work.getByRole('button', { name: /^Actions/ })).first().click();
  await page.getByRole('menuitem', { name: 'Remove from Pane…' }).click();
  await expect(page.getByRole('dialog')).toContainText('On studio-mini that is /made/up/claude/work.');
  await shot(page, 'remove');
  await page.getByRole('button', { name: 'Remove from Pane' }).click();
  await expect(work).toHaveCount(0);
  const runs = await page.evaluate(() => window.accountRuns);
  expect(runs.filter(run => !run.includes('left-behind'))).toEqual(['studio-mini set-default claude/work', 'studio-mini set-default claude/main', 'studio-mini rename claude/work', 'studio-mini remove claude/work']);
});

const signInOn = (page: Page, id: string, view: Partial<AccountSignIn>) => page.evaluate(([machine, value]) => { window.computerAccounts[machine].signIn = value; }, [id, view] as const);

test('Add account names it once and signs in on each ticked computer in turn', async ({ page }) => {
  await openComputers(page, ORIGINAL, [computer('studio-mini'), computer('garage-mini'), computer('away-mini', { status: 'offline', offlineSince: 1 }), computer('old-mini')], {
    'studio-mini': STUDIO(), 'garage-mini': STUDIO(), 'old-mini': { ...STUDIO(), older: true },
  });
  await openAccounts(page);
  await expect(on(page, 'garage-mini').getByTestId('account-row')).toHaveCount(3);
  await page.getByRole('button', { name: 'Add account' }).click();
  const add = page.getByRole('dialog', { name: 'Add an account' });
  await add.getByLabel('Name it').fill('work');
  // Taken on another computer is taken: the name goes to all of them.
  await expect(add).toContainText('already');
  await add.getByLabel('Name it').fill('kite');
  await expect(add.getByRole('checkbox', { name: /away-mini/ })).toBeDisabled();
  await expect(add).toContainText('Update Pane there first');
  await shot(page, 'add');
  await add.getByRole('button', { name: 'Continue to sign in' }).click();

  const dialog = page.getByRole('dialog', { name: 'Sign in to Claude Code: kite' });
  const step = (id: string) => dialog.locator(`[data-testid="sign-in-step"][data-computer="${id}"]`);
  await expect(step('local')).toContainText('Now');
  await expect(step('studio-mini')).toContainText('Next');
  await expect(step('garage-mini')).toContainText('Later');
  await next(page, { state: 'done', status: EMAIL('alex@kite.example') });
  await expect(step('local')).toContainText('Signed in');

  // There the page can't come back by itself, so the prompt is open; what is typed goes to that computer alone.
  await signInOn(page, 'studio-mini', { state: 'waiting', link: LINK, output: PROMPT });
  await expect(step('studio-mini').getByTestId('account-sign-in-terminal')).toContainText('Paste code here');
  await expect(step('studio-mini')).toContainText('Claude Code runs on studio-mini, your browser is here');
  await shot(page, 'sign-in-second');
  await step('studio-mini').getByRole('textbox', { name: /own sign-in/ }).press('x');
  await expect.poll(() => page.evaluate(() => window.accountRuns.includes('studio-mini sign-in-type claude/kite'))).toBe(true);
  expect(await page.evaluate(() => window.signInMock.typed)).toBe('');

  await signInOn(page, 'studio-mini', { state: 'done', status: EMAIL('sam@other.example') });
  await expect(step('studio-mini')).toContainText('That\'s a different login from devbox');
  await expect(step('studio-mini')).toContainText('sam@other.example');
  await shot(page, 'other-login');
  await step('studio-mini').getByRole('button', { name: 'Keep it anyway' }).click();
  await expect(step('garage-mini')).toContainText('Now');
  // The last one has nothing left to skip to, only Finish later.
  await expect(dialog.getByRole('button', { name: /^Skip/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Finish later' }).click();
  await expect(dialog).toHaveCount(0);
  // A Sign in button stays where it is missing, and goes on from there.
  await on(page, 'garage-mini').getByRole('button', { name: 'Sign in to kite on garage-mini' }).click();
  await signInOn(page, 'garage-mini', { state: 'done', status: EMAIL('alex@kite.example') });
  await expect(step('garage-mini')).toContainText('That\'s a different login from studio-mini');
  await step('garage-mini').getByRole('button', { name: 'Keep it anyway' }).click();
  await expect(dialog).toContainText('Signed in on all 3 computers');
  await dialog.getByRole('button', { name: 'Done' }).click();
  // garage-mini was started twice, and gets the same account both times.
  expect(await page.evaluate(() => window.accountRuns.filter(run => run.includes(' add ')))).toEqual(['local add kite', 'local add claude/kite', 'studio-mini add claude/kite', 'garage-mini add claude/kite', 'garage-mini add claude/kite']);
});

test('Skip leaves a computer for later, with a Sign in button there', async ({ page }) => {
  await openComputers(page, ORIGINAL, [computer('studio-mini')], { 'studio-mini': STUDIO() });
  await openAccounts(page);
  await expect(on(page, 'studio-mini').getByTestId('account-row')).toHaveCount(3);
  await page.getByRole('button', { name: 'Add account' }).click();
  await page.getByLabel('Name it').fill('kite');
  await page.getByRole('button', { name: 'Continue to sign in' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign in to Claude Code: kite' });
  await dialog.getByRole('button', { name: 'Skip devbox' }).click();
  await signInOn(page, 'studio-mini', { state: 'done', status: EMAIL('alex@kite.example') });
  await expect(dialog).toContainText('Signed in on 1 of 2 computers');
  await expect(dialog).toContainText('alex@kite.example');
  await expect(dialog.getByRole('button', { name: 'Sign in on devbox' })).toBeVisible();
  await shot(page, 'skipped');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(on(page, 'local').getByRole('button', { name: 'Sign in to kite on devbox' })).toBeVisible();
});

test('a Session\'s account menu names its computer, and Manage accounts opens the page there', async ({ page }) => {
  const machines = ['studio-mini', 'garage-mini', 'attic-mini'].map(id => computer(id));
  await page.setViewportSize({ width: 1280, height: 480 });
  await open(page, [...ORIGINAL, account('claude', 'work', 'work')], 'light-rounded', undefined, {
    machineConnections: { machines: [LOCAL, ...machines], reads: {} },
    initialConfig: { remoteDaemon: { client: { mode: 'remote', activeProfileId: 'attic-mini', profiles: [], computers: machines.map(({ id }) => saved(id)) } } },
  }, {}, { 'studio-mini': STUDIO(), 'garage-mini': STUDIO(), 'attic-mini': STUDIO() });
  await openMenu(page);
  await page.getByTestId('session-account').click();
  await expect(page.getByTestId('session-account-computer')).toContainText('attic-mini');
  await shot(page, 'session-menu');
  await page.getByRole('menuitem', { name: 'Manage accounts…' }).click();
  await expect(on(page, 'attic-mini')).toBeInViewport({ ratio: 0.8 });
  await expect(on(page, 'attic-mini')).toHaveCSS('outline-style', 'solid');
  await shot(page, 'opened-at');
  // The same page as from this computer: it is still first.
  await expect(page.locator('[data-computer]').first()).toHaveAttribute('data-computer', 'local');
});

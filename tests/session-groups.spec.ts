import { expect, test, type Page } from '@playwright/test';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import { expectEvenRows, layoutBox, waitingApprovals } from './orchestrationSessionsFixture';
import { notifyFixture } from './fixtures/notifySnapshot';
import type { AgentAccount } from '../shared/types/agentAccounts';
import type { MachineState } from '../shared/types/machineConnections';
import type { SessionGroup, SessionGroupInput } from '../shared/types/sessionGroups';
import type { JsonValue } from '../shared/validation/boundaryDecoder';

const session = (id: string, name: string, groupId?: string) => ({
  id, name, agent: 'claude', internalSessionId: `${id}-internal`, panelIds: { claude: `${id}-c`, codex: `${id}-x`, cursor: `${id}-u` },
  goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [], activity: [], revision: 1, associations: [],
  createdAt: '2026-12-16T08:00:00Z', updatedAt: '2026-12-16T09:00:00Z', ...(groupId && { groupId }),
});
const lists = (sessions: JsonValue[]) => ({
  'sessions:get-all-with-projects': { success: true, data: [] },
  'orchestration-sessions:list': { success: true, data: { sessions } },
  'panels:agent-statuses': { success: true, data: [] },
  'permission:getPending': { success: true, data: [] },
  'notify:remote-snapshot': null,
});
const group = (id: string, name: string, position: number, rest: Partial<SessionGroup>): SessionGroup => ({
  id, name, position, icon: { kind: 'letter', letter: name[0] }, color: '#3c7aa8', updatedAt: 1, ...rest,
});
const glyph = (name: string, letter: string) => ({ name, letter, at: 1 });

const GROUPS = [
  group('platform', 'Platform', 0, { glyph: glyph('layers', 'P') }),
  group('support', 'Support', 1, { glyph: glyph('life-buoy', 'S'), color: '#4b8467', instructions: '# Support\n\n| Queue | Owner |\n|---|---|\n| Email | Mia |\n' }),
];

const MACHINES: MachineState[] = [
  { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
  { id: 'travel', label: 'travel', kind: 'remote', status: 'online', offlineSince: null },
];

/** Two machines in All machines (or `oneComputer`'s Sessions alone), with the host's groups kept in the page as main keeps them. */
async function openGroups(page: Page, groups = GROUPS, saveMs = 0, mock: Parameters<typeof installElectronApiMock>[1] = {}, oneComputer?: ReturnType<typeof session>[], accounts?: AgentAccount[]) {
  if (!page.viewportSize() || page.viewportSize()?.width === 1280) await page.setViewportSize({ width: 1440, height: 900 });
  const queue = notifyFixture();
  await installElectronApiMock(page, {
    platform: 'darwin',
    initialPreferences: { sidebar_all_machines_layout: JSON.stringify({ open: ['section:sessions'], sessions: null, projects: null, panes: {}, seeded: [] }) },
    workspaceAccess: { machineName: 'studio' },
    machineConnections: {
      machines: MACHINES,
      reads: { local: lists([session('s1', 'Checkout latency fix'), session('s2', 'Support inbox triage', 'support')]), travel: lists([session('t1', 'Warehouse price sync', 'platform')]) },
    },
    initialConfig: { appearanceMode: 'system', sessionProfilesEnabled: true, sessionGroupsEnabled: true },
    notifySnapshot: { ...queue, items: [{ ...queue.items[0], source: { name: 'Support inbox triage', agent: 'Claude', session: { id: 's2', name: 'Support inbox triage', paneId: 's2-internal' } } }] },
    ...mock,
  });
  await page.addInitScript(({ initial, delay, alone, accounts }: { initial: SessionGroup[]; delay: number; alone?: ReturnType<typeof session>[]; accounts?: AgentAccount[] }) => {
    let groups = initial;
    const change = (id: string, input: SessionGroupInput): SessionGroup => {
      const before = groups.find(item => item.id === id) ?? { id, name: '', icon: { kind: 'letter', letter: '' }, color: '#3c7aa8', position: groups.length, updatedAt: 1 } satisfies SessionGroup;
      const { icon, accounts, projects, ...rest } = input;
      const name = input.name ?? before.name;
      const letter = name.slice(0, 1).toUpperCase();
      const picked = icon?.kind === 'glyph' ? { icon: { kind: 'letter' as const, letter }, glyph: { name: icon.glyph, letter, at: 1 } } : icon ? { icon, glyph: undefined } : {};
      const permissions = { ...before.permissions, ...(accounts && { accounts: { chosen: accounts, at: 1 } }), ...(projects !== undefined && { projects: { chosen: projects, at: 1 } }) };
      const after = { ...before, ...rest, ...picked, ...((accounts || projects !== undefined) && { permissions }) };
      groups = [...groups.filter(item => item.id !== id), after].sort((a, b) => a.position - b.position);
      return after;
    };
    const ok = <T,>(data: T) => Promise.resolve({ success: true, data: structuredClone(data) });
    Object.assign(window.electronAPI, {
      sessionGroups: {
        list: () => ok(groups),
        create: (input: SessionGroupInput) => ok(change('new', input)),
        update: async (id: string, input: SessionGroupInput) => {
          const saved = change(id, input);
          await new Promise(resolve => { setTimeout(resolve, delay); });
          return ok(saved);
        },
        delete: (id: string) => { groups = groups.filter(item => item.id !== id); return ok(null); },
        reorder: (ids: string[]) => { groups = ids.map((id, position) => ({ ...groups.find(item => item.id === id)!, position })); return ok(groups); },
        assign: (ids: string[], groupId: string | null) => { move(ids, groupId); return ok(null); },
        projects: () => ok(['blog', 'shop', 'warehouse'].map(name => ({ key: `github.com/acme/${name}`, name }))),
      },
    });
    if (accounts) Object.assign(window.electronAPI, { accounts: { list: () => ok(accounts), status: () => ok({ state: 'signed-in' }) } });
    // A move changes what the lists answer, and says so, as a host does.
    const movedTo = new Map<string, string | null>();
    let revision = 1;
    const changed = new Set<() => void>();
    const move = (ids: string[], groupId: string | null) => {
      revision += 1;
      for (const id of ids) movedTo.set(id, groupId);
      for (const tell of changed) tell();
    };
    const placed = <T extends { id: string; groupId?: string }>(sessions: T[]): T[] => sessions.map(one => (movedTo.has(one.id) ? { ...one, groupId: movedTo.get(one.id) ?? undefined, revision } : one));
    const { orchestrationSessions, machines } = window.electronAPI;
    Object.assign(window.electronAPI, { orchestrationSessions: { ...orchestrationSessions, list: async () => ({ success: true, data: { sessions: alone ? placed(alone) : await everyMachine() } }) } });
    changed.add(() => window.dispatchEvent(new CustomEvent('orchestration-sessions-changed')));
    const { read, run, onEvent } = machines;
    // In All machines the window's own list holds every machine's Sessions, as if each were on the host it shows.
    // SAFETY: the fixture's own Session lists, as below.
    const everyMachine = async () => (await Promise.all(['local', 'travel'].map(id => machines.read(id, 'orchestration-sessions:list')))).flatMap(answer => (answer.data as { data?: { sessions?: object[] } }).data?.sessions ?? []);
    Object.assign(machines, {
      read: async (...args: Parameters<typeof read>) => {
        const answer = await read(...args);
        // SAFETY: the fixture's own Session lists.
        const list = (answer.data as { data?: { sessions?: { id: string; groupId?: string }[] } }).data;
        if (list?.sessions) list.sessions = placed(list.sessions);
        return answer;
      },
      run: async (...args: Parameters<typeof run>) => {
        const [, command] = args;
        if (command.type === 'group-session') move([command.sessionId], command.groupId);
        return run(...args);
      },
      onEvent: (tell: Parameters<typeof onEvent>[0]) => {
        const resync = () => { for (const machineId of ['local', 'travel']) tell({ type: 'resync', machineId }); };
        changed.add(resync);
        const stop = onEvent(tell);
        return () => { changed.delete(resync); stop(); };
      },
    });
  }, { initial: groups, delay: saveMs, alone: oneComputer, accounts });
  if (oneComputer) {
    await gotoApp(page);
    return;
  }
  await gotoApp(page);
  await page.evaluate(() => window.electronAPI.remoteDaemon.upsertConnectionProfile({
    id: 'travel', label: 'travel', baseUrl: 'https://travel.tail1234.ts.net:8443', token: '', transport: 'http+sse', tailnetMachine: 'travel', tailnetDomain: 'tail1234.ts.net',
  }));
  await page.getByRole('button', { name: 'Agents run on studio. Switch machine' }).click();
  await page.getByRole('menuitemradio', { name: /All machines/ }).click();
  await expect(page.getByTestId('all-machines-sidebar')).toBeVisible();
}

const savedGroup = (page: Page, id: string) => page.evaluate(async wanted => {
  const answer = await window.electronAPI.sessionGroups!.list();
  return (answer.data ?? []).find((item: SessionGroup) => item.id === wanted);
}, id);

test('with group tiles above it, New is spaced like the rows under it', async ({ page }) => {
  await openGroups(page, GROUPS, 0, { machineConnections: { machines: MACHINES, reads: { local: lists(['Tax rounding', 'Launch plan', 'Release notes'].map((name, index) => session(`n${index}`, name))), travel: lists([]) } } });
  await expect(page.getByTestId('session-group-new')).toBeVisible();
  await expect(page.locator('[data-sidebar-row]')).toHaveCount(3);
  await expectEvenRows(page);
});

test('New makes a group with an icon and opens its page, where instructions are written as Markdown', async ({ page }) => {
  await openGroups(page);
  await page.getByTestId('session-group-new').click();
  const dialog = page.getByRole('dialog', { name: 'New group' });
  const name = dialog.getByRole('textbox', { name: 'Group name' });
  const create = dialog.getByRole('button', { name: 'Create group' });
  await expect(name).toBeFocused();
  await expect(create).toBeDisabled();

  await name.fill('support');
  await expect(dialog.getByRole('alert')).toHaveText('You already have a group named Support.');
  await expect(create).toBeDisabled();
  await name.fill('Storefront');

  await dialog.getByRole('button', { name: 'Choose an icon' }).click();
  const picker = page.getByTestId('session-group-icon-picker');
  await picker.getByRole('radio', { name: 'Orange' }).click();
  await picker.getByRole('textbox', { name: 'Filter icons' }).fill('store');
  await picker.getByRole('button', { name: 'store', exact: true }).click();
  await picker.getByRole('tab', { name: 'Upload' }).click();
  await picker.locator('input[type="file"]').setInputFiles({ name: 'huge.svg', mimeType: 'image/svg+xml', buffer: Buffer.alloc(450 * 1024, ' ') });
  await expect(picker.getByRole('alert')).toHaveText('That SVG is over 400 KB. Choose a smaller one, or a PNG or JPG of it.');
  // Esc closes the picker alone.
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await name.press('Enter');

  const groupPage = page.getByTestId('session-group-page');
  await expect(dialog).toHaveCount(0);
  await expect(groupPage.getByRole('textbox', { name: 'Group name' })).toHaveValue('Storefront');
  await expect(groupPage.getByText('No Sessions yet')).toBeVisible();
  await expect(page.getByText('No Sessions in Storefront yet. Drag one onto it, or start one with New.')).toBeVisible();

  const editor = groupPage.getByTestId('group-instructions');
  await expect(editor).toBeFocused();
  await page.keyboard.type('## Ground rules\n- Keep tax_rules.json and p95 < 300 ms\n- **Never** deploy on Fridays');
  await expect(groupPage.getByText('Saved', { exact: true })).toBeVisible();
  expect(await savedGroup(page, 'new')).toMatchObject({
    name: 'Storefront', color: '#c2702b', icon: { kind: 'letter', letter: 'S' }, glyph: { name: 'store' },
    instructions: '## Ground rules\n\n- Keep tax_rules.json and p95 < 300 ms\n- **Never** deploy on Fridays',
  });

  // A table can't be kept by the rich editor, so pasting one goes on as plain text, unchanged.
  await editor.evaluate(element => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '\n\n| a | b |\n|---|---|\n');
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  await expect(groupPage.getByTestId('group-instructions-plain')).toHaveValue(/Fridays\n\n\| a \| b \|\n\|---\|---\|\n$/);
});

for (const zoom of [1, 1.1]) test(`each group's tile counts what its Sessions' badges add up to, clear of the icon, the … button and the next tile (zoom ${zoom})`, async ({ browser }, testInfo) => {
  const page = await browser.newPage({ viewport: { width: Math.round(1440 / zoom), height: Math.round(900 / zoom) }, deviceScaleFactor: 2 * zoom });
  const names = { s1: 'Checkout latency fix', s2: 'Support inbox triage', s3: 'Refund replies', t1: 'Warehouse price sync' };
  await openGroups(page, [...GROUPS, group('website', 'Website', 2, {})], 0, {
    machineConnections: { machines: MACHINES, reads: {
      local: lists([session('s1', names.s1), session('s4', 'Banner copy', 'website'), session('s2', names.s2, 'support'), session('s3', names.s3, 'support')]),
      travel: lists([session('t1', names.t1, 'platform')]),
    } },
    notifySnapshot: { ...notifyFixture(), items: [
      ...waitingApprovals({ id: 's1', name: names.s1 }, 4), ...waitingApprovals({ id: 's2', name: names.s2 }, 9), ...waitingApprovals({ id: 's3', name: names.s3 }, 3),
      ...waitingApprovals({ id: 't1', name: names.t1 }, 100).map(item => ({ ...item, machineId: 'travel' })),
    ] },
  });
  const rows = page.getByTestId('all-machines-session-row');
  await expect(rows).toHaveText([/Checkout latency fix/]);
  // The first tile counts its own Sessions too, so the tiles add up to all that waits.
  for (const [id, total] of [['none', 4], ['platform', 100], ['support', 12], ['website', 0]] as const) {
    const tile = id === 'none' ? page.getByRole('tab', { name: /^No group/ }).locator('xpath=ancestor::*[contains(@class, "group/tile")]') : page.getByTestId(`session-group-tile-${id}`);
    const badge = tile.getByTestId('session-group-waiting');
    await expect(badge).toHaveText(total ? [String(total)] : []);
    await tile.getByRole('tab').click();
    const badges = await rows.getByTestId('session-approvals-count').allTextContents();
    expect(badges.reduce((sum, text) => sum + Number(text), 0)).toBe(total);
    if (!total) continue;
    await tile.hover();
    const box = await layoutBox(badge);
    for (const other of [tile.getByRole('tab').locator('> *'), ...(id === 'none' ? [] : [tile.getByRole('button', { name: /^Open / })]), tile.locator('xpath=following-sibling::*[1]').getByRole('tab')]) {
      const { x, y, width, height } = await layoutBox(other);
      expect(box.x + box.width <= x || x + width <= box.x || box.y + box.height <= y || y + height <= box.y).toBe(true);
    }
    // All of it shows: nothing above or beside the tile cuts it off.
    expect(await badge.evaluate(element => {
      const strip = element.closest('[role="tablist"]')!.getBoundingClientRect();
      const { left, right, top } = element.getBoundingClientRect();
      return left >= strip.left && right <= strip.right && top >= strip.top;
    })).toBe(true);
  }
  await page.screenshot({ path: testInfo.outputPath('group-badges.png'), clip: { x: 0, y: 0, width: 320, height: 420 } });
  await page.close();
});

test('on one computer, a snoozed Session, whose row has no badge, is left out of its group\'s count', async ({ page }) => {
  const at = '2026-12-16T09:00:00Z';
  const sessions = [session('s2', 'Support inbox triage', 'support'), { ...session('s3', 'Refund replies', 'support'), snooze: { at, until: '2099-01-01T09:00:00.000Z' } }];
  await openGroups(page, GROUPS, 0, { notifySnapshot: { ...notifyFixture(), items: [...waitingApprovals({ id: 's2', name: 'Support inbox triage' }, 2), ...waitingApprovals({ id: 's3', name: 'Refund replies' }, 3)] } }, sessions);
  await expect(page.getByTestId('snoozed-section')).toHaveCount(0);
  await page.getByTestId('session-group-tile-support').getByRole('tab').click();
  await expect(page.getByTestId('session-approvals-count')).toHaveText(['2']);
  await expect(page.getByTestId('session-group-tile-support').getByTestId('session-group-waiting')).toHaveText('2');
});

test('a tile filters every machine\'s Sessions, then opens the page, which renames and deletes the group', async ({ page }) => {
  await openGroups(page);
  const rows = page.getByTestId('all-machines-session-row');
  const support = page.getByTestId('session-group-tile-support').getByRole('tab');
  await expect(rows).toHaveText([/Checkout latency fix/]);
  await expect(support).toHaveAccessibleName('Support, 1 waiting on you');
  await page.getByTestId('session-group-tile-platform').getByRole('tab').click();
  await expect(rows).toHaveText([/Warehouse price sync/]);
  await support.click();
  await expect(rows).toHaveText([/Support inbox triage/]);
  const groupPage = page.getByTestId('session-group-page');
  await expect(groupPage).toHaveCount(0);

  await support.click();
  await expect(groupPage.getByText('1 waiting on you')).toBeVisible();
  // Its table opens as plain text, and opening it saves nothing.
  await expect(groupPage.getByTestId('group-instructions-plain')).toHaveValue(GROUPS[1].instructions!);
  const name = groupPage.getByRole('textbox', { name: 'Group name' });
  await name.fill('Platform');
  await expect(groupPage.getByRole('alert')).toHaveText('You already have a group named Platform.');
  await name.fill('Help desk');
  await name.press('Enter');
  await expect(page.getByTestId('session-group-tile-support').getByRole('tab')).toHaveAccessibleName(/^Help desk/);
  expect(await savedGroup(page, 'support')).toMatchObject({ name: 'Help desk', instructions: GROUPS[1].instructions });

  await groupPage.getByRole('button', { name: 'Group actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete group…' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete Help desk?' });
  await expect(confirm).toContainText('Its 1 Session stays, in no group. Its instructions are deleted on every computer.');
  await confirm.getByRole('button', { name: 'Delete group' }).click();
  await expect(groupPage).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'No group' })).toHaveAttribute('aria-selected', 'true');
  await expect(rows).toHaveText([/Checkout latency fix/, /Support inbox triage/]);
});

for (const [platform, modifier, supportKey] of [['MacIntel', 'Control', '⌃2'], ['Linux x86_64', 'Alt', 'Alt+2']] as const) test(`${modifier} and a number picks the group at that place, in tile order, and 0 the first tile`, async ({ page }) => {
  await page.addInitScript(value => { Object.defineProperty(navigator, 'platform', { get: () => value }); }, platform);
  await openGroups(page);
  const rows = page.getByTestId('all-machines-session-row');
  const chosen = page.getByTestId('session-group-tiles').getByRole('tab', { selected: true });
  await page.keyboard.press(`${modifier}+Digit1`);
  await expect(rows).toHaveText([/Warehouse price sync/]);
  await page.keyboard.press(`${modifier}+Digit2`);
  await expect(rows).toHaveText([/Support inbox triage/]);
  // The chosen group's key again leaves its page closed, and a place with no group does nothing.
  await page.keyboard.press(`${modifier}+Digit2`);
  await page.keyboard.press(`${modifier}+Digit3`);
  await expect(page.getByTestId('session-group-page')).toHaveCount(0);
  await expect(chosen).toHaveAccessibleName(/^Support/);

  await page.getByTestId('session-group-tile-support').hover();
  await expect(page.getByRole('tooltip')).toHaveText(`Support${supportKey}`);

  // Moving a tile moves the keys with it, and they work while typing.
  await page.getByTestId('session-group-tile-support').dragTo(page.getByTestId('session-group-tile-platform'));
  await chosen.click();
  await page.getByTestId('session-group-page').getByRole('textbox', { name: 'Group name' }).focus();
  await page.keyboard.press(`${modifier}+Digit2`);
  await expect(chosen).toHaveAccessibleName(/^Platform/);
  await page.keyboard.press(`${modifier}+Digit0`);
  await expect(chosen).toHaveAccessibleName('No group');
  await expect(rows).toHaveText([/Checkout latency fix/]);
});

test('a Session from another machine dropped on a tile joins the group there', async ({ page }) => {
  await openGroups(page);
  await page.getByTestId('in-groups-section').getByRole('button', { name: /^In groups/ }).click();
  await page.getByTestId('all-machines-session-row').filter({ hasText: 'Warehouse price sync' }).dragTo(page.getByTestId('session-group-tile-support'));
  await expect.poll(() => page.evaluate(() => {
    // SAFETY: installElectronApiMock defines this test-only object before the app loads.
    return (window as typeof window & { __paneTestElectronMock: { getMachineRuns: () => JsonValue[] } }).__paneTestElectronMock.getMachineRuns();
  })).toContainEqual({ machineId: 'travel', command: { type: 'group-session', sessionId: 't1', groupId: 'support' } });
});

test('a tile dragged to the right takes the place of the tile it is dropped on', async ({ page }) => {
  await openGroups(page, ['alpha', 'beta', 'gamma'].map((id, index) => group(id, id, index, {})));
  const order = () => page.locator('[data-testid^="session-group-tile-"]').evaluateAll(tiles => tiles.map(tile => tile.getAttribute('data-testid')?.replace('session-group-tile-', '')));
  await page.getByTestId('session-group-tile-alpha').dragTo(page.getByTestId('session-group-tile-beta'));
  await expect.poll(order).toEqual(['beta', 'alpha', 'gamma']);
});

test('typing in a paragraph changes nothing else in the file', async ({ page }) => {
  const samples = [
    'See [`deploy.md`](https://docs.example.com/deploy) first.',
    '**`store`**: the shop',
    'A hard-wrapped line of\ntext',
    '- **`store`**: the shop\n  that wraps  \n  twice',
    '- [x] See [`deploy.md`](https://docs.example.com/deploy)\n  first',
    '9. Nine\n10. Ten\n    wraps here',
    '## The `shop` and [*its* map](https://docs.example.com/map)\n- One',
    '> Ask *before*\n> you spend',
    'Ends in **~~`code`~~**',
  ];
  await openGroups(page, samples.map((instructions, index) => group(`g${index}`, `${index} sample`, index, { instructions })));
  for (const [index, markdown] of samples.entries()) {
    const tile = page.getByTestId(`session-group-tile-g${index}`).getByRole('tab');
    await tile.click();
    if (index === 0) await tile.click();
    const editor = page.getByTestId('group-instructions');
    await expect(page.getByRole('textbox', { name: 'Group name' })).toHaveValue(`${index} sample`);
    // The first block's start: the rest of it, and every other block, must stay.
    await editor.locator('p, h2').first().click({ position: { x: 1, y: 8 } });
    await page.keyboard.press('Home');
    await page.keyboard.type('Zq ');
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    const saved = (await savedGroup(page, `g${index}`))!.instructions!;
    expect(saved).toContain('Zq ');
    expect(saved.replace('Zq ', '')).toBe(markdown);
  }
});

for (const saveMs of [900, 1200]) {
  test(`typing goes on through saves that take ${saveMs} ms`, async ({ page }) => {
    await openGroups(page, [group('platform', 'Platform', 0, { instructions: 'Start.' })], saveMs);
    const tile = page.getByTestId('session-group-tile-platform').getByRole('tab');
    await tile.click();
    await tile.click();
    const editor = page.getByTestId('group-instructions');
    await editor.click();
    await page.keyboard.press('End');
    const words = ' one two three four five six seven eight';
    // Each second word is typed while a save is on its way; then a pause until that save answers.
    for (const [index, word] of words.split(/(?= )/).entries()) {
      await page.keyboard.type(word);
      await page.waitForTimeout(index % 2 ? saveMs + 100 : 680);
    }
    await expect(editor).toBeFocused();
    await expect(editor).toHaveText(`Start.${words}`);
    await expect.poll(async () => (await savedGroup(page, 'platform'))?.instructions).toBe(`Start.${words}`);
  });
}

test('editing a web address saves the address it shows', async ({ page }) => {
  const samples = [
    // From this, the caret moved left this far from the paragraph's end, and these keys, to this.
    { from: 'Docs: https://docs.exmple.com/start for all.', left: 23, keys: 'a', to: 'Docs: https://docs.example.com/start for all.' },
    { from: 'See https://e.com', left: 0, keys: '/guide now', to: 'See https://e.com/guide now' },
    { from: 'Use https://e.com/v1 here', left: 5, keys: 'Backspace 2', to: 'Use https://e.com/v2 here' },
    { from: '[https://e.com/a](https://e.com/b) x', left: 0, keys: 'y', to: '[https://e.com/a](https://e.com/b) xy' },
  ];
  await openGroups(page, samples.map(({ from }, index) => group(`g${index}`, `${index} sample`, index, { instructions: from })));
  for (const [index, { left, keys, to }] of samples.entries()) {
    const tile = page.getByTestId(`session-group-tile-g${index}`).getByRole('tab');
    await tile.click();
    if (index === 0) await tile.click();
    await expect(page.getByRole('textbox', { name: 'Group name' })).toHaveValue(`${index} sample`);
    await page.getByTestId('group-instructions').click();
    await page.keyboard.press('End');
    for (let step = 0; step < left; step += 1) await page.keyboard.press('ArrowLeft');
    if (keys.startsWith('Backspace ')) await page.keyboard.press('Backspace');
    await page.keyboard.type(keys.replace('Backspace ', ''));
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    expect((await savedGroup(page, `g${index}`))?.instructions).toBe(to);
  }
});

/** Opens Platform's page. `typeAtEnd` adds words to its instructions; `leave` goes to the other group. */
async function openPlatform(page: Page, saveMs: number) {
  await openGroups(page, [group('platform', 'Platform', 0, { instructions: 'One two' }), group('support', 'Support', 1)], saveMs);
  const tile = (id: string) => page.getByTestId(`session-group-tile-${id}`).getByRole('tab');
  const opened = (name: string) => expect(page.getByRole('textbox', { name: 'Group name' })).toHaveValue(name);
  const editor = page.getByTestId('group-instructions');
  await tile('platform').click();
  await tile('platform').click();
  await opened('Platform');
  return {
    editor,
    typeAtEnd: async (words: string) => { await editor.click(); await page.keyboard.press('End'); await page.keyboard.type(words); },
    leave: async () => { await tile('support').click(); await opened('Support'); },
    comeBack: async () => { await tile('platform').click(); await opened('Platform'); },
    saved: async () => (await savedGroup(page, 'platform'))?.instructions,
  };
}

test('coming back to a group before its save answers shows and keeps the newest words', async ({ page }) => {
  const { editor, typeAtEnd, leave, comeBack, saved } = await openPlatform(page, 3000);
  await typeAtEnd(' three');
  await leave();
  await comeBack();
  // At once, while the save is still on its way.
  await typeAtEnd(' four');
  await expect.poll(saved).toBe('One two three four');
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expect(editor).toHaveText('One two three four');
});

test('a save that fails after the page closes keeps the words, and the page says so', async ({ page }) => {
  const { editor, typeAtEnd, leave, comeBack, saved } = await openPlatform(page, 0);
  // Every save fails until `answerAgain`, since closing the page also tries again.
  const answerAgain = await page.evaluateHandle(() => {
    const groups = window.electronAPI.sessionGroups!;
    const { update } = groups;
    groups.update = async () => ({ success: false, error: 'The other computer did not answer.' });
    return () => { groups.update = update; };
  });
  await typeAtEnd(' three');
  await leave();
  await comeBack();
  await expect(page.getByRole('alert')).toHaveText('The other computer did not answer.');
  await expect(editor).toHaveText('One two three');
  await answerAgain.evaluate(restore => restore());
  await typeAtEnd(' four');
  await expect.poll(saved).toBe('One two three four');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

const ACCOUNTS: AgentAccount[] = [
  { id: 'claude/main', vendor: 'claude', name: 'personal', isDefault: true, folder: '/made/up' },
  { id: 'claude/work', vendor: 'claude', name: 'work', isDefault: false, folder: '/made/up' },
  { id: 'codex/main', vendor: 'codex', name: 'personal', isDefault: true, folder: '/made/up' },
];

async function openPlatformPermissions(page: Page, groups = GROUPS) {
  await openGroups(page, groups, 0, {}, undefined, ACCOUNTS);
  const tile = page.getByTestId('session-group-tile-platform').getByRole('tab');
  await tile.click();
  await tile.click();
  await expect(page.getByTestId('group-instructions')).toBeFocused();
  const row = page.getByTestId('session-group-page').getByRole('button', { name: /^Permissions/ });
  const panel = page.getByTestId('group-permissions');
  const chosen = async () => (await savedGroup(page, 'platform'))?.permissions;
  return { row, panel, chosen };
}

test('a group\'s page names the accounts its agents sign in with, and goes back to the computer\'s default', async ({ page }) => {
  const { row, panel, chosen } = await openPlatformPermissions(page);
  await expect(row).toHaveText('PermissionsNo limits');
  await row.click();
  const claude = panel.getByRole('combobox', { name: 'Claude account' });
  await expect(claude).toHaveText('The computer\u2019s default');
  await claude.click();
  await page.getByRole('option', { name: 'work', exact: true }).click();
  await expect(row).toHaveText('PermissionsClaude · work');
  await expect(panel.getByRole('combobox', { name: 'ChatGPT account' })).toHaveText('The computer\u2019s default');
  await expect.poll(chosen).toMatchObject({ accounts: { chosen: { claude: 'claude/work' } } });

  await claude.click();
  await page.getByRole('option', { name: 'The computer\u2019s default' }).click();
  await expect(row).toHaveText('PermissionsNo limits');
  await expect.poll(chosen).toEqual({ accounts: { chosen: {}, at: 1 } });
});

test('a group\'s page says which projects its Sessions open Panes in: any until one is ticked, and never none', async ({ page }) => {
  const { row, panel, chosen } = await openPlatformPermissions(page);
  await row.click();
  await expect(panel.getByRole('radio', { name: 'Any project' })).toBeChecked();
  await panel.getByRole('radio', { name: 'Only these' }).check();
  await expect(panel.getByText('Tick at least one. Until then it is any project.')).toBeVisible();
  expect(await chosen()).toBeUndefined();

  const shop = panel.getByRole('checkbox', { name: 'shop' });
  await shop.check();
  await expect(shop).toBeDisabled();
  await expect(row).toHaveText('Permissions1 project');
  await panel.getByRole('checkbox', { name: 'blog' }).check();
  await expect(row).toHaveText('Permissions2 projects');
  await shop.uncheck();
  await expect.poll(async () => (await chosen())?.projects?.chosen).toEqual([{ key: 'github.com/acme/blog', name: 'blog' }]);

  await panel.getByRole('radio', { name: 'Any project' }).check();
  await expect(row).toHaveText('PermissionsNo limits');
  await expect.poll(async () => (await chosen())?.projects?.chosen).toBeNull();
  // Esc closes the panel, then the page.
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('session-group-page')).toBeVisible();
});

test('choices made on another computer show here even when this one has neither the account nor the project', async ({ page }) => {
  const { row, panel, chosen } = await openPlatformPermissions(page, GROUPS.map(item => (item.id === 'platform'
    ? { ...item, permissions: { accounts: { chosen: { claude: 'claude/studio' }, at: 1 }, projects: { chosen: [{ key: 'github.com/acme/depot', name: 'depot' }], at: 1 } } } : item)));
  await expect(row).toHaveText('PermissionsClaude · studio, 1 project');
  await row.click();
  await expect(panel.getByRole('combobox', { name: 'Claude account' })).toHaveText('studio (not on this computer)');
  await expect(panel.getByRole('checkbox', { name: /depot/ })).toBeChecked();
  await expect(panel.getByText('not on this computer', { exact: true })).toBeVisible();
  await panel.getByRole('checkbox', { name: 'shop' }).check();
  await expect.poll(async () => (await chosen())?.projects?.chosen?.map(project => project.name)).toEqual(['depot', 'shop']);
});

const AT = '2026-12-20T08:00:00.000Z';
const secret = (project: string, name: string, groups?: string[]) => ({ project, name, updatedAt: AT, machine: 'studio', ...(groups && { groups }) });
const SECRETS = {
  secrets: [secret('stripe', 'LIVE_KEY', ['platform', 'support']), secret('stripe', 'OLD_KEY', ['deleted-group']), secret('github', 'TOKEN')],
  references: [{ ...secret('mail', 'INBOX_PASSWORD', ['support']), reference: 'op://Dev/Inbox/password' }],
};
const secretCalls = (page: Page) => page.evaluate(() => (
  // SAFETY: installElectronApiMock defines this test-only bridge before the page loads.
  window as typeof window & { __paneTestElectronMock: { getPaneSecretCalls: () => JsonValue[] } }
).__paneTestElectronMock.getPaneSecretCalls());

async function openPlatformSecrets(page: Page, groups = GROUPS) {
  await openGroups(page, groups, 0, { paneSecrets: SECRETS });
  const tile = page.getByTestId('session-group-tile-platform').getByRole('tab');
  await tile.click();
  await tile.click();
  // An empty editor takes focus once it loads.
  await expect(page.getByTestId('group-instructions')).toBeFocused();
  const row = page.getByTestId('session-group-page').getByRole('button', { name: /^Secrets/ });
  await expect(row).toHaveText('Secrets1 for this group, 1 shared');
  await row.click();
  return { row, panel: page.getByTestId('group-secrets') };
}

test('a group\'s page says how many secrets it has, and opens them beside the page', async ({ page }) => {
  const { row, panel } = await openPlatformSecrets(page);
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByRole('region', { name: 'For this group' }).getByTestId('group-secret')).toHaveText([/LIVE_KEYstripe · also in Support/]);
  await expect(panel.getByRole('region', { name: 'Shared by every group' }).getByTestId('group-secret')).toHaveText([/TOKENgithub/]);
  // Esc closes the panel, then the page.
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('session-group-page')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('session-group-page')).toHaveCount(0);
});

test('a secret added on a group\'s page works only there, and one already saved is never replaced', async ({ page }) => {
  const { row, panel } = await openPlatformSecrets(page);
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  const form = panel.getByRole('form', { name: 'Add a secret' });
  const add = form.getByRole('button', { name: 'Add secret' });
  await expect(form.getByRole('radio', { name: 'Only in these groups' })).toBeChecked();
  await expect(form.getByRole('checkbox', { name: 'Platform' })).toBeChecked();
  await expect(form.getByRole('checkbox', { name: 'Support' })).not.toBeChecked();
  await form.getByRole('textbox', { name: 'Secret project' }).fill('github');
  await form.getByRole('textbox', { name: 'Secret name' }).fill('TOKEN');
  await form.getByLabel('Secret value', { exact: true }).fill('not-a-real-secret');
  await expect(form.getByText('You already have this one. Change where it works instead.')).toBeVisible();
  await expect(add).toBeDisabled();
  await form.getByRole('textbox', { name: 'Secret name' }).fill('DEPLOY_KEY');
  await form.getByRole('checkbox', { name: 'Platform' }).uncheck();
  await expect(add).toBeDisabled();
  await form.getByRole('checkbox', { name: 'Platform' }).check();
  await add.click();
  await expect(row).toHaveText('Secrets2 for this group, 1 shared');
  expect(await secretCalls(page)).toEqual([{ action: 'set', project: 'github', name: 'DEPLOY_KEY', groups: ['platform'] }]);
});

test('Esc in the Add form closes the form, then the panel, then the page', async ({ page }) => {
  const { panel } = await openPlatformSecrets(page);
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  const form = panel.getByRole('form', { name: 'Add a secret' });
  await form.getByRole('textbox', { name: 'Secret project' }).fill('github');
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Add', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId('session-group-page')).toBeVisible();
});

test('a long group name stays inside the card that says where a secret works', async ({ page }) => {
  const name = 'A group with a very long name that would not fit on one line of this card';
  const { panel } = await openPlatformSecrets(page, GROUPS.map(group => (group.id === 'support' ? { ...group, name } : group)));
  await panel.getByRole('button', { name: 'Change where stripe/LIVE_KEY works' }).click();
  const card = panel.getByRole('group', { name: 'Where stripe/LIVE_KEY works' });
  await expect(card.getByText(name)).toBeVisible();
  const right = (box: { x: number; width: number } | null) => (box ? box.x + box.width : NaN);
  expect(right(await card.getByText(name).boundingBox())).toBeLessThanOrEqual(right(await panel.boundingBox()) - 18);
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test('changing where a shared secret works sends what the person saw', async ({ page }) => {
  const { row, panel } = await openPlatformSecrets(page);
  await panel.getByRole('button', { name: 'Change where github/TOKEN works' }).click();
  await panel.getByRole('radio', { name: 'Only in these groups' }).check();
  await panel.getByRole('checkbox', { name: 'Platform' }).check();
  await panel.getByRole('button', { name: 'Done' }).click();
  await expect(row).toHaveText('Secrets2 for this group, 0 shared');
  expect(await secretCalls(page)).toEqual([{ action: 'edit', project: 'github', name: 'TOKEN', groups: { to: ['platform'], was: null } }]);
});

async function openSecretsSettings(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Secrets', exact: true }).click();
  return (name: string) => page.locator(`[data-secret="${name}"]`);
}

test('Settings says where each secret works, and changes it', async ({ page }) => {
  await openGroups(page, GROUPS, 0, { paneSecrets: SECRETS });
  const row = await openSecretsSettings(page);
  await expect(row('stripe/LIVE_KEY').getByTestId('pane-secret-site')).toContainText('Any website · Only in Platform and Support · set');
  await expect(row('stripe/OLD_KEY').getByTestId('pane-secret-site')).toContainText('Works in no group');
  await expect(row('github/TOKEN').getByTestId('pane-secret-site')).toContainText('Every group');
  await expect(row('mail/INBOX_PASSWORD').getByTestId('pane-secret-site')).toContainText('Only in Support');

  await row('stripe/LIVE_KEY').getByRole('button', { name: 'Edit stripe/LIVE_KEY' }).click();
  await row('stripe/LIVE_KEY').getByRole('checkbox', { name: 'Support' }).uncheck();
  await row('stripe/LIVE_KEY').getByRole('button', { name: 'Save' }).click();
  await expect(row('stripe/LIVE_KEY').getByTestId('pane-secret-site')).toContainText('Only in Platform');

  // A new one starts as every group.
  await page.getByRole('button', { name: 'Add secret' }).click();
  const form = page.getByRole('form', { name: 'Add a secret' });
  await expect(form.getByRole('radio', { name: 'In every group' })).toBeChecked();
  // Over a name kept to some groups, it says the groups that stay.
  await form.getByRole('textbox', { name: 'Secret project' }).fill('mail');
  await form.getByRole('textbox', { name: 'Secret name' }).fill('INBOX_PASSWORD');
  await expect(form.getByRole('checkbox', { name: 'Support' })).toBeChecked();
  await expect(form.getByRole('checkbox', { name: 'Platform' })).not.toBeChecked();
  await form.getByRole('textbox', { name: 'Secret name' }).fill('OTHER');
  await expect(form.getByRole('radio', { name: 'In every group' })).toBeChecked();
  expect(await secretCalls(page)).toEqual([{ action: 'edit', project: 'stripe', name: 'LIVE_KEY', groups: { to: ['platform'], was: ['platform', 'support'] } }]);
});

test('with Session Groups off, Settings shows nothing new but on a limited secret, which can be let out again', async ({ page }) => {
  await openGroups(page, GROUPS, 0, { paneSecrets: SECRETS, initialConfig: { appearanceMode: 'system', sessionGroupsEnabled: false } });
  const row = await openSecretsSettings(page);
  await expect(row('github/TOKEN')).toBeVisible();
  await expect(row('github/TOKEN')).not.toContainText('Every group');
  await page.getByRole('button', { name: 'Add secret' }).click();
  await expect(page.getByRole('form', { name: 'Add a secret' })).not.toContainText('Where it works');

  await row('stripe/OLD_KEY').getByRole('button', { name: 'Edit stripe/OLD_KEY' }).click();
  await row('stripe/OLD_KEY').getByRole('radio', { name: 'In every group' }).check();
  await row('stripe/OLD_KEY').getByRole('button', { name: 'Save' }).click();
  await expect(row('stripe/OLD_KEY')).not.toContainText('Works in no group');
  expect(await secretCalls(page)).toEqual([{ action: 'edit', project: 'stripe', name: 'OLD_KEY', groups: { to: null, was: ['deleted-group'] } }]);
});

const inGroups = (page: Page) => page.getByTestId('in-groups-section');
const inGroupsHead = (page: Page) => inGroups(page).getByRole('button', { name: /^In groups/ });
const firstTile = (page: Page) => page.getByTestId('session-group-tiles').getByRole('tab').first();
const platformTile = (page: Page) => page.getByTestId('session-group-tile-platform');
const chosenTile = (page: Page) => page.getByTestId('session-group-tiles').getByRole('tab', { selected: true });
const moveNote = (page: Page) => page.getByRole('status').filter({ hasText: 'Moved' });

/** The same six Sessions in either sidebar: two in no group, one of them pinned, then two in each group. */
const SIX = [
  { ...session('p1', 'Launch plan'), isPinned: true }, session('a1', 'Tax rounding'), session('b1', 'Queue tuning', 'platform'),
  session('c1', 'Refund replies', 'support'), session('a2', 'Release notes'), session('b2', 'Cache warmup', 'platform'),
];
for (const [where, rows] of [['one computer', '[data-testid^="orchestration-session-"], [data-testid^="orchestration-pinned-session-"]'], ['all machines', '[data-testid="all-machines-session-row"]']] as const) {
  const open = (page: Page, groups = GROUPS, mock: Parameters<typeof installElectronApiMock>[1] = {}) => openGroups(page, groups, 0, {
    ...(where === 'all machines' && { machineConnections: { machines: MACHINES, reads: { local: lists(SIX.slice(0, 5)), travel: lists(SIX.slice(5)) } } }),
    notifySnapshot: { ...notifyFixture(), items: [] }, ...mock,
  }, where === 'one computer' ? SIX : undefined);
  const names = (page: Page) => page.locator(rows).evaluateAll((all, known) => all.map(row => known.find(name => row.textContent?.includes(name))), SIX.map(one => one.name));
  const row = (page: Page, name: string) => page.locator(rows).filter({ hasText: name });

  test(`No group lists the Sessions in none, and In groups the rest with their group's icon (${where})`, async ({ page }) => {
    await open(page);
    await expect(firstTile(page)).toHaveAccessibleName('No group');
    await expect.poll(() => names(page)).toEqual(['Launch plan', 'Tax rounding', 'Release notes']);
    await expect(inGroupsHead(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(inGroups(page)).toContainText('3');
    await inGroupsHead(page).click();
    // In the tiles' order, each with its group's icon.
    await expect.poll(() => names(page)).toEqual(['Launch plan', 'Tax rounding', 'Release notes', 'Queue tuning', 'Cache warmup', 'Refund replies']);
    await expect(page.getByTestId('session-group-mark')).toHaveCount(3);
    await expect(inGroups(page).getByRole('img', { name: 'In Support' })).toBeVisible();
    await platformTile(page).getByRole('tab').click();
    await expect.poll(() => names(page)).toEqual(['Queue tuning', 'Cache warmup']);
    await expect(inGroups(page)).toHaveCount(0);
    await expect(page.getByTestId('session-group-mark')).toHaveCount(0);
  });

  test(`with no groups, or with Session Groups off, every Session is listed as before (${where})`, async ({ page }) => {
    await open(page, []);
    await expect(firstTile(page)).toHaveAccessibleName('All');
    await expect.poll(() => names(page)).toEqual(['Launch plan', 'Tax rounding', 'Queue tuning', 'Refund replies', 'Release notes', 'Cache warmup']);
    await expect(inGroups(page)).toHaveCount(0);
  });

  test(`Session Groups off changes nothing (${where})`, async ({ page }) => {
    await open(page, GROUPS, { initialConfig: { appearanceMode: 'system', sessionProfilesEnabled: true, sessionGroupsEnabled: false } });
    await expect.poll(() => names(page)).toHaveLength(6);
    await expect(page.getByTestId('session-group-tiles')).toHaveCount(0);
    await expect(inGroups(page)).toHaveCount(0);
  });

  test(`a drop on a tile says where the Session went, and Undo puts it back in its place (${where})`, async ({ page }) => {
    await open(page);
    await expect.poll(() => names(page)).toEqual(['Launch plan', 'Tax rounding', 'Release notes']);
    await row(page, 'Tax rounding').dragTo(platformTile(page));
    await expect(moveNote(page)).toContainText('Moved Tax rounding to Platform');
    await expect.poll(() => names(page)).toEqual(['Launch plan', 'Release notes']);
    await expect(inGroups(page)).toContainText('4');
    await moveNote(page).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => names(page)).toEqual(['Launch plan', 'Tax rounding', 'Release notes']);
    await expect(moveNote(page)).toHaveCount(0);

    // Out of its group, onto No group.
    await inGroupsHead(page).click();
    await row(page, 'Queue tuning').dragTo(firstTile(page));
    await expect(moveNote(page)).toContainText('Moved Queue tuning out of Platform');
    await expect.poll(() => names(page)).toEqual(['Launch plan', 'Tax rounding', 'Queue tuning', 'Release notes', 'Cache warmup', 'Refund replies']);
    await moveNote(page).getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => names(page)).toEqual(['Launch plan', 'Tax rounding', 'Release notes', 'Queue tuning', 'Cache warmup', 'Refund replies']);
  });

  test(`in a window too short for the list, In groups' rows keep their size and all can be reached (${where})`, async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 520 });
    await open(page);
    await inGroupsHead(page).click();
    const tops = await inGroups(page).locator('[data-sidebar-row]').evaluateAll(all => all.map(one => Math.round(one.getBoundingClientRect().top)));
    expect(tops.slice(1).map((top, index) => top - tops[index])).toEqual([39, 39]);
    await row(page, 'Refund replies').click({ trial: true });
  });

  test(`Move to group shows the same note (${where})`, async ({ page }) => {
    await open(page);
    await row(page, 'Release notes').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move to group' }).click();
    await page.getByRole('menuitemradio', { name: 'Support' }).click();
    await expect(moveNote(page)).toContainText('Moved Release notes to Support');
    await expect.poll(() => names(page)).toEqual(['Launch plan', 'Tax rounding']);
  });

  test(`a drag within In groups changes no group and no order (${where})`, async ({ page }) => {
    await open(page);
    await inGroupsHead(page).click();
    const before = ['Launch plan', 'Tax rounding', 'Release notes', 'Queue tuning', 'Cache warmup', 'Refund replies'];
    await expect.poll(() => names(page)).toEqual(before);
    await row(page, 'Refund replies').dragTo(row(page, 'Queue tuning'));
    await row(page, 'Refund replies').dragTo(row(page, 'Tax rounding'));
    await expect.poll(() => names(page)).toEqual(before);
    await expect(moveNote(page)).toHaveCount(0);
  });

  test(`opening a Session from search chooses the tile that lists it, not when its row shows already (${where})`, async ({ page }) => {
    await open(page);
    const search = async (name: string) => {
      await page.locator('[data-sidebar-key="search"]').click();
      await page.getByRole('combobox', { name: 'Search' }).fill(name);
      await page.getByRole('option', { name: new RegExp(name) }).first().click();
    };
    await search('Refund replies');
    await expect(chosenTile(page)).toHaveAccessibleName(/^Support/);
    await search('Tax rounding');
    await expect(chosenTile(page)).toHaveAccessibleName(/^No group/);
    await inGroupsHead(page).click();
    await search('Cache warmup');
    await expect(row(page, 'Cache warmup')).toBeVisible();
    await expect(chosenTile(page)).toHaveAccessibleName(/^No group/);
  });
}

test('In groups stays open or folded as it was left', async ({ page }) => {
  await openGroups(page, GROUPS, 0, { initialUiState: { inGroupsSectionExpanded: true } }, SIX);
  await expect(inGroupsHead(page)).toHaveAttribute('aria-expanded', 'true');
  await inGroupsHead(page).click();
  await expect(inGroupsHead(page)).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(() => page.evaluate(async () => (await window.electronAPI.uiState.getExpanded()).data?.inGroupsSectionExpanded)).toBe(false);
});

test('several selected Sessions move together, and Undo returns them all', async ({ page }) => {
  await openGroups(page, GROUPS, 0, { machineConnections: { machines: MACHINES, reads: { local: lists(SIX.slice(0, 5)), travel: lists(SIX.slice(5)) } } });
  const row = (name: string) => page.getByTestId('all-machines-session-row').filter({ hasText: name });
  await row('Tax rounding').click({ modifiers: ['ControlOrMeta'] });
  await row('Release notes').click({ modifiers: ['ControlOrMeta'] });
  await row('Tax rounding').dragTo(platformTile(page));
  await expect(moveNote(page)).toContainText('Moved 2 Sessions to Platform');
  await expect(row('Release notes')).toHaveCount(0);
  await moveNote(page).getByRole('button', { name: 'Undo' }).click();
  await expect(row('Release notes')).toHaveCount(1);
  await expect(row('Tax rounding')).toHaveCount(1);
});

test('when every Session is in a group, No group says so', async ({ page }) => {
  await openGroups(page, GROUPS, 0, {}, SIX.filter(one => one.groupId));
  await expect(page.getByText('Every Session is in a group. A new one starts here until you move it.')).toBeVisible();
});

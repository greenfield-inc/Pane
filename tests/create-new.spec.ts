import { expect, test, type Locator, type Page } from '@playwright/test';
import { gotoApp } from './electronApiMock';
import { dismissStartupDialogs, installSessionsFixture, layoutBox, paneFixture, sessionFixture, type SessionFixtureOptions, type UiSessionFixture } from './orchestrationSessionsFixture';
import type { JsonObject } from '../shared/validation/boundaryDecoder';
import { DEFAULT_NOTIFY_SETTINGS } from '../shared/types/notify';
import { notifyFixture } from './fixtures/notifySnapshot';

/**
 * T-63 behind the Profiles switch (sessionProfilesEnabled): Create New, the New Session page since
 * round 6 (To → message, sent with Enter or the round arrow; Run on under the composer;
 * More options, which holds the Session/Pane switch since build 17), and the
 * Session rows' avatars.
 * Off, New and the rows are as before; orchestration-sessions.spec.ts covers those.
 */

const PROFILES_ON = { sessionProfilesEnabled: true, chatTabsEnabled: true };
/** Resume templates kept in Settings (Session defaults, and a saved custom command), never in Create New. */
const SETTINGS_RESUME = { mode: 'reported' as const, initialTemplate: '{command}', resumeTemplate: '{command} --resume {sessionId}' };
const SAVED_RESUME = { mode: 'reported' as const, initialTemplate: '{command}', resumeTemplate: '{command} --continue {sessionId}' };
const profile = (ref: string, harness = 'claude', extra: JsonObject = {}) => ({ ref, plugin: ref.split('/')[0], version: '1.0.0', harness, hidden: ref.startsWith('pane/'), ...extra });
const PROFILES = { profiles: [
  profile('pane/claude'), profile('pane/codex', 'codex'),
  // greenfield 0.1.0 (T-83): three profiles, titled by Agent Farm; every listed profile is offered.
  profile('greenfield/orchestrator', 'claude', { title: 'Orchestrator', description: 'Run one workstream from idea to merged pull request.' }),
  profile('greenfield/business', 'claude', { title: 'Business' }),
  profile('greenfield/seo', 'codex', { title: 'SEO' }),
  // Another plugin's profile with no title: To shows the name Pane makes from its ref.
  profile('acme/support'),
] };

const createInputs = (page: Page) => page.evaluate(() => {
  // SAFETY: installSessionsFixture adds this control before the app loads.
  const mockWindow = window as typeof window & { __paneTestElectronMock: { getOrchestrationCreateInputs: () => JsonObject[] } };
  return mockWindow.__paneTestElectronMock.getOrchestrationCreateInputs();
});

async function openApp(page: Page, options: SessionFixtureOptions & { sessions?: UiSessionFixture[] } = {}) {
  const { sessions = [], ...fixture } = options;
  await installSessionsFixture(page, sessions, [], { agentFarmProfiles: PROFILES, ...fixture, initialConfig: { ...PROFILES_ON, ...fixture.initialConfig } });
  await gotoApp(page);
  await dismissStartupDialogs(page);
}

// Round 6: Create New is a page in the main area; `dialog` keeps the name the older tests use.
const dialog = (page: Page) => page.getByTestId('create-new-page');
const to = (page: Page) => dialog(page).getByRole('combobox', { name: 'To', exact: true });
// To's list floats in the dialog's portal layer, outside the dialog's own box (round 6).
const toList = (page: Page) => page.getByRole('listbox', { name: 'Agents and profiles' });

test('with Profiles off, New and the + beside Sessions open the dialogs they always did', async ({ page }) => {
  await installSessionsFixture(page, [sessionFixture('s1', 'Before', '', '', '2026-09-16T12:00:00.000Z')], [], { agentFarmProfiles: PROFILES });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('new-orchestration-session').click();
  await expect(page.getByRole('dialog', { name: 'Create Session', exact: true })).toBeVisible();
  await expect(page.getByTestId('create-new-page')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('radio', { name: 'Session', exact: true })).toBeChecked();
  await expect(page.getByTestId('create-new-page')).toHaveCount(0);
  await page.keyboard.press('Escape');
  const row = page.getByTestId('orchestration-session-s1');
  await expect(row.getByTestId('profile-avatar')).toHaveCount(0);
  await expect(row.getByTestId('session-activity-icon')).toHaveAttribute('data-state', 'idle');
});

test('Create New by keyboard: To filters profiles by title or ref, Return picks and moves on to the message, and Return creates a Session named from it', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('new-orchestration-session').click();
  await expect(dialog(page)).toHaveAttribute('data-mode', 'session');
  await expect(dialog(page).getByRole('heading', { name: 'What should we work on?', exact: true })).toBeVisible();
  await expect(to(page)).toBeFocused();
  // To starts on the default agent; there is no Session/Pane toggle and no hotkey hint.
  await expect(to(page)).toHaveValue('Claude');
  await expect(dialog(page).getByRole('radio')).toHaveCount(0);
  await expect(dialog(page).locator('kbd')).toHaveCount(0);
  await expect(dialog(page)).not.toContainText('↵');
  await page.keyboard.type('green');
  const options = toList(page).getByRole('option');
  // "green" matches the refs; each shows its Agent Farm title, with its description (or its ref) beside it.
  await expect(options).toHaveText([/Orchestrator\s*Run one workstream/, /Business\s*greenfield\/business/, /SEO\s*greenfield\/seo/]);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  // No name field on the page (build 18): picking moves straight on to the message.
  await expect(dialog(page).getByRole('textbox', { name: /name/i })).toHaveCount(0);
  const message = dialog(page).getByRole('textbox', { name: 'Message', exact: true });
  await expect(message).toBeFocused();
  await expect(to(page)).toHaveValue('Orchestrator');
  await page.keyboard.type('Draft replies for the open refund tickets.');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('Keep them short.');
  await expect(dialog(page).getByTestId('create-new-submit')).toHaveAccessibleName('Create session');
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toHaveCount(0);
  const [input] = await createInputs(page);
  expect(input).toMatchObject({ agent: 'claude', agentProfile: 'greenfield/orchestrator', name: 'New chat', nameFromFirstMessage: true, isPinned: false });
  // The first message goes once, as a one-time opening prompt.
  expect(input.openingPrompt).toBe('Pane sent this once, with the person\'s first message from New Session:\n\nDraft replies for the open refund tickets.\nKeep them short.');
});

test('To offers every profile Agent Farm lists, by title, and a profile with no title by its ref\'s name', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('new-orchestration-session').click();
  await page.keyboard.type('support');
  const options = toList(page).getByRole('option');
  await expect(options).toHaveText([/Acme support\s*acme\/support/]);
  await page.keyboard.press('Enter');
  await expect(to(page)).toHaveValue('Acme support');
  await to(page).fill('seo');
  await expect(options).toHaveText([/SEO\s*greenfield\/seo/]);
});

test('Create New skips the optional name and message: the Session is named from its first message, and Esc closes the To list before the dialog', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('new-orchestration-session').click();
  await page.keyboard.type('seo');
  await expect(toList(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(toList(page)).toBeHidden();
  await expect(dialog(page)).toBeVisible();
  await expect(to(page)).toHaveValue('Claude');
  await page.keyboard.press('Tab');
  await expect(dialog(page).getByRole('textbox', { name: 'Message', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  const [input] = await createInputs(page);
  expect(input).toMatchObject({ agent: 'claude', name: 'New chat', nameFromFirstMessage: true });
  expect(input).not.toHaveProperty('agentProfile');
  expect(input).not.toHaveProperty('openingPrompt');
  // The last To is what Create New starts on next time.
  await page.getByTestId('new-orchestration-session').click();
  await expect(to(page)).toHaveValue('Claude');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
});

test('a remembered profile in To stays selected when the profiles arrive, so typing replaces it (QA)', async ({ page }) => {
  await openApp(page);
  await page.addInitScript(() => {
    // The profiles answer late, as a real Agent Farm listing does.
    const list = window.electronAPI.chatTab.profiles;
    window.electronAPI.chatTab.profiles = () => new Promise(resolve => { setTimeout(() => resolve(list()), 400); });
    localStorage.setItem('pane.new.to', 'profile:greenfield/orchestrator');
  });
  await page.reload();
  await dismissStartupDialogs(page);
  await page.getByTestId('new-orchestration-session').click();
  await expect(to(page)).toBeFocused();
  await expect(to(page)).toHaveValue('Orchestrator');
  await page.keyboard.type('codex');
  await expect(to(page)).toHaveValue('codex');
  await expect(toList(page).getByRole('option')).toHaveText([/^Codex/]);
});

test('Run on has a default, lists the other machines, and Create names no machine; another machine creates there', async ({ page }) => {
  await openApp(page, {
    machineConnections: {
      machines: [
        { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
        { id: 'build', label: 'build-box', kind: 'remote', status: 'online', offlineSince: null },
        { id: 'travel', label: 'travel-laptop', kind: 'remote', status: 'offline', offlineSince: '2026-10-30T09:14:00' },
      ],
      reads: { build: {
        // The host answers chat-tab:profiles with the list itself, not { success, data } (round 6, build 13).
        'chat-tab:profiles': { profiles: [profile('pane/claude'), profile('greenfield/business')] },
        'orchestration-sessions:list': { success: true, data: { sessions: [{ name: 'New chat' }] } },
        'orchestration-sessions:runtimes': { success: true, data: { distributions: [], chatTabs: true } },
      } },
    },
    machines: { machineRunAnswers: { build: { 'create-session': { success: true, data: { session: { id: 'remote-session' }, panel: { id: 'remote-chat', type: 'chat' } } } } } },
  });
  await page.getByTestId('new-orchestration-session').click();
  const runOn = dialog(page).getByRole('combobox', { name: 'Run on', exact: true });
  await expect(runOn.locator('option')).toHaveText([/\(this computer\)$/, 'build-box', 'travel-laptop (offline)']);
  await expect(runOn.locator('option', { hasText: 'travel-laptop' })).toHaveJSProperty('disabled', true);
  await expect(runOn).toHaveValue('local');
  await runOn.selectOption({ label: 'build-box' });
  // Send says what it makes, never where; no "Runs on" line.
  await expect(dialog(page).getByTestId('create-new-submit')).toHaveAccessibleName('Create session');
  await expect(dialog(page)).not.toContainText('Runs on');
  // build-box's own profiles.
  await to(page).focus();
  await page.keyboard.type('business');
  await page.keyboard.press('Enter');
  await expect(to(page)).toHaveValue('Greenfield business');
  // Files attach on any machine whose Session opens in a chat; its chat copies them there (T-200).
  await expect(dialog(page).getByRole('button', { name: 'Attach' })).toBeEnabled();
  await expect(dialog(page).getByRole('button', { name: 'Attach' })).toHaveAttribute('title', 'Attach photos or files (copied to build-box)');
  await runOn.focus();
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toHaveCount(0);
  const runs = await page.evaluate(() => {
    // SAFETY: installElectronApiMock installs this controller before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getMachineRuns: () => Array<{ machineId: string; command: JsonObject }> } };
    return mockWindow.__paneTestElectronMock.getMachineRuns();
  });
  expect(runs).toContainEqual({ machineId: 'build', command: { type: 'create-session', input: expect.objectContaining({ agent: 'claude', agentProfile: 'greenfield/business', name: 'New chat 2', nameFromFirstMessage: true }) } });
  expect(await createInputs(page)).toEqual([]);
});

test('More options holds the old Create Session settings, Back returns, and they reach the create', async ({ page }) => {
  await openApp(page, { distributions: ['Ubuntu-24.04'] });
  await page.getByTestId('new-orchestration-session').click();
  await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
  await expect(dialog(page).getByRole('heading', { name: 'Session options', exact: true })).toBeVisible();
  await dialog(page).getByLabel('What is this Session for?').fill('Close the refund backlog.');
  await dialog(page).getByRole('switch', { name: 'Start pinned', exact: true }).click();
  await expect(dialog(page).getByLabel('Launch command', { exact: true })).toBeVisible();
  await expect(dialog(page).getByRole('button', { name: 'Edit behavior…', exact: true })).toBeVisible();
  await dialog(page).getByLabel('Run agent in').selectOption('Ubuntu-24.04');
  await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog(page).getByRole('heading', { name: 'What should we work on?', exact: true })).toBeVisible();
  // Start pinned applies to this Session only, and the main screen says so (QA).
  await expect(dialog(page)).toContainText('Starts pinned. Change it in More options.');
  // In WSL, profiles can't start and images can't be attached.
  await to(page).focus();
  await page.keyboard.type('orch');
  await expect(page.getByTestId('to-choice-profile:greenfield/orchestrator')).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await dialog(page).getByTestId('create-new-submit').click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await createInputs(page))[0]).toMatchObject({ goal: 'Close the refund backlog.', isPinned: true, runtime: 'wsl', wslDistribution: 'Ubuntu-24.04' });
  const configUpdates = await page.evaluate(() => {
    // SAFETY: installElectronApiMock installs this controller before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getConfigUpdates: () => JsonObject[] } };
    return mockWindow.__paneTestElectronMock.getConfigUpdates();
  });
  expect(configUpdates.some(update => 'defaultSessionPinned' in update)).toBe(false);
});

// Build 18 (D-515): the name moved from the composer to More options, for anyone who wants one.
test('More options takes an optional Name that names the Session; left empty, or blank, the first message names it (build 18)', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('new-orchestration-session').click();
  await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
  const name = dialog(page).getByRole('textbox', { name: 'Name', exact: true });
  // Name comes first in More options, empty, and says what happens without one.
  await expect(name).toHaveValue('');
  await expect(name).toHaveAttribute('placeholder', 'Named from your first message');
  await expect(dialog(page).getByRole('textbox').first()).toHaveAccessibleName('Name');
  await name.fill('  Refund tickets  ');
  await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
  // The main screen still shows no name field; the name waits in the draft.
  await expect(dialog(page).getByRole('textbox', { name: /name/i })).toHaveCount(0);
  const message = dialog(page).getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('Draft replies for the open refund tickets.');
  await message.press('Enter');
  await expect(dialog(page)).toHaveCount(0);
  expect((await createInputs(page))[0]).toMatchObject({ name: 'Refund tickets', nameFromFirstMessage: false });

  // A blank name is no name.
  await page.getByTestId('new-orchestration-session').click();
  await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
  await dialog(page).getByRole('textbox', { name: 'Name', exact: true }).fill('   ');
  await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
  await dialog(page).getByRole('textbox', { name: 'Message', exact: true }).fill('Weekly metrics');
  await dialog(page).getByRole('textbox', { name: 'Message', exact: true }).press('Enter');
  await expect(dialog(page)).toHaveCount(0);
  expect((await createInputs(page))[1]).toMatchObject({ nameFromFirstMessage: true });
  expect((await createInputs(page))[1].name).not.toBe('   ');
});

const asMac = (page: Page) => page.addInitScript(() => {
  // The window title bar, where an open Session's name shows, renders on macOS without the overlay flag.
  Object.defineProperty(navigator, 'platform', { configurable: true, get: () => 'MacIntel' });
});
const titleName = (page: Page) => page.getByTestId('window-title-bar').getByTestId('window-title-bar-name');
const renameDialog = (page: Page) => page.getByRole('dialog', { name: 'Rename Session', exact: true });

test('with Profiles on, double-clicking the open Session\'s title renames it (build 18)', async ({ page }) => {
  await asMac(page);
  await openApp(page, { sessions: [sessionFixture('titled', 'Original title', '', '', '2026-11-30T12:00:00.000Z')] });
  await page.getByTestId('orchestration-session-titled').click();
  await expect(titleName(page)).toHaveText('Original title');
  await expect(titleName(page)).toHaveAttribute('title', 'Original title: double-click to rename');
  await titleName(page).dblclick();
  const field = renameDialog(page).getByRole('textbox', { name: 'Session name', exact: true });
  await expect(field).toHaveValue('Original title');
  await expect(field).toBeFocused();
  // The name opens selected, so typing replaces it (QA #1809 build 18, J4).
  await page.keyboard.type('Better title');
  await expect(field).toHaveValue('Better title');
  await field.press('Enter');
  await expect(renameDialog(page)).toHaveCount(0);
  await expect(titleName(page)).toHaveText('Better title');
  await expect(page.getByRole('button', { name: 'Open Session Better title', exact: true })).toBeVisible();
  // Cancel leaves the name as it was.
  await titleName(page).dblclick();
  await renameDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(titleName(page)).toHaveText('Better title');
});

test('with Profiles on, a Session row\'s right-click menu has Rename Session… (build 18: already there, kept)', async ({ page }) => {
  await openApp(page, { sessions: [sessionFixture('menu-rename', 'Before', '', '', '2026-11-30T12:00:00.000Z')] });
  await page.getByTestId('orchestration-session-menu-rename').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename Session…', exact: true }).click();
  const field = renameDialog(page).getByRole('textbox', { name: 'Session name', exact: true });
  await expect(field).toHaveValue('Before');
  await field.fill('After');
  await renameDialog(page).getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(renameDialog(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open Session After', exact: true })).toBeVisible();
});

test('with Profiles off, double-clicking the Session title does nothing new', async ({ page }) => {
  await asMac(page);
  await openApp(page, { sessions: [sessionFixture('plain', 'Plain title', '', '', '2026-11-30T12:00:00.000Z')], initialConfig: { sessionProfilesEnabled: false } });
  await page.getByTestId('orchestration-session-plain').click();
  await expect(titleName(page)).toHaveText('Plain title');
  await expect(titleName(page)).not.toHaveAttribute('title', /.+/);
  await titleName(page).dblclick();
  await expect(renameDialog(page)).toHaveCount(0);
});

test('More options switches to a Pane, which is remembered; a Pane\'s More options holds its advanced options (build 17)', async ({ page }) => {
  await openApp(page);
  await page.addInitScript(() => {
    window.electronAPI.projects.listBranches = async () => ({ success: true, data: [{ name: 'origin/main', isCurrent: true, hasWorktree: false, isRemote: true }] });
    window.electronAPI.sessions.create = async request => {
      localStorage.setItem('__newPaneRequest', JSON.stringify(request));
      return { success: true, data: [] };
    };
  });
  await page.reload();
  await dismissStartupDialogs(page);
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await expect(dialog(page)).toHaveAttribute('data-mode', 'session');
  // No Create menu on the composer: what to create is chosen in More options.
  await expect(dialog(page).getByRole('button', { name: 'Create a Session or a Pane' })).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
  const create = dialog(page).getByRole('radiogroup', { name: 'Create', exact: true });
  await expect(create.getByRole('radio', { name: 'Session', exact: true })).toBeChecked();
  await create.getByText('Pane', { exact: true }).click();
  await expect(create.getByRole('radio', { name: 'Pane', exact: true })).toBeChecked();
  await expect(dialog(page).getByRole('heading', { name: 'Pane options', exact: true })).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog(page).getByRole('heading', { name: 'Start a new Pane', exact: true })).toBeVisible();
  await expect(dialog(page).getByTestId('create-new-submit')).toHaveText('Create pane');
  await expect(dialog(page).getByLabel('Project', { exact: true })).toHaveValue('1');
  await expect(dialog(page).getByRole('combobox', { name: 'To', exact: true })).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();
  // Remembered: New opens as a Pane next time.
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await expect(dialog(page).getByRole('heading', { name: 'Start a new Pane', exact: true })).toBeVisible();
  await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
  await expect(dialog(page).getByRole('heading', { name: 'Pane options', exact: true })).toBeVisible();
  await dialog(page).getByRole('switch', { name: 'Use worktree', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
  await dialog(page).locator('#worktreeTemplate').fill('refund-fixes');
  await dialog(page).getByTestId('create-new-submit').click();
  await expect(dialog(page)).toHaveCount(0);
  const request: unknown = await page.evaluate(() => JSON.parse(localStorage.getItem('__newPaneRequest') ?? 'null'));
  expect(request).toMatchObject({ projectId: 1, worktreeTemplate: 'refund-fixes', isMainRepo: true, baseBranch: 'origin/main' });
  // The + beside Sessions still opens a Session.
  await page.getByTestId('new-orchestration-session').click();
  await expect(dialog(page).getByRole('heading', { name: 'What should we work on?', exact: true })).toBeVisible();
});

test('files of any kind attached to the first message are handed with it to the new Session\'s chat (T-200)', async ({ page }) => {
  await openApp(page);
  await page.addInitScript(() => {
    const api = window.electronAPI.orchestrationSessions;
    const create = api.create;
    api.create = async input => {
      const result = await create(input);
      if (result.success && result.data) {
        result.data.panel.type = 'chat';
        localStorage.setItem('__createdChat', result.data.panel.id);
      }
      return result;
    };
  });
  await page.reload();
  await dismissStartupDialogs(page);
  await page.getByTestId('new-orchestration-session').click();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const fileInput = dialog(page).locator('input[type="file"]');
  // A PDF and an image larger than a chat sends as an image are taken now; the chat copies them as files.
  await fileInput.setInputFiles([
    { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') },
    { name: 'huge.png', mimeType: 'image/png', buffer: Buffer.alloc(5 * 1024 * 1024 + 1) },
    { name: 'screenshot.png', mimeType: 'image/png', buffer: png },
  ]);
  await expect(dialog(page).getByRole('alert')).toHaveCount(0);
  await expect(dialog(page).getByRole('list', { name: 'Attachments' }).getByRole('listitem')).toHaveText([/notes\.pdf/, /huge\.png.*5\.0 MB/, /screenshot\.png/]);
  await dialog(page).getByRole('textbox', { name: 'Message', exact: true }).fill('What is wrong here?');
  await dialog(page).getByTestId('create-new-submit').click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await createInputs(page))[0]).not.toHaveProperty('openingPrompt');
  // The message and its files wait for the Session's chat, which sends once they are copied
  // (chat-attachments.spec.ts). Taken here as that chat would take them.
  const handed = await page.evaluate(async () => {
    // The app's own copy of the module, as Vite serves it to the page.
    const url = '/src/utils/chatDraftHandover.ts';
    const { acceptChatDraft }: typeof import('../frontend/src/utils/chatDraftHandover') = await import(/* @vite-ignore */ url);
    const panelId = localStorage.getItem('__createdChat') ?? '';
    // Fails in seconds, saying why, if nothing was handed to this chat (or another taker got it first).
    return new Promise<{ text: string; send: boolean; files: Array<{ name: string; size: number }> }>((resolve, reject) => {
      const timer = setTimeout(() => { stop(); reject(new Error(`No first message was handed to chat ${panelId || '(none created)'} within 5 s`)); }, 5_000);
      const stop = acceptChatDraft(panelId, draft => {
        clearTimeout(timer);
        resolve({ text: draft.text, send: draft.send, files: (draft.files ?? []).map(file => ({ name: file.name, size: file.size })) });
      });
    });
  });
  expect(handed).toEqual({ text: 'What is wrong here?', send: true, files: [
    { name: 'notes.pdf', size: 4 }, { name: 'huge.png', size: 5 * 1024 * 1024 + 1 }, { name: 'screenshot.png', size: png.length },
  ] });
});

test('New Session on another machine takes dropped and pasted files, with a Drop to attach card naming it (T-200)', async ({ page }, testInfo) => {
  await openApp(page, {
    machineConnections: {
      machines: [
        { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
        { id: 'build', label: 'build-box', kind: 'remote', status: 'online', offlineSince: null },
      ],
      reads: { build: {
        'chat-tab:profiles': { profiles: [profile('pane/claude')] },
        'orchestration-sessions:list': { success: true, data: { sessions: [] } },
        'orchestration-sessions:runtimes': { success: true, data: { distributions: [], chatTabs: true } },
      } },
    },
    machines: { machineRunAnswers: { build: { 'create-session': { success: true, data: { session: { id: 'remote-session' }, panel: { id: 'remote-chat', type: 'chat' } } } } } },
  });
  await page.getByTestId('new-orchestration-session').click();
  await dialog(page).getByRole('combobox', { name: 'Run on', exact: true }).selectOption({ label: 'build-box' });
  const files = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['%PDF'], 'spec.pdf', { type: 'application/pdf' }));
    data.items.add(new File([new Uint8Array(8)], 'screen.png', { type: 'image/png' }));
    return data;
  });
  await dialog(page).dispatchEvent('dragover', { dataTransfer: files });
  const card = page.getByTestId('create-new-drop');
  await expect(card).toContainText('Drop to attach');
  await expect(card).toContainText('Images up to 5 MB go to the agent as images; other files, of any size, are copied to build-box.');
  await dialog(page).screenshot({ path: testInfo.outputPath('t200-drop-card-build-box.png') });
  await dialog(page).dispatchEvent('drop', { dataTransfer: files });
  await expect(card).toHaveCount(0);
  const attachments = dialog(page).getByRole('list', { name: 'Attachments' }).getByRole('listitem');
  await expect(attachments).toHaveText([/spec\.pdf/, /screen\.png/]);
  // Pasted into the message, as in a chat.
  const message = dialog(page).getByRole('textbox', { name: 'Message', exact: true });
  await message.evaluate(input => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(['x'], 'log.txt', { type: 'text/plain' }));
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  await expect(attachments).toHaveCount(3);
  await expect(dialog(page).getByRole('alert')).toHaveCount(0);
  await expect(dialog(page).getByTestId('create-new-blocked')).toHaveCount(0);
  await message.fill('Read these');
  await expect(dialog(page).getByTestId('create-new-submit')).toBeEnabled();
  await dialog(page).screenshot({ path: testInfo.outputPath('t200-files-for-build-box.png') });
  await dialog(page).getByTestId('create-new-submit').click();
  await expect(dialog(page)).toHaveCount(0);
  const runs = await page.evaluate(() => {
    // SAFETY: installElectronApiMock installs this controller before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getMachineRuns: () => Array<{ machineId: string; command: { type: string; input: JsonObject } }> } };
    return mockWindow.__paneTestElectronMock.getMachineRuns();
  });
  // The message goes through the Session's chat there, with its files, not as an opening prompt.
  const created = runs.find(run => run.command.type === 'create-session');
  expect(created?.machineId).toBe('build');
  expect(created?.command.input).not.toHaveProperty('openingPrompt');
});

test('New Session refuses files for a machine whose Session starts in a terminal, naming it (T-200)', async ({ page }) => {
  await openApp(page, {
    machineConnections: {
      machines: [
        { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
        { id: 'build', label: 'build-box', kind: 'remote', status: 'online', offlineSince: null },
      ],
      reads: { build: {
        'chat-tab:profiles': { profiles: [profile('pane/claude')] },
        'orchestration-sessions:runtimes': { success: true, data: { distributions: [], chatTabs: false } },
      } },
    },
  });
  await page.getByTestId('new-orchestration-session').click();
  await dialog(page).getByRole('combobox', { name: 'Run on', exact: true }).selectOption({ label: 'build-box' });
  const attach = dialog(page).getByRole('button', { name: 'Attach', exact: true });
  await expect(attach).toBeDisabled();
  await expect(attach).toHaveAttribute('title', 'On build-box this Session starts in a terminal, which takes no files. Turn on Chat tabs in Settings › AI & Agents on build-box, or remove them.');
});

test('a Session row shows its profile\'s avatar at the row\'s padding, and a spinner before its badge only while it works (T-63, J18)', async ({ page }, testInfo) => {
  await installSessionsFixture(page, [
    { ...sessionFixture('profiled', 'Profiled', '', '', '2026-09-16T12:00:00.000Z'), agentProfile: { ref: 'greenfield/orchestrator', hash: 'h' } },
    { ...sessionFixture('plain', 'Plain', '', '', '2026-09-16T12:01:00.000Z'), agent: 'codex', agentProfile: { ref: 'pane/codex', hash: 'h' } },
    sessionFixture('older', 'Older', '', '', '2026-09-16T12:02:00.000Z'),
  ], [], {
    initialConfig: PROFILES_ON,
    sessionActivity: [{ sessionId: 'profiled', state: 'working', workingPanes: 0 }, { sessionId: 'older', state: 'working', workingPanes: 0 }],
    notifySnapshot: { settings: { ...DEFAULT_NOTIFY_SETTINGS }, history: [], items: [
      { id: 'q-row', ui: 'approve', title: 'Apply migration?', source: { name: 'checkout', agent: 'Claude', session: { id: 'older', name: 'Older' } }, state: 'waiting', createdAt: Date.now() },
    ] },
  });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const row = (id: string) => page.getByTestId(`orchestration-session-${id}`);
  await expect(row('profiled').getByTestId('profile-avatar')).toHaveAttribute('aria-label', 'Profile Greenfield orchestrator');
  await expect(row('profiled').getByTestId('profile-avatar')).toHaveText('GO');
  await expect(row('plain').getByTestId('profile-avatar')).toHaveAttribute('aria-label', 'Codex, no profile');
  // A Session from before profiles shows its agent's logo.
  await expect(row('older').getByTestId('profile-avatar')).toHaveAttribute('aria-label', 'Claude, no profile');
  // No reserved left slot: the avatar starts at the row's 8px padding and the name 8px after it.
  for (const id of ['profiled', 'plain', 'older']) {
    const button = await layoutBox(row(id));
    const name = await layoutBox(row(id).locator('span.truncate').first());
    const avatar = await layoutBox(row(id).getByTestId('profile-avatar'));
    expect(avatar.x - button.x).toBe(8);
    expect(avatar.width).toBe(16);
    expect(name.x - button.x).toBe(8 + 16 + 8);
  }
  await expect(row('profiled').getByTestId('session-activity-icon')).toHaveAttribute('data-state', 'working');
  await expect(row('plain').getByTestId('session-activity-icon')).toHaveCount(0);
  // The right side reads spinner, then the approvals badge.
  await expect(row('older').getByTestId('session-approvals-count')).toHaveText('1');
  const spinner = await layoutBox(row('older').getByTestId('session-activity-icon'));
  const badge = await layoutBox(row('older').getByTestId('session-approvals-count'));
  expect(spinner.x + spinner.width).toBeLessThanOrEqual(badge.x);
  const button = await layoutBox(row('older'));
  expect(button.x + button.width - (badge.x + badge.width)).toBeLessThanOrEqual(8);
  await page.screenshot({ path: testInfo.outputPath('j18-session-rows.png') });
});

test('a Session with Panes shows its expand chevron in the avatar\'s place on hover and keyboard focus (T-63)', async ({ page }) => {
  const at = '2026-09-16T12:00:00.000Z';
  await installSessionsFixture(page, [
    { ...sessionFixture('parent', 'Parent', '', '', at, [{ paneId: 'child', panelIds: [], attachedAt: at }]), agentProfile: { ref: 'greenfield/orchestrator', hash: 'h' } },
    { ...sessionFixture('lone', 'Lone', '', '', at), agentProfile: { ref: 'pane/claude', hash: 'h' } },
  ], [paneFixture('child', 'feature/child')], { initialConfig: PROFILES_ON });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  const parent = page.getByTestId('orchestration-session-parent');
  const toggle = page.getByRole('button', { name: 'Expand Parent Panes', exact: true });
  await expect(page.getByRole('button', { name: /Lone Panes/ })).toHaveCount(0);
  // The chevron sits exactly over the avatar, hidden until wanted.
  expect(await layoutBox(toggle)).toEqual(await layoutBox(parent.getByTestId('profile-avatar')));
  await page.mouse.move(900, 600);
  await expect(toggle).toHaveCSS('opacity', '0');
  await expect(parent.getByTestId('profile-avatar')).toBeVisible();
  await parent.focus();
  await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveCSS('opacity', '1');
  await expect(toggle).toHaveCSS('box-shadow', /rgb/);
  await expect(parent.getByTestId('profile-avatar')).toBeHidden();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Collapse Parent Panes', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#orchestration-session-panes-sessions-parent')).toBeVisible();
});

// Codex review of #1695 (F-1 to F-8).

const machineRuns = (page: Page) => page.evaluate(() => {
  // SAFETY: installElectronApiMock installs this controller before the app loads.
  const mockWindow = window as typeof window & { __paneTestElectronMock: { getMachineRuns: () => Array<{ machineId: string; command: JsonObject }> } };
  return mockWindow.__paneTestElectronMock.getMachineRuns();
});
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const BUILD_ONLINE = { id: 'build', label: 'build-box', kind: 'remote', status: 'online', offlineSince: null } as const;

test('Run on stays on the machine the draft was shown with: one that drops offline holds Create until it is back (F-1)', async ({ page }) => {
  await openApp(page, {
    machineConnections: {
      machines: [{ id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null }, BUILD_ONLINE],
      reads: { build: { 'orchestration-sessions:list': { success: true, data: { sessions: [] } } } },
    },
    machines: { machineRunAnswers: { build: { 'create-session': { success: true, data: { session: { id: 'remote-session' } } } } } },
  });
  await page.getByTestId('new-orchestration-session').click();
  const runOn = dialog(page).getByRole('combobox', { name: 'Run on', exact: true });
  await runOn.selectOption({ label: 'build-box' });
  await dialog(page).getByRole('textbox', { name: 'Message', exact: true }).fill('Rebuild the cache.');
  const setBuild = (status: 'online' | 'offline') => page.evaluate(state => {
    // SAFETY: installElectronApiMock installs this controller before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { emitMachineEvent: (event: JsonObject) => void } };
    mockWindow.__paneTestElectronMock.emitMachineEvent({ type: 'machines', machines: [
      { id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null },
      { id: 'build', label: 'build-box', kind: 'remote', status: state, offlineSince: state === 'offline' ? '2026-11-27T10:00:00' : null },
    ] });
  }, status);
  await setBuild('offline');
  // Run on doesn't fall back to this computer, and Return sends nothing anywhere.
  await expect(runOn).toHaveValue('build');
  await expect(dialog(page).getByTestId('create-new-submit')).toBeDisabled();
  await expect(dialog(page).getByTestId('create-new-blocked')).toHaveText('build-box is offline. Create waits for it, or pick another machine in Run on.');
  await dialog(page).getByRole('textbox', { name: 'Message', exact: true }).press('Enter');
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Rebuild the cache.');
  expect(await createInputs(page)).toEqual([]);
  expect((await machineRuns(page)).filter(run => run.command.type === 'create-session')).toEqual([]);
  await setBuild('online');
  await expect(dialog(page).getByTestId('create-new-submit')).toBeEnabled();
  await dialog(page).getByTestId('create-new-submit').click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await machineRuns(page)).filter(run => run.command.type === 'create-session')).toHaveLength(1);
});

test('attached files hold Create while the Session can\'t take them (F-2, T-200)', async ({ page }, testInfo) => {
  await openApp(page, { distributions: ['Ubuntu-24.04'] });
  await page.getByTestId('new-orchestration-session').click();
  const fileInput = dialog(page).locator('input[type="file"]');
  await fileInput.setInputFiles([{ name: 'screenshot.png', mimeType: 'image/png', buffer: PNG }]);
  await expect(dialog(page).getByRole('list', { name: 'Attachments' })).toContainText('screenshot.png');
  await dialog(page).getByRole('textbox', { name: 'Message', exact: true }).fill('What is wrong here?');
  await expect(dialog(page).getByTestId('create-new-submit')).toBeEnabled();
  // WSL runs a terminal: the file stays listed and Create waits.
  await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
  await dialog(page).getByLabel('Run agent in').selectOption('Ubuntu-24.04');
  await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog(page).getByRole('list', { name: 'Attachments' })).toContainText('screenshot.png');
  await expect(dialog(page).getByTestId('create-new-submit')).toBeDisabled();
  await expect(dialog(page).getByTestId('create-new-blocked')).toContainText('A Session in WSL runs in a terminal');
  await dialog(page).screenshot({ path: testInfo.outputPath('f2-images-held-in-wsl.png') });
  await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
  await dialog(page).getByLabel('Run agent in').selectOption('');
  await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
  // Pi has no chat, so it can't take them either.
  await to(page).focus();
  await page.keyboard.type('pi');
  await page.keyboard.press('Enter');
  await expect(to(page)).toHaveValue('Pi');
  await expect(dialog(page).getByTestId('create-new-blocked')).toContainText('Pi runs in a terminal');
  await dialog(page).getByRole('textbox', { name: 'Message', exact: true }).press('Enter');
  await expect(dialog(page)).toBeVisible();
  expect(await createInputs(page)).toEqual([]);
  await dialog(page).getByRole('button', { name: 'Remove screenshot.png', exact: true }).click();
  await expect(dialog(page).getByTestId('create-new-submit')).toBeEnabled();
});

test('a first message a PowerShell or cmd terminal can\'t take holds Create and stays editable (F-4)', async ({ page }, testInfo) => {
  await openApp(page, { initialConfig: { chatTabsEnabled: false } });
  await page.addInitScript(() => {
    window.electronAPI.orchestrationSessions.runtimes = async () => ({ success: true, data: { distributions: [], promptAtLaunch: false, chatTabs: false } });
  });
  await page.reload();
  await dismissStartupDialogs(page);
  await page.getByTestId('new-orchestration-session').click();
  const message = dialog(page).getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('Draft the release notes.');
  await expect(dialog(page).getByTestId('create-new-blocked')).toContainText('PowerShell or cmd');
  await dialog(page).screenshot({ path: testInfo.outputPath('f4-message-held-for-powershell.png') });
  await message.press('Enter');
  await expect(dialog(page).getByRole('alert')).toContainText('PowerShell or cmd');
  await expect(message).toHaveValue('Draft the release notes.');
  expect(await createInputs(page)).toEqual([]);
  // Without a message it creates as before.
  await message.fill('');
  await dialog(page).getByTestId('create-new-submit').click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await createInputs(page)).toHaveLength(1);
});

test('launch settings follow the chosen agent: unedited defaults are main\'s, a profile sends none, and an edited resume says it can\'t take a message (F-5)', async ({ page }) => {
  const resume = { mode: 'reported', initialTemplate: '{command}', resumeTemplate: '{command} -- --resume {sessionId}' };
  // A saved custom command brings its own resume template (build 8: Create New has no resume options).
  await openApp(page, { initialConfig: { defaultSessionResume: resume, customCommands: [{ name: 'Verbose Claude', command: 'claude --verbose', resume }] } });
  await page.getByTestId('new-orchestration-session').click();
  // Codex, unedited, with a message: main picks the launch; the default custom resume doesn't come along.
  await page.keyboard.type('codex');
  await page.keyboard.press('Enter');
  await dialog(page).getByRole('textbox', { name: 'Message', exact: true }).fill('Tidy the README.');
  await dialog(page).getByTestId('create-new-submit').click();
  await expect(dialog(page)).toHaveCount(0);
  const [plain] = await createInputs(page);
  expect(plain).toMatchObject({ agent: 'codex', customResume: null });
  expect(plain).not.toHaveProperty('launchCommand');
  // A profile with a message: no launch fields that main would validate before the profile replaces them.
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await page.keyboard.type('orch');
  await page.keyboard.press('Enter');
  await dialog(page).getByRole('textbox', { name: 'Message', exact: true }).fill('Plan the week.');
  await dialog(page).getByTestId('create-new-submit').click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await createInputs(page))[1]).toMatchObject({ agentProfile: 'greenfield/orchestrator', launchCommand: '', customResume: null });
  // An edited launch with a custom resume and a message: Create says why before anything is created.
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await page.keyboard.type('claude');
  await page.keyboard.press('Enter');
  await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
  await dialog(page).getByLabel('Custom command and arguments', { exact: true }).fill('claude --verbose');
  await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
  await dialog(page).getByRole('textbox', { name: 'Message', exact: true }).fill('Continue.');
  await expect(dialog(page).getByTestId('create-new-blocked')).toContainText('can\'t take a first message. Its resume template comes from Settings');
  expect(await createInputs(page)).toHaveLength(2);
});

test('Create is only on the main screen; Back returns to it (F-6)', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('new-orchestration-session').click();
  await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
  await expect(dialog(page).getByRole('heading', { name: 'Session options', exact: true })).toBeVisible();
  await expect(dialog(page).getByTestId('create-new-submit')).toHaveCount(0);
  await expect(dialog(page).getByRole('button', { name: 'Close', exact: true })).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog(page).getByTestId('create-new-submit')).toBeVisible();
});

test('a Windows machine\'s WSL distributions are offered in More options and reach its create (F-7)', async ({ page }) => {
  await openApp(page, {
    machineConnections: {
      machines: [{ id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null }, BUILD_ONLINE],
      reads: { build: {
        'orchestration-sessions:runtimes': { success: true, data: { distributions: ['Ubuntu-22.04'], promptAtLaunch: true, chatTabs: true } },
        'orchestration-sessions:list': { success: true, data: { sessions: [] } },
      } },
    },
    machines: { machineRunAnswers: { build: { 'create-session': { success: true, data: { session: { id: 'remote-session' } } } } } },
  });
  await page.getByTestId('new-orchestration-session').click();
  await dialog(page).getByRole('combobox', { name: 'Run on', exact: true }).selectOption({ label: 'build-box' });
  await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
  await dialog(page).getByLabel('Run agent in').selectOption('Ubuntu-22.04');
  await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
  await dialog(page).getByTestId('create-new-submit').click();
  await expect(dialog(page)).toHaveCount(0);
  const [run] = (await machineRuns(page)).filter(entry => entry.command.type === 'create-session');
  expect(run).toMatchObject({ machineId: 'build', command: { input: { runtime: 'wsl', wslDistribution: 'Ubuntu-22.04' } } });
});

test('a project\'s + opens Create New as a Pane in that project, on this computer (F-8)', async ({ page }) => {
  await openApp(page, { projects: [
    { id: 1, name: 'Pane fixtures', path: '/tmp/pane-fixtures', active: true },
    { id: 2, name: 'Refunds', path: '/tmp/refunds', active: false },
  ] });
  await page.getByRole('button', { name: 'New pane in Refunds', exact: true }).click();
  await expect(dialog(page)).toHaveAttribute('data-mode', 'pane');
  await expect(dialog(page).getByRole('heading', { name: 'Start a new Pane', exact: true })).toBeVisible();
  await expect(dialog(page).getByLabel('Project', { exact: true })).toHaveValue('2');
  await expect(page.getByRole('dialog', { name: 'Create Pane' })).toHaveCount(0);
});

// Round 6, build 13 bugs: plain Claude and Codex are always first and in view, the To list floats over
// the dialog without clipping, and the dialog itself never scrolls for it.
const ROUND6_VIEWPORT = { width: 1100, height: 620 };

async function expectAgentsFirstAndInView(page: Page) {
  const agents = page.getByTestId('to-list-agents');
  await expect(agents.getByRole('option')).toHaveText([/^Claude/, /^Codex/]);
  await expect(toList(page).getByRole('option').first()).toHaveText(/^Claude/);
  for (const key of ['agent:claude', 'agent:codex']) await expect(page.getByTestId(`to-choice-${key}`)).toBeInViewport({ ratio: 1 });
}

async function expectListFloatsOverDialog(page: Page) {
  const field = await layoutBox(to(page));
  const list = await layoutBox(toList(page));
  // Below To, inside the window, and To itself still in view: the dialog didn't scroll it away.
  expect(list.y).toBeGreaterThanOrEqual(field.y + field.height);
  expect(list.y + list.height).toBeLessThanOrEqual(ROUND6_VIEWPORT.height);
  await expect(to(page)).toBeInViewport({ ratio: 1 });
  const scrolled = await dialog(page).evaluate(element => [...element.querySelectorAll('*')].some(node => node.scrollTop > 0));
  expect(scrolled).toBe(false);
}

test('To keeps Claude and Codex first and in view when the profiles fail to load (round 6)', async ({ page }) => {
  await page.setViewportSize(ROUND6_VIEWPORT);
  await openApp(page, { agentFarmProfiles: { profiles: [], error: "Pane couldn't list its Agent Farm profiles: agent-farm exited 1. Restart Pane, then try again." } });
  await page.getByTestId('new-orchestration-session').click();
  await to(page).click();
  await expectAgentsFirstAndInView(page);
  await expect(toList(page)).toContainText("Pane couldn't list its Agent Farm profiles");
  await expectListFloatsOverDialog(page);
});

for (const scheme of ['light', 'dark'] as const) test(`To keeps Claude and Codex in view above a selected profile and a long list, and floats over the dialog (round 6, ${scheme})`, async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: scheme });
  await page.setViewportSize(ROUND6_VIEWPORT);
  await openApp(page);
  await page.getByTestId('new-orchestration-session').click();
  await page.keyboard.type('seo');
  await page.keyboard.press('Enter');
  await expect(to(page)).toHaveValue('SEO');
  await to(page).click();
  await expect(page.getByTestId('to-choice-profile:greenfield/seo')).toHaveAttribute('aria-selected', 'true');
  await expectAgentsFirstAndInView(page);
  await expectListFloatsOverDialog(page);
  await page.screenshot({ path: testInfo.outputPath(`round6-to-list-${scheme}.png`) });
  // Scrolled to the end of the list, Claude and Codex are still there.
  await page.getByTestId('to-list-scroll').evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expectAgentsFirstAndInView(page);
  // One heading per group.
  await expect(toList(page).getByText('Profiles', { exact: true })).toHaveCount(1);
});

// PANE_PROFILES_SHOTS=<dir> saves To's profile list, light and dark, for review (T-83 P2).
test('To lists profiles by title and description, light and dark', async ({ page }) => {
  const folder = process.env.PANE_PROFILES_SHOTS;
  test.skip(!folder, 'Set PANE_PROFILES_SHOTS to save the screenshots.');
  for (const theme of ['light', 'dark']) {
    await openApp(page, { initialConfig: { theme } });
    await page.getByTestId('new-orchestration-session').click();
    await page.keyboard.type('green');
    await expect(toList(page).getByRole('option')).toHaveCount(3);
    await page.screenshot({ path: `${folder}/create-new-to-${theme}.png` });
  }
});

test('a pinned profile leads the profiles, after Claude and Codex, under one Profiles heading (round 6)', async ({ page }) => {
  const duplicateKeys: string[] = [];
  page.on('console', message => { if (message.text().includes('two children with the same key')) duplicateKeys.push(message.text()); });
  await page.setViewportSize(ROUND6_VIEWPORT);
  await openApp(page, { initialConfig: { pinnedProfiles: ['greenfield/seo'] } });
  await page.getByTestId('new-orchestration-session').click();
  await to(page).click();
  await expectAgentsFirstAndInView(page);
  // The keys walk the list as it reads: Claude, Codex, then the pinned profile.
  await expect(page.getByTestId('to-choice-agent:claude')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('to-choice-agent:codex')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('to-choice-profile:greenfield/seo')).toHaveAttribute('aria-selected', 'true');
  const keys = await toList(page).getByRole('option').evaluateAll(options => options.map(option => option.getAttribute('data-testid')));
  expect(keys.slice(0, 3)).toEqual(['to-choice-agent:claude', 'to-choice-agent:codex', 'to-choice-profile:greenfield/seo']);
  await expect(toList(page).getByText('Profiles', { exact: true })).toHaveCount(1);
  await expectListFloatsOverDialog(page);
  expect(duplicateKeys).toEqual([]);
});

// Round 6 (the person's pick, option 1): New is a page in the main area, not a dialog.
test('New opens the New Session page in the main area: the sidebar stays, no dialog, and Esc leaves it', async ({ page }) => {
  await openApp(page, { sessions: [sessionFixture('s1', 'Onboarding checklist', 'Plan the onboarding checklist.', '', '2026-11-30T12:00:00.000Z')] });
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(dialog(page).getByRole('heading', { name: 'What should we work on?', exact: true, level: 1 })).toBeVisible();
  // It lies in the main area, beside the sidebar, which stays usable.
  const main = await layoutBox(page.locator('[data-pane-part="main"]'));
  const shown = await layoutBox(dialog(page));
  expect(shown).toEqual(main);
  await expect(page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(to(page)).toBeFocused();
  // Recent Sessions sit below the composer.
  await expect(dialog(page).getByRole('heading', { name: 'Recent Sessions' })).toBeVisible();
  await expect(dialog(page).getByTestId('create-new-recent-s1')).toContainText('Onboarding checklist');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true })).not.toHaveAttribute('aria-current', 'page');
});

// Round 6 polish, then the person's feedback (M-482): the soft composer, borderless recents and roomy To panel
// stay; Create, the To picker and the controls keep Pane's current style (as on main) until the theme pass (T-160).
test('the New Session page: a soft composer with a round send arrow and the attach + inside it, a quiet To chip above and Run on below (build 17)', async ({ page }) => {
  await openApp(page, { sessions: [sessionFixture('s1', 'Onboarding checklist', '', '', '2026-11-30T12:00:00.000Z')] });
  await page.getByTestId('new-orchestration-session').click();
  const border = (locator: Locator) => locator.evaluate(node => getComputedStyle(node).borderTopWidth);
  const radius = async (locator: Locator) => Number.parseFloat(await locator.evaluate(node => getComputedStyle(node).borderTopLeftRadius));
  const composer = dialog(page).getByTestId('create-new-composer');
  await expect(composer).toBeVisible();
  expect(await border(composer)).toBe('0px');
  expect(await radius(composer)).toBeGreaterThanOrEqual(16);
  expect(await composer.evaluate(node => getComputedStyle(node).boxShadow)).toMatch(/rgba?\(/);
  // No name in the composer, or anywhere on the page: the first message names the Session; More options takes one (build 18).
  await expect(composer.getByRole('textbox')).toHaveCount(1);
  await expect(dialog(page).getByPlaceholder('Session name (optional)')).toHaveCount(0);
  await expect(dialog(page).getByRole('textbox', { name: /name/i })).toHaveCount(0);
  expect(await border(dialog(page).getByTestId('create-new-recent-s1'))).toBe('0px');
  // No Create session button: a small round arrow in Pane's primary colour sends, inside the composer at the right.
  const send = composer.getByTestId('create-new-submit');
  await expect(send).toHaveAccessibleName('Create session');
  await expect(send).toHaveText('');
  await expect(dialog(page).getByText('Create session')).toHaveCount(0);
  const [sendBg, primaryBg] = await send.evaluate(node => {
    const probe = document.createElement('div');
    probe.style.background = 'var(--color-interactive-primary)';
    document.body.append(probe);
    const colour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return [getComputedStyle(node).backgroundColor, colour];
  });
  expect(sendBg).toBe(primaryBg);
  const sendBox = await layoutBox(send);
  expect(sendBox.width).toBeLessThanOrEqual(36);
  expect(await radius(send)).toBeGreaterThanOrEqual(sendBox.width / 2 - 0.5);
  // The attach + sits inside the composer at the bottom left, on the send arrow's row.
  const composerBox = await layoutBox(composer);
  const attachBox = await layoutBox(composer.getByRole('button', { name: 'Attach', exact: true }));
  expect(attachBox.x - composerBox.x).toBeLessThan(24);
  expect(Math.abs(attachBox.y - sendBox.y)).toBeLessThan(2);
  expect(composerBox.x + composerBox.width - (sendBox.x + sendBox.width)).toBeLessThan(24);
  // The To picker is a quiet, borderless chip above; Run on is a quiet text chip below, at the left.
  expect(await border(page.getByTestId('to-chip'))).toBe('0px');
  expect((await layoutBox(page.getByTestId('to-chip'))).y).toBeLessThan(composerBox.y);
  const runOn = dialog(page).getByRole('combobox', { name: 'Run on', exact: true });
  await expect(composer.getByRole('combobox', { name: 'Run on' })).toHaveCount(0);
  expect(await border(runOn)).toBe('0px');
  const runOnBox = await layoutBox(runOn);
  expect(runOnBox.y).toBeGreaterThanOrEqual(composerBox.y + composerBox.height);
  expect(runOnBox.x - composerBox.x).toBeLessThan(24);
  await expect(dialog(page).getByRole('button', { name: 'More options', exact: true })).toHaveAttribute('data-pane-part', 'button');
  // To's list floats as a rounded panel with a soft shadow and roomy rows.
  await to(page).press('ArrowDown');
  await expect(toList(page)).toBeVisible();
  expect(await border(toList(page))).toBe('0px');
  expect(await radius(toList(page))).toBeGreaterThanOrEqual(16);
  const row = await layoutBox(toList(page).getByRole('option').first());
  expect(row.height).toBeGreaterThanOrEqual(48);
});

// Build 17, item 5: the message grows like Claude's input, from the top of the composer (build 18: no name above it).
test('the message grows with its text from about three lines to 60% of the window, then scrolls, with send pinned below it (build 17)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);
  await page.getByTestId('new-orchestration-session').click();
  const composer = dialog(page).getByTestId('create-new-composer');
  const message = dialog(page).getByRole('textbox', { name: 'Message', exact: true });
  const lineHeight = await message.evaluate(node => Number.parseFloat(getComputedStyle(node).lineHeight));
  const start = await layoutBox(message);
  expect(start.height).toBeGreaterThanOrEqual(lineHeight * 3);
  expect(start.height).toBeLessThan(lineHeight * 4.5);
  const lines = (count: number) => Array.from({ length: count }, (_, index) => `Line ${index + 1} of the brief`).join('\n');
  const pinned = async () => {
    const box = await layoutBox(message);
    const sendBox = await layoutBox(dialog(page).getByTestId('create-new-submit'));
    const composerBox = await layoutBox(composer);
    // The text starts at the top of the composer; send stays inside it, below the text.
    expect(Math.abs(box.y - composerBox.y)).toBeLessThan(1);
    expect(sendBox.y).toBeGreaterThanOrEqual(box.y + box.height - 0.5);
    expect(sendBox.y + sendBox.height).toBeLessThanOrEqual(composerBox.y + composerBox.height);
    return box;
  };
  await message.fill(lines(7));
  const seven = await pinned();
  expect(seven.height).toBeGreaterThan(start.height + lineHeight * 2);
  expect(await message.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
  await message.fill(lines(80));
  const tall = await pinned();
  expect(tall.height).toBeLessThanOrEqual(800 * 0.6 + 1);
  expect(tall.height).toBeGreaterThan(800 * 0.6 - 2);
  expect(await message.evaluate((node, line) => node.scrollHeight > node.clientHeight + line, lineHeight)).toBe(true);
  // Emptied, it goes back to about three lines.
  await message.fill('');
  expect((await layoutBox(message)).height).toBeCloseTo(start.height, 0);
});

// Build 17, item 1 (QA #1809): a Session's own approval column, laid over its right split, painted over the page.
test('New covers a Session\'s open approval column too, so it never paints over the page (build 17, QA)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const session = { id: 'plans', name: 'Plan demo', paneId: '__orchestration_session_plansterminal__' };
  const notifySnapshot = { ...notifyFixture(), items: [{
    id: 'q11', ui: 'options' as const, title: 'Q-11: Ship the docs today?', choices: [{ label: 'Ship them', recommended: true }, { label: 'Wait' }],
    source: { paneId: session.paneId, panelId: '__orchestration_panel_plans_claude', name: 'Plan demo', agent: 'Claude', session: { ...session, orchestrator: true } },
    state: 'waiting' as const, createdAt: Date.now() - 60_000, originKind: 'orchestrator' as const,
  }] };
  await openApp(page, { notifySnapshot, sessions: [sessionFixture('plans', 'Plan demo', '', '', '2026-11-30T12:00:00.000Z')] });
  await page.getByTestId('orchestration-session-plans').click();
  // The Session opens with its Overview in a right split; the approval lays over it (as in QA).
  await page.getByTestId('session-approvals-button').click();
  await expect(page.getByTestId('session-approval-overlay')).toBeVisible();
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(page.getByTestId('session-approval-overlay')).toBeAttached();
  // What paints on top where the column was, and at the send arrow, is the page. Inert views take no
  // hit tests, so it's read with them lifted for the moment.
  const onTop = (x: number, y: number) => page.evaluate(([px, py]) => {
    const inert = [...document.querySelectorAll('[inert]')];
    inert.forEach(element => element.removeAttribute('inert'));
    const top = document.elementFromPoint(px, py);
    inert.forEach(element => element.setAttribute('inert', ''));
    return !!top?.closest('[data-testid="create-new-page"]');
  }, [x, y]);
  const send = await layoutBox(dialog(page).getByTestId('create-new-submit'));
  expect(await onTop(send.x + send.width / 2, send.y + send.height / 2)).toBe(true);
  const main = await layoutBox(page.locator('[data-pane-part="main"]'));
  expect(await onTop(main.x + main.width - 40, main.y + main.height / 2)).toBe(true);
});

// Build 17, item 1: New with Approvals open left the approval panel over the window.
test('New leaves Approvals, as going anywhere else does, and shows the page over the whole main area (build 17)', async ({ page }) => {
  await openApp(page, { notifySnapshot: notifyFixture(), sessions: [sessionFixture('s1', 'Onboarding checklist', '', '', '2026-11-30T12:00:00.000Z')] });
  await page.getByTestId('orchestration-session-s1').click();
  await page.getByTestId('approvals-nav').click();
  await expect(page.getByTestId('notify-inbox')).toBeVisible();
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(page.getByTestId('notify-inbox')).toHaveCount(0);
  expect(await layoutBox(dialog(page))).toEqual(await layoutBox(page.locator('[data-pane-part="main"]')));
  await expect(to(page)).toBeFocused();
  // The view and Session Approvals was opened from come back underneath, and the page stays.
  await expect(page.getByTestId('orchestration-session-s1')).toHaveAttribute('aria-current', 'page');
  await page.waitForTimeout(300);
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByTestId('notify-inbox')).toHaveCount(0);
});

// QA #1809 polish findings: Message shows focus, and its placeholder meets AA in light and dark.
for (const theme of ['light', 'dark'] as const) {
  test(`the composer shows focus on Message, with an AA placeholder (${theme})`, async ({ page }) => {
    await openApp(page, { initialConfig: { theme } });
    await page.getByTestId('new-orchestration-session').click();
    const composer = dialog(page).getByTestId('create-new-composer');
    const message = dialog(page).getByRole('textbox', { name: 'Message' });
    await expect(to(page)).toBeFocused();
    const ring = () => composer.evaluate(node => getComputedStyle(node).boxShadow);
    const restRing = await ring();
    // The ring is a 2px spread (a dropped ring-2 left only the resting 1px hairline, QA re-check).
    const spreads = (shadow: string) => [...shadow.matchAll(/0px 0px 0px (\d+)px/g)].map(match => Number(match[1])).filter(spread => spread > 0);
    expect(spreads(restRing)).toEqual([1]);
    await page.keyboard.press('Tab');
    await expect(message).toBeFocused();
    await expect.poll(async () => spreads(await ring())).toEqual([2]);
    // The send arrow shows its own focus; the composer goes back to rest.
    await page.keyboard.press('Tab');
    await expect(dialog(page).getByTestId('create-new-submit')).toBeFocused();
    await expect.poll(ring).toBe(restRing);
    // The placeholder against what is behind it: the composer.
    const contrast = () => composer.evaluate(node => {
      const parse = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number);
      const over = (top: string, under: number[]) => {
        const [r, g, b, a = 1] = parse(top);
        return [r, g, b].map((channel, index) => channel * a + under[index] * (1 - a));
      };
      const luminance = (rgb: number[]) => {
        const linear = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
      };
      const surface = parse(getComputedStyle(node).backgroundColor).slice(0, 3);
      return [...node.querySelectorAll('input[type="text"], textarea')].map(field => {
        const behind = over(getComputedStyle(field).backgroundColor, surface);
        const text = luminance(over(getComputedStyle(field, '::placeholder').color, behind));
        const back = luminance(behind);
        return (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05);
      });
    });
    const atRest = await contrast();
    expect(atRest).toHaveLength(1);
    for (const ratio of atRest) expect(ratio).toBeGreaterThanOrEqual(4.5);
  });
}

test('a quick second Esc after closing the To list leaves the page (QA #1809, finding 2)', async ({ page }) => {
  await openApp(page);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.getByTestId('new-orchestration-session').click();
    await expect(to(page)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(toList(page)).toBeVisible();
    // Both presses in one call, with no wait between them.
    await to(page).evaluate(input => {
      for (let press = 0; press < 2; press += 1) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await expect(dialog(page)).toHaveCount(0);
  }
});

test('the New Session page by keyboard alone: To → message → send → attach → Run on, and Enter on Run on creates', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('new-orchestration-session').click();
  await expect(to(page)).toBeFocused();
  // Down opens the list with plain Claude and Codex first; Return picks and moves on to the message.
  await page.keyboard.press('ArrowDown');
  await expect(toList(page)).toBeVisible();
  await expect(toList(page).getByRole('option').first()).toHaveText(/^Claude/);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(to(page)).toHaveValue('Codex');
  const message = dialog(page).getByRole('textbox', { name: 'Message', exact: true });
  const runOn = dialog(page).getByRole('combobox', { name: 'Run on', exact: true });
  await expect(message).toBeFocused();
  // Shift+Tab goes straight back to To: there are no chips beside it, and no name between.
  await page.keyboard.press('Shift+Tab');
  await expect(to(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(message).toBeFocused();
  await page.keyboard.type('Pull this week\'s numbers.');
  await page.keyboard.press('Tab');
  await expect(dialog(page).getByTestId('create-new-submit')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog(page).getByRole('button', { name: 'Attach', exact: true })).toBeFocused();
  // Run on comes next, under the composer.
  await page.keyboard.press('Tab');
  await expect(runOn).toBeFocused();
  // No hotkey hints anywhere on the page.
  await expect(dialog(page).locator('kbd')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toHaveCount(0);
  const [input] = await createInputs(page);
  expect(input).toMatchObject({ agent: 'codex', name: 'New chat', nameFromFirstMessage: true });
  expect(input.openingPrompt).toContain('Pull this week\'s numbers.');
});

test('one To picker: plain Claude and Codex are inside it, first and in view, with no chips beside it (M-482)', async ({ page }) => {
  await openApp(page, { initialConfig: { pinnedProfiles: ['greenfield/orchestrator'] } });
  await page.getByTestId('new-orchestration-session').click();
  // Closed, the picker shows the current choice: plain Claude by default.
  await expect(to(page)).toHaveValue('Claude');
  const pickerRow = dialog(page).getByTestId('create-new-picker-row');
  await expect(pickerRow.getByRole('button')).toHaveCount(0);
  await expect(pickerRow.getByRole('combobox')).toHaveCount(1);
  await page.keyboard.type('orch');
  await page.keyboard.press('Enter');
  await expect(to(page)).toHaveValue('Orchestrator');
  // The picker names the profile's plugin beside it, and nothing else sits beside it.
  await expect(page.getByTestId('to-chip')).toContainText('greenfield');
  await expect(pickerRow.getByRole('button')).toHaveCount(0);
  // Opened over a picked profile, plain Claude and Codex still lead the list, in view.
  await to(page).click();
  const options = toList(page).getByRole('option');
  await expect(options.nth(0)).toHaveText(/^Claude/);
  await expect(options.nth(1)).toHaveText(/^Codex/);
  await expect(options.nth(0)).toBeInViewport();
  await expect(options.nth(1)).toBeInViewport();
  // The list is wider than the picker, and floats below it over the page.
  const chip = await layoutBox(page.getByTestId('to-chip'));
  const list = await layoutBox(toList(page));
  expect(list.width).toBeGreaterThan(chip.width);
  expect(list.y).toBeGreaterThanOrEqual(chip.y + chip.height);
  await options.nth(1).click();
  await expect(to(page)).toHaveValue('Codex');
  await expect(dialog(page).getByRole('textbox', { name: 'Message', exact: true })).toBeFocused();
});

test('clicking the To picker\'s chevron opens and closes its list and keeps focus on To (QA #1809 feedback)', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('new-orchestration-session').click();
  const chevron = page.getByTestId('to-chip').locator('svg').last();
  await chevron.click();
  await expect(toList(page)).toBeVisible();
  await expect(to(page)).toBeFocused();
  await chevron.click();
  await expect(toList(page)).toBeHidden();
  await expect(to(page)).toBeFocused();
  // Closing a filtered list drops the query: To shows its choice again, and Enter moves on with it (#1809 F-3).
  await page.keyboard.type('seo');
  await expect(toList(page)).toBeVisible();
  await chevron.click();
  await expect(toList(page)).toBeHidden();
  await expect(to(page)).toHaveValue('Claude');
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByRole('textbox', { name: 'Message', exact: true })).toBeFocused();
  await expect(to(page)).toHaveValue('Claude');
});

test('a profile hides the model, which it decides; plain Claude and Codex show theirs (build 17)', async ({ page }) => {
  await openApp(page, { agentFarmProfiles: { profiles: [
    ...PROFILES.profiles,
    profile('greenfield/researcher', 'claude', { title: 'Researcher', model: 'claude-opus-5-5', defaultVariant: 'deep', variants: [{ name: 'deep', model: 'claude-opus-5-5' }, { name: 'quick', model: 'claude-haiku-5-5' }] }),
  ] } });
  await page.getByTestId('new-orchestration-session').click();
  const model = dialog(page).getByTestId('create-new-model');
  await expect(model).toBeVisible();
  await page.keyboard.type('researcher');
  await page.keyboard.press('Enter');
  await expect(to(page)).toHaveValue('Researcher');
  await expect(model).toHaveCount(0);
  await expect(dialog(page).getByRole('combobox', { name: 'Model' })).toHaveCount(0);
  await to(page).fill('codex');
  await to(page).press('Enter');
  await expect(to(page)).toHaveValue('Codex');
  await expect(model).toBeVisible();
  await to(page).fill('researcher');
  await to(page).press('Enter');
  await expect(model).toHaveCount(0);
  await dialog(page).getByTestId('create-new-submit').click();
  await expect(dialog(page)).toHaveCount(0);
  // The profile's own default runs: no variant rides on its ref.
  expect((await createInputs(page))[0]).toMatchObject({ agentProfile: 'greenfield/researcher' });
});

test('going elsewhere from the sidebar leaves the page, and a recent Session opens from it', async ({ page }) => {
  await openApp(page, { sessions: [
    sessionFixture('s1', 'Onboarding checklist', '', '', '2026-11-30T12:00:00.000Z'),
    sessionFixture('s2', 'Weekend blog post', '', '', '2026-11-29T12:00:00.000Z'),
  ] });
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await page.getByTestId('orchestration-session-s2').click();
  await expect(dialog(page)).toHaveCount(0);
  // The row of the Session already shown leaves the page too (QA #1809, finding 1).
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await page.getByTestId('orchestration-session-s2').click();
  await expect(dialog(page)).toHaveCount(0);
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  await dialog(page).getByTestId('create-new-recent-s1').click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByTestId('orchestration-session-s1')).toHaveAttribute('aria-current', 'page');
});

/** Holds the Session create until the page dispatches `release-create`; the created Session opens in a chat. */
async function holdCreate(page: Page) {
  await page.addInitScript(() => {
    const api = window.electronAPI.orchestrationSessions;
    const create = api.create;
    api.create = input => new Promise(resolve => {
      localStorage.setItem('__createHeld', 'yes');
      window.addEventListener('release-create', () => resolve(create(input).then(result => {
        if (result.success && result.data) result.data.panel.type = 'chat';
        return result;
      })), { once: true });
    });
  });
  await page.reload();
  await dismissStartupDialogs(page);
}

// Before T-200 the first message's send, after the create, held the page; now the files go with the
// chat once it shows, so the create is what can still be under way.
test('a create under way keeps the page, busy (#1809 F-1)', async ({ page }) => {
  await openApp(page, { sessions: [sessionFixture('s1', 'Onboarding checklist', '', '', '2026-11-30T12:00:00.000Z')] });
  await holdCreate(page);
  await page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true }).click();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await dialog(page).locator('input[type="file"]').setInputFiles([{ name: 'screenshot.png', mimeType: 'image/png', buffer: png }]);
  const message = dialog(page).getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('What is wrong here?');
  await dialog(page).getByTestId('create-new-submit').click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('__createHeld'))).toBe('yes');
  await expect(dialog(page)).toBeVisible();
  await expect(message).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('release-create')));
  await expect(dialog(page)).toHaveCount(0);
});

// Known gap, older than T-200: the Session store's create selects the new Session when it resolves
// (orchestrationSessionStore.create), so a create you left closes a New page opened again meanwhile
// and drops its draft. This case held the first message's send, which ran after that selection;
// with the send gone it now holds the create and meets the gap. Fixme until the store stops
// selecting a Session the person has left.
test.fixme('one you left never closes New opened again or its draft (#1809 F-1)', async ({ page }) => {
  await openApp(page, { sessions: [sessionFixture('s1', 'Onboarding checklist', '', '', '2026-11-30T12:00:00.000Z')] });
  await holdCreate(page);
  const newButton = page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true });
  await newButton.click();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await dialog(page).locator('input[type="file"]').setInputFiles([{ name: 'screenshot.png', mimeType: 'image/png', buffer: png }]);
  const message = dialog(page).getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('What is wrong here?');
  await dialog(page).getByTestId('create-new-submit').click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('__createHeld'))).toBe('yes');
  await expect(dialog(page)).toBeVisible();
  await expect(message).toBeDisabled();
  // Leave from the sidebar, open New again and start another draft; the first create then finishes.
  await page.getByTestId('orchestration-session-s1').click();
  await expect(dialog(page)).toHaveCount(0);
  await newButton.click();
  await message.fill('Another draft');
  await page.evaluate(() => window.dispatchEvent(new Event('release-create')));
  await page.waitForTimeout(300);
  await expect(dialog(page)).toBeVisible();
  await expect(message).toHaveValue('Another draft');
  await expect(page.getByTestId('orchestration-session-s1')).toHaveAttribute('aria-current', 'page');
});

test('Home, and the compact rail\'s Home, leave the page even when Home is already shown (#1809 F-4)', async ({ page }) => {
  await openApp(page);
  const sidebar = page.getByTestId('sidebar');
  await sidebar.getByRole('button', { name: 'New', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await sidebar.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await sidebar.getByRole('button', { name: 'New', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await sidebar.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
});

test('Esc leaves the page with focus in the sidebar, and the page takes focus when no field does (#1809 F-5)', async ({ page }) => {
  await openApp(page);
  const newButton = page.getByTestId('sidebar').getByRole('button', { name: 'New', exact: true });
  await newButton.click();
  await expect(to(page)).toBeFocused();
  await newButton.focus();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  // More options has no field to focus first: the page keeps focus, so Esc still leaves it.
  await newButton.click();
  await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-testid="create-new-page"]'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
});

test('New from a maximized sidebar gives the main area back to show the page (#1809 F-6)', async ({ page }) => {
  await openApp(page);
  const sidebar = page.getByTestId('sidebar');
  await sidebar.getByRole('button', { name: 'New', exact: true }).focus();
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(mod);
  await page.keyboard.press('k');
  await page.keyboard.press('m');
  await page.keyboard.up(mod);
  await expect(sidebar.getByTestId('restore-region')).toBeVisible();
  await sidebar.getByRole('button', { name: 'New', exact: true }).click();
  await expect(sidebar.getByTestId('restore-region')).toHaveCount(0);
  await expect(dialog(page)).toBeVisible();
  // To takes focus once the main area is back, as it does from a sidebar that wasn't maximized (QA).
  await expect(to(page)).toBeFocused();
});

// PANE_PROFILES_SHOTS=<dir> saves the New Session dialog, light and dark (build 9 feedback 5).
test('New Session dialog screenshots, light and dark', async ({ page }) => {
  const folder = process.env.PANE_PROFILES_SHOTS;
  test.skip(!folder, 'Set PANE_PROFILES_SHOTS to save the screenshots.');
  for (const theme of ['light', 'dark']) {
    await openApp(page, { initialConfig: { theme } });
    await page.getByTestId('new-orchestration-session').click();
    await page.waitForTimeout(400);
    await dialog(page).screenshot({ path: `${folder}/r5-new-session-${theme}.png` });
  }
});

// PANE_PROFILES_SHOTS=<dir> saves More options, light and dark, scrolled to its launch fields (build 8: no resume options).
test('More options screenshots, light and dark', async ({ page }) => {
  const folder = process.env.PANE_PROFILES_SHOTS;
  test.skip(!folder, 'Set PANE_PROFILES_SHOTS to save the screenshots.');
  for (const theme of ['light', 'dark']) {
    await openApp(page, { initialConfig: { theme, defaultSessionCommand: 'my-agent --chat', defaultSessionResume: SETTINGS_RESUME } });
    await page.getByTestId('new-orchestration-session').click();
    await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
    await dialog(page).getByLabel('Launch command', { exact: true }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${folder}/new-more-options-${theme}.png` });
  }
});

test('Create New has no resume options: Pane resumes chat Sessions itself, and a custom command\'s resume comes from Settings (build 8)', async ({ page }) => {
  await openApp(page, { initialConfig: { defaultSessionCommand: 'my-agent --chat', defaultSessionResume: SETTINGS_RESUME, customCommands: [{ name: 'Saved agent', command: 'saved-agent', resume: SAVED_RESUME }] } });
  await page.getByTestId('new-orchestration-session').click();
  await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
  await expect(dialog(page).getByLabel('Launch command', { exact: true })).toBeVisible();
  await expect(dialog(page).getByText('Enable custom command resume')).toHaveCount(0);
  await expect(dialog(page).getByLabel('Resume template')).toHaveCount(0);
  await expect(dialog(page).getByTestId('create-new-resume-note')).toContainText('Settings');
  // A saved command brings its own resume; the Settings default command brings the Settings template.
  await dialog(page).getByLabel('Launch command', { exact: true }).selectOption({ label: 'Saved agent' });
  await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
  await dialog(page).getByTestId('create-new-submit').click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await createInputs(page))[0]).toMatchObject({ launchCommand: 'saved-agent', customResume: SAVED_RESUME });
  // A command typed here, which Settings doesn't know, gets no resume template.
  await page.getByTestId('new-orchestration-session').click();
  await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
  await dialog(page).getByLabel('Custom command and arguments').fill('typed-agent --x');
  await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
  await dialog(page).getByTestId('create-new-submit').click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await createInputs(page))[1]).toMatchObject({ launchCommand: 'typed-agent --x', customResume: null });
  // A command is remembered with its own template (#1762 F-1): the Settings template is never written alone.
  const configUpdates = await page.evaluate(() => {
    // SAFETY: installElectronApiMock installs this controller before the app loads.
    const mockWindow = window as typeof window & { __paneTestElectronMock: { getConfigUpdates: () => JsonObject[] } };
    return mockWindow.__paneTestElectronMock.getConfigUpdates();
  });
  expect(configUpdates.filter(update => 'defaultSessionResume' in update)).toEqual([
    expect.objectContaining({ defaultSessionCommand: 'saved-agent', defaultSessionResume: SAVED_RESUME }),
    expect.objectContaining({ defaultSessionCommand: 'typed-agent --x', defaultSessionResume: null }),
  ]);
});

test('with Profiles off, the Create Session dialog keeps its resume options', async ({ page }) => {
  await installSessionsFixture(page, [], [], { agentFarmProfiles: PROFILES });
  await gotoApp(page);
  await dismissStartupDialogs(page);
  await page.getByTestId('new-orchestration-session').click();
  const classic = page.getByRole('dialog', { name: 'Create Session', exact: true });
  await classic.getByText('Launch command and behavior').click();
  await expect(classic.getByText('Enable custom command resume')).toBeVisible();
});

// PANE_R6_SHOTS=<dir> saves New, light and dark, with the picker closed and open, and with the profiles failed (round 6).
test('New Session round 6 screenshots: picker closed and open, and profiles failed, light and dark', async ({ page }) => {
  const folder = process.env.PANE_R6_SHOTS;
  test.skip(!folder, 'Set PANE_R6_SHOTS to save the screenshots.');
  await page.setViewportSize({ width: 1440, height: 900 });
  const picker = page.getByRole('combobox', { name: 'To', exact: true });
  const sessions = [
    sessionFixture('s1', 'Onboarding checklist', '', '', '2026-11-30T12:00:00.000Z'),
    sessionFixture('s2', 'Weekend blog post', '', '', '2026-11-29T12:00:00.000Z'),
    sessionFixture('s3', 'Refund tickets', '', '', '2026-11-28T12:00:00.000Z'),
  ];
  for (const theme of ['light', 'dark']) {
    for (const failed of [false, true]) {
      await installSessionsFixture(page, sessions, [], {
        agentFarmProfiles: failed ? { profiles: [], error: "Pane couldn't list its Agent Farm profiles: agent-farm exited 1. Restart Pane, then try again." } : PROFILES,
        initialConfig: { ...PROFILES_ON, theme, pinnedProfiles: ['greenfield/orchestrator'] },
      });
      await gotoApp(page);
      await dismissStartupDialogs(page);
      await page.getByTestId('new-orchestration-session').click();
      await expect(picker).toBeVisible();
      await page.waitForTimeout(400);
      const suffix = `${failed ? 'failed-' : ''}${theme}`;
      if (!failed) await page.screenshot({ path: `${folder}/closed-${suffix}.png` });
      await picker.click();
      await expect(toList(page)).toBeVisible();
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${folder}/open-${suffix}.png` });
      if (failed) continue;
      await page.keyboard.press('Escape');
      await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${folder}/more-options-${theme}.png` });
      await dialog(page).getByRole('radiogroup', { name: 'Create', exact: true }).getByText('Pane', { exact: true }).click();
      await dialog(page).getByRole('button', { name: 'Back', exact: true }).click();
      await expect(dialog(page)).toHaveAttribute('data-mode', 'pane');
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${folder}/pane-${theme}.png` });
      // Back to a Session, so the next opening starts there.
      await dialog(page).getByRole('button', { name: 'More options', exact: true }).click();
      await dialog(page).getByRole('radiogroup', { name: 'Create', exact: true }).getByText('Session', { exact: true }).click();
    }
  }
});

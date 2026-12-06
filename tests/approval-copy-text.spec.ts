import { expect, test, type Locator, type Page } from '@playwright/test';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyItem, type NotifySnapshot } from '../shared/types/notify';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import { notifyFixture, secretFixture } from './fixtures/notifySnapshot';

// T-180: an approval's words can be selected and copied in Approvals and in the chat's card. A drag
// across an option's note selects it and picks nothing; a click still picks.

/** Drags from the element's first line to the end of its last (text wraps differently by platform) and returns what the page selected. */
async function dragSelect(page: Page, target: Locator): Promise<string> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error('The element to select has no box.');
  const top = box.y + Math.min(box.height / 2, 6);
  const bottom = box.y + Math.max(box.height - 6, box.height / 2);
  // Pressing on a control keeps an earlier selection: start from none.
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await page.mouse.move(box.x + 1, top);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, (top + bottom) / 2, { steps: 5 });
  await page.mouse.move(box.x + box.width - 1, bottom, { steps: 5 });
  await page.mouse.up();
  return page.evaluate(() => window.getSelection()?.toString() ?? '');
}

async function openApprovals(page: Page, snapshot: NotifySnapshot): Promise<Locator> {
  await installElectronApiMock(page, { notifySnapshot: snapshot });
  await gotoApp(page);
  await page.getByTestId('approvals-nav').click();
  return page.getByTestId('approval-column');
}

test('the Decide tab\'s title, subtitle and an option\'s note select, and selecting a note picks nothing', async ({ page }) => {
  const column = await openApprovals(page, notifyFixture());
  const title = column.getByTestId('approval-title');
  await expect(title).toHaveText('Which session store should the refactor use?');
  expect(await dragSelect(page, title)).toContain('Which session store should the refactor use?');
  expect(await dragSelect(page, column.getByTestId('approval-subtitle'))).toContain('The current Redis store logs everyone out on each deploy.');

  const option = column.getByRole('radio', { name: /Keep Redis/ });
  expect(await dragSelect(page, option.getByText('Persistence in each environment.'))).toContain('Persistence in each environment');
  await expect(option).toHaveAttribute('aria-checked', 'false');
  // A plain click still picks it, with the note still selected.
  await option.click();
  await expect(option).toHaveAttribute('aria-checked', 'true');
  // A drag across another option's label leaves the pick where it was.
  const postgres = column.getByRole('radio', { name: /Postgres table/ });
  expect(await dragSelect(page, postgres.getByText('Postgres table', { exact: true }))).toBe('Postgres table');
  await expect(option).toHaveAttribute('aria-checked', 'true');
  await expect(postgres).toHaveAttribute('aria-checked', 'false');
  // Double-clicking a word in another option's note selects the word; the pick stays where it was.
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  const note = column.getByRole('radio', { name: /Stateless JWT/ }).getByText('No server-side sign-out.');
  await note.dblclick({ position: { x: 6, y: 6 } });
  expect((await page.evaluate(() => window.getSelection()?.toString() ?? '')).trim()).toBe('No');
  await expect(option).toHaveAttribute('aria-checked', 'true');
  await expect(column.getByRole('radio', { name: /Stateless JWT/ })).toHaveAttribute('aria-checked', 'false');
});

test('a secret request\'s words select; its field stays a password field', async ({ page }) => {
  const column = await openApprovals(page, secretFixture(true));
  const title = column.getByTestId('approval-title');
  await expect(title).toHaveText('Stripe test secret key');
  expect(await dragSelect(page, title)).toContain('Stripe test secret key');
  const reason = column.getByText("Run the webhook integration tests against Stripe's test mode.").last();
  expect(await dragSelect(page, reason)).toContain('Run the webhook integration tests');
  await expect(column.getByPlaceholder('Type the secret')).toHaveAttribute('type', 'password');
  // Its buttons stay controls: a drag over Decline selects nothing.
  expect(await dragSelect(page, column.getByRole('button', { name: 'Decline' }))).toBe('');
});

const now = new Date(0).toISOString();
const project = { id: 81, name: 'Approvals fixture', path: '/tmp/approvals-fixture', active: true, created_at: now, updated_at: now };
const session = { id: 's1', name: 'Billing rewrite', paneId: 'session-pane' };
const pane = {
  id: 'session-pane', name: 'billing-orchestrator', worktreePath: '/tmp/approvals-fixture/session-pane', prompt: '', status: 'stopped', createdAt: now, lastActivity: now,
  output: [], jsonMessages: [], isRunning: false, permissionMode: 'ignore', projectId: project.id, displayOrder: 0,
  isFavorite: false, toolType: 'none', archived: false,
  gitStatus: { state: 'clean', ahead: 0, behind: 0, hasUncommittedChanges: false, hasUntrackedFiles: false, filesChanged: 0 },
};
const panels = [{
  id: 'chat', sessionId: 'session-pane', type: 'chat', title: 'Claude',
  state: { isActive: true, hasBeenViewed: true, customState: { agent: 'claude', launch: { kind: 'new' }, cwd: pane.worktreePath, status: 'idle', orchestrationSessionId: session.id } },
  metadata: { createdAt: now, lastActiveAt: now, position: 0 },
}];
const own: NotifyItem = {
  id: 'q45', ui: 'options', title: 'Q-45: Show the version badge in the web footer too?', context: 'The footer has room on every page.',
  state: 'waiting', createdAt: Date.now() - 60_000, originKind: 'worker',
  choices: [{ label: 'Yes' }, { label: 'No' }], source: { paneId: 'worker-pane', panelId: 'worker-panel', name: 'p2-review', agent: 'Claude', session },
};

test('the chat\'s approval card\'s title and subtitle select', async ({ page }) => {
  const snapshot: NotifySnapshot = {
    settings: { ...DEFAULT_NOTIFY_SETTINGS }, items: [own], queue: [own.id], hidden: [], strip: null, stripSurface: null,
    pausedUntil: null, shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [],
  };
  await installElectronApiMock(page, { initialProjects: [project], initialSessions: [pane], initialPanels: panels, activeProjectId: project.id, notifySnapshot: snapshot });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Expand project Approvals fixture', exact: true }).click();
  await page.getByRole('button', { name: 'billing-orchestrator', exact: true }).click();
  const card = page.getByTestId('session-approval-card');
  await expect(card).toHaveCount(1);
  // The composer can take focus just after the chat mounts, which clears a selection: drag again until it holds.
  await expect.poll(() => dragSelect(page, card.getByTestId('session-approval-card-title'))).toContain('Q-45: Show the version badge in the web footer too?');
  expect(await dragSelect(page, card.getByTestId('session-approval-card-subtitle'))).toContain('The footer has room on every page.');
});

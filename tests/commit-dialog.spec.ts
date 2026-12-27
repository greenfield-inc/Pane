import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { DiffManifest } from '../shared/types/gitDiff';
import { GIT_IDENTITY_MISSING } from '../shared/types/gitIdentity';
import { installElectronApiMock, type ElectronApiMockOptions, gotoApp } from './electronApiMock';

const project = {
  id: 391,
  name: 'Commit dialog fixture',
  path: '/tmp/commit-dialog-fixture',
  active: true,
  created_at: new Date(0).toISOString(),
  updated_at: new Date(0).toISOString(),
};

const gitStatus = {
  state: 'clean',
  ahead: 0,
  behind: 0,
  hasUncommittedChanges: true,
  hasUntrackedFiles: false,
  filesChanged: 1,
  additions: 3,
  deletions: 1,
  totalCommits: 0,
};

const baseSession = {
  id: 'commit-dialog-session',
  name: 'Commit dialog changes',
  worktreePath: '/tmp/commit-dialog-fixture/commit-dialog-session',
  prompt: 'Verify commit message fields',
  status: 'stopped',
  createdAt: new Date(0).toISOString(),
  lastActivity: new Date(0).toISOString(),
  output: [],
  jsonMessages: [],
  isRunning: false,
  permissionMode: 'ignore',
  projectId: project.id,
  displayOrder: 0,
  isFavorite: false,
  toolType: 'none',
  archived: false,
  baseBranch: 'main',
  gitStatus,
};

function createSession(overrides: Partial<typeof baseSession> & { isMainRepo?: boolean } = {}) {
  return { ...baseSession, ...overrides };
}

const manifest: DiffManifest = {
  scope: { kind: 'session' },
  files: [{ path: 'src/example.ts', kind: 'modified', additions: 1, deletions: 1, isBinary: false }],
  resolvedBase: { kind: 'comparison-base', ref: 'main', hash: '1111111111111111111111111111111111111111' },
  resolvedTarget: { kind: 'working-tree' },
  stats: { additions: 1, deletions: 1, filesChanged: 1 },
};

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

const mainSession = createSession({
  id: 'commit-dialog-main',
  name: 'Commit dialog fixture (Main)',
  worktreePath: project.path,
  isMainRepo: true,
});

async function openMainCommitDialog(page: Page, mockOptions: Pick<ElectronApiMockOptions, 'gitCommitResults'> = {}) {
  await installElectronApiMock(page, {
    ...mockOptions,
    initialProjects: [project],
    initialSessions: [mainSession],
    activeProjectId: project.id,
  });
  await gotoApp(page);
  await openMain(page);
  await inspector(page).getByRole('button', { name: 'Commit 1 file', exact: true }).click();
  return page.getByRole('dialog');
}

test('a commit that fails brings its message back with the reason, and a click beside the dialog does not close it', async ({ page }, testInfo) => {
  const dialog = await openMainCommitDialog(page, { gitCommitResults: [{ success: false, error: 'pre-commit hook failed: 2 lint errors' }] });
  await dialog.getByLabel('Title').fill('Refine commit workflow');
  await dialog.getByLabel('Description (optional)').fill('Keep the words.');
  await page.mouse.click(5, 400);
  await expect(dialog.getByLabel('Title')).toHaveValue('Refine commit workflow');

  await dialog.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('pre-commit hook failed: 2 lint errors');
  await expect(dialog.getByLabel('Title')).toHaveValue('Refine commit workflow');
  await expect(dialog.getByLabel('Description (optional)')).toHaveValue('Keep the words.');
  await capture(page, testInfo, '00-commit-failed-keeps-its-message.png');

  await dialog.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

const HOOK_FAILED = 'pre-commit hook failed: 2 lint errors';
const pane = createSession({ gitStatus: { ...gitStatus, ahead: 1, totalCommits: 1 } });
const otherPane = createSession({ id: 'commit-dialog-other', name: 'Other changes', worktreePath: `${project.path}/commit-dialog-other` });
const inspector = (page: Page) => page.locator('.pane-detail-panel-vertical');
const openPane = (page: Page, { name }: { name: string }) => page.getByRole('button', { name, exact: true }).click();
async function openMain(page: Page) {
  await page.getByRole('button', { name: `Project actions for ${project.name}`, exact: true }).click();
  await page.getByText('Open session on main', { exact: true }).click();
}
async function startWithPanes(page: Page) {
  await installElectronApiMock(page, {
    initialProjects: [project],
    initialSessions: [mainSession, pane, otherPane],
    initialUiState: { expandedProjects: [project.id] },
    activeProjectId: project.id,
  });
  await gotoApp(page);
}
/** Makes this Git call answer only when the returned function is called. */
async function hold(page: Page, call: 'gitStageAndCommit' | 'hasChangesToRebase', answer: { success: boolean; data?: boolean; error?: string }) {
  await page.evaluate(([name, response]) => {
    const held = new Promise(resolve => { Object.assign(window, { answerGit: () => resolve(response) }); });
    Object.assign(window.electronAPI.sessions, { [name]: () => held });
  }, [call, answer] as const);
  // SAFETY: the page defined answerGit just above.
  return () => page.evaluate(() => (window as typeof window & { answerGit(): void }).answerGit());
}

for (const [place, comeBack] of [['the main checkout', openMain], ['a Pane', (page: Page) => openPane(page, pane)]] as const) {
  test(`a commit in ${place} that fails while another Pane is open says so there, and keeps its message with the reason`, async ({ page }) => {
    await startWithPanes(page);
    await comeBack(page);
    const fail = await hold(page, 'gitStageAndCommit', { success: false, error: HOOK_FAILED });
    const commit = inspector(page).getByRole('button', { name: 'Commit 1 file', exact: true });
    const dialog = page.getByRole('dialog');
    await commit.click();
    await dialog.getByLabel('Title').fill('Refine commit workflow');
    await dialog.getByRole('button', { name: 'Commit', exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await openPane(page, otherPane);
    await expect(page.getByRole('button', { name: otherPane.name, exact: true })).toHaveAttribute('aria-current', 'page');
    await fail();
    await expect(commit).toBeEnabled();
    await expect(page.getByText(HOOK_FAILED)).toHaveCount(0);

    await comeBack(page);
    await expect(inspector(page).getByText(HOOK_FAILED)).toBeVisible();
    // Another Git error doesn't take the reason's place.
    await page.evaluate(() => { Object.assign(window.electronAPI.sessions, { gitPull: async () => ({ success: false, error: 'No tracking information' }) }); });
    await inspector(page).getByRole('button', { name: 'Pull', exact: true }).click();
    await expect(inspector(page).getByText('No tracking information')).toBeVisible();
    await commit.click();
    await expect(dialog.getByRole('alert')).toHaveText(HOOK_FAILED);
    await expect(dialog.getByLabel('Title')).toHaveValue('Refine commit workflow');

    // The next visit doesn't say it again, as the work may be committed by then. Commit still has it.
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await openPane(page, otherPane);
    await expect(page.getByRole('button', { name: otherPane.name, exact: true })).toHaveAttribute('aria-current', 'page');
    await comeBack(page);
    await commit.click();
    await expect(dialog.getByRole('alert')).toHaveText(HOOK_FAILED);
    await expect(inspector(page).getByText(HOOK_FAILED)).toHaveCount(0);
  });
}

test('Merge doesn\'t open over the Pane you switch to while it checks the first one', async ({ page }) => {
  await startWithPanes(page);
  await openPane(page, pane);
  const upToDate = await hold(page, 'hasChangesToRebase', { success: true, data: false });
  await inspector(page).getByRole('button', { name: 'Merge to main', exact: true }).click();
  await openPane(page, otherPane);
  await upToDate();
  await page.waitForTimeout(500);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('main repository commit dialog submits title and description with Ctrl+Enter', async ({ page }, testInfo) => {
  const dialog = await openMainCommitDialog(page);
  const title = dialog.getByLabel('Title');
  const description = dialog.getByLabel('Description (optional)');
  await expect(title).toBeVisible();
  await expect(description).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Commit', exact: true })).toBeDisabled();

  await title.fill('Refine commit workflow');
  await description.fill('Keep title and description separate in the UI.');
  await capture(page, testInfo, '01-main-repository-commit-dialog-filled.png');
  await description.press('Control+Enter');

  await expect(dialog).toHaveCount(0);
  // SAFETY: installElectronApiMock creates this test-only bridge and owns the returned call shape.
  await expect.poll(() => page.evaluate(() => (
    window as typeof window & {
      __paneTestElectronMock: {
        getGitStageAndCommitCalls: () => Array<{ sessionId: string; message: string }>;
      };
    }
  ).__paneTestElectronMock.getGitStageAndCommitCalls())).toEqual([{
    sessionId: mainSession.id,
    message: 'Refine commit workflow\n\nKeep title and description separate in the UI.',
  }]);
});

async function openReviewCommitDialog(
  page: Page,
  mockOptions: Pick<ElectronApiMockOptions, 'gitIdentity' | 'gitIdentityDelayMs' | 'gitCommitResults'> = {},
  beforeCommit: (page: Page) => Promise<void> = async () => undefined,
) {
  const session = createSession();
  const panels = [{
    id: 'commit-dialog-diff',
    sessionId: session.id,
    type: 'diff',
    title: 'Review',
    state: { isActive: true, hasBeenViewed: true },
    metadata: { createdAt: new Date(0).toISOString(), lastActiveAt: new Date(0).toISOString(), position: 0, permanent: true },
  }];
  const executions = [{
    id: 0,
    session_id: session.id,
    execution_sequence: 0,
    after_commit_hash: 'UNCOMMITTED',
    commit_message: 'Uncommitted changes',
    timestamp: new Date(0).toISOString(),
    stats_additions: 1,
    stats_deletions: 1,
    stats_files_changed: 1,
    author: 'Pane QA',
    comparison_branch: 'main',
    history_source: 'branch',
  }];

  await installElectronApiMock(page, {
    ...mockOptions,
    initialProjects: [project],
    initialSessions: [session],
    initialPanels: panels,
    initialExecutions: executions,
    diffManifests: { session: manifest },
    initialUiState: { expandedProjects: [project.id] },
    activeProjectId: project.id,
  });
  await gotoApp(page);
  await page.getByRole('button', { name: session.name, exact: true }).click();
  // Move off the session row so its hover card doesn't cover the dialog.
  await page.mouse.move(640, 700);
  await beforeCommit(page);
  await page.getByRole('button', { name: 'Commit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  // The dialog focuses Title shortly after opening; wait so it can't steal later typing.
  await expect(dialog.getByLabel('Title')).toBeFocused();
  return dialog;
}

test('review commit dialog keeps its default title and submits the composed message', async ({ page }, testInfo) => {
  const dialog = await openReviewCommitDialog(page);
  const title = dialog.getByLabel('Title');
  const description = dialog.getByLabel('Description (optional)');
  await expect(title).toHaveValue('Update 1 file');
  await description.fill('Explain the reviewed changes.');
  await capture(page, testInfo, '02-review-commit-dialog-filled.png');
  await description.press('Control+Enter');

  await expect(dialog).toHaveCount(0);
});

test('review commit dialog keeps what was typed when the list of changes reloads under it', async ({ page }) => {
  // The person presses Commit while a refresh is still reading the changes, which now span two files.
  const dialog = await openReviewCommitDialog(page, {}, async () => {
    await expect(page.getByTitle('Refresh')).toBeEnabled();
    await page.evaluate((twoFiles) => {
      const reload = new Promise(resolve => { Object.assign(window, { finishReload: () => resolve({ success: true, data: twoFiles }) }); });
      Object.assign(window.electronAPI.sessions, { getDiffManifest: () => reload });
    }, { ...manifest, files: [...manifest.files, { ...manifest.files[0], path: 'src/other.ts' }], stats: { additions: 2, deletions: 2, filesChanged: 2 } });
    await page.getByTitle('Refresh').click();
  });
  const title = dialog.getByLabel('Title');
  const description = dialog.getByLabel('Description (optional)');
  await title.fill('Fix the login redirect');
  await description.fill('It looped on an expired token.');

  // SAFETY: the page defined finishReload just above.
  await page.evaluate(() => (window as typeof window & { finishReload(): void }).finishReload());
  await expect(page.getByText('src/other.ts')).toBeVisible();

  await expect(title).toHaveValue('Fix the login redirect');
  await expect(description).toHaveValue('It looped on an expired token.');
});

test('review commit dialog asks for a git identity before committing and saves it', async ({ page }, testInfo) => {
  const dialog = await openReviewCommitDialog(page, {
    gitIdentity: { configured: false, name: '', email: 'me@example.com' },
  });
  const identity = dialog.getByRole('region', { name: 'Set your git identity' });
  await expect(identity).toBeVisible();
  await expect(identity.getByLabel('Email', { exact: true })).toHaveValue('me@example.com');
  await expect(dialog.getByRole('button', { name: 'Commit', exact: true })).toBeDisabled();
  await capture(page, testInfo, '03-review-commit-dialog-identity-missing.png');

  await identity.getByLabel('Name', { exact: true }).fill('Pane QA');
  await identity.getByRole('button', { name: 'Save identity' }).click();
  await expect(identity).toHaveCount(0);
  // SAFETY: installElectronApiMock creates this test-only bridge and owns the returned call shape.
  await expect.poll(() => page.evaluate(() => (
    window as typeof window & {
      __paneTestElectronMock: { getInvokeCalls: (channel: string) => Array<{ args: unknown[] }> };
    }
  ).__paneTestElectronMock.getInvokeCalls('git:set-identity').map(call => call.args))).toEqual([[{
    sessionId: baseSession.id, name: 'Pane QA', email: 'me@example.com', scope: 'global',
  }]]);

  await dialog.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test('review commit dialog shows a short git error with expandable details', async ({ page }, testInfo) => {
  const details = "Command failed: wsl.exe -d Ubuntu -- bash -c cd '/repo' && 'git' 'commit'\nfatal: unable to write new index file";
  const dialog = await openReviewCommitDialog(page, {
    gitIdentity: { configured: true, name: 'Pane QA', email: 'qa@example.com' },
    gitCommitResults: [{ success: false, error: 'Git commit failed: unable to write new index file', details }],
  });
  await dialog.getByRole('button', { name: 'Commit', exact: true }).click();

  const alert = dialog.getByRole('alert');
  await expect(alert).toContainText('Git commit failed: unable to write new index file');
  await expect(alert).not.toContainText('wsl.exe');
  await alert.getByRole('button', { name: 'Show details' }).click();
  await expect(alert).toContainText('wsl.exe');
  await capture(page, testInfo, '04-review-commit-dialog-error-details.png');
});

test('a review commit that fails after Escape closed its dialog still says so and why', async ({ page }) => {
  const dialog = await openReviewCommitDialog(page);
  await page.evaluate((error) => {
    const invoke = window.electronAPI.invoke;
    const held = new Promise(resolve => { Object.assign(window, { failCommit: () => resolve({ success: false, error }) }); });
    Object.assign(window.electronAPI, { invoke: (channel: string, ...args: never[]) => (channel === 'git:commit' ? held : invoke(channel, ...args)) });
  }, HOOK_FAILED);
  await dialog.getByLabel('Title').press('Control+Enter');
  await expect(dialog.getByRole('button', { name: 'Committing...' })).toBeVisible();
  await dialog.getByLabel('Title').press('Escape');
  await expect(dialog).toHaveCount(0);

  // SAFETY: the page defined failCommit just above.
  await page.evaluate(() => (window as typeof window & { failCommit(): void }).failCommit());
  await expect(page.getByText('Your changes in "Commit dialog changes" were not committed')).toBeVisible();
  await expect(page.getByText(HOOK_FAILED)).toBeVisible();
});

test('review commit dialog switches to the identity form when the commit reports a missing identity', async ({ page }) => {
  const dialog = await openReviewCommitDialog(page, {
    gitIdentity: { configured: true, name: '', email: '' },
    gitCommitResults: [{ success: false, code: GIT_IDENTITY_MISSING, error: 'Git needs your name and email before it can commit.' }],
  });
  await dialog.getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(dialog.getByRole('region', { name: 'Set your git identity' })).toBeVisible();
  await expect(dialog).not.toContainText('wsl.exe');
});

test('review commit dialog ignores an identity read that finishes after the identity was saved', async ({ page }) => {
  const dialog = await openReviewCommitDialog(page, {
    gitIdentity: { configured: false, name: '', email: '' },
    gitIdentityDelayMs: 2_000,
    gitCommitResults: [{ success: false, code: GIT_IDENTITY_MISSING, error: 'Git needs your name and email before it can commit.' }],
  });
  // Commit before the up-front check answers, so two identity reads are in flight.
  await dialog.getByRole('button', { name: 'Commit', exact: true }).click();
  const identity = dialog.getByRole('region', { name: 'Set your git identity' });
  await identity.getByLabel('Name', { exact: true }).fill('Pane QA');
  await identity.getByLabel('Email', { exact: true }).fill('qa@example.com');
  await identity.getByRole('button', { name: 'Save identity' }).click();
  await expect(identity).toHaveCount(0);

  await page.waitForTimeout(2_500);
  await expect(identity).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Commit', exact: true })).toBeEnabled();
});

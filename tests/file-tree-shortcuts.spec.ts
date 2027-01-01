import { expect, test } from '@playwright/test';
import { installElectronApiMock, gotoApp } from './electronApiMock';

test('a selected tree item cannot intercept shortcuts in a diff tab', async ({ page, context }, testInfo) => {
  const createdAt = '2026-01-01T00:00:00.000Z';
  const sessionId = 'tree-shortcuts';
  await installElectronApiMock(page, {
    platform: 'darwin',
    initialProjects: [{ id: 84, name: 'Keyboard scope', path: '/fixture', active: true, created_at: createdAt, updated_at: createdAt }],
    initialSessions: [{ id: sessionId, name: 'Tree shortcuts', projectId: 84, worktreePath: '/fixture', status: 'stopped', createdAt, output: [], jsonMessages: [], toolType: 'none' }],
    initialPanels: [
      { id: 'tree', sessionId, type: 'explorer', title: 'Files', state: { isActive: false }, metadata: { createdAt, lastActiveAt: createdAt, position: 0, permanent: true } },
      { id: 'diff-file', sessionId, type: 'editor', title: 'review.ts (All changes)', state: { isActive: true, customState: { filePath: 'review.ts', diff: { kind: 'scope', scope: { kind: 'session' } } } }, metadata: { createdAt, lastActiveAt: createdAt, position: 1 } },
    ],
    fileDiffs: { 'session:review.ts': { file: { path: 'review.ts', kind: 'modified', additions: 1, deletions: 1, isBinary: false }, status: 'changed', patch: 'diff --git a/review.ts b/review.ts\n--- a/review.ts\n+++ b/review.ts\n@@ -1 +1 @@\n-old text\n+Selected diff text\n' } },
    activeProjectId: 84,
    initialUiState: { expandedProjects: [84] },
  });
  await page.addInitScript(() => {
    const invoke = window.electronAPI.invoke;
    window.electronAPI.invoke = async (channel, ...args) => {
      if (channel === 'file:list') {
        // SAFETY: The public file:list IPC contract supplies a directory path.
        const request = args[0] as { path: string };
        const root = request.path === '';
        return { success: true, files: root ? [{ name: 'assets', path: 'assets', isDirectory: true }] : [] };
      }
      if (channel === 'file:delete' || channel === 'file:copy' || channel === 'file:move') {
        document.body.dataset.fileMutation = channel;
        return { success: true };
      }
      return invoke(channel, ...args);
    };
  });
  const dialogs: string[] = [];
  page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await gotoApp(page);
  await page.getByRole('button', { name: 'Tree shortcuts', exact: true }).click();
  await page.getByRole('tab', { name: 'Files', exact: true }).click();
  const folder = page.getByRole('treeitem', { name: 'assets', exact: true }).first();
  await folder.click();
  await folder.focus();
  await page.keyboard.press('ControlOrMeta+c');
  const diffTab = page.getByRole('tab', { name: 'review.ts (All changes)', exact: true });
  await diffTab.click();
  const diffText = page.getByText('Selected diff text', { exact: true });
  await expect(diffText).toBeVisible();
  await diffTab.focus();
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText('Previous clipboard text'));
  await diffText.evaluate(element => {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(element);
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Selected diff text');
  await page.keyboard.press('ControlOrMeta+v');
  await page.keyboard.press('Delete');
  await page.keyboard.press('F2');
  expect(dialogs).toEqual([]);
  await expect(folder.locator('input')).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveAttribute('data-file-mutation');
  await page.mouse.move(1000, 500);
  await page.screenshot({ path: testInfo.outputPath('diff-shortcuts-preserve-tree.png') });

  // Tree-owned shortcuts remain available after focus returns to the tree.
  await folder.focus();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.getByPlaceholder('Search files...')).toBeVisible();
  await folder.focus();
  await page.keyboard.press('Delete');
  expect(dialogs).toHaveLength(1);
  expect(dialogs[0]).toContain('trash?');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(page.locator('body')).toHaveAttribute('data-file-mutation', 'file:copy');
});

interface TreeMutation { channel: string; sourcePath: string; targetDir: string }
declare global {
  interface Window { treeMutations: TreeMutation[] }
}

/** A Files tab over notes.md, todo.md and the folder assets. Moves and copies change what later lists show; `failing` names a source whose move fails. */
async function openFilesTab(page: import('@playwright/test').Page, failing: string | null = null) {
  const createdAt = '2026-01-01T00:00:00.000Z';
  const sessionId = 'tree-paste';
  await installElectronApiMock(page, {
    platform: 'darwin',
    initialProjects: [{ id: 85, name: 'Paste scope', path: '/fixture', active: true, created_at: createdAt, updated_at: createdAt }],
    initialSessions: [{ id: sessionId, name: 'Tree paste', projectId: 85, worktreePath: '/fixture', status: 'stopped', createdAt, output: [], jsonMessages: [], toolType: 'none' }],
    initialPanels: [
      { id: 'tree', sessionId, type: 'explorer', title: 'Files', state: { isActive: true }, metadata: { createdAt, lastActiveAt: createdAt, position: 0, permanent: true } },
    ],
    activeProjectId: 85,
    initialUiState: { expandedProjects: [85] },
  });
  await page.addInitScript((failingSource) => {
    const folders = new Map([['', ['notes.md', 'todo.md']], ['assets', []]]);
    const mutations: TreeMutation[] = [];
    Object.assign(window, { treeMutations: mutations });
    const invoke = window.electronAPI.invoke;
    window.electronAPI.invoke = async (channel, ...args) => {
      if (channel === 'file:list') {
        // SAFETY: The public file:list IPC contract supplies a directory path.
        const { path } = args[0] as { path: string };
        const files = (folders.get(path) ?? []).map(name => ({ name, path: path ? `${path}/${name}` : name, isDirectory: name === 'brand' }));
        return { success: true, files: path === '' ? [{ name: 'assets', path: 'assets', isDirectory: true }, ...files] : files };
      }
      if (channel === 'file:copy' || channel === 'file:move') {
        // SAFETY: The public file:copy and file:move IPC contracts supply these fields.
        const { sourcePath, targetDir } = args[0] as { sourcePath: string; targetDir: string };
        mutations.push({ channel, sourcePath, targetDir });
        if (sourcePath === failingSource) return { success: false, error: 'the file is in use' };
        const name = sourcePath.split('/').pop() ?? sourcePath;
        folders.set(targetDir, [...(folders.get(targetDir) ?? []), name]);
        if (channel === 'file:move') folders.set('', (folders.get('') ?? []).filter(existing => existing !== name));
        return { success: true };
      }
      if (channel === 'file:search') {
        // SAFETY: file:search takes a pattern and returns worktree-relative paths.
        const { pattern } = args[0] as { pattern: string };
        if (pattern === 'brand') {
          folders.set('assets', ['brand']);
          folders.set('assets/brand', ['logo.svg']);
          return { success: true, files: [{ name: 'brand', path: 'assets/brand', isDirectory: true }] };
        }
        const paths = ['src/ProjectA.API/appsettings.json', 'src/ProjectB.API/appsettings.Development.json'];
        const files = paths.map(path => ({ path, name: path.split('/').pop(), isDirectory: false }));
        return { success: true, files: pattern === 'missing' ? [] : files };
      }
      return invoke(channel, ...args);
    };
  }, failing);
  await gotoApp(page);
  await page.getByRole('button', { name: 'Tree paste', exact: true }).click();
  await expect(page.getByRole('treeitem', { name: 'notes.md', exact: true })).toBeVisible();
}

test('search opens a nested file from the keyboard without browsing its parent folders', async ({ page }, testInfo) => {
  await openFilesTab(page);
  await page.getByTitle(/^Search files/).click();
  const input = page.getByRole('textbox', { name: 'Search files' });
  await input.fill('missing');
  await expect(page.getByText('No matching files')).toBeVisible();
  await input.press('Escape');
  await expect(page.getByRole('treeitem', { name: 'notes.md' })).toBeVisible();
  await input.fill('api appset');
  const first = page.getByRole('button', { name: 'src/ProjectA.API/appsettings.json' });
  await expect(first.locator('mark')).toHaveText(['appset', 'API']);
  await input.press('ArrowDown');
  await page.locator('.pane-explorer-tree').screenshot({ path: testInfo.outputPath('sidebar-search.png') });
  await input.press('Enter');
  await expect(page.getByRole('tab', { name: 'appsettings.Development.json' })).toBeVisible();
});

test('a new folder found by search can be opened even when its parent was already loaded', async ({ page }) => {
  await openFilesTab(page);
  const assets = page.getByRole('treeitem', { name: 'assets', exact: true });
  await assets.click();
  await assets.press('ControlOrMeta+f');
  await page.getByRole('textbox', { name: 'Search files' }).fill('brand');
  const result = page.getByRole('button', { name: 'assets/brand' });
  const dialogs: string[] = [];
  page.on('dialog', dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
  await result.press('Delete');
  expect(dialogs).toEqual([]);
  await result.click();
  await expect(page.getByRole('treeitem', { name: 'logo.svg' })).toBeVisible();
});

test('pasting with a folder selected pastes into that folder', async ({ page }) => {
  await openFilesTab(page);
  await page.getByRole('treeitem', { name: 'notes.md', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+c');
  await page.getByRole('treeitem', { name: 'assets', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+v');

  await expect.poll(() => page.evaluate(() => window.treeMutations)).toEqual([{ channel: 'file:copy', sourcePath: 'notes.md', targetDir: 'assets' }]);
});

test('a move that fails partway shows the files that did move where they are now', async ({ page }) => {
  await openFilesTab(page, 'todo.md');
  await page.getByRole('treeitem', { name: 'notes.md', exact: true }).click();
  await page.getByRole('treeitem', { name: 'todo.md', exact: true }).click({ modifiers: ['Shift'] });
  await page.keyboard.press('ControlOrMeta+x');
  await page.getByRole('treeitem', { name: 'assets', exact: true }).click({ button: 'right' });
  await page.getByRole('button', { name: 'Paste', exact: true }).click();

  await expect(page.getByText('Failed to move: the file is in use')).toBeVisible();
  // notes.md moved before todo.md failed: it has left the top level, and is listed under assets.
  await expect(page.getByRole('treeitem', { name: 'notes.md', exact: true })).toHaveCount(0);
  await expect(page.getByRole('treeitem', { name: 'todo.md', exact: true })).toBeVisible();
  await page.getByRole('treeitem', { name: 'assets', exact: true }).click();
  await expect(page.getByRole('treeitem', { name: 'notes.md', exact: true })).toBeVisible();
});

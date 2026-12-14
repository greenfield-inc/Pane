import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, type Page } from '@playwright/test';
import type { IpcMain } from 'electron';
import { PaneCommandRegistry } from '../main/src/daemon/commandRegistry';
import { registerFileHandlers } from '../main/src/ipc/file';
import { ensureFileVersionsSchema } from '../main/src/database/fileVersions';
import { PathResolver } from '../main/src/utils/pathResolver';
import type { AppServices } from '../main/src/ipc/types';
import type { JsonValue } from '../shared/validation/boundaryDecoder';
import { bundleFixture } from './fixtures/bundle';
import { openConnectedRemotePwa } from './remotePwaMock';
import { expectNoAxeViolations } from './axeTest';

// The real editor tab and the real file commands, on a real file that a script also writes.

let fixture: string;
let folder: string;
let file: string;

test.beforeAll(async () => {
  fixture = await bundleFixture('safe-saving', { '@monaco-editor/react': path.resolve('tests/fixtures/editor-input.tsx') });
});

let registry: PaneCommandRegistry;

test.beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-safe-saving-'));
  file = path.join(folder, 'app.ts');
  await fs.writeFile(file, Array.from({ length: 60 }, (_, index) => `const line${index + 1} = ${index + 1};\n`).join(''));

  // Node's own SQLite: this run may have the Electron build of Pane's.
  const sqlite = new DatabaseSync(':memory:');
  const db = { prepare: (sql: string) => sqlite.prepare(sql), transaction: (run: () => void) => run };
  // SAFETY: the schema and FileVersions use only `prepare` and `transaction`.
  ensureFileVersionsSchema(db as never);
  registry = new PaneCommandRegistry();
  const services = {
    databaseService: { getDb: () => db },
    sessionManager: {
      getSession: (id: string) => ({ id, isHidden: false, worktreePath: folder }),
      getProjectContext: () => ({ pathResolver: new PathResolver({ path: folder }) }),
    },
  };
  const ipcMain = { handle: () => {} };
  // SAFETY: registration uses only IpcMain's handle method, and the file commands only these services.
  registerFileHandlers(ipcMain as IpcMain, services as AppServices, registry);
});

/** Opens app.ts in the desktop's editor tab. */
async function openTab(page: Page) {
  await page.exposeFunction('paneHost', (channel: string, args: never[]) =>
    channel === 'git:file-status' ? { success: true, data: { status: 'modified' } } : registry.invoke(channel, args));
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: fixture });
  await expect(page.getByRole('textbox', { name: 'Editor content' })).toHaveValue(/const line60 = 60;/u);
}

const onDisk = () => fs.readFile(file, 'utf8');
/** Another program replaces some text in the file. */
const script = async (from: string, to: string) => fs.writeFile(file, (await onDisk()).replace(from, to));

test.afterEach(async () => { await fs.rm(folder, { recursive: true, force: true }); });

/** Replaces one line in the editor, the way typing on it does. */
async function typeOnLine(page: Page, line: number, text: string) {
  const editor = page.getByRole('textbox', { name: 'Editor content' });
  const lines = (await editor.inputValue()).split('\n');
  lines[line - 1] = text;
  await editor.fill(lines.join('\n'));
}

test('an edit elsewhere in the open file survives the tab saving', async ({ page }) => {
  await openTab(page);
  await script('const line40 = 40;', 'const line40 = "from the script";');
  await typeOnLine(page, 2, 'const line2 = "typed in Pane";');

  await expect.poll(onDisk).toContain('const line2 = "typed in Pane";');
  expect(await onDisk()).toContain('const line40 = "from the script";');
  await expect(page.getByRole('textbox', { name: 'Editor content' })).toHaveValue(/line40 = "from the script"/u);
  await expect(page.getByText('All changes saved')).toBeVisible();
});

test('the file keeps the typed words, and the other program\'s are one click away', async ({ page }) => {
  await openTab(page);
  await script('const line2 = 2;', 'const line2 = "theirs";');
  await typeOnLine(page, 2, 'const line2 = "typed in Pane";');

  await expect(page.getByText('Another program changed the same words')).toBeVisible();
  expect(await onDisk()).toContain('const line2 = "typed in Pane";');
  await page.getByRole('button', { name: 'See theirs' }).click();
  await expect(page.getByRole('region', { name: 'The other version' })).toContainText('const line2 = "theirs";');
  await page.getByRole('button', { name: 'Use theirs' }).click();
  await expect.poll(onDisk).toContain('const line2 = "theirs";');
  await expect(page.getByText('Another program changed the same words')).toHaveCount(0);

  // Reopening the tab doesn't offer it again.
  await page.getByRole('button', { name: 'Toggle tab' }).click();
  await page.getByRole('button', { name: 'Toggle tab' }).click();
  await expect(page.getByRole('textbox', { name: 'Editor content' })).toHaveValue(/line2 = "theirs"/u);
  await expect(page.getByRole('button', { name: 'Use theirs' })).toHaveCount(0);
});

test('an older copy saved over typed text is noticed, and one click puts the text back', async ({ page }) => {
  await openTab(page);
  const before = await onDisk();
  await typeOnLine(page, 2, 'const line2 = "typed in Pane";');
  await expect.poll(onDisk).toContain('typed in Pane');

  await fs.writeFile(file, before.replace('const line40 = 40;', 'const line40 = "from the script";'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('button', { name: 'Put mine back' }).click();
  await expect.poll(onDisk).toContain('typed in Pane');
  expect(await onDisk()).toContain('const line40 = "from the script";');
});

test('a deleted file leaves its text in the tab, and can be put back', async ({ page }) => {
  await openTab(page);
  await fs.rm(file);
  await typeOnLine(page, 2, 'const line2 = "typed in Pane";');
  await expect(page.getByText('Not saved', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Put the file back' }).click();
  await expect.poll(() => onDisk().catch(() => '')).toContain('typed in Pane');
  await expect(page.getByText('All changes saved')).toBeVisible();
});

test('text that could not be saved is still there when the tab opens again', async ({ page }) => {
  test.skip(process.platform === 'win32' || process.getuid?.() === 0, 'needs a file this user can\'t write');
  await openTab(page);
  await fs.chmod(file, 0o444);
  const before = await onDisk();
  await typeOnLine(page, 2, 'const line2 = "typed in Pane";');
  await expect(page.getByText(/Not saved\. app\.ts is read-only\./u)).toBeVisible();
  expect(await onDisk()).toBe(before);

  await page.getByRole('button', { name: 'Toggle tab' }).click();
  await page.getByRole('button', { name: 'Toggle tab' }).click();
  await expect(page.getByRole('textbox', { name: 'Editor content' })).toHaveValue(/typed in Pane/u);
  await expect(page.getByText('Not saved', { exact: true })).toBeVisible();
  await fs.chmod(file, 0o644);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(onDisk).toContain('typed in Pane');
});

test('the phone\'s text box saves the same way', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openConnectedRemotePwa(page, { files: { 'app.ts': '' }, // SAFETY: the file commands answer plain JSON.
    fileCommands: async (channel, args) => await registry.invoke(channel, args) as JsonValue });
  await page.getByRole('tab', { name: 'Explorer' }).click();
  await page.getByRole('button', { name: 'app.ts' }).click();
  const box = page.getByRole('textbox', { name: 'app.ts' });
  await expect(box).toHaveValue(/const line60 = 60;/u);

  await script('const line40 = 40;', 'const line40 = "from the script";');
  await box.fill((await box.inputValue()).replace('const line2 = 2;', 'const line2 = "typed on the phone";'));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(onDisk).toContain('typed on the phone');
  expect(await onDisk()).toContain('const line40 = "from the script";');
  await expect(box).toHaveValue(/line40 = "from the script"/u);

  await script('const line3 = 3;', 'const line3 = "theirs";');
  await box.fill((await box.inputValue()).replace('const line3 = 3;', 'const line3 = "mine";'));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'See theirs' }).click();
  await expect(page.getByRole('region', { name: 'The other version' })).toContainText('const line3 = "theirs";');
  expect(await onDisk()).toContain('const line3 = "mine";');
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'Use theirs' }).click();
  await expect.poll(onDisk).toContain('const line3 = "theirs";');
});

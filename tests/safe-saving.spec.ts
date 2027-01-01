import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, type Page } from '@playwright/test';
import { ensureFileVersionsSchema, FileVersions } from '../main/src/database/fileVersions';
import { TextFiles } from '../main/src/services/textFiles/textFiles';
import type { TextWriteRequest } from '../shared/types/textFile';
import type { JsonValue } from '../shared/validation/boundaryDecoder';
import { bundleFixture } from './fixtures/bundle';
import { emitRemoteHostEvent, openConnectedRemotePwa, reloadRemotePwa } from './remotePwaMock';
import { expectNoAxeViolations } from './axeTest';

// The real editor tab and the real saver, on a real file that a script also writes.

let fixture: string;
let folder: string;
let file: string;

test.beforeAll(async () => {
  fixture = await bundleFixture('safe-saving', { '@monaco-editor/react': path.resolve('tests/fixtures/editor-input.tsx') });
});

/** Answers a file command the way `main/src/ipc/file.ts` does. */
let host: (channel: string, args: JsonValue[]) => Promise<JsonValue>;

test.beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-safe-saving-'));
  file = path.join(folder, 'app.ts');
  await fs.writeFile(file, Array.from({ length: 60 }, (_, index) => `const line${index + 1} = ${index + 1};\n`).join(''));

  // Node's own SQLite: this run may have the Electron build of Pane's.
  const sqlite = new DatabaseSync(':memory:');
  const db = { prepare: (sql: string) => sqlite.prepare(sql), transaction: (run: () => void) => run };
  // SAFETY: the schema and FileVersions use only `prepare` and `transaction`.
  ensureFileVersionsSchema(db as never);
  // SAFETY: as above.
  const versions = new FileVersions(() => db as never);
  const files = new TextFiles(versions);
  const answer = async (channel: string, request: TextWriteRequest & { id: number }) => {
    const ref = { sessionId: request.sessionId, filePath: request.filePath, root: folder };
    if (channel === 'file:read') return await files.read(ref, request.writer);
    if (channel === 'file:write') return await files.write(ref, request);
    if (channel !== 'file:close-kept') throw new Error(`No answer for ${channel}`);
    versions.close(request.sessionId, request.id);
    return { success: true };
  };
  host = async (channel, args) => {
    try {
      // SAFETY: the editor sends these commands' own requests, and they answer plain JSON.
      return await answer(channel, args[0] as TextWriteRequest & { id: number }) as JsonValue;
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
});

/** Opens app.ts in the desktop's editor tab. */
async function openTab(page: Page) {
  await page.exposeFunction('paneHost', (channel: string, args: never[]) =>
    channel === 'git:file-status' ? { success: true, data: { status: 'modified' } } : host(channel, args));
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: fixture });
  await expect(page.getByRole('textbox', { name: 'Editor content' })).toHaveValue(/const line60 = 60;/u);
}

const onDisk = () => fs.readFile(file, 'utf8');
/** Another program replaces some text in the file. */
const script = async (from: string, to: string) => fs.writeFile(file, (await onDisk()).replace(from, to));

test.afterEach(async () => { await fs.rm(folder, { recursive: true, force: true }); });

/**
 * Replaces one line in the box, the way typing on it does. It happens in one step inside the page:
 * reading the box and then filling it would put old text back over a change that arrived in between.
 */
async function typeOnLine(page: Page, line: number, text: string, box = 'Editor content') {
  await page.getByRole('textbox', { name: box }).evaluate((node: HTMLTextAreaElement, typed) => {
    const lines = node.value.split('\n');
    const start = lines.slice(0, typed.line - 1).reduce((length, before) => length + before.length + 1, 0);
    node.setRangeText(typed.text, start, start + lines[typed.line - 1].length, 'end');
    node.dispatchEvent(new Event('input', { bubbles: true }));
  }, { line, text });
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

test('an undone edit that could not be saved stays undone when the tab opens again', async ({ page }) => {
  test.skip(process.platform === 'win32' || process.getuid?.() === 0, 'needs a file this user can\'t write');
  await openTab(page);
  await fs.chmod(file, 0o444);
  const before = await onDisk();
  await typeOnLine(page, 2, 'const line2 = "typed in Pane";');
  await expect(page.getByText(/Not saved\. app\.ts is read-only\./u)).toBeVisible();
  await typeOnLine(page, 2, 'const line2 = 2;');
  await expect(page.getByText('All changes saved')).toBeVisible();

  await page.getByRole('button', { name: 'Toggle tab' }).click();
  await fs.chmod(file, 0o644);
  await page.getByRole('button', { name: 'Toggle tab' }).click();
  await expect(page.getByRole('textbox', { name: 'Editor content' })).toHaveValue(before);
  // Longer than a save waits after the last key.
  await page.waitForTimeout(1500);
  expect(await onDisk()).toBe(before);
});

test('the phone saves unsaved text over a new connection to the same computer', async ({ page }) => {
  await openConnectedRemotePwa(page, { files: { 'app.ts': '' }, fileCommands: host });
  await page.getByRole('tab', { name: 'Explorer' }).click();
  await page.getByRole('button', { name: 'app.ts' }).click();
  const box = page.getByRole('textbox', { name: 'app.ts' });
  await expect(box).toHaveValue(/const line60 = 60;/u);
  await typeOnLine(page, 2, 'const line2 = "typed on the phone";', 'app.ts');

  await page.getByRole('button', { name: 'Disconnect' }).click();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('tab', { name: 'Explorer' }).click();
  await expect(box).toHaveValue(/typed on the phone/u);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(onDisk).toContain('typed on the phone');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
});

test('text the phone did not save is gone once the page it disconnected on is loaded again', async ({ page }) => {
  await openConnectedRemotePwa(page, { files: { 'app.ts': '' }, fileCommands: host });
  await page.getByRole('tab', { name: 'Explorer' }).click();
  await page.getByRole('button', { name: 'app.ts' }).click();
  const box = page.getByRole('textbox', { name: 'app.ts' });
  await expect(box).toHaveValue(/const line60 = 60;/u);
  await typeOnLine(page, 2, 'const line2 = "typed on the phone";', 'app.ts');

  await page.getByRole('button', { name: 'Disconnect' }).click();
  await reloadRemotePwa(page);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('tab', { name: 'Explorer' }).click();
  await page.getByRole('button', { name: 'app.ts' }).click();
  await expect(box).toHaveValue(await onDisk());
});

test('the phone takes in a change to a nested file on a Windows computer, which names it with backslashes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openConnectedRemotePwa(page, { files: { 'src\\app.ts': '' }, fileCommands: async (channel, args) => {
    // SAFETY: the phone sends its file commands' own requests.
    const request = args[0] as { filePath?: string };
    return host(channel, [{ ...request, filePath: path.basename((request.filePath ?? '').replace(/\\/gu, '/')) }]);
  } });
  await page.getByRole('tab', { name: 'Explorer' }).click();
  await page.getByRole('button', { name: 'src\\app.ts' }).click();
  const box = page.getByRole('textbox', { name: 'src\\app.ts' });
  await expect(box).toHaveValue(/const line60 = 60;/u);
  await script('const line40 = 40;', 'const line40 = "from the script";');
  await emitRemoteHostEvent(page, 'session:files-changed', { sessionId: 'anim-remote-0', paths: ['src/app.ts'] });
  await expect(box).toHaveValue(/line40 = "from the script"/u);
});

test('the phone\'s text box saves the same way', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openConnectedRemotePwa(page, { files: { 'app.ts': '' }, fileCommands: host });
  await page.getByRole('tab', { name: 'Explorer' }).click();
  await page.getByRole('button', { name: 'app.ts' }).click();
  const box = page.getByRole('textbox', { name: 'app.ts' });
  await expect(box).toHaveValue(/const line60 = 60;/u);

  await script('const line40 = 40;', 'const line40 = "from the script";');
  await typeOnLine(page, 2, 'const line2 = "typed on the phone";', 'app.ts');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(onDisk).toContain('typed on the phone');
  expect(await onDisk()).toContain('const line40 = "from the script";');
  await expect(box).toHaveValue(/line40 = "from the script"/u);

  // A change above the cursor leaves it at the same words.
  const at = (await box.inputValue()).indexOf('const line5 = 5;');
  await box.evaluate((node: HTMLTextAreaElement, offset) => { node.focus(); node.setSelectionRange(offset, offset); }, at);
  await fs.writeFile(file, `added above\n${await onDisk()}`);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(box).toHaveValue(/^added above\n/u);
  await page.keyboard.type('HERE ');
  await expect(box).toHaveValue(/\nHERE const line5 = 5;/u);

  await script('const line3 = 3;', 'const line3 = "theirs";');
  // Line 4 since the line was added above.
  await typeOnLine(page, 4, 'const line3 = "mine";', 'app.ts');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'See theirs' }).click();
  await expect(page.getByRole('region', { name: 'The other version' })).toContainText('const line3 = "theirs";');
  expect(await onDisk()).toContain('const line3 = "mine";');
  await expectNoAxeViolations(page);
  await page.getByRole('button', { name: 'Use theirs' }).click();
  await expect.poll(onDisk).toContain('const line3 = "theirs";');
});

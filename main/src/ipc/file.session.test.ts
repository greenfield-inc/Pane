import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { AppServices } from './types';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { ensureFileVersionsSchema } from '../database/fileVersions';
import { registerFileHandlers } from './file';

let directory: string;
let registry: PaneCommandRegistry;

beforeEach(async () => {
  directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pane-session-files-')));
  registry = new PaneCommandRegistry();
  const db = new Database(':memory:');
  ensureFileVersionsSchema(db);
  // SAFETY: Only these Session fields and service methods are read by file handlers.
  const services = { sessionManager: {
    getSession: (id: string) => ({ id, isHidden: true, worktreePath: directory }),
    getProjectContext: () => undefined,
  }, databaseService: { getDb: () => db } } as AppServices;
  // SAFETY: Registration only uses the IpcMain handle method.
  registerFileHandlers({ handle: vi.fn() } as IpcMain, services, registry);
  await fs.writeFile(path.join(directory, 'notes.md'), 'Session notes');
});
afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }); });

describe('private Session files without a project', () => {
  it('reuses literal listings until a fresh search and caps the result size', async () => {
    const request = { sessionId: '__orchestration_session_test__terminal__', pattern: 'notes', limit: 10000, fresh: false };
    const reads = vi.spyOn(fs, 'readdir');
    try {
      await registry.invoke('file:search', [request]);
      await registry.invoke('file:search', [request]);
      expect.soft(reads).toHaveBeenCalledTimes(1);
      await Promise.all(Array.from({ length: 201 }, (_, i) => fs.writeFile(path.join(directory, `notes-${i}`), '')));
      const fresh = await registry.invoke('file:search', [{ ...request, fresh: true }]);
      expect(fresh).toMatchObject({ success: true, files: { length: 200 } });
    } finally {
      reads.mockRestore();
    }
  });

  it('finds new files when a phone repeats its search without a freshness flag', async () => {
    const request = { sessionId: '__orchestration_session_test__terminal__', pattern: 'notes', limit: 200 };
    await registry.invoke('file:search', [request]);
    await fs.writeFile(path.join(directory, 'notes-new.md'), '');
    await expect(registry.invoke('file:search', [request])).resolves.toMatchObject({
      success: true, files: expect.arrayContaining([expect.objectContaining({ path: 'notes-new.md' })]),
    });
  });

  it('uses the same nested path for sidebar search, tree listings and rename on every platform', async () => {
    const sessionId = '__orchestration_session_test__terminal__';
    await fs.mkdir(path.join(directory, 'Project.API'));
    await fs.writeFile(path.join(directory, 'Project.API', 'appsettings.json'), '{}');
    const file = { name: 'appsettings.json', path: 'Project.API/appsettings.json', isDirectory: false };
    const request = { sessionId, pattern: 'api\\apst' };
    await expect(registry.invoke('file:search', [{ ...request, sidebar: true }])).resolves.toEqual({ success: true, files: [file] });
    await expect(registry.invoke('file:list', [{ sessionId, path: 'Project.API' }])).resolves.toMatchObject({ success: true, files: [file] });
    await expect(registry.invoke('file:search', [request])).resolves.toEqual({ success: true, files: [] });
    await expect(registry.invoke('file:rename', [{ sessionId, filePath: file.path, newName: 'settings.json' }]))
      .resolves.toEqual({ success: true, path: 'Project.API/settings.json' });
  });

  it.each(['__pane_chat_session__', '__orchestration_session_test__terminal__'])('lists, reads, writes and resolves files for %s', async sessionId => {
    await expect(registry.invoke('file:list', [{ sessionId }])).resolves.toMatchObject({ success: true, files: expect.arrayContaining([expect.objectContaining({ name: 'notes.md' })]) });
    await expect(registry.invoke('file:read', [{ sessionId, filePath: 'notes.md' }])).resolves.toMatchObject({ success: true, content: 'Session notes' });
    await expect(registry.invoke('file:write', [{ sessionId, filePath: 'notes.md', content: 'Updated' }])).resolves.toMatchObject({ success: true });
    expect(await fs.readFile(path.join(directory, 'notes.md'), 'utf8')).toBe('Updated');
    await expect(registry.invoke('file:resolveAbsolutePath', [{ sessionId, path: 'notes.md' }])).resolves.toMatchObject({ success: true, path: path.join(directory, 'notes.md') });
  });
  it('rejects traversal, symlink escapes and unrelated projectless panes', async () => {
    const sessionId = '__pane_chat_session__';
    await expect(registry.invoke('file:read', [{ sessionId, filePath: '../outside' }])).resolves.toMatchObject({ success: false });
    await fs.symlink(os.tmpdir(), path.join(directory, 'outside'));
    await expect(registry.invoke('file:list', [{ sessionId, path: 'outside' }])).resolves.toMatchObject({ success: false });
    await expect(registry.invoke('file:getPath', [{ sessionId, filePath: 'outside/clip.mp4' }])).resolves.toMatchObject({ success: false });
    await expect(registry.invoke('file:getPath', [{ sessionId, filePath: '../clip.mp4' }])).resolves.toMatchObject({ success: false });
    await expect(registry.invoke('file:list', [{ sessionId: 'unrelated' }])).resolves.toMatchObject({ success: false, error: 'Project not found for session' });
  });
});

describe('binary editor protection', () => {
  it('rejects text reads and writes of unknown binary content without changing the file', async () => {
    const bytes = Buffer.from([0x50, 0x4b, 3, 4, 0, 255, 10]);
    await fs.writeFile(path.join(directory, 'archive.unknown'), bytes);
    const request = { sessionId: '__pane_chat_session__', filePath: 'archive.unknown' };
    await expect(registry.invoke('file:read', [request])).resolves.toMatchObject({ success: false, binary: true });
    await expect(registry.invoke('file:write', [{ ...request, content: 'corrupted' }])).resolves.toMatchObject({ success: false });
    expect(await fs.readFile(path.join(directory, 'archive.unknown'))).toEqual(bytes);
  });
});

it.each([
  ['clip.MP4', Buffer.from('not actually a valid movie'), true],
  ['archive.data', Buffer.from([0x80, 0x81, 0xff]), true],
  ['utf16.txt', Buffer.from([0xff, 0xfe, 65, 0]), true],
  ['notes.txt', Buffer.from('Hello 世界 🌍\n\tIndented\r\n'), false],
  ['empty.txt', Buffer.alloc(0), false],
  ['boundary.txt', Buffer.from('a'.repeat(8191) + '🌍'), false],
])('classifies %s before decoding text', async (filePath, content, binary) => {
  await fs.writeFile(path.join(directory, filePath), content);
  const result = await registry.invoke('file:read', [{ sessionId: '__pane_chat_session__', filePath }]);
  expect(result).toMatchObject(binary ? { success: false, binary: true } : { success: true, content: content.toString('utf8') });
});

it('rejects incomplete UTF-8 at an exact 8 KiB EOF on both read and write', async () => {
  const filePath = 'incomplete.unknown';
  const bytes = Buffer.concat([Buffer.alloc(8191, 0x61), Buffer.from([0xc3])]);
  await fs.writeFile(path.join(directory, filePath), bytes);
  const request = { sessionId: '__pane_chat_session__', filePath };
  await expect(registry.invoke('file:read', [request])).resolves.toMatchObject({ success: false, binary: true });
  await expect(registry.invoke('file:write', [{ ...request, content: bytes.toString('utf8') }])).resolves.toMatchObject({ success: false });
  expect(await fs.readFile(path.join(directory, filePath))).toEqual(bytes);
});

describe('saving an uploaded file through links', () => {
  const sessionId = '__pane_chat_session__';
  const contentBase64 = Buffer.from('Picture').toString('base64');
  let outside: string;
  beforeEach(async () => { outside = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-session-outside-')); });
  afterEach(async () => { await fs.rm(outside, { recursive: true, force: true }); });

  it.skipIf(process.platform === 'win32')('refuses a link to a file outside the worktree that is not there yet', async () => {
    await fs.symlink(path.join(outside, 'new.png'), path.join(directory, 'picture.png'));
    await fs.writeFile(path.join(directory, 'taken.png'), 'Taken');
    await fs.symlink(path.join(outside, 'new.png'), path.join(directory, 'taken (1).png'));
    for (const fileName of ['picture.png', 'taken.png']) {
      await expect(registry.invoke('file:write-binary', [{ sessionId, fileName, contentBase64 }])).resolves.toMatchObject({ success: false });
    }
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it('refuses new folders below a folder linked outside the worktree', async () => {
    await fs.symlink(outside, path.join(directory, 'linked'), 'junction');
    await expect(registry.invoke('file:write-binary', [{ sessionId, targetDir: 'linked/new/deeper', fileName: 'picture.png', contentBase64 }])).resolves.toMatchObject({ success: false });
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('reads `..` in a link as the system does', async () => {
    await fs.mkdir(path.join(outside, 'folder'));
    await fs.mkdir(path.join(directory, 'assets/icons'), { recursive: true });
    await fs.symlink(path.join(outside, 'folder'), path.join(directory, 'out'));
    await fs.symlink('assets/icons', path.join(directory, 'in'));
    await fs.symlink('out/../new.png', path.join(directory, 'relative.png'));
    await fs.symlink(`${directory}/out/../new.png`, path.join(directory, 'absolute.png'));
    await fs.symlink('in/../new.png', path.join(directory, 'inside.png'));
    for (const fileName of ['relative.png', 'absolute.png']) {
      await expect(registry.invoke('file:write-binary', [{ sessionId, fileName, contentBase64 }])).resolves.toMatchObject({ success: false });
    }
    expect(await fs.readdir(outside)).toEqual(['folder']);

    await expect(registry.invoke('file:write-binary', [{ sessionId, fileName: 'inside.png', contentBase64 }])).resolves.toMatchObject({ success: true });
    expect(await fs.readFile(path.join(directory, 'assets/new.png'), 'utf8')).toBe('Picture');
  });

  it('refuses links that lead through too many others, or in a circle', async () => {
    // Folder links, which Windows makes without special rights.
    const link = (from: string, to: string) => fs.symlink(to, path.join(directory, from), 'junction');
    for (let count = 0; count < 45; count += 1) await link(`chain-${count}`, path.join(directory, `chain-${count + 1}`));
    await link('chain-45', path.join(outside, 'new'));
    await link('circle-a', path.join(directory, 'circle-b'));
    await link('circle-b', path.join(directory, 'circle-a'));
    for (const targetDir of ['chain-0', 'circle-a']) {
      await expect(registry.invoke('file:write-binary', [{ sessionId, targetDir, fileName: 'picture.png', contentBase64 }]))
        .resolves.toMatchObject({ success: false, error: expect.stringContaining('leads through too many links') });
    }
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('saves through a link that stays inside the worktree', async () => {
    await fs.mkdir(path.join(directory, 'assets'));
    await fs.symlink('assets/new.png', path.join(directory, 'picture.png'));
    await expect(registry.invoke('file:write-binary', [{ sessionId, fileName: 'picture.png', contentBase64 }])).resolves.toMatchObject({ success: true });
    await expect(registry.invoke('file:write-binary', [{ sessionId, targetDir: 'assets/new/deeper', fileName: 'picture.png', contentBase64 }])).resolves.toMatchObject({ success: true });
    expect(await fs.readFile(path.join(directory, 'assets/new.png'), 'utf8')).toBe('Picture');
    expect(await fs.readFile(path.join(directory, 'assets/new/deeper/picture.png'), 'utf8')).toBe('Picture');
  });
});

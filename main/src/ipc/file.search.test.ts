import { execFileSync } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';
import type { AppServices } from './types';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { CommandRunner } from '../utils/commandRunner';
import { PathResolver } from '../utils/pathResolver';
import { registerFileHandlers } from './file';

let root: string;
let registry: PaneCommandRegistry;

const write = async (file: string) => {
  const target = path.join(root, file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, '');
};

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-file-search-ipc-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  for (const file of [
    'ProjectA.API/appsettings.json',
    'ProjectA.API/appsettings.Development.json',
    'ProjectA.API/Controllers/HomeController.cs',
    'ProjectA.Web/appsettings.json',
    'ProjectA.Web/application.ts',
    'ProjectB.Core/appsettings.json',
    'README.md',
  ]) await write(file);
  registry = new PaneCommandRegistry();
  // SAFETY: file:search reads only these Session and project-context members.
  const services = {
    sessionManager: {
      getSession: (id: string) => (id === 'session-1' ? { id, isHidden: false, worktreePath: root } : undefined),
      getProjectContext: (id: string) => (id === 'session-1' ? {
        project: { path: root },
        pathResolver: new PathResolver({ path: root }),
        commandRunner: new CommandRunner({ path: root }),
      } : undefined),
    },
  } as AppServices;
  // SAFETY: Registration only uses the IpcMain handle method.
  registerFileHandlers({ handle: vi.fn() } as IpcMain, services, registry);
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function search(pattern: string, options: { fuzzy?: boolean; limit?: number } = {}) {
  const result = await registry.invoke('file:search', [{ sessionId: 'session-1', pattern, ...options }]);
  // SAFETY: file:search answers { success, files } and names every row from its path.
  return result as { success: boolean; files: Array<{ path: string; name: string; isDirectory: boolean }> };
}

describe('file:search matching', () => {
  it('keeps exact token matching when fuzzy is omitted or false', async () => {
    const expected = ['ProjectA.API/appsettings.json', 'ProjectA.API/appsettings.Development.json'];
    expect((await search('api appsettings')).files.map(file => file.path)).toEqual(expected);
    expect((await search('api appsettings', { fuzzy: false })).files.map(file => file.path)).toEqual(expected);
  });

  it('with fuzzy, finds nested names, words, path segments and letters in order', async () => {
    const nested = await search('appset', { fuzzy: true });
    expect(nested.files.map(file => file.path)).toEqual(expect.arrayContaining([
      'ProjectA.API/appsettings.json',
      'ProjectA.API/appsettings.Development.json',
      'ProjectA.Web/appsettings.json',
      'ProjectB.Core/appsettings.json',
    ]));
    expect(nested.files.every(file => file.name === 'appsettings.json' || file.name === 'appsettings.Development.json')).toBe(true);

    const words = await search('api appsettings', { fuzzy: true });
    expect(words.files.map(file => file.path)).toEqual(expect.arrayContaining([
      'ProjectA.API/appsettings.json',
      'ProjectA.API/appsettings.Development.json',
      'ProjectA.Web/appsettings.json',
    ]));

    const path = await search('ProjectA.API/appsettings.Development.json', { fuzzy: true });
    expect(path.files.map(file => file.path)).toContain('ProjectA.API/appsettings.Development.json');

    const letters = await search('apstg', { fuzzy: true });
    expect(letters.files.map(file => file.path)).toEqual(expect.arrayContaining([
      'ProjectA.API/appsettings.json',
      'ProjectA.API/appsettings.Development.json',
      'ProjectA.Web/appsettings.json',
      'ProjectB.Core/appsettings.json',
    ]));
    expect((await search('apstg')).files).toEqual([]);
  });
});
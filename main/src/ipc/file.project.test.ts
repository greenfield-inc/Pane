import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import type { IpcMain } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { PathResolver } from '../utils/pathResolver';
import { registerFileHandlers } from './file';
import type { AppServices } from './types';

describe('project file commands', () => {
  let dir: string;
  let root: string;
  let registry: PaneCommandRegistry;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-project-'));
    root = path.join(dir, 'project');
    await fs.mkdir(root);
    const project = { path: root };
    const context = { project, pathResolver: new PathResolver(project) };
    // SAFETY: Project commands only look up the project context.
    const services = { sessionManager: { getProjectContextByProjectId: () => context } } as AppServices;
    registry = new PaneCommandRegistry();
    // SAFETY: Registration uses only handle.
    registerFileHandlers({ handle: vi.fn() } as IpcMain, services, registry);
  });

  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('creates and reads a file under a new project folder', async () => {
    const request = { projectId: 1, filePath: 'docs/notes.md' };
    expect(await registry.invoke('file:read-project', [request])).toEqual({ success: true, data: null });
    expect(await registry.invoke('file:write-project', [{ ...request, content: 'Notes' }])).toMatchObject({ success: true });
    expect(await fs.readFile(path.join(root, 'docs/notes.md'), 'utf8')).toBe('Notes');
    expect(await registry.invoke('file:read-project', [request])).toEqual({ success: true, data: 'Notes' });
  });

  it('refuses reads and writes through a folder linked outside the project', async () => {
    const outside = path.join(dir, 'outside');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'notes.md'), 'Original');
    await fs.symlink(outside, path.join(root, 'linked'), 'junction');
    for (const filePath of ['linked/notes.md', 'linked/new.md', 'linked/docs/new.md']) {
      const request = { projectId: 1, filePath };
      expect(await registry.invoke('file:read-project', [request])).toMatchObject({ success: false });
      expect(await registry.invoke('file:write-project', [{ ...request, content: 'Updated' }])).toMatchObject({ success: false });
    }
    expect(await fs.readFile(path.join(outside, 'notes.md'), 'utf8')).toBe('Original');
    expect(await fs.readdir(outside)).toEqual(['notes.md']);
  });
});

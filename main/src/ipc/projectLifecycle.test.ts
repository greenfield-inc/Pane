import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IpcMain } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { getChatTabManager } from '../services/chatTabs';
import { scriptExecutionTracker } from '../services/scriptExecutionTracker';
import { terminalPanelManager } from '../services/terminalPanelManager';
import { CommandRunner } from '../utils/commandRunner';
import { PathResolver } from '../utils/pathResolver';
import type { AppServices } from './types';
import { registerProjectHandlers } from './project';

interface ProjectUpdateServices {
  databaseService: Pick<AppServices['databaseService'], 'updateProject'>;
  sessionManager: Pick<AppServices['sessionManager'], 'invalidateProjectContext' | 'emit'>;
}

afterEach(() => {
  vi.restoreAllMocks();
  scriptExecutionTracker.stop('session', 'pane');
  scriptExecutionTracker.stop('project', 1);
});

it.each(['session', 'project'] as const)('stops the %s logs process before deleting its worktree', async type => {
  const project = { id: 1, name: 'Repo', path: '/isolated/repo' };
  const session = { id: 'pane', project_id: 1, worktree_name: 'feature', worktree_path: '/isolated/worktree' };
  const runningPanels = new Set(['logs']);
  let removedWhileRunning: boolean | undefined;
  // SAFETY: The fixture provides each repository and process boundary used by projects:delete.
  const services = {
    databaseService: {
      getProject: () => project,
      getAllSessionsIncludingArchived: () => [session],
      getAllSessions: () => [],
      getMainRepoSession: () => undefined,
      deleteProject: () => true,
    },
    sessionManager: {
      getProjectContextByProjectId: () => ({ project }),
      invalidateProjectContext: () => {},
      emit: () => true,
    },
    worktreeManager: {
      getWorktreePath: () => session.worktree_path,
      removeWorktree: async () => { removedWhileRunning = runningPanels.has('logs'); },
    },
  } as AppServices;
  // SAFETY: This registry test only needs IpcMain.handle for channel binding.
  const ipc = { handle: vi.fn() } as IpcMain;
  const registry = new PaneCommandRegistry();
  registerProjectHandlers(ipc, services, registry, {
    getPanelsForSession: async () => [{ id: 'logs', type: 'logs' }],
    stopScript: async panelId => { runningPanels.delete(panelId); },
  });
  scriptExecutionTracker.start(type, type === 'session' ? 'pane' : 1, 'pane');
  await expect(registry.invoke('projects:delete', ['1'])).resolves.toMatchObject({ success: true });
  expect(removedWhileRunning).toBe(false);
});

describe('deleting a project', () => {
  const project = { id: 1, name: 'Repo', path: '/isolated/repo' };
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'pane-project-delete-')); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** A project whose Panes live in `root`, and what the delete asked for. */
  function deletion(panes: Array<{ id: string; worktree_name: string; worktree_path: string; archived?: boolean }>, stop: (id: string) => Promise<void> = async () => {}) {
    const archived = new Set(panes.filter(pane => pane.archived).map(pane => pane.id));
    const removed: string[] = [];
    vi.spyOn(terminalPanelManager, 'terminateSessionTerminals').mockImplementation(stop);
    vi.spyOn(getChatTabManager(), 'stopSession').mockImplementation(stop);
    // SAFETY: The fixture provides each repository and process boundary used by projects:delete.
    const services = {
      databaseService: {
        getProject: () => project,
        getAllSessionsIncludingArchived: () => panes.map(pane => ({ project_id: 1, ...pane })),
        getAllSessions: () => panes.filter(pane => !archived.has(pane.id)),
        getMainRepoSession: () => (archived.has('main') ? undefined : { id: 'main', project_id: 1, is_main_repo: true }),
        deleteProject: () => true,
      },
      sessionManager: {
        archiveSession: async (id: string) => { archived.add(id); },
        getProjectContextByProjectId: () => ({ project, pathResolver: new PathResolver({ path: root }), commandRunner: new CommandRunner({ path: root }) }),
        invalidateProjectContext: () => {},
        emit: () => true,
      },
      gitStatusManager: { clearSessionCache: () => {} },
      worktreeManager: {
        getWorktreePath: (_project: string, name: string) => join(root, name),
        removeWorktree: async (_project: string, name: string) => { removed.push(name); },
      },
    } as AppServices;
    // SAFETY: This registry test only needs IpcMain.handle for channel binding.
    const ipc = { handle: vi.fn() } as IpcMain;
    const registry = new PaneCommandRegistry();
    registerProjectHandlers(ipc, services, registry);
    return { removed, press: () => registry.invoke('projects:delete', ['1']) };
  }

  it("stops every open Pane's agents before it removes a worktree, the Pane on main included, however often it is pressed", async () => {
    const running = new Set(['pane', 'main']);
    let letGo = (): void => {};
    const stopped = new Promise<void>(resolve => { letGo = resolve; });
    const { removed, press } = deletion(
      [{ id: 'pane', worktree_name: 'feature', worktree_path: join(root, 'feature') }],
      async id => { await stopped; running.delete(id); },
    );
    const presses = [press(), press()];
    await new Promise(resolve => setTimeout(resolve, 20));
    expect([...running].sort()).toEqual(['main', 'pane']);
    expect(removed).toEqual([]);

    letGo();
    await expect(Promise.all(presses)).resolves.toMatchObject([{ success: true }, { success: true }]);
    expect(running.size).toBe(0);
    expect(removed).toEqual(['feature']);
  });

  it('keeps and names a folder where an archived Pane was, and one from an earlier worktree folder', async () => {
    const made = (name: string) => { const folder = join(root, name); execFileSync('git', ['init', '-q', folder]); return folder; };
    const open = made('open'); const left = made('left'); const clean = made('clean'); const elsewhere = made('elsewhere');
    for (const folder of [open, left]) writeFileSync(join(folder, 'work.txt'), 'not committed');
    // An archived Pane by the same name as an open one: the folder is the open one's.
    const { removed, press } = deletion([
      { id: 'earlier', worktree_name: 'open', worktree_path: open, archived: true },
      { id: 'open', worktree_name: 'open', worktree_path: open },
      { id: 'left', worktree_name: 'left', worktree_path: left, archived: true },
      { id: 'clean', worktree_name: 'clean', worktree_path: clean, archived: true },
      { id: 'moved', worktree_name: 'moved', worktree_path: elsewhere },
    ]);
    const answer = await press();
    expect(removed).toEqual(['open']);
    expect(answer).toMatchObject({ success: true, data: { keptFolders: [{ path: left }, { path: clean }, { path: elsewhere }] } });
  });
});

it('stores a WSL UNC path edited in project settings as the Linux path and its distro', async () => {
  const updateProject = vi.fn<AppServices['databaseService']['updateProject']>((id, updates) => ({
    id,
    name: 'Repo',
    path: '/isolated/repo',
    active: true,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...updates,
  }));
  const serviceFixture: ProjectUpdateServices = {
    databaseService: { updateProject },
    sessionManager: { invalidateProjectContext: () => {}, emit: () => true },
  };
  // SAFETY: The fixture provides the service methods used by projects:update.
  const services = serviceFixture as AppServices;
  // SAFETY: This registry test only needs IpcMain.handle for channel binding.
  const ipc = { handle: vi.fn() } as IpcMain;
  const registry = new PaneCommandRegistry();
  registerProjectHandlers(ipc, services, registry);

  await registry.invoke('projects:update', ['1', { path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo' }]);
  expect(updateProject).toHaveBeenLastCalledWith(1, {
    path: '/home/me/repo',
    wsl_enabled: true,
    wsl_distribution: 'Ubuntu',
  });

  await registry.invoke('projects:update', ['1', { path: '/home/me/other' }]);
  expect(updateProject).toHaveBeenLastCalledWith(1, { path: '/home/me/other' });
});

it('adding a folder that is already in Pane names its project, even when both requests come at once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pane-project-create-'));
  try {
    // The folder is already a git repository.
    vi.spyOn(CommandRunner.prototype, 'execAsync').mockResolvedValue({ stdout: 'true', stderr: '' });
    const saved: Array<{ id: number; name: string; path: string }> = [];
    // SAFETY: The fixture provides each repository and process boundary used by projects:create.
    const services = {
      databaseService: {
        getProjectByPath: (path: string) => saved.find(project => project.path === path),
        createProject: (name: string, path: string) => {
          if (saved.some(project => project.path === path)) throw new Error('UNIQUE constraint failed: projects.path');
          const project = { id: saved.length + 1, name, path };
          saved.push(project);
          return project;
        },
        getAllProjects: () => saved,
      },
      sessionManager: { emit: () => true },
      worktreeManager: { getProjectMainBranch: async () => 'main' },
      configManager: { getConfig: () => ({}) },
    } as AppServices;
    // SAFETY: This registry test only needs IpcMain.handle for channel binding.
    const ipc = { handle: vi.fn() } as IpcMain;
    const registry = new PaneCommandRegistry();
    registerProjectHandlers(ipc, services, registry);
    const add = () => registry.invoke('projects:create', [{ name: 'Repo', path: root }]);

    const answers = await Promise.all([add(), add()]);
    expect(answers).toContainEqual(expect.objectContaining({ success: true }));
    expect(answers).toContainEqual(expect.objectContaining({ success: false, error: expect.stringContaining('is already in Pane as "Repo"') }));
    expect(saved).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

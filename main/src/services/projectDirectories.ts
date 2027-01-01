import fs from 'node:fs/promises';
import path from 'node:path';
import { PaneError } from '../../../shared/paneError';
import type { ProjectDirectory } from '../../../shared/types/projectDirectory';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import type { PaneCommandValue } from '../daemon/commandRegistry';
import type { DatabaseService } from '../database/database';
import type { Project } from '../database/models';
import { contains } from './fileSearch';
import { linuxToUNCPath, parseWSLPath, windowsPathToWSLMount, wslMountToWindowsPath } from '../utils/wslUtils';

const directoryList = boundary.array(boundary.object({ path: boundary.string, editable: boundary.optional(boundary.boolean) }));

function invalid(message: string): PaneError {
  return new PaneError('ERR_RUNPANE_REPO_SETTINGS_INVALID', message, 'Give each extra folder an absolute path and set editable to true only for folders the agent may change.');
}

function hostPath(folder: string, distro?: string | null): string {
  if (!distro || !folder.startsWith('/')) return folder;
  const mounted = wslMountToWindowsPath(folder);
  return mounted === folder ? linuxToUNCPath(folder, distro) : mounted;
}

async function identity(file: string): Promise<string> {
  const real = await fs.realpath(file).catch(() => file);
  return process.platform === 'win32' && !parseWSLPath(real) ? real.toLowerCase() : real;
}

async function managedPaths(database: DatabaseService): Promise<string[]> {
  const roots = database.managedWorktreePaths().map(({ folder, distro }) => hostPath(folder, distro));
  return [...roots, ...await Promise.all(roots.map(identity))];
}

/** Keep paths even when the disk or other machine is unavailable at save time. */
export async function projectDirectories(value: PaneCommandValue, project: Pick<Project, 'wsl_enabled' | 'wsl_distribution'>, database?: DatabaseService): Promise<ProjectDirectory[]> {
  if (value === null) return [];
  const entries = decodeOptionalBoundary(value, directoryList);
  if (!entries) throw invalid('extraDirectories must be an array of folders with a path and an optional editable boolean.');
  const directories = new Map<string, ProjectDirectory>();
  const paths = project.wsl_enabled ? path.posix : path;
  for (const entry of entries) {
    let folder = entry.path;
    // oxlint-disable-next-line no-control-regex -- these characters cannot be typed literally into a terminal
    if (!folder || /["\x00-\x1f\x7f-\x9f\u2028\u2029]/u.test(entry.path)) throw invalid('An extra folder path is empty or contains a quote or control character.');
    if (project.wsl_enabled) {
      const unc = parseWSLPath(folder);
      if (unc && unc.distro.toLowerCase() !== project.wsl_distribution?.toLowerCase()) throw invalid('Choose a folder in the project\'s WSL distribution.');
      folder = unc?.linuxPath ?? windowsPathToWSLMount(folder);
    }
    if (!paths.isAbsolute(folder) || (paths === path.win32 && !/^[a-z]:[\\/]/i.test(folder))) throw invalid('Extra folders need absolute paths.');
    folder = paths.resolve(folder);
    if (folder === paths.parse(folder).root) throw invalid('Choose a folder below the root of the drive.');
    if (paths === path.posix && folder.includes('\\')) throw invalid('Choose a folder without literal backslashes.');
    const key = paths === path.win32 ? folder.toLowerCase() : folder;
    const editable = entry.editable ?? false;
    const previous = directories.get(key);
    if (previous && previous.editable !== editable) throw invalid('The same extra folder has two different access levels.');
    for (const other of directories.values()) {
      if (other.editable !== editable && (contains(other.path, folder) || contains(folder, other.path))) {
        throw invalid('Overlapping extra folders must have the same access level.');
      }
    }
    if (!previous) directories.set(key, { path: folder, editable });
  }
  if (database && directories.size) {
    const roots = await managedPaths(database);
    for (const folder of directories.keys()) {
      const file = hostPath(folder, project.wsl_enabled ? project.wsl_distribution : null);
      const real = await identity(file);
      if (roots.some(root => contains(root, file) || contains(root, real))) {
        throw invalid('Pane can remove "' + folder + '" when it archives a worktree. Choose a folder outside managed worktrees.');
      }
    }
  }
  return [...directories.values()];
}

export function paneProject(database: DatabaseService, paneId: string): Project | undefined {
  const id = database.getSession(paneId)?.project_id;
  return id ? database.getProject(id) : undefined;
}

export interface AvailableDirectories {
  folders: ProjectDirectory[];
  warnings: string[];
}

/** Resolve on the machine starting the tab. The worktree and Session already have their own access rules. */
export async function availableDirectories(database: DatabaseService, project: Project | undefined, cwd: string, sessionFolder?: string): Promise<AvailableDirectories> {
  const folders: ProjectDirectory[] = [];
  const warnings: string[] = [];
  if (!project?.extra_directories?.length) return { folders, warnings };
  const local = (folder: string) => hostPath(folder, project.wsl_enabled ? project.wsl_distribution : null);
  const [worktree, session, roots] = await Promise.all([
    identity(local(cwd)), sessionFolder && identity(local(sessionFolder)), managedPaths(database),
  ]);
  const candidates = await Promise.all(project.extra_directories.map(async folder => ({
    folder, key: await identity(local(folder.path)),
    exists: await fs.stat(local(folder.path)).then(stat => stat.isDirectory(), () => false),
  })));
  const seen = new Set<string>();
  for (const { folder, key, exists } of candidates) {
    if (key === session || (key === worktree && folder.editable)) continue;
    if (!exists) {
      warnings.push('Pane skipped the missing or inaccessible extra folder "' + folder.path + '". Check its path in Project Settings.');
      continue;
    }
    if (roots.some(root => contains(root, key) || contains(root, local(folder.path)))) {
      warnings.push('Pane skipped "' + folder.path + '" because it is inside a managed worktree.');
      continue;
    }
    // A symlink may make two distinct saved paths overlap. Keep the more restrictive access.
    const overlaps = (other: string) => contains(key, other) || contains(other, key);
    if (!folder.editable && overlaps(worktree)) {
      warnings.push('Pane skipped "' + folder.path + '" because a read-only folder overlaps the working folder.');
      continue;
    }
    if (folder.editable && ((session && overlaps(session)) || candidates.some(other => !other.folder.editable && overlaps(other.key)))) {
      warnings.push('Pane skipped "' + folder.path + '" because it overlaps a read-only folder.');
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    folders.push(folder);
  }
  return { folders, warnings };
}

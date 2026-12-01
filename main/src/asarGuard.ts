import path from 'path';

/**
 * Keeps Electron from opening `.asar` files that are not Pane's own.
 *
 * Electron patches Node's `fs` so an `.asar` archive reads like a folder. To do
 * that it opens the archive the first time any call (`stat`, `lstat`,
 * `existsSync`, `realpath`, a recursive `readdir`...) names it, and keeps that
 * handle for the life of the process. On Windows an open file cannot be
 * deleted and no folder above it can be renamed, so one `stat` of
 * `node_modules/electron/dist/resources/default_app.asar` in a worktree made
 * that worktree impossible to remove until Pane quit: archive left the folder
 * behind with that one file in it.
 *
 * Pane only ever reads inside its own archive, which sits in
 * `process.resourcesPath`. This narrows Electron's "is this path inside an
 * archive?" test to that folder; every other `.asar` is then an ordinary file,
 * as it is in plain Node. Each thread has its own copy of the patch, so worker
 * threads that read worktrees install it too.
 *
 * `scripts/test-worktree-trash-electron.cjs` checks this against the real
 * Electron, because the hook (`electron_common_asar.splitPath`) is internal.
 */
export type AsarGuardState = 'installed' | 'not-electron' | 'unsupported';

/** Electron's answer to "is this path inside an archive?". */
interface AsarPathSplit {
  isAsar: boolean;
  asarPath?: string;
  filePath?: string;
}

/** The part of Electron's internal `electron_common_asar` binding the guard narrows. */
export interface AsarBinding {
  splitPath(candidate: string): AsarPathSplit;
}

/** Electron's loader for its internal bindings, which Node's types do not declare. */
interface ElectronInternals {
  _linkedBinding?: (name: 'electron_common_asar') => AsarBinding | undefined;
}

/** Wraps `binding.splitPath` so only paths inside `ownRoots` are treated as archives. */
export function narrowAsarSplitPath(binding: AsarBinding, ownRoots: readonly string[], platform: NodeJS.Platform = process.platform): void {
  const splitPath = binding.splitPath.bind(binding);
  const key = (value: string) => {
    const resolved = path.resolve(value);
    return platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const roots = ownRoots.map(key);
  binding.splitPath = candidate => {
    const candidateKey = key(candidate);
    const own = roots.some(root => candidateKey === root || candidateKey.startsWith(root + path.sep));
    return own ? splitPath(candidate) : { isAsar: false };
  };
}

let installed: AsarGuardState | undefined;

/** Installs the guard in this thread once; later calls report the same result. */
export function installAsarGuard(): AsarGuardState {
  installed ??= narrowThisThread();
  return installed;
}

function narrowThisThread(): AsarGuardState {
  if (!process.versions.electron) return 'not-electron';
  try {
    // SAFETY: Electron adds `_linkedBinding` to `process`; the binding's one member used here is checked before it is wrapped.
    const internals = process as NodeJS.Process & ElectronInternals;
    const binding = internals._linkedBinding?.('electron_common_asar');
    // A later Electron may drop or rename the hook: say so instead of throwing at startup.
    if (!binding?.splitPath || !process.resourcesPath) return 'unsupported';
    narrowAsarSplitPath(binding, [process.resourcesPath]);
    return 'installed';
  } catch {
    return 'unsupported';
  }
}

// Installed when this module first loads, in whichever thread loads it.
if (installAsarGuard() === 'unsupported') {
  console.warn('[AsarGuard] This Electron has no asar path hook; a worktree that holds an .asar file may stay locked until Pane quits.');
}

import { constants } from 'fs';
import { access } from 'fs/promises';
import path from 'path';
import { shellPathWhenReady } from './shellPath';
import { configuredAgent, type ConfiguredAgentId } from '../../../shared/agents';

export async function isAgentOnPath(id: ConfiguredAgentId): Promise<boolean> {
  const matches = await Promise.all(configuredAgent(id).executables.map(name => isOnPath(name)));
  return matches.some(Boolean);
}

/**
 * Whether `name` is an executable on the PATH terminal agent tabs use, checked without blocking
 * the main process (findExecutableInPath runs a shell per PATH folder).
 */
export async function isOnPath(name: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  // The same PATH the launcher's findExecutableInPath searches, on every platform.
  const folders = (await shellPathWhenReady()).split(path.delimiter).filter(Boolean);
  const names = platform === 'win32' ? [name, `${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];
  const candidates = folders.flatMap(folder => names.map(file => path.join(folder, file)));
  const results = await Promise.all(candidates.map(file => access(file, platform === 'win32' ? constants.F_OK : constants.X_OK).then(() => true, () => false)));
  return results.some(Boolean);
}

import { constants } from 'fs';
import { access, stat } from 'fs/promises';
import path from 'path';
import { shellPathWhenReady, windowsExecutableNames } from './shellPath';
import { configuredAgent, type ConfiguredAgentId } from '../../../shared/agents';

export async function isAgentOnPath(id: ConfiguredAgentId): Promise<boolean> {
  const matches = await Promise.all(configuredAgent(id).executables.map(name => isOnPath(name)));
  return matches.some(Boolean);
}

/** Check the terminal PATH without blocking the main process. */
export async function isOnPath(name: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  const folders = (await shellPathWhenReady()).split(path.delimiter).filter(Boolean);
  const names = platform === 'win32' ? windowsExecutableNames(name, process.env.PATHEXT) : [name];
  const candidates = folders.flatMap(folder => names.map(file => path.join(folder, file)));
  const results = await Promise.all(candidates.map(async file => {
    try {
      if (platform !== 'win32') await access(file, constants.X_OK);
      return (await stat(file)).isFile();
    } catch {
      return false;
    }
  }));
  return results.some(Boolean);
}

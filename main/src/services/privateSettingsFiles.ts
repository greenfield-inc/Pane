import fs from 'fs/promises';
import { constants } from 'fs';
import path from 'path';
import { decodeOptionalBoundary, boundary } from '../../../shared/validation/boundaryDecoder';

/** Pane's own settings file, a temporary copy of it from a save that never finished, and the MCP settings it writes for a Claude session (claudeCodeManager.ts). */
const HOLDS_KEYS = /^(?:config\.json(?:(?:\..+)?\.tmp)?|(?:pane|foozol)-(?:base-)?mcp-.+\.json)$/u;

/**
 * Makes the settings files in `dir` that can hold keys readable only by their owner. New ones are
 * created that way; earlier versions of Pane left them readable by other accounts. Runs at startup and
 * never stops it: a file that cannot be changed is logged and left. Windows has no such mode bits.
 */
export async function makeSettingsFilesPrivate(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  const names = await fs.readdir(dir).catch((): string[] => []);
  for (const name of names.filter((entry) => HOLDS_KEYS.test(entry))) {
    try {
      // O_NOFOLLOW refuses a link, and the mode is set on the open file, so nothing outside `dir` changes.
      // O_NONBLOCK keeps a named pipe from holding up startup.
      const file = await fs.open(path.join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (stat.isFile() && (stat.mode & 0o077) !== 0) await file.chmod(0o600);
      } finally {
        await file.close();
      }
    } catch (error) {
      const code = decodeOptionalBoundary(error, boundary.object({ code: boundary.string }))?.code;
      // A link, or a file deleted meanwhile.
      if (code === 'ELOOP' || code === 'ENOENT') continue;
      console.warn(`[Settings] Could not make ${name} readable only by its owner (${code ?? 'unknown error'}).`);
    }
  }
}

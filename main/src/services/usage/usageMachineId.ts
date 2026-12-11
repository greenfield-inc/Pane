import { execFile } from 'child_process';
import { createHash } from 'crypto';
import { readFile } from 'fs/promises';
import { homedir, hostname } from 'os';
import { promisify } from 'util';
import { windowsSystemProgram } from '../../utils/windowsProgram';

const execFileAsync = promisify(execFile);
const COMMAND_TIMEOUT_MS = 10_000;

async function commandMatch(file: string, args: string[], pattern: RegExp): Promise<string | undefined> {
  const { stdout } = await execFileAsync(file, args, { cwd: homedir(), timeout: COMMAND_TIMEOUT_MS, windowsHide: true });
  return pattern.exec(stdout)?.[1];
}

/** The id the operating system gives this computer, or undefined when it gives none. */
async function platformMachineId(): Promise<string | undefined> {
  try {
    const id = process.platform === 'darwin'
      ? await commandMatch('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], /"IOPlatformUUID"\s*=\s*"([^"]+)"/)
      : process.platform === 'win32'
        ? await commandMatch(windowsSystemProgram('reg.exe'),
          ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], /MachineGuid\s+REG_SZ\s+(\S+)/)
        : (await readFile('/etc/machine-id', 'utf8').catch(() => readFile('/var/lib/dbus/machine-id', 'utf8'))).trim();
    if (id) return id;
  } catch (error) {
    console.warn('[Usage] Could not read the machine id, using the hostname:', error);
  }
  return undefined;
}

/** The 64-character hex id of one home folder on one computer. Hashed, so neither can be read from it. */
export function hashUsageMachineId(platformId: string, home: string): string {
  return createHash('sha256').update(`pane-usage-machine-v1:${platformId}:${home}`).digest('hex');
}

/** The leaderboard secret of one home folder on one computer: unguessable without the computer's own id. */
export function hashLeaderboardSecret(platformId: string, home: string): string {
  return createHash('sha256').update(`pane-leaderboard-secret-v1:${platformId}:${home}`).digest('hex');
}

export interface UsageMachineIdentity {
  machineId: string;
  /** Undefined when the computer has no id of its own and the hostname stands in. */
  submitSecret?: string;
}

let identity: Promise<UsageMachineIdentity> | undefined;

/**
 * Names the transcripts this Pane reads, so the leaderboard counts them once:
 * every Pane install that reads this home folder gets the same id and secret,
 * and another computer or user gets different ones. A hostname is public, so
 * no secret is derived from it.
 */
export function getUsageMachineIdentity(): Promise<UsageMachineIdentity> {
  identity ??= platformMachineId().then(platformId => {
    const home = homedir();
    if (!platformId) return { machineId: hashUsageMachineId(hostname(), home) };
    return { machineId: hashUsageMachineId(platformId, home), submitSecret: hashLeaderboardSecret(platformId, home) };
  });
  return identity;
}

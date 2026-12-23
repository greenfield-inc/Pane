import { execFile, spawn } from 'child_process';
import { powerMonitor, systemPreferences } from 'electron';
import { existsSync } from 'fs';
import path from 'path';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import type { RemoteScreenPermissions } from '../../../../shared/types/remoteScreen';
import { openSystemSettings } from '../../utils/openExternalUrl';
import { screenHelperLineSchema, type ScreenHelper, type ScreenHelperEvents, type ScreenPlatform } from './remoteScreenHost';

const EXE = 'pane-screen';
const SETTINGS = {
  screenRecording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
} satisfies Record<keyof RemoteScreenPermissions, string>;
const permissionsSchema = boundary.object({ screenRecording: boundary.boolean, accessibility: boundary.boolean });
/** Seconds without input after which nobody is taken to be at the Mac. */
const AWAY_SECONDS = 60;

/**
 * The `pane-screen` helper: `PANE_SCREEN_BIN`, the copy packaged in the app's resources, or a
 * development build at `screen-helper/.build/<arch>` (`node scripts/build-pane-screen.js`).
 */
function findPaneScreen(env: NodeJS.ProcessEnv = process.env): string | null {
  if (process.platform !== 'darwin') return null;
  if (env.PANE_SCREEN_BIN) return existsSync(env.PANE_SCREEN_BIN) ? env.PANE_SCREEN_BIN : null;
  const { resourcesPath } = decodeBoundary(process, boundary.object({ resourcesPath: boundary.optional(boundary.string) }));
  if (resourcesPath && existsSync(path.join(resourcesPath, EXE))) return path.join(resourcesPath, EXE);
  for (let dir = __dirname, depth = 0; depth < 8; dir = path.dirname(dir), depth += 1) {
    const candidate = path.join(dir, 'screen-helper', '.build', process.arch, EXE);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** The Mac: the helper films and types; Electron reads idle time and opens System Settings. */
export function macScreenPlatform(log: (line: string) => void): ScreenPlatform {
  const bin = () => findPaneScreen();
  return {
    supported: () => bin() !== null,
    // Read by a new helper each time: a running Pane may keep the answer it had at launch.
    permissions: () => new Promise((resolve) => {
      const helper = bin();
      if (!helper) return resolve({ screenRecording: false, accessibility: false });
      execFile(helper, ['check'], { timeout: 5_000 }, (error, stdout) => {
        let permissions: RemoteScreenPermissions | undefined;
        try {
          permissions = decodeOptionalBoundary(JSON.parse(stdout), permissionsSchema);
        } catch {
          // Reported below.
        }
        if (error || !permissions) log(`[Remote screen] Couldn't read the Mac's switches: ${error?.message ?? stdout}`);
        resolve(permissions ?? { screenRecording: false, accessibility: false });
      });
    }),
    turnOn: (kind) => {
      const helper = bin();
      if (kind === 'screenRecording' && helper) execFile(helper, ['request-screen'], { timeout: 60_000 }, () => undefined);
      if (kind === 'accessibility') systemPreferences.isTrustedAccessibilityClient(true);
      openSystemSettings(SETTINGS[kind]).catch(() => log("[Remote screen] Couldn't open System Settings."));
    },
    away: () => powerMonitor.getSystemIdleState(AWAY_SECONDS) !== 'active',
    startHelper: (events) => startHelper(bin(), events, log),
  };
}

function startHelper(bin: string | null, events: ScreenHelperEvents, log: (line: string) => void): ScreenHelper {
  if (!bin) {
    queueMicrotask(events.onExit);
    return { send: () => undefined, stop: () => undefined };
  }
  const child = spawn(bin, ['serve'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stopped = false;
  let pending: Buffer = Buffer.alloc(0);
  child.stdout.on('data', (chunk: Buffer) => {
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    // Frames: [type u8][length u32 LE][payload]; 1 is a JSON line, 2 a picture.
    while (pending.length >= 5) {
      const length = pending.readUInt32LE(1);
      if (pending.length < 5 + length) break;
      const type = pending[0];
      const payload = pending.subarray(5, 5 + length);
      pending = pending.subarray(5 + length);
      if (type === 2) events.onPicture(Buffer.from(payload));
      else if (type === 1) {
        let line;
        try {
          line = decodeOptionalBoundary(JSON.parse(payload.toString('utf8')), screenHelperLineSchema);
        } catch {
          // Reported below.
        }
        if (line) events.onLine(line);
        else log('[Remote screen] The helper printed a line Pane does not know.');
      }
    }
  });
  child.stderr.on('data', (chunk: Buffer) => log(`[Remote screen] ${chunk.toString('utf8').trim()}`));
  child.on('error', (error) => log(`[Remote screen] The helper couldn't start: ${error.message}`));
  child.on('exit', () => {
    if (!stopped) events.onExit();
  });
  child.stdin.on('error', () => undefined);
  return {
    send: (command) => {
      if (!stopped && child.stdin.writable) child.stdin.write(`${JSON.stringify(command)}\n`);
    },
    // Its stdin closing ends it; a helper that hangs is killed.
    stop: () => {
      if (stopped) return;
      stopped = true;
      child.stdin.end();
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 2_000).unref();
    },
  };
}

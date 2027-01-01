import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/**
 * Whether this desktop shows tray icons. macOS and Windows always do. A Linux desktop does only when
 * something hosts them, which GNOME needs an extension for; Electron reports nothing, so Pane asks
 * the session bus. Without `dbus-send` or an answer, Pane assumes there is no tray.
 */
export async function hasTray(): Promise<boolean> {
  if (process.platform !== 'linux') return true;
  try {
    const { stdout } = await execFileAsync('dbus-send', [
      '--session', '--print-reply=literal', '--reply-timeout=1000', '--dest=org.kde.StatusNotifierWatcher', '/StatusNotifierWatcher',
      'org.freedesktop.DBus.Properties.Get', 'string:org.kde.StatusNotifierWatcher', 'string:IsStatusNotifierHostRegistered',
    ], { encoding: 'utf8', timeout: 2_000 });
    return /boolean true/u.test(stdout);
  } catch {
    return false;
  }
}

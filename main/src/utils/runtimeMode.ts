import { statSync } from 'fs';

const HEADLESS_DAEMON_ARGS = new Set([
  '--daemon-headless',
  '--headless-daemon',
]);

const REMOTE_SETUP_ARGS = new Set([
  '--remote-setup',
  '--setup-remote',
]);

export function hasHeadlessDaemonLaunchArg(args = process.argv): boolean {
  return args.some((arg) => HEADLESS_DAEMON_ARGS.has(arg));
}

export function hasRemoteSetupLaunchArg(args = process.argv): boolean {
  return args.some((arg) => REMOTE_SETUP_ARGS.has(arg));
}

export function hasVersionQueryArg(args = process.argv): boolean {
  return args.includes('--version');
}

/**
 * `Pane <script.js> …`: Pane's MCP registration (or the runpane shim) started without
 * ELECTRON_RUN_AS_NODE=1, which some clients drop. Returns the script and its arguments.
 * The script must be an existing file: a pane:// link whose text ends in `.js` is a link.
 */
export function scriptLaunchArgs(args = process.argv): string[] | null {
  const script = args[1] ?? '';
  return /\.[cm]?js$/i.test(script) && !script.includes('://') && isFile(script) ? args.slice(1) : null;
}

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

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
 */
export function scriptLaunchArgs(args = process.argv): string[] | null {
  return /\.[cm]?js$/i.test(args[1] ?? '') ? args.slice(1) : null;
}

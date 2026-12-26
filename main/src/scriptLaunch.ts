// Pane's MCP registration on Windows and WSL, and on macOS and Linux before it moved to the runpane
// shim, runs `Pane <cli.js> mcp` with ELECTRON_RUN_AS_NODE=1. A client that drops that variable
// reaches the app instead: it opened a window over the person's work and, when Pane was already
// open, raised it through second-instance. Run the script as Node, as the registration meant, and
// exit before the app takes the single-instance lock or opens a window.
import { spawnSync } from 'child_process';
import { app } from 'electron';
import { scriptLaunchArgs } from './utils/runtimeMode';

const scriptArgs = app.isPackaged ? scriptLaunchArgs() : null;
if (scriptArgs) {
  // macOS has already registered this process as an app, so it would sit in the Dock, bouncing,
  // for as long as the server runs.
  app.dock?.hide();
  const result = spawnSync(process.execPath, scriptArgs, { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  process.exit(result.status ?? 1);
}

import { describe, expect, it } from 'vitest';
import { hasHeadlessDaemonLaunchArg, hasRemoteSetupLaunchArg, hasVersionQueryArg, scriptLaunchArgs } from './runtimeMode';

describe('hasHeadlessDaemonLaunchArg', () => {
  it('detects the primary headless daemon flag', () => {
    expect(hasHeadlessDaemonLaunchArg(['--daemon-headless'])).toBe(true);
  });

  it('accepts the legacy alias', () => {
    expect(hasHeadlessDaemonLaunchArg(['--headless-daemon'])).toBe(true);
  });

  it('ignores unrelated args', () => {
    expect(hasHeadlessDaemonLaunchArg(['--pane-dir', '/tmp/pane'])).toBe(false);
  });
});

describe('hasRemoteSetupLaunchArg', () => {
  it('detects remote setup when packaged Electron places user args at argv index 1', () => {
    expect(hasRemoteSetupLaunchArg(['Pane.exe', '--remote-setup', '--print-only'])).toBe(true);
  });

  it('accepts the legacy setup alias', () => {
    expect(hasRemoteSetupLaunchArg(['Pane.exe', '--setup-remote'])).toBe(true);
  });

  it('routes the internal repair through the existing remote setup launch mode', () => {
    expect(hasRemoteSetupLaunchArg([
      'pane',
      '--remote-setup',
      '--remote-repair-service',
      '--pane-dir',
      '/tmp/.pane_remote',
    ])).toBe(true);
  });
});

describe('hasVersionQueryArg', () => {
  it('detects the version query runpane doctor sends to the installed app', () => {
    expect(hasVersionQueryArg(['/home/user/.local/bin/pane', '--version'])).toBe(true);
  });

  it('ignores normal and headless daemon launches', () => {
    expect(hasVersionQueryArg(['pane', '--daemon-headless', '--pane-dir', '/tmp/pane'])).toBe(false);
  });
});

describe('scriptLaunchArgs', () => {
  it("returns the script and its arguments for Pane's MCP command started without ELECTRON_RUN_AS_NODE", () => {
    expect(scriptLaunchArgs([
      '/Applications/Pane.app/Contents/MacOS/Pane',
      '/Users/me/.pane/mcp/runpane/dist/cli.js',
      'mcp',
      '--toolsets',
      'core,browser',
    ])).toEqual(['/Users/me/.pane/mcp/runpane/dist/cli.js', 'mcp', '--toolsets', 'core,browser']);
  });

  it('accepts the .cjs and .mjs scripts Pane ships on Windows and Linux', () => {
    expect(scriptLaunchArgs(['C:\\Pane\\Pane.exe', 'C:\\Users\\me\\.pane\\bin\\runpane.cjs', 'doctor'])).toEqual(['C:\\Users\\me\\.pane\\bin\\runpane.cjs', 'doctor']);
    expect(scriptLaunchArgs(['/opt/Pane/pane', '/home/me/tool.mjs'])).toEqual(['/home/me/tool.mjs']);
  });

  it('leaves app launches alone: none, a pane:// link, switches, or a script named later', () => {
    expect(scriptLaunchArgs(['/Applications/Pane.app/Contents/MacOS/Pane'])).toBeNull();
    expect(scriptLaunchArgs(['Pane.exe', 'pane://open?pane=abc'])).toBeNull();
    expect(scriptLaunchArgs(['pane', '--user-data-dir=/tmp/ud'])).toBeNull();
    expect(scriptLaunchArgs(['pane', '--pane-dir', '/tmp/x.js'])).toBeNull();
  });
});

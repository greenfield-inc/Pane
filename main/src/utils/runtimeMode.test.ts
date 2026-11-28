import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
  let dir: string;
  const script = (name: string) => { const file = join(dir, name); writeFileSync(file, ''); return file; };
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'pane-script-launch-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it("returns the script and its arguments for Pane's MCP command started without ELECTRON_RUN_AS_NODE", () => {
    const cli = script('cli.js');
    expect(scriptLaunchArgs(['/Applications/Pane.app/Contents/MacOS/Pane', cli, 'mcp', '--toolsets', 'core,browser']))
      .toEqual([cli, 'mcp', '--toolsets', 'core,browser']);
  });

  it('accepts the .cjs and .mjs scripts Pane ships on Windows and Linux', () => {
    const cjs = script('runpane.cjs');
    const mjs = script('tool.mjs');
    expect(scriptLaunchArgs(['Pane.exe', cjs, 'doctor'])).toEqual([cjs, 'doctor']);
    expect(scriptLaunchArgs(['/opt/Pane/pane', mjs])).toEqual([mjs]);
  });

  it('leaves app launches alone: none, a pane:// link, switches, or a script named later', () => {
    expect(scriptLaunchArgs(['/Applications/Pane.app/Contents/MacOS/Pane'])).toBeNull();
    expect(scriptLaunchArgs(['Pane.exe', 'pane://open?pane=abc'])).toBeNull();
    expect(scriptLaunchArgs(['pane', '--user-data-dir=/tmp/ud'])).toBeNull();
    expect(scriptLaunchArgs(['pane', '--pane-dir', script('x.js')])).toBeNull();
  });

  it('opens a pane://new link whose prompt ends in a script name, as Windows and Linux pass it in argv', () => {
    expect(scriptLaunchArgs(['Pane.exe', 'pane://new?repo=app&prompt=fix%20index.js'])).toBeNull();
    expect(scriptLaunchArgs(['/opt/Pane/pane', 'pane://new?repo=app&prompt=update build.mjs'])).toBeNull();
  });

  it('leaves a .js path that is not an existing file to the app', () => {
    expect(scriptLaunchArgs(['pane', join(dir, 'missing.js')])).toBeNull();
  });
});

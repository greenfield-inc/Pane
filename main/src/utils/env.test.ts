import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  dropAppImageLaunchEnv,
  getAppExecutablePath,
  getClaudeConfigDir,
  getCodexHomeDir,
  getUpdateServerUrl,
  getViteDevPort,
  hasPaneDirEnvOverride,
  isOsIntegrationDisabled,
  isTailscaleDisabled,
  isTestUpdatesEnabled,
  resolvePaneDirEnv,
  withoutAppImageRuntimeEnv,
} from './env';

describe('resolvePaneDirEnv', () => {
  it('prefers PANE_DIR over the legacy FOOZOL_DIR', () => {
    expect(resolvePaneDirEnv({ PANE_DIR: '/data/pane', FOOZOL_DIR: '/data/foozol' })).toBe('/data/pane');
  });

  it('falls back to FOOZOL_DIR when PANE_DIR is unset, empty or blank', () => {
    expect(resolvePaneDirEnv({ FOOZOL_DIR: '/data/foozol' })).toBe('/data/foozol');
    expect(resolvePaneDirEnv({ PANE_DIR: '', FOOZOL_DIR: '/data/foozol' })).toBe('/data/foozol');
    expect(resolvePaneDirEnv({ PANE_DIR: '   ', FOOZOL_DIR: '/data/foozol' })).toBe('/data/foozol');
  });

  it('trims the value', () => {
    expect(resolvePaneDirEnv({ PANE_DIR: ' /data/pane ' })).toBe('/data/pane');
  });

  it('is undefined when neither names a directory', () => {
    expect(resolvePaneDirEnv({})).toBeUndefined();
    expect(resolvePaneDirEnv({ PANE_DIR: '', FOOZOL_DIR: ' ' })).toBeUndefined();
  });
});

describe('hasPaneDirEnvOverride', () => {
  it('is true only when a directory is named', () => {
    expect(hasPaneDirEnvOverride({ FOOZOL_DIR: '/data/foozol' })).toBe(true);
    expect(hasPaneDirEnvOverride({ PANE_DIR: '' })).toBe(false);
    expect(hasPaneDirEnvOverride({})).toBe(false);
  });
});

describe('isTestUpdatesEnabled', () => {
  it('is on only for the exact value true', () => {
    expect(isTestUpdatesEnabled({ TEST_UPDATES: 'true' })).toBe(true);
    expect(isTestUpdatesEnabled({ TEST_UPDATES: 'false' })).toBe(false);
    expect(isTestUpdatesEnabled({ TEST_UPDATES: '1' })).toBe(false);
    expect(isTestUpdatesEnabled({ TEST_UPDATES: '' })).toBe(false);
    expect(isTestUpdatesEnabled({})).toBe(false);
  });
});

describe('getUpdateServerUrl', () => {
  it('uses UPDATE_SERVER_URL, else the local test server', () => {
    expect(getUpdateServerUrl({ UPDATE_SERVER_URL: ' http://updates.test:9000 ' })).toBe('http://updates.test:9000');
    expect(getUpdateServerUrl({ UPDATE_SERVER_URL: '' })).toBe('http://localhost:8080');
    expect(getUpdateServerUrl({})).toBe('http://localhost:8080');
  });
});

describe('opt-out switches', () => {
  it('turn off OS integration only for 1', () => {
    expect(isOsIntegrationDisabled({ PANE_DISABLE_OS_INTEGRATION: '1' })).toBe(true);
    expect(isOsIntegrationDisabled({ PANE_DISABLE_OS_INTEGRATION: 'true' })).toBe(false);
    expect(isOsIntegrationDisabled({})).toBe(false);
  });

  it('turn off Tailscale only for 1', () => {
    expect(isTailscaleDisabled({ PANE_DISABLE_TAILSCALE: '1' })).toBe(true);
    expect(isTailscaleDisabled({ PANE_DISABLE_TAILSCALE: '0' })).toBe(false);
    expect(isTailscaleDisabled({})).toBe(false);
  });
});

describe('agent config directories', () => {
  it('use CLAUDE_CONFIG_DIR, else ~/.claude', () => {
    expect(getClaudeConfigDir({ CLAUDE_CONFIG_DIR: ' /cfg/claude ' })).toBe('/cfg/claude');
    expect(getClaudeConfigDir({ CLAUDE_CONFIG_DIR: '' })).toBe(path.join(os.homedir(), '.claude'));
    expect(getClaudeConfigDir({})).toBe(path.join(os.homedir(), '.claude'));
  });

  it('use CODEX_HOME, else ~/.codex', () => {
    expect(getCodexHomeDir({ CODEX_HOME: '/cfg/codex' })).toBe('/cfg/codex');
    expect(getCodexHomeDir({ CODEX_HOME: '  ' })).toBe(path.join(os.homedir(), '.codex'));
    expect(getCodexHomeDir({})).toBe(path.join(os.homedir(), '.codex'));
  });
});

describe('getAppExecutablePath', () => {
  it('uses APPIMAGE, else the fallback', () => {
    expect(getAppExecutablePath('/opt/pane/pane', { APPIMAGE: '/home/me/Pane.AppImage' })).toBe('/home/me/Pane.AppImage');
    expect(getAppExecutablePath('/opt/pane/pane', { APPIMAGE: '' })).toBe('/opt/pane/pane');
    expect(getAppExecutablePath('/opt/pane/pane', {})).toBe('/opt/pane/pane');
  });

  it('falls back to this process', () => {
    expect(getAppExecutablePath(undefined, {})).toBe(process.execPath);
  });
});

describe('getViteDevPort', () => {
  it('prefers VITE_PORT, then PORT, then 4521', () => {
    expect(getViteDevPort({ VITE_PORT: '5001', PORT: '5002' })).toBe('5001');
    expect(getViteDevPort({ VITE_PORT: '', PORT: '5002' })).toBe('5002');
    expect(getViteDevPort({})).toBe('4521');
  });
});

const APPIMAGE_LAUNCH = {
  APPIMAGE: '/home/me/Pane.AppImage',
  APPDIR: '/tmp/.mount_PaneAb12',
  ARGV0: '/home/me/Pane.AppImage',
  OWD: '/home/me/code',
  PATH: '/usr/bin',
};

describe('withoutAppImageRuntimeEnv', () => {
  it('drops the AppImage runtime variables when Pane runs as an AppImage', () => {
    expect(withoutAppImageRuntimeEnv(APPIMAGE_LAUNCH)).toEqual({ PATH: '/usr/bin' });
  });

  it('keeps variables with those names when Pane is not an AppImage', () => {
    const env = { APPDIR: '/srv/app', ARGV0: 'mytool', OWD: '/home/me', PATH: '/usr/bin' };
    expect(withoutAppImageRuntimeEnv(env)).toEqual(env);
    expect(withoutAppImageRuntimeEnv({ ...env, APPIMAGE: '' })).toEqual({ ...env, APPIMAGE: '' });
  });

  it('returns a copy and leaves its input alone', () => {
    const env = { ...APPIMAGE_LAUNCH };
    expect(withoutAppImageRuntimeEnv(env)).not.toBe(env);
    expect(env).toEqual(APPIMAGE_LAUNCH);
  });
});

describe('dropAppImageLaunchEnv', () => {
  it('removes ARGV0, APPDIR and OWD in place but keeps APPIMAGE for the updater', () => {
    const env: NodeJS.ProcessEnv = { ...APPIMAGE_LAUNCH };
    dropAppImageLaunchEnv(env);
    expect(env).toEqual({ APPIMAGE: '/home/me/Pane.AppImage', PATH: '/usr/bin' });
  });

  it('changes nothing when Pane is not an AppImage', () => {
    const env: NodeJS.ProcessEnv = { APPDIR: '/srv/app', ARGV0: 'mytool', OWD: '/home/me' };
    dropAppImageLaunchEnv(env);
    expect(env).toEqual({ APPDIR: '/srv/app', ARGV0: 'mytool', OWD: '/home/me' });
  });
});

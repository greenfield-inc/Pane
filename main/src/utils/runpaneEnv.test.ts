import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getPaneOrchestrationSessionId,
  getPanePanelId,
  getPaneSessionId,
  hasPaneDirEnv,
  isOsIntegrationDisabled,
  resolvePaneDir,
} from '../../../packages/runpane/src/env';

describe('runpane resolvePaneDir', () => {
  const env = { PANE_DIR: '/data/pane', FOOZOL_DIR: '/data/foozol' };

  it('prefers the explicit directory, then PANE_DIR, then FOOZOL_DIR, then ~/.pane', () => {
    expect(resolvePaneDir('/explicit', env)).toBe('/explicit');
    expect(resolvePaneDir(undefined, env)).toBe('/data/pane');
    expect(resolvePaneDir(undefined, { FOOZOL_DIR: '/data/foozol' })).toBe('/data/foozol');
    expect(resolvePaneDir(undefined, {})).toBe(path.join(os.homedir(), '.pane'));
  });

  it('skips empty and blank values at every step', () => {
    expect(resolvePaneDir('', env)).toBe('/data/pane');
    expect(resolvePaneDir('  ', { PANE_DIR: '', FOOZOL_DIR: '/data/foozol' })).toBe('/data/foozol');
    expect(resolvePaneDir(undefined, { PANE_DIR: '', FOOZOL_DIR: ' ' })).toBe(path.join(os.homedir(), '.pane'));
  });

  it('trims the value', () => {
    expect(resolvePaneDir(undefined, { PANE_DIR: ' /data/pane ' })).toBe('/data/pane');
  });
});

describe('runpane hasPaneDirEnv', () => {
  it('is true only when the environment names a directory', () => {
    expect(hasPaneDirEnv({ PANE_DIR: '/data/pane' })).toBe(true);
    expect(hasPaneDirEnv({ FOOZOL_DIR: '/data/foozol' })).toBe(true);
    expect(hasPaneDirEnv({ PANE_DIR: '', FOOZOL_DIR: ' ' })).toBe(false);
    expect(hasPaneDirEnv({})).toBe(false);
  });
});

describe('runpane caller ids', () => {
  it('are trimmed, and undefined when empty', () => {
    expect(getPanePanelId({ PANE_PANEL_ID: ' panel-1 ' })).toBe('panel-1');
    expect(getPanePanelId({ PANE_PANEL_ID: ' ' })).toBeUndefined();
    expect(getPaneSessionId({ PANE_SESSION_ID: 'pane-1' })).toBe('pane-1');
    expect(getPaneSessionId({})).toBeUndefined();
    expect(getPaneOrchestrationSessionId({ PANE_ORCHESTRATION_SESSION_ID: 'session-1' })).toBe('session-1');
    expect(getPaneOrchestrationSessionId({ PANE_ORCHESTRATION_SESSION_ID: '' })).toBeUndefined();
  });
});

describe('runpane isOsIntegrationDisabled', () => {
  it('is true only for 1', () => {
    expect(isOsIntegrationDisabled({ PANE_DISABLE_OS_INTEGRATION: '1' })).toBe(true);
    expect(isOsIntegrationDisabled({ PANE_DISABLE_OS_INTEGRATION: 'true' })).toBe(false);
    expect(isOsIntegrationDisabled({})).toBe(false);
  });
});

import { EventEmitter } from 'events';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { ConfigManager } from '../services/configManager';
import type { AppConfig } from '../../../shared/types/config';
import { SESSION_GROUPS_CHANGED_EVENT } from '../../../shared/types/sessionGroups';
import { registerSessionGroupHandlers } from './sessionGroups';

describe('the Session Groups switch on the host (D-673)', () => {
  const previousPaneDir = process.env.PANE_DIR;
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-session-groups-switch-'));
    process.env.PANE_DIR = root;
  });
  afterEach(async () => {
    resetPaneRuntimeForTests();
    if (previousPaneDir === undefined) delete process.env.PANE_DIR;
    else process.env.PANE_DIR = previousPaneDir;
    await fs.rm(root, { recursive: true, force: true });
  });

  it('tells the phone whether groups are on, keeps groups while off, and tells it again each time the switch flips', async () => {
    const events: string[] = [];
    setPaneRuntime({ eventSink: { send: channel => { events.push(channel); } }, getConfigManager: () => new ConfigManager(), getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map() });
    let config: Partial<AppConfig> = {};
    const configManager = Object.assign(new EventEmitter(), { getConfig: () => config });
    const update = (next: typeof config) => { config = next; configManager.emit('config-updated', next); };
    const registry = new PaneCommandRegistry();
    // SAFETY: the handlers read only services.configManager (getConfig and config-updated), and ipcMain only for handle, both given here.
    registerSessionGroupHandlers({ handle: () => undefined } as never, { configManager } as never, registry);

    expect(await registry.invoke('session-groups:enabled', [])).toEqual({ success: true, data: false });
    await registry.invoke('session-groups:create', [{ name: 'Platform' }]);
    expect(await registry.invoke('session-groups:list', [])).toMatchObject({ success: true, data: [{ name: 'Platform' }] });
    events.length = 0;

    update({ sessionGroupsEnabled: true });
    expect(await registry.invoke('session-groups:enabled', [])).toEqual({ success: true, data: true });
    update({ sessionGroupsEnabled: true, theme: 'dark' });
    update({ theme: 'dark' });
    expect(events).toEqual([SESSION_GROUPS_CHANGED_EVENT, SESSION_GROUPS_CHANGED_EVENT]);
    expect(await registry.invoke('session-groups:list', [])).toMatchObject({ success: true, data: [{ name: 'Platform' }] });
  });
});

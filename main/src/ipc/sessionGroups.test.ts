import { EventEmitter } from 'events';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { ConfigManager } from '../services/configManager';
import type { AppConfig } from '../../../shared/types/config';
import { SESSION_GROUPS_CHANGED_EVENT } from '../../../shared/types/sessionGroups';
import { SessionGroupStore } from '../services/sessionGroups';
import { PaneCloudAskError } from '../services/paneCloud/paneCloud';
import type { PaneCloudAsk } from '../../../shared/types/paneCloud';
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

  it('refuses an SVG too large to be read back after a restart, and keeps the group as it was', async () => {
    const registry = new PaneCommandRegistry();
    const configManager = Object.assign(new EventEmitter(), { getConfig: () => ({}) });
    setPaneRuntime({ eventSink: { send: () => undefined }, getConfigManager: () => new ConfigManager(), getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map() });
    // SAFETY: as above.
    registerSessionGroupHandlers({ handle: () => undefined } as never, { configManager } as never, registry);
    const svg = (bytes: number) => ({ kind: 'image', dataUrl: `data:image/svg+xml;base64,${Buffer.alloc(bytes, ' ').toString('base64')}` });
    await registry.invoke('session-groups:create', [{ name: 'Storefront', instructions: 'Ship small.' }]);

    expect(await registry.invoke('session-groups:update', [{ group: 'Storefront' }, { icon: svg(450 * 1024) }])).toMatchObject({ success: false, code: 'ERR_GROUP_ICON_TOO_LARGE' });
    expect(await registry.invoke('session-groups:update', [{ group: 'Storefront' }, { icon: svg(400 * 1024) }])).toMatchObject({ success: true });
    // What a restart reads.
    expect(new SessionGroupStore(path.join(root, 'session-groups.json')).list()).toMatchObject([{ name: 'Storefront', icon: { kind: 'image' }, instructions: 'Ship small.' }]);
  });

  it('moves nothing and deletes nothing that starts saving to Pane Cloud until the person said yes, whoever asks', async () => {
    const registry = new PaneCommandRegistry();
    const configManager = Object.assign(new EventEmitter(), { getConfig: () => ({}) });
    setPaneRuntime({ eventSink: { send: () => undefined }, getConfigManager: () => new ConfigManager(), getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map() });
    const orchestrationSessionManager = { get: async ({ sessionId }: { sessionId: string }) => ({ id: sessionId }), assignGroup: vi.fn(async (ids: string[]) => ids), clearGroup: vi.fn(async () => []) };
    const question = { organization: 'acme', sessions: [{ id: 'cards', name: 'Holiday card photos' }] };
    const unlessSaid = (yes: readonly PaneCloudAsk[] | undefined) => {
      if (!yes?.length) throw new PaneCloudAskError(question);
      expect(yes).toEqual([question]);
      return [{ id: 'cards', to: 'acme' }];
    };
    const answered: string[] = [];
    // SAFETY: the handlers read only these members of the services, and ipcMain only for handle.
    registerSessionGroupHandlers({ handle: () => undefined } as never, { configManager, orchestrationSessionManager } as never, registry, () => ({
      ruleForNewGroup: () => ({ to: 'acme', at: 1 }),
      refuseUnaskedMove: (_ids, _group, yes) => unlessSaid(yes),
      refuseUnaskedDelete: (_group, yes) => unlessSaid(yes),
      answer: (sessions, yes) => { answered.push(...sessions.map(({ id, to }) => `${id} ${to} ${yes}`)); },
    }));
    expect(await registry.invoke('session-groups:create', [{ name: 'Storefront' }])).toMatchObject({ data: { save: { to: 'acme' } } });
    const refused = { success: false, code: 'ERR_PANE_CLOUD_ASK', ask: question };
    expect(await registry.invoke('session-groups:assign', [{ sessionIds: ['cards'], group: 'Storefront' }])).toMatchObject(refused);
    expect(await registry.invoke('session-groups:delete', [{ group: 'Storefront' }])).toMatchObject(refused);
    expect(orchestrationSessionManager.assignGroup).not.toHaveBeenCalled();
    expect(await registry.invoke('session-groups:list', [])).toMatchObject({ data: [{ name: 'Storefront' }] });
    expect(await registry.invoke('session-groups:assign', [{ sessionIds: ['cards'], group: 'Storefront', yes: [question] }])).toMatchObject({ success: true, data: { sessionIds: ['cards'] } });
    expect(await registry.invoke('session-groups:delete', [{ group: 'Storefront', yes: [question] }])).toMatchObject({ success: true });
    expect(answered).toEqual(['cards acme true', 'cards acme true']);
    // A yes counts only from the owner's window, not from an agent's tab, runpane, a phone or a teammate.
    await registry.invoke('session-groups:create', [{ name: 'Clinic' }]);
    const request = [{ sessionIds: ['cards'], group: 'Clinic', yes: [question] }];
    const signal = new AbortController().signal;
    expect(await registry.invokeConnected('session-groups:assign', request, signal, { paneId: 'p', panelId: 't' })).toMatchObject(refused);
    expect(await registry.invokeConnected('session-groups:assign', request, signal)).toMatchObject(refused);
    expect(await registry.invokeRemote('session-groups:assign', request)).toMatchObject(refused);
    expect(await registry.invokeRemote('session-groups:assign', request, { teammate: 'omar@example.com' })).toMatchObject(refused);
    expect(await registry.invokeRemote('session-groups:assign', request, { owner: 'own' })).toMatchObject({ success: true });
  });
});

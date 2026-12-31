import { EventEmitter } from 'events';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { BrowserWindow, session } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultRemoteDaemonConfig, type RemoteDaemonConfig, type RemotePaneConnectionProfile } from '../../../../shared/types/remoteDaemon';
import type { ToolPanel } from '../../../../shared/types/panels';

import { remotePaneClientController as controller } from './remotePaneClient';
import { prepareRemoteBrowserFiles } from './remoteBrowserFiles';
import { readBrowserPanelFile } from '../../services/browserPanelFiles';
import { PaneCommandRegistry } from '../commandRegistry';
import { PaneRemoteHttpApiServer } from '../httpApiServer';
import { hashRemoteDaemonToken } from '../auth';

type FileHandler = (request: Request) => Promise<Response>;
/** The file handler of each session, by partition. */
const handlers = new Map<string, FileHandler>();
const send = vi.fn();

const NOT_CONNECTED = "Not connected to Studio, so this page didn't load.\n\nIt reloads by itself once Studio is connected again.";

class ConfigStub extends EventEmitter {
  constructor(private remoteDaemon: RemoteDaemonConfig) { super(); }
  getConfig() { return { remoteDaemon: this.remoteDaemon }; }
  async updateConfigWith() { return this.getConfig(); }
  set(remoteDaemon: RemoteDaemonConfig) { this.remoteDaemon = remoteDaemon; this.emit('config-updated'); }
}

function profile(id: string, label: string, baseUrl: string): RemotePaneConnectionProfile {
  return { id, label, baseUrl, token: 'test-only-token', transport: 'http+sse', tailnetMachine: id, tailnetDomain: 'example.ts.net' };
}

let folder: string;
let pageUrl: string;
let panels: Map<string, ToolPanel>;
let host: PaneRemoteHttpApiServer;
let hostUrl: string;
let reachable: boolean;
let renderers: number[];
let config: ConfigStub;

function pointAt(active: string): RemoteDaemonConfig {
  const remote = createDefaultRemoteDaemonConfig();
  remote.client = { profiles: [profile('studio', 'Studio', 'http://127.0.0.1:9'), profile('laptop', 'Laptop', 'http://127.0.0.1:9')], activeProfileId: active, mode: 'remote' };
  return remote;
}

/** Points the window at Studio; it connects only while `reachable`. */
function connect(active = 'studio'): void {
  config = new ConfigStub(pointAt(active));
  controller.initialize({
    // SAFETY: The controller uses only the config methods the stub has.
    configManager: config as never,
    rendererEventSink: { send() {} },
    rendererIds: () => renderers,
    resolveTailnetMachineUrl: async () => {
      if (!reachable) throw new Error('Tailscale is signed out.');
      return hostUrl;
    },
  });
}

const status = () => controller.getConnectionState().status;

function openTab(panelId = 'tab') {
  const { partition } = prepareRemoteBrowserFiles(panelId);
  const handler = handlers.get(partition ?? '');
  if (!handler) throw new Error('No file session was prepared');
  return { partition, load: async (url = pageUrl) => (await handler(new Request(url))).text() };
}

const reloads = () => send.mock.calls.filter(([channel]) => channel === 'browser-panel:file-reconnected').map(([, detail]) => detail);

beforeEach(async () => {
  folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pane-remote-files-')));
  await fs.writeFile(path.join(folder, 'page.html'), '<h1>Host page</h1>');
  pageUrl = pathToFileURL(path.join(folder, 'page.html')).href;
  const panel: ToolPanel = {
    id: 'tab', sessionId: 'pane', type: 'browser', title: 'page.html',
    state: { isActive: true, customState: { currentUrl: pageUrl } },
    metadata: { createdAt: '', lastActiveAt: '', position: 0 },
  };
  panels = new Map([['tab', panel]]);
  const registry = new PaneCommandRegistry();
  registry.register('panels:read-browser-file', (panelId: string, url: string) => readBrowserPanelFile(panels.get(panelId), url));
  const daemon = createDefaultRemoteDaemonConfig();
  daemon.host.config = { ...daemon.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0 };
  daemon.host.clients = [{ id: 'client', label: 'Client', createdAt: new Date().toISOString(), tokenHash: hashRemoteDaemonToken('test-only-token') }];
  host = new PaneRemoteHttpApiServer(registry, { getConfig: () => ({ remoteDaemon: daemon }) });
  await host.start();
  hostUrl = `http://127.0.0.1:${host.getAddress()?.port}`;
  reachable = true;
  renderers = [];
  send.mockClear();
  handlers.clear();
  // SAFETY: Pane only registers a file handler on this session.
  vi.mocked(session.fromPartition).mockImplementation(partition => ({ registerPreloadScript: vi.fn(), protocol: {
    isProtocolHandled: () => handlers.has(partition),
    handle: (_scheme: string, handler: FileHandler) => handlers.set(partition, handler),
  } }) as never);
  // SAFETY: Pane only sends to each window's page.
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([{ webContents: { send } }] as never);
});

afterEach(async () => {
  await controller.switchToLocalMode();
  await host.stop();
  vi.restoreAllMocks();
  vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([]);
  await fs.rm(folder, { recursive: true, force: true });
});

describe('a host page in a connected computer\'s tab', () => {
  it('says it is not connected, logs that once without the path, and loads again once when the computer is back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    reachable = false;
    connect();
    await vi.waitFor(() => expect(status()).toBe('error'));
    const tab = openTab();
    expect(await tab.load(`${pageUrl}#part`)).toBe(NOT_CONNECTED);
    expect(await tab.load()).toBe(NOT_CONNECTED);
    const logged = warn.mock.calls.map(args => args.join(' ')).filter(line => line.includes('browser tab'));
    expect(logged).toEqual(["[Pane remote daemon] A browser tab's file did not load: ERR_REMOTE_OFFLINE"]);
    expect(reloads()).toEqual([]);

    reachable = true;
    config.set(pointAt('studio'));
    await vi.waitFor(() => expect(status()).toBe('connected'));
    expect(reloads()).toEqual([{ panelId: 'tab', url: pageUrl }]);
    // It connected at another address, so the tab's new session is another one, and it loads.
    const again = openTab();
    expect(again.partition).not.toBe(tab.partition);
    expect(await again.load()).toContain('Host page');

    reachable = false;
    config.set({ ...pointAt('studio'), client: { ...pointAt('studio').client, activeProfileId: 'laptop' } });
    await vi.waitFor(() => expect(controller.getConnectionState().activeProfileId).toBe('laptop'));
    expect(reloads()).toHaveLength(1);
  });

  it('never loads a page again that loaded, or that waited for a computer the window left', async () => {
    connect();
    await vi.waitFor(() => expect(status()).toBe('connected'));
    expect(await openTab().load()).toContain('Host page');
    reachable = false;
    config.set(pointAt('laptop'));
    await vi.waitFor(() => expect(status()).toBe('error'));
    expect(await openTab().load()).toContain('Not connected to Laptop');
    reachable = true;
    config.set(pointAt('studio'));
    await vi.waitFor(() => expect(controller.getConnectionState()).toMatchObject({ status: 'connected', activeProfileId: 'studio' }));
    expect(reloads()).toEqual([]);
  });

  it('refuses a session from before the address changed, and asks the tab to prepare a new one', async () => {
    connect();
    await vi.waitFor(() => expect(status()).toBe('connected'));
    const tab = openTab();
    const now = controller.getConnectionState();
    vi.spyOn(controller, 'getConnectionState').mockReturnValue({ ...now, activeBaseUrl: 'http://relay.example' });
    expect(await tab.load(`${pageUrl}#part`)).toBe(NOT_CONNECTED);
    expect(reloads()).toEqual([{ panelId: 'tab', url: pageUrl }]);
    vi.mocked(controller.getConnectionState).mockReturnValue({ ...now, activeProfileId: 'laptop' });
    expect(await tab.load()).toBe('The connected host has changed');
    expect(reloads()).toHaveLength(1);
  });

  it('loads while the workspace is still being restored', async () => {
    renderers = [1];
    connect();
    await vi.waitFor(() => expect(status()).toBe('restoring'));
    expect(await openTab().load()).toContain('Host page');
    expect(status()).toBe('restoring');
  });

  it('loads a 3 MB page whole', async () => {
    await fs.writeFile(path.join(folder, 'page.html'), 'x'.repeat(3 * 1024 * 1024));
    connect();
    await vi.waitFor(() => expect(status()).toBe('connected'));
    expect(await openTab().load()).toHaveLength(3 * 1024 * 1024);
  });

  it('gives the host\'s own reason: tab closed there, file gone, too large, a folder, or an address that names no file', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    connect();
    await vi.waitFor(() => expect(status()).toBe('connected'));
    const tab = openTab();
    const panel = panels.get('tab')!;

    // Closed and opened again on the host: the same page is a new tab there.
    panels = new Map([['tab-2', { ...panel, id: 'tab-2' }]]);
    expect(await tab.load()).toBe('This tab was closed on the computer that has the file, or shows another page there now.\n\nOpen the page again on that computer.');
    expect(await openTab('tab-2').load()).toContain('Host page');

    panels = new Map([['tab', panel]]);
    await fs.truncate(path.join(folder, 'page.html'), 16 * 1024 * 1024 + 1);
    expect(await tab.load()).toContain('larger than 16 MiB');
    await fs.rm(path.join(folder, 'page.html'));
    expect(await tab.load()).toContain("This file isn't there");
    await fs.mkdir(path.join(folder, 'page.html'));
    expect(await tab.load()).toContain('This address is a folder, not a file.');
    panels = new Map([['tab', { ...panel, state: { isActive: true, customState: { currentUrl: 'file:///%2Fpage.html' } } }]]);
    expect(await tab.load()).toContain("doesn't name a file");
    expect(reloads()).toEqual([]);
  });
});

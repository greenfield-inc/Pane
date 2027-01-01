import { execFile } from 'child_process';
import { createHash } from 'crypto';
import { EventEmitter } from 'events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import http from 'http';
import { tmpdir } from 'os';
import path from 'path';
import { promisify } from 'util';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GLASSES_COMMANDS } from '../../../shared/types/glasses';
import { MAX_PROFILE_PHOTO_BYTES } from '../../../shared/types/profileEditor';
import { createDefaultRemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import { boundary, decodeBoundary, type JsonObject, type JsonValue } from '../../../shared/validation/boundaryDecoder';
import { mayInvoke } from '../daemon/accessLevel';
import { hashDeviceToken } from '../daemon/auth';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { GlassesAccess } from '../daemon/glassesAccess';
import { PaneRemoteHttpApiServer, type WorkspaceAccessPolicy } from '../daemon/httpApiServer';
import { agentFarmConfigRoot, bundledAgentFarm, bundledAgentFarmProcess } from '../services/agentFarm/bundledAgentFarm';
import { readProfilesSwitchFrom } from '../services/agentFarm/profilesFeature';
import type { ConfigManager } from '../services/configManager';
import type { AppConfig } from '../types/config';
import { registerConfigHandlers } from './config';
import { registerProfileHandlers } from './profiles';
import type { AppServices } from './types';

/**
 * What a paired phone's New Session reads from a computer: profile pictures (`profiles:photos`), and
 * the pinned profiles and Start pinned default (`remote:pwa-affordances`). Called over HTTP as each
 * kind of device, through the real handlers and a real Agent Farm folder.
 */

const OWNER = 'owner@example.com';
const TEAMMATE = 'teammate@example.com';
const EVEN = 'https://even-app.example';
const FULL = 'full-token';
const READ = 'pane_read_token';
/** Profiles whose pictures sit just under the size limit and barely compress: about 1 MB in one answer. */
const PROFILES = Array.from({ length: 12 }, (_, index) => `writer-${index}`);

type Handler = Parameters<IpcMain['handle']>[1];
/** What a request carries: through Tailscale Serve, its login too. */
interface RequestHeaders {
  [name: string]: string;
}
// SAFETY: the handlers never read their invoke event.
const event = {} as IpcMainInvokeEvent;

function partial<Contract>(value: Partial<Contract>): Contract {
  // SAFETY: registration and the two reads use only the members each fixture supplies.
  return value as Contract;
}

function picture(seed: string): string {
  const open = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><desc>';
  const close = '</desc><rect width="1" height="1"/></svg>';
  let noise = '';
  for (let block = 0; noise.length < MAX_PROFILE_PHOTO_BYTES; block += 1) noise += createHash('sha512').update(`${seed}:${block}`).digest('base64url');
  return open + noise.slice(0, MAX_PROFILE_PHOTO_BYTES - open.length - close.length) + close;
}

describe('what a phone\'s New Session reads', () => {
  let paneDir: string;
  let source: string;
  let saved: Partial<AppConfig>;
  /** The Tailscale workspace listener. */
  let server: PaneRemoteHttpApiServer;
  /** The listener that paired devices reach locally, directly or through the relay. */
  let pairedServer: PaneRemoteHttpApiServer;
  let visibility: WorkspaceAccessPolicy['visibility'];
  let registry: PaneCommandRegistry;
  let services: AppServices;
  let windowHandlers: Map<string, Handler>;
  let glassesHeaders: RequestHeaders;

  beforeAll(async () => {
    paneDir = mkdtempSync(path.join(tmpdir(), 'pane-new-session-'));
    source = mkdtempSync(path.join(tmpdir(), 'pane-new-session-src-'));
    const plugin = path.join(source, 'labtest');
    const files = new Map([
      ['plugin.yaml', 'name: labtest\nversion: 0.1.0\ncli_major: 0\n'],
      ['agents/writer.md', '---\nharness: claude\nmodel: claude-opus-5-5\ndescription: Drafts posts\n---\n\n# Writer\n'],
    ]);
    for (const name of PROFILES) {
      files.set(`profiles/${name}.yaml`, `agent: writer\ntitle: ${name}\nphoto: ${name}.svg\n`);
      files.set(`profiles/${name}.svg`, picture(name));
    }
    for (const [relative, content] of files) {
      mkdirSync(path.dirname(path.join(plugin, relative)), { recursive: true });
      writeFileSync(path.join(plugin, relative), content);
    }
    const run = bundledAgentFarmProcess(bundledAgentFarm()!, ['plugin', 'install', plugin], agentFarmConfigRoot(paneDir));
    await promisify(execFile)(run.executable, run.args, { env: run.env });
  }, 60_000);

  afterAll(() => {
    for (const dir of [paneDir, source]) rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    const remoteDaemon = createDefaultRemoteDaemonConfig();
    const createdAt = '2026-12-13T00:00:00.000Z';
    remoteDaemon.host.config = { ...remoteDaemon.host.config, enabled: true, listenHost: '127.0.0.1', listenPort: 0 };
    remoteDaemon.host.clients = [
      { id: 'phone', label: 'Phone', createdAt, tokenHash: hashDeviceToken(FULL) },
      { id: 'viewer', label: 'Viewer', createdAt, access: 'read', tokenHash: hashDeviceToken(READ, 'read') },
    ];
    saved = { remoteDaemon, sessionProfilesEnabled: true, pinnedProfiles: ['labtest/writer-3', 'labtest/writer-1'], defaultSessionPinned: true };
    readProfilesSwitchFrom(() => saved);
    // SAFETY: the handlers and the glasses store read only the fields saved above, and absent ones as unset.
    const getConfig = () => saved as AppConfig;
    const configManager = partial<ConfigManager>(Object.assign(new EventEmitter(), { getConfig }));
    services = partial<AppServices>({ configManager, getMainWindow: () => null });
    registry = new PaneCommandRegistry();
    windowHandlers = new Map();
    const ipcMain = { handle: (channel: string, handler: Handler) => { windowHandlers.set(channel, handler); } };
    // SAFETY: the handlers only call ipcMain.handle.
    registerConfigHandlers(ipcMain as IpcMain, services, registry);
    registerProfileHandlers(ipcMain, services, paneDir, registry);

    const glasses = new GlassesAccess({
      getConfig,
      updateConfigWith: async (update) => { saved = { ...saved, ...update(getConfig()) }; return getConfig(); },
    }, { env: { PANE_GLASSES_ORIGINS: EVEN }, log: () => undefined });
    visibility = 'owner';
    const access = (): WorkspaceAccessPolicy => ({ ownerLogin: OWNER, visibility, tailnetLogins: new Set([OWNER, TEAMMATE]), verifySecret: null });
    server = new PaneRemoteHttpApiServer(registry, { getConfig }, { workspace: { listenPort: 0, pathSecret: 'secret', access, glasses } });
    pairedServer = new PaneRemoteHttpApiServer(registry, { getConfig }, { glasses });
    await Promise.all([server.start(), pairedServer.start()]);

    const { secret } = await glasses.createPairingSecret('Even G2', 'phone-a');
    const fromEven = { 'Tailscale-User-Login': OWNER, 'X-Forwarded-For': '100.101.102.103', Origin: EVEN };
    const paired = await call(GLASSES_COMMANDS.pair, fromEven, [{ secret }]);
    const { result } = decodeBoundary(paired.body, boundary.object({ result: boundary.object({ token: boundary.string }) }));
    glassesHeaders = { ...fromEven, Authorization: `Bearer ${result.token}` };
  });

  afterEach(async () => {
    readProfilesSwitchFrom(() => undefined);
    await Promise.all([server.stop(), pairedServer.stop()]);
  });

  const device = (token: string): RequestHeaders => ({ 'Tailscale-User-Login': OWNER, Authorization: `Bearer ${token}` });
  /** The same device on the paired listener, where no Tailscale login comes with it. */
  const withoutLogin = ({ 'Tailscale-User-Login': _login, 'X-Forwarded-For': _forwarded, ...headers }: RequestHeaders): RequestHeaders => headers;

  function open(method: string, url: string, headers: RequestHeaders, body?: JsonValue, to = server): Promise<http.IncomingMessage> {
    return new Promise((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port: to.getAddress()?.port, method, path: to === server ? `/secret${url}` : url, agent: false, headers: { 'Content-Type': 'application/json', ...headers } }, resolve);
      request.once('error', reject);
      request.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  async function read(response: http.IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString('utf8');
  }

  async function call(channel: string, headers: RequestHeaders, args: JsonValue[] = [], to = server) {
    const response = await open('POST', '/invoke', headers, { channel, args }, to);
    return { status: response.statusCode, body: decodeBoundary(JSON.parse(await read(response)), boundary.jsonObject) };
  }

  async function affordances(headers: RequestHeaders, to = server): Promise<JsonObject> {
    const { status, body } = await call('remote:pwa-affordances', headers, [], to);
    expect(status).toBe(200);
    return decodeBoundary(body.result ?? null, boundary.jsonObject);
  }

  describe('profiles:photos', () => {
    it('gives a full-access phone the pictures and nothing else', async () => {
      const { status, body } = await call('profiles:photos', device(FULL));
      expect(status).toBe(200);
      const { result } = decodeBoundary(body, boundary.object({ result: boundary.jsonObject }));
      expect(Object.keys(result).sort()).toEqual(['data', 'success']);
      const data = decodeBoundary(result.data ?? null, boundary.jsonObject);
      expect(Object.keys(data)).toEqual(['profiles']);
      const profiles = decodeBoundary(data.profiles ?? null, boundary.record(boundary.string));
      expect(profiles).toEqual(Object.fromEntries(PROFILES.map(name => [`labtest/${name}`, `data:image/svg+xml;base64,${Buffer.from(picture(name)).toString('base64')}`])));
      expect(JSON.stringify(body)).not.toContain(path.basename(paneDir));
      // The desktop's own Profiles tab still gets where each came from, and the titles.
      expect(await windowHandlers.get('profiles:photos')!(event)).toMatchObject({ success: true, data: { sources: { 'labtest/writer-0': 'plugin' }, titles: { 'labtest/writer-0': 'writer-0' } } });
    }, 60_000);

    it('is refused to a Read only device and to glasses on either listener, and no other Profiles command reaches any device', async () => {
      for (const to of [server, pairedServer]) {
        const from = (headers: RequestHeaders) => (to === server ? headers : withoutLogin(headers));
        expect(await call('profiles:photos', from(device(READ)), [], to)).toMatchObject({ status: 409, body: { ok: false, error: { code: 'ERR_READ_ONLY_ACCESS' } } });
        expect(await call('profiles:photos', from(glassesHeaders), [], to)).toMatchObject({ status: 403, body: { ok: false, error: { code: 'ERR_GLASSES_CHANNEL_REFUSED' } } });
      }
      expect((['full', 'read', 'glasses'] as const).map(access => mayInvoke(access, 'profiles:photos'))).toEqual([true, false, false]);
      expect(registry.listChannels().filter(channel => channel.startsWith('profiles:'))).toEqual(['profiles:photos']);
    });

    it('says Profiles is off as the desktop\'s call does, with no picture', async () => {
      saved = { ...saved, sessionProfilesEnabled: false };
      const { body } = await call('profiles:photos', device(FULL));
      expect(body.result).toEqual({ success: false, error: expect.stringContaining('Profiles is off on this computer') });
    });

    it('says so when Agent Farm can\'t list the profiles, naming no file, and is empty only when there are none', async () => {
      const { execPath } = process;
      process.execPath = path.join(paneDir, 'missing-node');
      try {
        const { body } = await call('profiles:photos', device(FULL));
        expect(body.result).toEqual({ success: false, error: expect.stringContaining('couldn\'t read the profile pictures') });
        expect(JSON.stringify(body)).not.toContain('missing-node');
        // The desktop's tab asks again in seconds, so it goes on as before.
        expect(await windowHandlers.get('profiles:photos')!(event)).toMatchObject({ success: true, data: { profiles: {} } });
      } finally {
        process.execPath = execPath;
      }
      const bare = new PaneCommandRegistry();
      registerProfileHandlers({ handle: () => undefined }, services, path.join(source, 'no-profiles'), bare);
      expect(await bare.invoke('profiles:photos', [])).toEqual({ success: true, data: { profiles: {} } });
    }, 60_000);

    it('on an older computer fails only that call, without a status that ends the phone\'s connection', async () => {
      const older = new PaneCommandRegistry();
      vi.spyOn(registry, 'invokeRemote').mockImplementation((channel, args, from) => older.invokeRemote(channel, args, from));
      const { status, body } = await call('profiles:photos', device(FULL));
      expect(body).toMatchObject({ ok: false, error: { code: 'ERR_UNKNOWN_CHANNEL' } });
      expect([401, 403]).not.toContain(status);
    });

    it('sends about 1 MB whole, while chat events and calls go on past a phone that reads it slowly', async () => {
      const stream = await open('GET', '/events', device(FULL));
      let events = '';
      stream.on('data', (chunk: Buffer) => { events += chunk.toString(); });
      // The answer has started and the phone takes none of it yet.
      const slow = await open('POST', '/invoke', device(FULL), { channel: 'profiles:photos', args: [] });
      expect(slow.statusCode).toBe(200);
      server.getEventSink().send('chat-tab:event', { panelId: 'chat', text: 'still here' });
      await vi.waitFor(() => expect(events).toContain('still here'), { timeout: 2_000 });
      await affordances(device(FULL));
      expect(slow.complete).toBe(false);

      const text = await read(slow);
      expect(Buffer.byteLength(text)).toBeGreaterThan(1_000_000);
      const { result } = decodeBoundary(JSON.parse(text), boundary.object({ result: boundary.object({ data: boundary.object({ profiles: boundary.record(boundary.string) }) }) }));
      expect(Object.keys(result.data.profiles)).toHaveLength(PROFILES.length);
      stream.destroy();
    }, 60_000);
  });

  it('gives both to a teammate let in with "Everyone on this tailnet", who may create Sessions, and neither under "Only me"', async () => {
    const teammate = { 'Tailscale-User-Login': TEAMMATE };
    expect((await call('profiles:photos', teammate)).status).toBe(403);
    expect((await call('remote:pwa-affordances', teammate)).status).toBe(403);
    visibility = 'tailnet';
    const { status, body } = await call('profiles:photos', teammate);
    expect(status).toBe(200);
    const { result } = decodeBoundary(body, boundary.object({ result: boundary.object({ data: boundary.object({ profiles: boundary.record(boundary.string) }) }) }));
    expect(Object.keys(result.data.profiles)).toHaveLength(PROFILES.length);
    expect(await affordances(teammate)).toMatchObject({ pinnedProfiles: saved.pinnedProfiles, defaultSessionPinned: true });
  }, 60_000);

  it('gives both to a full-access phone on the paired listener', async () => {
    const phone = withoutLogin(device(FULL));
    expect(await call('profiles:photos', phone, [], pairedServer)).toMatchObject({ status: 200, body: { result: { success: true } } });
    expect(await affordances(phone, pairedServer)).toMatchObject({ pinnedProfiles: saved.pinnedProfiles, defaultSessionPinned: true });
  }, 60_000);

  describe('remote:pwa-affordances', () => {
    const added = { pinnedProfiles: ['labtest/writer-3', 'labtest/writer-1'], defaultSessionPinned: true };

    it('gives a full-access phone the pinned profiles, in pin order, and the saved Start pinned default', async () => {
      expect(await affordances(device(FULL))).toMatchObject(added);
      saved = { ...saved, pinnedProfiles: undefined, defaultSessionPinned: undefined };
      expect(await affordances(device(FULL))).toMatchObject({ pinnedProfiles: [], defaultSessionPinned: false });
    });

    it.each([
      ['Read only device', 'Tailscale'], ['glasses', 'Tailscale'], ['Read only device', 'paired'], ['glasses', 'paired'],
    ])('gives a %s on the %s listener neither', async (kind, listener) => {
      const headers = kind === 'glasses' ? glassesHeaders : device(READ);
      const answer = await (listener === 'paired' ? affordances(withoutLogin(headers), pairedServer) : affordances(headers));
      expect(answer).toHaveProperty('os');
      expect(answer).not.toHaveProperty('pinnedProfiles');
      expect(answer).not.toHaveProperty('defaultSessionPinned');
      expect(JSON.stringify(answer)).not.toContain('labtest');
    });

    it('only adds to the answer: a phone that ignores the new fields reads what it did, and one that knows them reads an older computer', async () => {
      const answer = await affordances(device(FULL));
      const older = await affordances(glassesHeaders);
      expect(answer).toEqual({ ...older, ...added });
      // As a phone decodes them: optional, so an answer without them is still whole.
      const schema = boundary.object({ chatTabsEnabled: boundary.boolean, pinnedProfiles: boundary.optional(boundary.array(boundary.string)), defaultSessionPinned: boundary.optional(boundary.boolean) });
      expect(decodeBoundary(older, schema)).toEqual({ chatTabsEnabled: false });
      expect(decodeBoundary(answer, schema)).toEqual({ chatTabsEnabled: false, ...added });
      expect(decodeBoundary(answer, boundary.object({ chatTabsEnabled: boundary.boolean }))).toEqual({ chatTabsEnabled: false });
    });
  });
});

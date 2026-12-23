import { generateKeyPairSync } from 'crypto';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultRemoteDaemonConfig, type RemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import { MobilePushSender, PROGRAM_ALERT_COOLDOWN_MS, setRelayPushChannel, STABLE_IDLE_MS, WIDGET_NUDGE_MS, type MobilePushTransport } from './mobilePushSender';
import { RelayRequestError, type RelayAlert } from './relay/relayAgent';
import { decodeRemoteConnectionCode } from '../../../shared/remoteClient/pairing';
import { encodePaneRemoteConnection } from '../../../shared/types/remoteDaemon';
import { ConfigManager } from '../services/configManager';
import type { NotifyItem } from '../../../shared/types/notify';
import type { ApnsCredentialConfig } from '../../../shared/types/sharedCredentials';
import { FIXTURES, withAgentText, type Fixture } from '../test/compactFixtures';
import { choiceForButton } from '../../../shared/approvalCompact';

const originalEnvironment = {
  team: process.env.PANE_APNS_TEAM_ID,
  key: process.env.PANE_APNS_KEY_ID,
  keyPath: process.env.PANE_APNS_KEY_PATH,
  topic: process.env.PANE_APNS_TOPIC,
  environment: process.env.PANE_APNS_ENVIRONMENT,
  fcmPath: process.env.PANE_FCM_SERVICE_ACCOUNT_PATH,
};
const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  setEnvironment(originalEnvironment);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe('MobilePushSender', () => {
  it('preserves a host-access revocation queued before a push-state write', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'pane-mobile-revoke-'));
    temporaryDirectories.push(directory);
    vi.stubEnv('PANE_DIR', directory);
    const manager = new ConfigManager();
    await manager.initialize();
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [{ id: 'client-1', label: 'Phone', tokenHash: 'hash', createdAt: '2026-09-04T00:00:00.000Z' }];
    config.host.mobilePush.registrations = [{
      id: 'registration', clientId: 'client-1', installationId: 'install', platform: 'ios', token: 'token', hostProfileId: 'profile',
      needsInputEnabled: true, completedEnabled: true, recentEventIds: [], createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    }];
    await manager.updateConfig({ remoteDaemon: config });
    const sender = new MobilePushSender(manager);
    await Promise.all([
      manager.updateConfig({ remoteDaemon: { ...config, host: { ...config.host, clients: [] } } }),
      sender.observeStatus({ sessionId: 'pane', panelId: 'panel', state: 'working', reason: null, agentType: 'claude' }),
    ]);
    expect(manager.getConfig().remoteDaemon?.host.clients).toEqual([]);
    expect(manager.getConfig().remoteDaemon?.host.mobilePush.registrations).toEqual([]);
  });

  it('sends with APNs credentials saved in host config when the host environment has none', async () => {
    setEnvironment({});
    const directory = await mkdtemp(path.join(os.tmpdir(), 'pane-mobile-apns-config-'));
    temporaryDirectories.push(directory);
    vi.stubEnv('PANE_DIR', directory);
    const manager = new ConfigManager();
    await manager.initialize();
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [{ id: 'client-1', label: 'Phone', tokenHash: 'hash', createdAt: '2026-09-04T00:00:00.000Z' }];
    const privateKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    await manager.updateConfig({ remoteDaemon: config, apns: { teamId: 'TEAM', keyId: 'KEY', privateKey, topic: 'com.example.shared', environment: 'production' } });
    const requests: Parameters<MobilePushTransport['apns']>[0][] = [];
    const sender = new MobilePushSender(manager, {
      apns: async request => { requests.push(request); return { status: 200, body: '' }; },
      fcm: async () => ({ status: 200, body: '' }),
    });

    await expect(sender.register('client-1', { platform: 'ios', token: 'token', installationId: 'install-1', hostProfileId: 'profile' }))
      .resolves.toMatchObject({ provider: 'ready' });
    await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'blocked', reason: 'prompt', agentType: 'claude' });

    expect(requests.map(request => request.topic)).toEqual(['com.example.shared']);
  });

  it('delivers blocked and completed transitions once with a host-profile tap route', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const directory = await mkdtemp(path.join(os.tmpdir(), 'pane-mobile-push-'));
    temporaryDirectories.push(directory);
    const keyPath = path.join(directory, 'AuthKey.p8');
    const keyPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    await writeFile(keyPath, keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    setEnvironment({ team: 'TEAM', key: 'KEY', keyPath, topic: 'com.dcouple.pane.mobile', environment: 'sandbox' });

    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [{ id: 'client-1', label: 'Phone', tokenHash: 'hash', createdAt: '2026-09-04T00:00:00.000Z' }];
    const manager = new ConfigManagerStub(config);
    const requests: Parameters<MobilePushTransport['apns']>[0][] = [];
    const transport: MobilePushTransport = {
      apns: async request => { requests.push(request); return { status: 200, body: '' }; },
      fcm: async () => ({ status: 200, body: '' }),
    };
    const sender = new MobilePushSender(manager, transport);

    const profile = decodeRemoteConnectionCode(encodePaneRemoteConnection({
      v: 1, label: 'My Mac 💻', baseUrl: 'https://host.example.test/remote/browser', token: 'secret-token-12345678', transport: 'http+sse',
    }));
    const registration = { platform: 'ios' as const, token: 'token', installationId: 'install-1', hostProfileId: profile.id };
    await sender.register('client-1', registration);
    await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'blocked', reason: 'prompt', agentType: 'claude' });
    await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'blocked', reason: 'prompt', agentType: 'claude' });
    sender.arm('panel-1');
    await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'working', reason: 'working', agentType: 'claude' });
    await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'idle', reason: 'done', agentType: 'claude', workedVisibly: true });
    await vi.advanceTimersByTimeAsync(STABLE_IDLE_MS);

    expect(requests).toHaveLength(2);
    expect(requests[0]?.payload).toMatchObject({ hostProfileId: profile.id, paneId: 'pane-1', panelId: 'panel-1' });
    expect(Buffer.from(requests[0]?.jwt.split('.')[2] ?? '', 'base64url')).toHaveLength(64);
    expect(manager.config.host.mobilePush.registrations[0]?.recentEventIds).toHaveLength(2);

    for (const reason of ['exit', 'destroyed']) {
      sender.arm('panel-1');
      await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'working', reason: 'working', agentType: 'claude' });
      await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'idle', reason, agentType: 'claude', workedVisibly: true });
      await vi.advanceTimersByTimeAsync(STABLE_IDLE_MS);
      expect(manager.config.host.mobilePush.panelStates['panel-1']).toBe('idle');
      expect(manager.config.host.mobilePush.attentionSequence).toBe(2);
      expect(requests).toHaveLength(2);
    }

    await sender.updateControls('client-1', 'ios', 'install-1', { completedEnabled: false, needsInputEnabled: false });
    await expect(sender.register('client-1', { ...registration, token: 'rotated-token' })).resolves.toMatchObject({
      registration: 'registered', completedEnabled: false, needsInputEnabled: false,
    });
    expect(manager.config.host.mobilePush.registrations).toHaveLength(1);
    expect(manager.config.host.mobilePush.registrations[0]).toMatchObject({ token: 'rotated-token' });
    expect(manager.config.host.mobilePush.registrations[0]?.recentEventIds).toHaveLength(2);
    await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'working', reason: 'working', agentType: 'claude' });
    await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'blocked', reason: 'prompt', agentType: 'claude' });
    expect(requests).toHaveLength(2);
  });

  it('sends through the relay when this computer has no push keys, and revokes a token the provider refused', async () => {
    setEnvironment({});
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [{ id: 'client-1', label: 'Phone', tokenHash: 'hash', createdAt: '2026-11-14T00:00:00.000Z' }];
    const manager = new ConfigManagerStub(config);
    const providers: MobilePushTransport = {
      apns: async () => { throw new Error('no direct APNs without keys'); },
      fcm: async () => { throw new Error('no direct FCM without keys'); },
    };
    const sent: RelayAlert[] = [];
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-14T12:00:00.000Z'));
    let answer = { status: 200, body: '' };
    setRelayPushChannel({ available: () => true, id: () => 'studio', send: async (alert) => { sent.push(alert); return answer; }, grant: async () => ({ status: 200, body: '' }) });
    try {
      const sender = new MobilePushSender(manager, providers);
      expect(sender.getStatus('client-1', 'ios', 'install-1')).toMatchObject({ provider: 'ready', message: 'Alerts go through Pane\'s servers.' });
      await sender.register('client-1', { platform: 'ios', token: 'apns-token', installationId: 'install-1', hostProfileId: 'relay-studio' });
      await sender.confirmGrant('client-1', { platform: 'ios', installationId: 'install-1', grant: 'studio.20771.sig' });
      await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'blocked', reason: 'prompt', agentType: 'claude' });
      expect(sent).toEqual([expect.objectContaining({
        platform: 'ios', token: 'apns-token', pushType: 'alert', grant: 'studio.20771.sig',
        payload: expect.objectContaining({ paneId: 'pane-1', aps: expect.objectContaining({ alert: expect.objectContaining({ body: expect.stringContaining('is blocked') }) }) }),
      })]);

      answer = { status: 410, body: '{"reason":"Unregistered"}' };
      await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'working', reason: 'working', agentType: 'claude' });
      await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'blocked', reason: 'prompt', agentType: 'claude' });
      expect(sent).toHaveLength(2);
      expect(manager.config.host.mobilePush.registrations[0]?.revokedAt).toBeDefined();
    } finally {
      setRelayPushChannel(null);
    }
  });

  it('alerts through the relay only with the grant this phone confirmed for this computer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-14T12:00:00.000Z'));
    // 2026-11-14 is day 20771 since the Unix epoch.
    const grantFor = (computer: string, daysAgo: number) => `${computer}.${20771 - daysAgo}.sig`;
    setEnvironment({});
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [{ id: 'client-1', label: 'Phone', tokenHash: 'hash', createdAt: '2026-11-14T00:00:00.000Z' }];
    const manager = new ConfigManagerStub(config);
    const providers: MobilePushTransport = {
      apns: async () => { throw new Error('no direct APNs without keys'); },
      fcm: async () => { throw new Error('no direct FCM without keys'); },
    };
    const sent: RelayAlert[] = [];
    const grants: unknown[] = [];
    let answer: () => Promise<{ status: number; body: string }> = async () => ({ status: 200, body: '' });
    setRelayPushChannel({
      available: () => true, id: () => 'studio',
      send: async (alert) => { sent.push(alert); return answer(); },
      grant: async (request) => { grants.push(request); return { status: 200, body: '' }; },
    });
    const blocked = async (sender: MobilePushSender) => {
      await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'working', reason: 'working', agentType: 'claude' });
      await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'blocked', reason: 'prompt', agentType: 'claude' });
    };
    const register = (sender: MobilePushSender, token: string) => sender.register('client-1', { platform: 'android', token, installationId: 'install-1', hostProfileId: 'profile-1' });
    const confirm = (sender: MobilePushSender, grant: string) => sender.confirmGrant('client-1', { platform: 'android', installationId: 'install-1', grant });
    const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
    try {
      const sender = new MobilePushSender(manager, providers);

      // Registering asks the relay to push the phone a grant; until the phone hands it back, nothing is
      // sent and the phone's row says it is waiting, not On.
      expect(await register(sender, 'fcm-token')).toMatchObject({ provider: 'ready', code: 'PUSH_AWAITING_PHONE', message: expect.stringContaining('Open Pane on this phone') });
      await vi.waitFor(() => expect(grants).toEqual([{ platform: 'android', token: 'fcm-token', hostProfileId: 'profile-1' }]));
      await blocked(sender);
      expect(sent).toEqual([]);

      // The phone re-registers on every connect; a waiting computer asks again only after 20 to 30
      // minutes, so two waiting computers stay within the phone's silent pushes.
      await register(sender, 'fcm-token');
      minutes(19);
      await register(sender, 'fcm-token');
      expect(grants).toHaveLength(1);
      minutes(11);
      await register(sender, 'fcm-token');
      await vi.waitFor(() => expect(grants).toHaveLength(2));

      // A grant for another computer, or with no issue day, is refused; this computer's is kept and goes with each alert.
      for (const grant of ['laptop.20771.sig', 'studio2.20771.sig', 'studio.sig']) expect(await confirm(sender, grant)).toEqual({ ok: false });
      expect(await confirm(sender, grantFor('studio', 0))).toEqual({ ok: true });
      expect(sender.getStatus('client-1', 'android', 'install-1')).toMatchObject({ provider: 'ready', code: 'PUSH_READY' });
      await blocked(sender);
      expect(sent).toEqual([expect.objectContaining({ platform: 'android', grant: grantFor('studio', 0) })]);

      // Reconnecting with the same token keeps the grant; a rotated token needs a new one.
      await register(sender, 'fcm-token');
      expect(grants).toHaveLength(2);
      await register(sender, 'fcm-token-2');
      await vi.waitFor(() => expect(grants).toHaveLength(3));
      await blocked(sender);
      expect(sent).toHaveLength(1);

      // Grants last 30 days. Past 15, the computer silently asks for a fresh one while the old one
      // keeps alerts going; the fresh one replaces it.
      await confirm(sender, grantFor('studio', 14));
      minutes(30);
      await register(sender, 'fcm-token-2');
      expect(grants).toHaveLength(3);
      await confirm(sender, grantFor('studio', 16));
      await register(sender, 'fcm-token-2');
      await vi.waitFor(() => expect(grants).toHaveLength(4));
      expect(sender.getStatus('client-1', 'android', 'install-1')).toMatchObject({ code: 'PUSH_READY' });
      minutes(30);
      await blocked(sender);
      expect(sent.at(-1)).toMatchObject({ grant: grantFor('studio', 16) });
      await vi.waitFor(() => expect(grants).toHaveLength(5));
      await confirm(sender, grantFor('studio', 0));
      await blocked(sender);
      expect(sent.at(-1)).toMatchObject({ grant: grantFor('studio', 0) });
      expect(grants).toHaveLength(5);

      // A relay that no longer accepts the grant drops it, so the next connect asks again.
      answer = async () => { throw new RelayRequestError('unbound', 'This phone has not confirmed this computer.'); };
      await blocked(sender);
      expect(manager.config.host.mobilePush.registrations[0]?.relayGrant).toBeUndefined();
      expect(manager.config.host.mobilePush.registrations[0]?.revokedAt).toBeUndefined();
      await register(sender, 'fcm-token-2');
      await vi.waitFor(() => expect(grants).toHaveLength(6));
    } finally {
      setRelayPushChannel(null);
    }
  });

  it('says the relay is reconnecting, not that keys are missing, while its connection is down', () => {
    setEnvironment({});
    const config = createDefaultRemoteDaemonConfig();
    const sender = new MobilePushSender(new ConfigManagerStub(config));
    setRelayPushChannel({ available: () => false, id: () => 'studio', send: async () => ({ status: 200, body: '' }), grant: async () => ({ status: 200, body: '' }) });
    try {
      expect(sender.getStatus('client-1', 'ios', 'install-1')).toMatchObject({ provider: 'unavailable', code: 'PUSH_RELAY_RECONNECTING' });
    } finally {
      setRelayPushChannel(null);
    }
    expect(sender.getStatus('client-1', 'ios', 'install-1')).toMatchObject({ provider: 'missing-config', code: 'ERR_APNS_NOT_CONFIGURED' });
  });

  describe('attention timing and copy', () => {
    async function apnsHost(names: Record<string, string> = { 'pane-1': 'api-fix' }, groups: Record<string, string> = {}) {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const directory = await mkdtemp(path.join(os.tmpdir(), 'pane-mobile-push-'));
      temporaryDirectories.push(directory);
      const keyPath = path.join(directory, 'AuthKey.p8');
      await writeFile(keyPath, generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
      setEnvironment({ team: 'TEAM', key: 'KEY', keyPath, topic: 'com.dcouple.pane.mobile', environment: 'production' });
      const config = createDefaultRemoteDaemonConfig();
      config.host.clients = [{ id: 'client-1', label: 'Phone', tokenHash: 'hash', createdAt: '2026-09-04T00:00:00.000Z' }];
      const requests: Parameters<MobilePushTransport['apns']>[0][] = [];
      const transport: MobilePushTransport = {
        apns: async request => { requests.push(request); return { status: 200, body: '' }; },
        fcm: async () => ({ status: 200, body: '' }),
      };
      const sender = new MobilePushSender(new ConfigManagerStub(config), transport, {
        resolveSubject: paneId => ({ title: names[paneId] ?? '', groupPaneId: groups[paneId] ?? paneId }),
      });
      await sender.register('client-1', { platform: 'ios', token: 'token', installationId: 'install-1', hostProfileId: 'profile-1' });
      const alerts = () => requests.map(request => request.payload.aps);
      return { sender, requests, alerts };
    }
    const alert = (title: string, body: string) => expect.objectContaining({ alert: { title, body } });
    const event = (state: 'working' | 'idle' | 'blocked', extra: { workedVisibly?: boolean; agentType?: string; sessionId?: string } = {}) => ({
      sessionId: extra.sessionId ?? 'pane-1', panelId: `panel-${extra.sessionId ?? 'pane-1'}`, state, reason: null, agentType: extra.agentType ?? 'claude', workedVisibly: extra.workedVisibly,
    });

    it('says a pane finished only after it stays idle, and names the pane', async () => {
      const { sender, alerts } = await apnsHost();
      sender.arm('panel-pane-1');
      await sender.observeStatus(event('working'));
      await sender.observeStatus(event('idle', { workedVisibly: true }));
      await vi.advanceTimersByTimeAsync(STABLE_IDLE_MS - 1);
      expect(alerts()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(alerts()).toEqual([alert('api-fix', 'api-fix needs your attention')]);
    });

    it('waits out a pause inside a turn and sends one alert at the end', async () => {
      const { sender, alerts } = await apnsHost();
      sender.arm('panel-pane-1');
      await sender.observeStatus(event('working'));
      await sender.observeStatus(event('idle', { workedVisibly: true }));
      await vi.advanceTimersByTimeAsync(3_500);
      await sender.observeStatus(event('working'));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(alerts()).toEqual([]);
      await sender.observeStatus(event('idle', { workedVisibly: true }));
      await vi.advanceTimersByTimeAsync(STABLE_IDLE_MS);
      expect(alerts()).toHaveLength(1);
    });

    it('still reports a finished turn when typing or a redraw follows it', async () => {
      const { sender, alerts } = await apnsHost();
      sender.arm('panel-pane-1');
      await sender.observeStatus(event('working'));
      await sender.observeStatus(event('idle', { workedVisibly: true }));
      await vi.advanceTimersByTimeAsync(2_000);
      await sender.observeStatus(event('working'));
      await sender.observeStatus(event('idle', { workedVisibly: false }));
      await vi.advanceTimersByTimeAsync(STABLE_IDLE_MS);
      expect(alerts()).toHaveLength(1);
    });

    it('never says finished for output the agent did not visibly work on', async () => {
      const { sender, alerts } = await apnsHost();
      sender.arm('panel-pane-1');
      for (let index = 0; index < 3; index += 1) {
        await sender.observeStatus(event('working'));
        await sender.observeStatus(event('idle', { workedVisibly: false }));
        await vi.advanceTimersByTimeAsync(60_000);
      }
      expect(alerts()).toEqual([]);
    });

    it('says a pane is blocked at once, prompted or not, and drops its pending finished alert', async () => {
      const { sender, alerts } = await apnsHost();
      await sender.observeStatus(event('working'));
      await sender.observeStatus(event('idle', { workedVisibly: true }));
      await sender.observeStatus(event('blocked'));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(alerts()).toEqual([alert('api-fix', 'api-fix is blocked')]);
    });

    it('sends nothing for plain shells', async () => {
      const { sender, alerts } = await apnsHost();
      const shell = { sessionId: 'pane-1', panelId: 'shell-1', reason: null, workedVisibly: true } as const;
      await sender.observeStatus({ ...shell, state: 'working' });
      await sender.observeStatus({ ...shell, state: 'idle' });
      await sender.observeStatus({ ...shell, state: 'blocked' });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(alerts()).toEqual([]);
    });

    it("says a plain shell is blocked when a program in it reports so itself (OSC 7501)", async () => {
      const { sender, alerts } = await apnsHost();
      const shell = { sessionId: 'pane-1', panelId: 'shell-1' } as const;
      await sender.observeStatus({ ...shell, state: 'working', reason: 'program_status:working' });
      await sender.observeStatus({ ...shell, state: 'blocked', reason: 'program_status:blocked:auth', screenLines: ['Password required'] });
      expect(alerts()).toEqual([alert('api-fix', 'api-fix is blocked')]);
    });

    it("alerts again when a plain shell's next program reports blocked after the last one ended unreported", async () => {
      const { sender, alerts } = await apnsHost();
      const shell = { sessionId: 'pane-1', panelId: 'shell-1' } as const;
      await sender.observeStatus({ ...shell, state: 'blocked', reason: 'program_status:blocked:auth' });
      // The program exits on Ctrl+C; the tab reads its screen again.
      await sender.observeStatus({ ...shell, state: 'idle', reason: null });
      await vi.advanceTimersByTimeAsync(PROGRAM_ALERT_COOLDOWN_MS);
      await sender.observeStatus({ ...shell, state: 'blocked', reason: 'program_status:blocked:permission' });
      expect(alerts()).toHaveLength(2);
    });

    it('sends at most one blocked alert per cooldown for a program toggling its own state', async () => {
      const { sender, alerts } = await apnsHost();
      const shell = { sessionId: 'pane-1', panelId: 'shell-1' } as const;
      for (let index = 0; index < 5; index += 1) {
        await sender.observeStatus({ ...shell, state: 'blocked', reason: 'program_status:blocked' });
        await sender.observeStatus({ ...shell, state: 'working', reason: 'program_status:working' });
        await vi.advanceTimersByTimeAsync(1_000);
      }
      expect(alerts()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(PROGRAM_ALERT_COOLDOWN_MS);
      await sender.observeStatus({ ...shell, state: 'blocked', reason: 'program_status:blocked' });
      expect(alerts()).toHaveLength(2);
    });

    it('replaces and groups alerts per pane', async () => {
      const { sender, requests } = await apnsHost({ 'pane-1': 'api-fix', 'pane-2': 'docs' });
      for (const sessionId of ['pane-1', 'pane-1', 'pane-2']) {
        await sender.observeStatus(event('working', { sessionId }));
        await sender.observeStatus(event('blocked', { sessionId }));
      }
      const [first, second, other] = requests;
      expect(first?.collapseId).toBe(second?.collapseId);
      expect(other?.collapseId).not.toBe(first?.collapseId);
      expect(Buffer.byteLength(first?.collapseId ?? '')).toBeLessThanOrEqual(64);
      expect(requests.map(request => request.payload.aps)).toEqual(['pane-1', 'pane-1', 'pane-2'].map(thread => expect.objectContaining({ 'thread-id': thread })));
    });

    it('says finished only for a turn a person prompted, once', async () => {
      const { sender, alerts } = await apnsHost();
      const turn = async () => {
        await sender.observeStatus(event('working'));
        await sender.observeStatus(event('idle', { workedVisibly: true }));
        await vi.advanceTimersByTimeAsync(STABLE_IDLE_MS);
      };
      await turn();
      expect(alerts()).toEqual([]);
      sender.arm('panel-pane-1');
      await turn();
      await turn();
      expect(alerts()).toEqual([alert('api-fix', 'api-fix needs your attention')]);
    });

    it('lets a prompt replace a finish that is still settling', async () => {
      const { sender, alerts } = await apnsHost();
      await sender.observeStatus(event('working'));
      await sender.observeStatus(event('idle', { workedVisibly: true }));
      await vi.advanceTimersByTimeAsync(2_000);
      sender.arm('panel-pane-1');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(alerts()).toEqual([]);
      await sender.observeStatus(event('working'));
      await sender.observeStatus(event('idle', { workedVisibly: true }));
      await vi.advanceTimersByTimeAsync(STABLE_IDLE_MS);
      expect(alerts()).toHaveLength(1);
    });

    it('stacks a worker under its Session and still replaces per Pane', async () => {
      const { sender, requests } = await apnsHost({ 'pane-1': 'Launch › api-fix', 'pane-2': 'Launch › docs' }, { 'pane-1': 'session-pane', 'pane-2': 'session-pane' });
      for (const sessionId of ['pane-1', 'pane-2']) await sender.observeStatus(event('blocked', { sessionId }));
      const [first, second] = requests;
      expect(first?.payload).toMatchObject({ paneId: 'pane-1', sessionPaneId: 'session-pane', aps: { 'thread-id': 'session-pane', alert: { title: 'Launch › api-fix', body: 'Launch › api-fix is blocked' } } });
      expect(second?.payload).toMatchObject({ paneId: 'pane-2', sessionPaneId: 'session-pane', aps: { 'thread-id': 'session-pane' } });
      expect(second?.collapseId).not.toBe(first?.collapseId);
    });

    it('falls back to "Pane" when the name is unknown', async () => {
      const { sender, alerts } = await apnsHost({});
      await sender.observeStatus(event('blocked'));
      expect(alerts()).toEqual([alert('Pane', 'Pane is blocked')]);
    });
  });

  it('does not write mobile state for hosts without a registered mobile client', async () => {
    const manager = new ConfigManagerStub(createDefaultRemoteDaemonConfig());
    const save = vi.spyOn(manager, 'updateConfigWith');
    await new MobilePushSender(manager).observeStatus({ sessionId: 'pane', panelId: 'panel', state: 'working', reason: null, agentType: 'claude' });
    expect(save).not.toHaveBeenCalled();
  });

  it.each(['', 'bad\nprofile', 'x'.repeat(1025)])('rejects an invalid routing identifier', async hostProfileId => {
    const sender = new MobilePushSender(new ConfigManagerStub(createDefaultRemoteDaemonConfig()));
    await expect(sender.register('client-1', { platform: 'ios', token: 'token', installationId: 'install', hostProfileId })).rejects.toThrow('Invalid mobile notification registration');
  });

  it('does not replay an unchanged blocked state after a sender restart', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'pane-mobile-push-'));
    temporaryDirectories.push(directory);
    const keyPath = path.join(directory, 'AuthKey.p8');
    const keyPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    await writeFile(keyPath, keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    setEnvironment({ team: 'TEAM', key: 'KEY', keyPath, topic: 'com.dcouple.pane.mobile', environment: 'sandbox' });
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [{ id: 'client-1', label: 'Phone', tokenHash: 'hash', createdAt: '2026-09-04T00:00:00.000Z' }];
    const manager = new ConfigManagerStub(config);
    const requests: unknown[] = [];
    const transport: MobilePushTransport = { apns: async request => { requests.push(request); return { status: 200, body: '' }; }, fcm: async () => ({ status: 200, body: '' }) };
    const first = new MobilePushSender(manager, transport);
    await first.register('client-1', { platform: 'ios', token: 'token', installationId: 'install-1', hostProfileId: 'profile-1' });
    await first.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'blocked', reason: 'prompt', agentType: 'claude' });
    await new MobilePushSender(manager, transport).observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'blocked', reason: 'prompt', agentType: 'claude' });
    expect(requests).toHaveLength(1);
  });

  it('revokes an Android token when FCM reports UNREGISTERED', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'pane-mobile-push-'));
    temporaryDirectories.push(directory);
    const serviceAccountPath = path.join(directory, 'service-account.json');
    const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    await writeFile(serviceAccountPath, JSON.stringify({ project_id: 'project', client_email: 'sender@example.test', private_key: keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
    setEnvironment({ fcmPath: serviceAccountPath });
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [{ id: 'client-1', label: 'Phone', tokenHash: 'hash', createdAt: '2026-09-04T00:00:00.000Z' }];
    const manager = new ConfigManagerStub(config);
    const transport: MobilePushTransport = { apns: async () => ({ status: 200, body: '' }), fcm: async () => ({ status: 404, body: '{"error":{"status":"UNREGISTERED"}}' }) };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ access_token: 'access-token' }), { status: 200 })));
    const sender = new MobilePushSender(manager, transport);
    await sender.register('client-1', { platform: 'android', token: 'token', installationId: 'install-1', hostProfileId: 'profile-1' });
    await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'blocked', reason: 'prompt', agentType: 'claude' });
    expect(manager.config.host.mobilePush.registrations[0]?.revokedAt).toBeTruthy();
  });

  it('sends FCM as an impersonated sender using the operator\'s gcloud login, without a key file', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'pane-mobile-push-'));
    temporaryDirectories.push(directory);
    const adcPath = path.join(directory, 'application_default_credentials.json');
    await writeFile(adcPath, JSON.stringify({ type: 'authorized_user', client_id: 'client-id', client_secret: 'client-secret', refresh_token: 'refresh-token' }));
    setEnvironment({});
    vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', adcPath);
    vi.stubEnv('PANE_FCM_IMPERSONATE_SERVICE_ACCOUNT', 'sender@pane-project.iam.gserviceaccount.com');
    vi.stubEnv('PANE_FCM_PROJECT_ID', 'pane-project');
    const googleRequests: { url: string; authorization: string | null; body: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      googleRequests.push({ url, authorization: new Headers(init.headers).get('Authorization'), body: String(init.body) });
      if (url === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'user-token' }), { status: 200 });
      return new Response(JSON.stringify({ accessToken: 'sender-token', expireTime: '2026-09-25T01:00:00Z' }), { status: 200 });
    }));
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [{ id: 'client-1', label: 'Phone', tokenHash: 'hash', createdAt: '2026-09-04T00:00:00.000Z' }];
    const manager = new ConfigManagerStub(config);
    const fcmRequests: Parameters<MobilePushTransport['fcm']>[0][] = [];
    const transport: MobilePushTransport = { apns: async () => ({ status: 200, body: '' }), fcm: async request => { fcmRequests.push(request); return { status: 200, body: '' }; } };
    const sender = new MobilePushSender(manager, transport);

    await expect(sender.register('client-1', { platform: 'android', token: 'device-token', installationId: 'install-1', hostProfileId: 'profile-1' }))
      .resolves.toMatchObject({ registration: 'registered', provider: 'ready' });
    await sender.observeStatus({ sessionId: 'pane-1', panelId: 'panel-1', state: 'blocked', reason: 'prompt', agentType: 'claude' });

    expect(fcmRequests).toEqual([expect.objectContaining({ token: 'device-token', accessToken: 'sender-token', projectId: 'pane-project' })]);
    expect(fcmRequests[0]?.payload).toMatchObject({ message: { android: { notification: { tag: expect.stringMatching(/^[0-9a-f]{64}$/) } } } });
    expect(new URLSearchParams(googleRequests[0]?.body)).toEqual(new URLSearchParams({
      grant_type: 'refresh_token', client_id: 'client-id', client_secret: 'client-secret', refresh_token: 'refresh-token',
    }));
    expect(googleRequests[1]).toEqual({
      url: 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/sender%40pane-project.iam.gserviceaccount.com:generateAccessToken',
      authorization: 'Bearer user-token',
      body: JSON.stringify({ scope: ['https://www.googleapis.com/auth/firebase.messaging'] }),
    });
  });

  it('reports FCM as not configured when the impersonation setup has no gcloud login', async () => {
    setEnvironment({});
    vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', path.join(os.tmpdir(), 'pane-missing-adc', 'application_default_credentials.json'));
    vi.stubEnv('PANE_FCM_IMPERSONATE_SERVICE_ACCOUNT', 'sender@pane-project.iam.gserviceaccount.com');
    vi.stubEnv('PANE_FCM_PROJECT_ID', 'pane-project');
    const sender = new MobilePushSender(new ConfigManagerStub(createDefaultRemoteDaemonConfig()));
    await expect(sender.register('client-1', { platform: 'android', token: 'device-token', installationId: 'install-1', hostProfileId: 'profile-1' }))
      .resolves.toMatchObject({ registration: 'not-registered', provider: 'missing-config', code: 'ERR_FCM_NOT_CONFIGURED' });
  });
});

describe('Notify question alerts', () => {
  const question = (overrides: Partial<NotifyItem> = {}): NotifyItem => ({
    id: 'question-1', ui: 'options', title: 'Drop the users table?', state: 'waiting', createdAt: 0,
    source: { paneId: 'pane-1', panelId: 'panel-1', name: 'billing-migration', agent: 'Claude' },
    choices: [{ label: 'Keep it' }, { label: 'Drop it', recommended: true }],
    ...overrides,
  });

  async function iosSender() {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'pane-mobile-notify-'));
    temporaryDirectories.push(directory);
    const keyPath = path.join(directory, 'AuthKey.p8');
    await writeFile(keyPath, generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
    setEnvironment({ team: 'TEAM', key: 'KEY', keyPath, topic: 'com.dcouple.pane.mobile', environment: 'sandbox' });
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [{ id: 'client-1', label: 'Phone', tokenHash: 'hash', createdAt: '2026-09-04T00:00:00.000Z' }];
    const manager = new ConfigManagerStub(config);
    const requests: Parameters<MobilePushTransport['apns']>[0][] = [];
    const sender = new MobilePushSender(manager, {
      apns: async request => { requests.push(request); return { status: 200, body: '' }; },
      fcm: async () => ({ status: 200, body: '' }),
    });
    await sender.register('client-1', { platform: 'ios', token: 'token', installationId: 'install-1', hostProfileId: 'profile-1' });
    return { sender, requests };
  }

  it('alerts once per question with its headline, who asked and its buttons, recommended first', async () => {
    const { sender, requests } = await iosSender();
    await sender.observeQuestion({ item: question(), open: true });
    await sender.observeQuestion({ item: question(), open: true });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ pushType: 'alert', payload: {
      notifyId: 'question-1', hostProfileId: 'profile-1', paneId: 'pane-1', panelId: 'panel-1', notifyUi: 'options', notifyChoices: ['Drop it', 'Keep it'],
      aps: { alert: { title: 'Drop the users table?', subtitle: 'billing-migration' }, category: 'pane.notify.options', 'mutable-content': 1, 'content-available': 1 },
    } });
    // No subtitle on the card: no text line, rather than an invented one.
    expect(requests[0]?.payload.aps).toMatchObject({ alert: expect.not.objectContaining({ body: expect.anything() }) });
  });

  it('signs one APNs token for alerts close together, and a new one within the hour Apple accepts it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { sender, requests } = await iosSender();
    const minutes = (count: number) => vi.setSystemTime(Date.now() + count * 60_000);
    await sender.observeQuestion({ item: question({ id: 'question-1' }), open: true });
    minutes(19);
    await sender.observeQuestion({ item: question({ id: 'question-2' }), open: true });
    minutes(40);
    await sender.observeQuestion({ item: question({ id: 'question-3' }), open: true });

    const [first, second, third] = requests.map(request => request.jwt);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it('says which version of the question each alert was raised for, at the end of its event id', async () => {
    const { sender, requests } = await iosSender();
    await sender.observeQuestion({ item: question(), open: true });
    await sender.observeQuestion({ item: question({ state: 'sent' }), open: false });
    // Undone, then updated by its asker: the next alert is for the second version.
    await sender.observeQuestion({ item: question({ version: 2 }), open: true });

    expect(requests.map(request => request.payload.eventId)).toEqual(['notify:question-1:ask:1:v1', 'notify:question-1:clear', 'notify:question-1:ask:2:v2']);
    // Only fields the relay passes (relay/src/alerts.rs): the version adds none.
    expect(Object.keys(requests[0]?.payload ?? {}).sort()).toEqual(['aps', 'eventId', 'hostProfileId', 'notifyChoices', 'notifyId', 'notifyUi', 'paneId', 'panelId', 'sessionPaneId']);
  });

  it('gives approve and ask their fixed buttons, a secret and more than three choices none, and an update no alert', async () => {
    const { sender, requests } = await iosSender();
    await sender.observeQuestion({ item: question({ id: 'approve', ui: 'approve', choices: undefined }), open: true });
    await sender.observeQuestion({ item: question({ id: 'ask', ui: 'ask', choices: undefined, source: { name: 'scratch', agent: 'Codex' } }), open: true });
    await sender.observeQuestion({ item: question({ id: 'many', choices: ['A', 'B', 'C', 'D'].map(label => ({ label })) }), open: true });
    await sender.observeQuestion({ item: question({ id: 'info', ui: 'info', state: 'info', choices: undefined }), open: true });
    await sender.observeQuestion({
      item: question({ id: 'secret', ui: 'secret', title: 'Stripe test secret key', choices: undefined, secret: { project: 'stripe', name: 'STRIPE_SECRET_KEY' } }),
      open: true,
    });

    expect(requests).toMatchObject([
      { payload: { aps: { category: 'pane.notify.approve' } } },
      { payload: { aps: { category: 'pane.notify.ask' } } },
      { payload: { aps: expect.not.objectContaining({ category: expect.anything() }) } },
      // No Reply field: tapping the alert opens the app's secure sheet. Its headline travels (D-28: no "sensitive" switch).
      { payload: { notifyUi: 'secret', aps: { alert: { title: 'Stripe test secret key', subtitle: 'billing-migration' } } } },
    ]);
    expect(requests[2]?.payload.aps).toMatchObject({ alert: { body: 'Open · 4 choices' } });
    expect(requests[3]?.payload.aps).not.toHaveProperty('category');
    expect(JSON.stringify(requests[3]?.payload)).not.toContain('STRIPE_SECRET_KEY');
    expect(requests).toHaveLength(4);
    expect(requests[1]?.payload).toMatchObject({ aps: { alert: { subtitle: 'scratch' } } });
    expect(requests[1]?.payload).not.toHaveProperty('paneId');
  });

  it("gives an agent's terminal prompt the phone list's Yes and No, however many choices the card has", async () => {
    const { sender, requests } = await iosSender();
    const choices = ['Yes', "Yes, and don't ask again for pnpm vitest commands in acme-web", 'Yes, and allow access to this folder for this session', 'No'].map(label => ({ label }));
    await sender.observeQuestion({ item: question({ choices, agentPrompt: { yes: 'Yes', no: 'No' } }), open: true });

    expect(requests[0]?.payload).toMatchObject({ notifyChoices: ['Yes', 'No'], aps: { category: 'pane.notify.options' } });
  });

  it('clears the alert silently once the question stops waiting, and alerts again after an Undo', async () => {
    const { sender, requests } = await iosSender();
    await sender.observeQuestion({ item: question(), open: true });
    await sender.observeQuestion({ item: question({ state: 'sent' }), open: false });
    await sender.observeQuestion({ item: question(), open: true });

    expect(requests.map(request => request.pushType)).toEqual(['alert', 'background', 'alert']);
    expect(requests[1]?.payload).toEqual({ eventId: 'notify:question-1:clear', hostProfileId: 'profile-1', notifyId: 'question-1', paneId: 'pane-1', sessionPaneId: 'pane-1', panelId: 'panel-1', notifyClear: true, aps: { 'content-available': 1 } });
  });

  it('sends nothing to a phone with Needs Input off', async () => {
    const { sender, requests } = await iosSender();
    await sender.updateControls('client-1', 'ios', 'install-1', { needsInputEnabled: false });
    await sender.observeQuestion({ item: question(), open: true });
    expect(requests).toEqual([]);
  });

  it('sends Android builds that draw buttons a data-only message, and older builds the system alert', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'pane-mobile-notify-fcm-'));
    temporaryDirectories.push(directory);
    const serviceAccountPath = path.join(directory, 'service-account.json');
    const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    await writeFile(serviceAccountPath, JSON.stringify({ project_id: 'project', client_email: 'sender@example.test', private_key: keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
    setEnvironment({ fcmPath: serviceAccountPath });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ access_token: 'access-token' }), { status: 200 })));
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = ['new', 'old'].map(id => ({ id, label: id, tokenHash: 'hash', createdAt: '2026-09-04T00:00:00.000Z' }));
    const requests: Parameters<MobilePushTransport['fcm']>[0][] = [];
    const sender = new MobilePushSender(new ConfigManagerStub(config), {
      apns: async () => ({ status: 200, body: '' }),
      fcm: async request => { requests.push(request); return { status: 200, body: '' }; },
    });
    await sender.register('new', { platform: 'android', token: 'new-token', installationId: 'install-new', hostProfileId: 'profile-1', notifyButtons: true });
    await sender.register('old', { platform: 'android', token: 'old-token', installationId: 'install-old', hostProfileId: 'profile-1' });

    await sender.observeQuestion({ item: question(), open: true });
    await sender.observeQuestion({ item: question({ state: 'answered' }), open: false });

    expect(requests.map(request => request.token)).toEqual(['new-token', 'old-token', 'new-token']);
    expect(requests[0]?.payload).toMatchObject({ message: { android: { priority: 'high' }, data: {
      notifyId: 'question-1', notifyUi: 'options', notifyTitle: 'Drop the users table?', notifySubtitle: 'billing-migration', notifyChoices: '["Drop it","Keep it"]',
    } } });
    expect(requests[0]?.payload.message).not.toHaveProperty('notification');
    expect(requests[1]?.payload).toMatchObject({ message: { notification: { title: 'Drop the users table?' }, data: { notifyId: 'question-1' } } });
    expect(requests[1]?.payload.message).not.toHaveProperty('data.notifySubtitle');
    expect(requests[2]?.payload).toMatchObject({ message: { data: { notifyClear: '1', notifyId: 'question-1' } } });
  });
});

interface AlertWant { body: string; buttons?: string[] }
interface IosAlertPayload { notifyChoices?: string[]; aps: { alert: Record<string, string>; category?: string } }

describe('Notify alerts over the six real cards (V-N6)', () => {
  const item = (fixture: Fixture, agent: boolean): NotifyItem => {
    const card = agent ? withAgentText(fixture) : fixture.card;
    return {
      id: 'card', ui: 'options', state: 'waiting', createdAt: 0, source: { paneId: 'pane-1', name: 'desktop-launch', agent: 'Claude' },
      title: card.title, context: card.context, choices: card.choices, questions: card.questions, compact: card.compact,
    };
  };
  // What each card's alert reads, as the plan's validation table has it (V-N1, V-N3, V-N4).
  const expected = {
    'Q-3': { agent: { body: 'Checks pass, review clean. Goes to phones over the air.', buttons: ['Merge', 'Hold'] }, cut: { body: 'Draft, CI green, review clean.', buttons: ['Merge', 'Hold'] } },
    'Q-13': { agent: { body: 'Checks pass. One small focus issue would ship as known.', buttons: ['Merge', 'Fix first', 'Hold'] }, cut: { body: 'CI green.', buttons: ['Merge as is', 'Fix focus', 'Hold'] } },
    'Q-14': { agent: { body: '4 picks: the plan, what starts it, taps, store build.\nOpen · 4 questions' }, cut: { body: 'Six packages: one Session-at-a-glance activity for Lock Screen, StandBy and…\nOpen · 4 questions' } },
    'Q-6': { agent: { body: '4 looks with stills and motion. One is recommended.\nOpen · 4 choices' }, cut: { body: 'Three directions with stills beside today and motion at 0.25x.\nOpen · 4 choices' } },
    'Q-7': { agent: { body: 'Out of fix rounds. All 3 issues are minor.', buttons: ['Fix them', 'Accept', 'Re-plan'] }, cut: { body: 'Its 3 fix rounds are used.', buttons: ['One more', 'Accept as is', 'Re-plan'] } },
    'Q-2': { agent: { body: 'TestFlight uploads need them. Add on github.com.', buttons: ['Added', 'Later'] }, cut: { body: 'The TestFlight workflow is built and proven unsigned.', buttons: ['Added them', 'Later'] } },
  } satisfies Record<keyof typeof FIXTURES, { agent: AlertWant; cut: AlertWant }>;

  async function relaySender(platform: 'ios' | 'android', answer: (alert: RelayAlert) => Promise<{ status: number; body: string }> = async () => ({ status: 200, body: '' })) {
    setEnvironment({});
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [{ id: 'client-1', label: 'Phone', tokenHash: 'hash', createdAt: '2026-09-04T00:00:00.000Z' }];
    const day = Math.floor(Date.now() / 86_400_000);
    config.host.mobilePush.registrations = [{
      id: 'registration', clientId: 'client-1', installationId: 'install', platform, token: platform === 'ios' ? 'abcd' : 'fcm-token', hostProfileId: 'profile',
      needsInputEnabled: true, completedEnabled: true, notifyButtons: platform === 'android' ? true : undefined, relayGrant: `studio.${day}.sig`,
      recentEventIds: [], createdAt: '2026-09-04T00:00:00.000Z', updatedAt: '2026-09-04T00:00:00.000Z',
    }];
    const sent: RelayAlert[] = [];
    setRelayPushChannel({
      available: () => true, id: () => 'studio',
      send: async (alert) => { sent.push(alert); return answer(alert); },
      grant: async () => ({ status: 200, body: '' }),
    });
    const sender = new MobilePushSender(new ConfigManagerStub(config), {
      apns: async () => { throw new Error('no direct APNs without keys'); },
      fcm: async () => { throw new Error('no direct FCM without keys'); },
    });
    return { sender, sent };
  }
  const iosAlert = (alert: RelayAlert | undefined): IosAlertPayload => {
    if (alert?.platform !== 'ios') throw new Error('expected an iPhone alert');
    // SAFETY: the sender built this payload with iosQuestionPayload, whose aps.alert holds only strings.
    return alert.payload as IosAlertPayload;
  };
  afterEach(() => setRelayPushChannel(null));

  for (const qn of ['Q-3', 'Q-13', 'Q-14', 'Q-6', 'Q-7', 'Q-2'] as const) {
    const fixture: Fixture = FIXTURES[qn];
    for (const agent of [true, false]) {
      it(`${qn} ${agent ? "with the agent's text" : 'as posted'}: headline, who asked, subhead and its buttons`, async () => {
        const { sender, sent } = await relaySender('ios');
        await sender.observeQuestion({ item: item(fixture, agent), open: true });
        const want: AlertWant = expected[qn][agent ? 'agent' : 'cut'];
        const payload = iosAlert(sent[0]);
        expect(payload.aps.alert).toEqual({ title: agent ? fixture.agent.headline : fixture.cut.headline, subtitle: 'desktop-launch', body: want.body });
        expect(payload.notifyChoices).toEqual(want.buttons);
        expect(payload.aps.category).toBe(want.buttons ? 'pane.notify.options' : undefined);
      });
    }
  }

  it('sends only words the desktop takes back as their own choice (V-N2: an installed phone answers with the button text)', async () => {
    for (const fixture of Object.values(FIXTURES)) {
      for (const agent of [true, false]) {
        const { sender, sent } = await relaySender('ios');
        const card = item(fixture, agent);
        await sender.observeQuestion({ item: card, open: true });
        const words = iosAlert(sent[0]).notifyChoices ?? [];
        expect(words.map(word => choiceForButton(card, word))).toEqual((card.choices ?? []).slice(0, words.length).map(choice => choice.label));
      }
    }
  });

  it('puts the recommended choice\'s word first', async () => {
    const { sender, sent } = await relaySender('ios');
    const card = withAgentText(FIXTURES['Q-13']);
    const choices = card.choices?.map((choice, index) => ({ ...choice, recommended: index === 1 }));
    await sender.observeQuestion({ item: { ...item(FIXTURES['Q-13'], true), choices }, open: true });
    expect(iosAlert(sent[0]).notifyChoices).toEqual(['Fix first', 'Merge', 'Hold']);
  });

  it('gives a choice an older agent marked needsText a button like any other (D-653)', async () => {
    const { sender, sent } = await relaySender('ios');
    const choices = [{ label: 'Send it' }, { label: 'Change it', needsText: true }];
    await sender.observeQuestion({ item: { ...item(FIXTURES['Q-13'], true), choices }, open: true });
    expect(iosAlert(sent[0]).notifyChoices).toEqual(['Send it', 'Change it']);
    expect(iosAlert(sent[0]).aps.alert.body).not.toContain('Open ·');
  });

  it('sends Android who asked as notifySubtitle, through the relay', async () => {
    const { sender, sent } = await relaySender('android');
    await sender.observeQuestion({ item: item(FIXTURES['Q-13'], true), open: true });
    expect(sent[0]).toMatchObject({ platform: 'android', message: { data: {
      notifyTitle: 'Merge the desktop launch animation?', notifySubtitle: 'desktop-launch',
      notifyBody: 'Checks pass. One small focus issue would ship as known.', notifyChoices: '["Merge","Fix first","Hold"]',
    } } });
  });

  for (const platform of ['ios', 'android'] as const) {
    it(`resends a ${platform} alert once without who asked when the relay refuses it, and skips it after`, async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const hasSubtitle = (alert: RelayAlert) => JSON.stringify(alert).includes('desktop-launch');
      const { sender, sent } = await relaySender(platform, async (alert) => {
        if (hasSubtitle(alert)) throw new RelayRequestError('bad-request', 'payload must hold only the fields Pane sends, each string at most 1024 bytes');
        return { status: 200, body: '' };
      });
      await sender.observeQuestion({ item: item(FIXTURES['Q-13'], true), open: true });
      expect(sent.map(hasSubtitle)).toEqual([true, false]);
      expect(JSON.stringify(sent[1])).toContain('Merge the desktop launch animation?');
      // The alert counts as delivered: the phone's status shows no failure.
      expect(sender.getStatus('client-1', platform, 'install')).toMatchObject({ code: 'PUSH_READY' });

      await sender.observeQuestion({ item: { ...item(FIXTURES['Q-3'], true), id: 'second' }, open: true });
      expect(sent.map(hasSubtitle)).toEqual([true, false, false]);
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });
  }

  it('does not resend for a refusal other than a bad request', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { sender, sent } = await relaySender('ios', async () => { throw new RelayRequestError('throttled', 'Too many alerts'); });
    await sender.observeQuestion({ item: item(FIXTURES['Q-13'], true), open: true });
    expect(sent).toHaveLength(1);
    vi.restoreAllMocks();
  });
});

describe('widget updates', () => {
  const status = (state: 'working' | 'idle' | 'blocked', panelId = 'panel-1') => ({ sessionId: 'pane-1', panelId, state, reason: state, agentType: 'claude' });

  async function host(registration: { widgets?: boolean; needsInputEnabled?: boolean } = { widgets: true }) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const directory = await mkdtemp(path.join(os.tmpdir(), 'pane-mobile-widgets-'));
    temporaryDirectories.push(directory);
    const keyPath = path.join(directory, 'AuthKey.p8');
    await writeFile(keyPath, generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
    setEnvironment({ team: 'TEAM', key: 'KEY', keyPath, topic: 'com.dcouple.pane.mobile', environment: 'production' });
    const config = createDefaultRemoteDaemonConfig();
    config.host.clients = [{ id: 'client-1', label: 'Phone', tokenHash: 'hash', createdAt: '2026-09-04T00:00:00.000Z' }];
    config.host.clients.push({ id: 'client-2', label: 'Tablet', tokenHash: 'hash-2', createdAt: '2026-09-04T00:00:00.000Z' });
    const requests: Parameters<MobilePushTransport['apns']>[0][] = [];
    const messages: Parameters<MobilePushTransport['fcm']>[0][] = [];
    const answers = { apns: 200 };
    const sender = new MobilePushSender(new ConfigManagerStub(config), {
      // A provider round trip takes time, so two phones are never woken at the same instant.
      apns: async request => { requests.push(request); await new Promise(resolve => setTimeout(resolve, 200)); return { status: answers.apns, body: '' }; },
      fcm: async request => { messages.push(request); return { status: 200, body: '' }; },
    });
    await sender.register('client-1', { platform: 'ios', token: 'token', installationId: 'install-1', hostProfileId: 'profile-1', ...registration });
    const secondPhone = () => sender.register('client-2', { platform: 'ios', token: 'token-2', installationId: 'install-2', hostProfileId: 'profile-2', widgets: true });
    /** Runs `action` to its end with the providers' round trips included. */
    const settle = async (action: Promise<unknown>) => { await vi.advanceTimersByTimeAsync(2000); await action; };
    return { sender, requests, messages, answers, secondPhone, settle };
  }

  it('wakes a phone with a widget silently when an agent starts working, with nothing but the computer in it', async () => {
    const { sender, requests, settle } = await host();
    await settle(sender.observeStatus(status('working')));

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ pushType: 'background', payload: { hostProfileId: 'profile-1', aps: { 'content-available': 1 } } });
    expect(Object.keys(requests[0]?.payload ?? {}).sort()).toEqual(['aps', 'eventId', 'hostProfileId']);
  });

  it('sends a phone without a widget nothing but its alerts', async () => {
    const { sender, requests, settle } = await host({});
    await settle(sender.observeStatus(status('working')));
    await settle(sender.observeStatus(status('idle')));

    expect(requests).toHaveLength(0);
  });

  it('wakes a phone once per quiet time, and once more at its end for the changes in between', async () => {
    const { sender, requests, settle } = await host();
    await settle(sender.observeStatus(status('working')));
    await settle(sender.observeStatus(status('idle')));
    await settle(sender.observeStatus(status('working', 'panel-2')));
    await settle(sender.observeStatus(status('working')));
    expect(requests).toHaveLength(1);

    // The four changes above took eight seconds of provider time.
    await vi.advanceTimersByTimeAsync(WIDGET_NUDGE_MS - 10_000);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(requests).toHaveLength(2);

    // Nothing changed since: the phone is left alone.
    await vi.advanceTimersByTimeAsync(WIDGET_NUDGE_MS * 3);
    expect(requests).toHaveLength(2);
  });

  it('counts an alert as the wake: it carries content-available, and no silent push follows it', async () => {
    const { sender, requests, settle } = await host();
    await settle(sender.observeStatus(status('blocked')));

    expect(requests).toHaveLength(1);
    expect(requests[0]?.payload.aps).toMatchObject({ alert: { body: 'Pane is blocked' }, 'content-available': 1 });

    // Three hours with no change: the alert was the wake, so nothing else is ever sent for it.
    await vi.advanceTimersByTimeAsync(WIDGET_NUDGE_MS * 9);
    expect(requests).toHaveLength(1);
  });

  it('sends two phones their alerts and then nothing, however long nothing changes', async () => {
    const { sender, requests, secondPhone, settle } = await host();
    await secondPhone();
    await settle(sender.observeStatus(status('blocked')));
    expect(requests.map(request => request.pushType ?? 'alert')).toEqual(['alert', 'alert']);

    await vi.advanceTimersByTimeAsync(WIDGET_NUDGE_MS * 9);
    expect(requests).toHaveLength(2);
  });

  it('sends two phones one silent push each for a change, and one more each for a change inside their quiet time', async () => {
    const { sender, requests, secondPhone, settle } = await host();
    await secondPhone();
    await settle(sender.observeStatus(status('working')));
    expect(requests.map(request => request.token)).toEqual(['token', 'token-2']);
    await settle(sender.observeStatus(status('idle')));

    await vi.advanceTimersByTimeAsync(WIDGET_NUDGE_MS * 9);
    expect(requests.map(request => request.token).sort()).toEqual(['token', 'token', 'token-2', 'token-2']);
  });

  it('wakes a phone for a change that follows an alert, once its quiet time ends', async () => {
    const { sender, requests, settle } = await host();
    await settle(sender.observeStatus(status('blocked')));
    await settle(sender.observeStatus(status('working')));
    expect(requests).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(WIDGET_NUDGE_MS);
    expect(requests.map(request => request.pushType ?? 'alert')).toEqual(['alert', 'background']);
    await vi.advanceTimersByTimeAsync(WIDGET_NUDGE_MS * 9);
    expect(requests).toHaveLength(2);
  });

  it('tries a silent push that failed again after the quiet time, not on every change', async () => {
    const { sender, requests, answers, settle } = await host();
    answers.apns = 503;
    await settle(sender.observeStatus(status('working')));
    await settle(sender.observeStatus(status('idle')));
    expect(requests).toHaveLength(1);

    answers.apns = 200;
    await vi.advanceTimersByTimeAsync(WIDGET_NUDGE_MS + 2000);
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(WIDGET_NUDGE_MS * 9);
    expect(requests).toHaveLength(2);
  });

  it('sends an Android phone a data-only message with nothing but the computer in it', async () => {
    vi.stubEnv('PANE_FCM_SERVICE_ACCOUNT_PATH', '');
    const { sender, messages, settle } = await host({});
    const relayed: RelayAlert[] = [];
    setRelayPushChannel({ available: () => true, id: () => 'studio', send: async alert => { relayed.push(alert); return { status: 200, body: '' }; }, grant: async () => ({ status: 200, body: '' }) });
    try {
      await sender.register('client-2', { platform: 'android', token: 'fcm-token', installationId: 'install-3', hostProfileId: 'profile-3', widgets: true });
      await sender.confirmGrant('client-2', { platform: 'android', installationId: 'install-3', grant: `studio.${Math.floor(Date.now() / 86_400_000)}.sig` });
      await settle(sender.observeStatus(status('working')));
    } finally {
      setRelayPushChannel(null);
    }
    expect(messages).toHaveLength(0);
    expect(relayed).toHaveLength(1);
    // The whole message: a token and the two ids, with no alert for the system to draw.
    expect(relayed[0]).toEqual(expect.objectContaining({ platform: 'android', message: { token: 'fcm-token', data: { eventId: expect.stringMatching(/^widgets:/), hostProfileId: 'profile-3' } } }));
  });

  it('wakes a phone that has Needs Input off when an agent blocks or a question opens', async () => {
    const { sender, requests, settle } = await host({ widgets: true, needsInputEnabled: false });
    await settle(sender.observeStatus(status('blocked')));
    expect(requests.map(request => request.pushType)).toEqual(['background']);

    await vi.advanceTimersByTimeAsync(WIDGET_NUDGE_MS);
    const item: NotifyItem = { id: 'question-1', ui: 'approve', title: 'Ship it?', state: 'waiting', createdAt: 0, source: { name: 'release' } };
    await settle(sender.observeQuestion({ item, open: true }));
    expect(requests.map(request => request.pushType)).toEqual(['background', 'background']);
  });

  it('stops when the phone registers again without a widget', async () => {
    const { sender, requests, settle } = await host();
    await sender.register('client-1', { platform: 'ios', token: 'token', installationId: 'install-1', hostProfileId: 'profile-1' });
    await settle(sender.observeStatus(status('working')));

    expect(requests).toHaveLength(0);
  });
});

describe('phones registered from the owner\'s Tailscale login', () => {
  const owner = 'tailnet:owner@example.com';
  async function sharedKeyHost(answer: (environment: string) => number = () => 200) {
    setEnvironment({});
    const privateKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const manager = new ConfigManagerStub(createDefaultRemoteDaemonConfig(), { teamId: 'TEAM', keyId: 'KEY', privateKey, topic: 'com.dcouple.pane.mobile', environment: 'production' });
    const environments: string[] = [];
    const sender = new MobilePushSender(manager, {
      apns: async request => {
        environments.push(request.environment);
        const status = answer(request.environment);
        return { status, body: status === 200 ? '' : '{"reason":"BadDeviceToken"}' };
      },
      fcm: async () => ({ status: 200, body: '' }),
    });
    await sender.register(owner, { platform: 'ios', token: 'token', installationId: 'install-1', hostProfileId: 'profile-1' });
    return { manager, sender, environments };
  }
  const ask = (id: string): NotifyItem => ({ id, ui: 'approve', title: 'Ship it?', state: 'waiting', createdAt: 0, source: { name: 'billing', agent: 'Claude' } });

  it('keeps the registration through other config writes and alerts it', async () => {
    const { manager, sender, environments } = await sharedKeyHost();
    await sender.observeStatus({ sessionId: 'pane', panelId: 'panel', state: 'working', reason: null, agentType: 'claude' });
    await sender.observeQuestion({ item: ask('q-1'), open: true });

    expect(environments).toEqual(['production']);
    expect(manager.config.host.mobilePush.registrations).toMatchObject([{ clientId: owner, installationId: 'install-1' }]);
    expect(sender.getStatus(owner, 'ios', 'install-1')).toMatchObject({ registration: 'registered', provider: 'ready' });
  });

  it('tries the other APNs endpoint once on BadDeviceToken, then goes straight to the one that worked', async () => {
    const { manager, sender, environments } = await sharedKeyHost(environment => (environment === 'sandbox' ? 200 : 400));
    await sender.observeQuestion({ item: ask('q-1'), open: true });
    await sender.observeQuestion({ item: ask('q-2'), open: true });

    expect(environments).toEqual(['production', 'sandbox', 'sandbox']);
    expect(manager.config.host.mobilePush.registrations[0]?.revokedAt).toBeUndefined();
  });

  it('revokes the phone when both APNs endpoints refuse its token', async () => {
    const { manager, sender, environments } = await sharedKeyHost(() => 400);
    await sender.observeQuestion({ item: ask('q-1'), open: true });
    await sender.observeQuestion({ item: ask('q-2'), open: true });

    expect(environments).toEqual(['production', 'sandbox']);
    expect(manager.config.host.mobilePush.registrations[0]?.revokedAt).toEqual(expect.any(String));
  });

  it('says so in the log when a question has no phone to alert', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const sender = new MobilePushSender(new ConfigManagerStub(createDefaultRemoteDaemonConfig()));
    await sender.observeQuestion({ item: ask('q-1'), open: true });
    expect(log).toHaveBeenCalledWith('[Pane mobile push] No phone is registered for alerts on this computer', { kind: 'question' });
  });
});

class ConfigManagerStub {
  config: RemoteDaemonConfig;
  constructor(config: RemoteDaemonConfig, private readonly apns?: ApnsCredentialConfig) { this.config = config; }
  getConfig() { return { remoteDaemon: this.config, apns: this.apns }; }
  async updateConfigWith(update: (current: { remoteDaemon?: RemoteDaemonConfig }) => { remoteDaemon: RemoteDaemonConfig }): Promise<{ remoteDaemon: RemoteDaemonConfig }> {
    this.config = update(this.getConfig()).remoteDaemon;
    return { remoteDaemon: this.config };
  }
}

function setEnvironment(values: { team?: string; key?: string; keyPath?: string; topic?: string; environment?: string; fcmPath?: string }): void {
  setEnvironmentValue('PANE_APNS_TEAM_ID', values.team);
  setEnvironmentValue('PANE_APNS_KEY_ID', values.key);
  setEnvironmentValue('PANE_APNS_KEY_PATH', values.keyPath);
  setEnvironmentValue('PANE_APNS_TOPIC', values.topic);
  setEnvironmentValue('PANE_APNS_ENVIRONMENT', values.environment);
  setEnvironmentValue('PANE_FCM_SERVICE_ACCOUNT_PATH', values.fcmPath);
}
function setEnvironmentValue(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

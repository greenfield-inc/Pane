import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigManager } from './configManager';
import { LeaderboardService } from './leaderboardService';
import { remotePaneClientController } from '../daemon/client/remotePaneClient';
import { ShellDetector } from '../utils/shellDetector';
import type { LeaderboardSnapshot } from '../../../shared/types/leaderboard';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';

const INSTALL_ID = 'install_00000000-0000-4000-8000-000000000000';
const MINUTE_MS = 60_000;

const mocks = {
  getLeaderboardSnapshot: vi.fn(),
  getStatus: vi.fn(),
  getMachineIdentity: vi.fn(),
};

/** This computer, and the host the window shows. */
const LOCAL = { machineId: 'a'.repeat(64), submitSecret: 'b'.repeat(64) };
const REMOTE = { machineId: 'c'.repeat(64), submitSecret: 'd'.repeat(64) };

function snapshot(tokens: number): LeaderboardSnapshot {
  const counts = {
    inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
    messageCount: tokens > 0 ? 1 : 0,
  };
  const totals = { ...counts, totalTokens: tokens, estimatedCostUsd: 1, costIncomplete: false, cacheSavingsUsd: 0 };
  return {
    ...LOCAL,
    totals: { ...totals, cacheCreation1hTokens: 0 },
    byModel: tokens > 0 ? [{ ...totals, model: 'gpt-5', provider: 'codex' }] : [],
    daily: tokens > 0
      ? [{ date: '2026-12-10', models: [{ ...counts, cacheCreation1hTokens: 0, model: 'gpt-5', provider: 'codex' }] }]
      : [],
  };
}

describe('LeaderboardService', () => {
  let paneDir: string;
  let configManager: ConfigManager;
  let service: LeaderboardService;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  function leaderboard() {
    return configManager.getConfig().leaderboard;
  }

  function sent(call = 0) {
    const init = fetchMock.mock.calls[call][1];
    return { method: init?.method, body: decodeBoundary(JSON.parse(String(init?.body)), boundary.jsonObject) };
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv('DO_NOT_TRACK', '0');
    paneDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-leaderboard-'));
    vi.stubEnv('PANE_DIR', paneDir);
    configManager = new ConfigManager();
    await configManager.initialize();
    await configManager.updateConfig({
      analytics: { enabled: true, installId: INSTALL_ID, githubUsername: 'windows-user' },
      leaderboard: { optIn: true },
    });
    // The window shows a remote host for every test here: whatever goes through it gets that host's usage.
    vi.spyOn(remotePaneClientController, 'invoke').mockImplementation(async (channel: string) => ({
      success: true, data: channel === 'usage:get-status' ? { scanning: false } : { ...snapshot(1200), ...REMOTE },
    }));
    mocks.getLeaderboardSnapshot.mockResolvedValue(snapshot(12));
    mocks.getStatus.mockReturnValue({ scanning: false });
    mocks.getMachineIdentity.mockResolvedValue(LOCAL);
    fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({
      rank: 4, displayName: '@windows-user', verified: false, total: 10, installs: 1,
    })));
    vi.stubGlobal('fetch', fetchMock);
    service = new LeaderboardService(configManager, mocks);
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await fs.rm(paneDir, { recursive: true, force: true });
  });

  describe('usage source', () => {
    it("sends this computer's usage and id, and exactly the agreed fields, while the window shows another host", async () => {
      await service.submit();

      const { submittedAtMs, paneVersion, ...body } = sent().body;
      expect(submittedAtMs).toEqual(expect.any(Number));
      expect(paneVersion).toEqual(expect.any(String));
      expect(body).toEqual({
        schemaVersion: 2, ...LOCAL, installId: INSTALL_ID, githubUsername: 'windows-user', windowDays: 30,
        totalTokens: 12, inputTokens: 12, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
        cacheCreation1hTokens: 0, messageCount: 1, estimatedCostUsd: 1, costIncomplete: false, cacheSavingsUsd: 0,
        byModel: [{
          model: 'gpt-5', provider: 'codex', inputTokens: 12, outputTokens: 0, cacheReadTokens: 0,
          cacheCreationTokens: 0, totalTokens: 12, estimatedCostUsd: 1, costIncomplete: false,
        }],
        daily: [{ date: '2026-12-10', models: [{
          model: 'gpt-5', provider: 'codex', inputTokens: 12, outputTokens: 0, cacheReadTokens: 0,
          cacheCreationTokens: 0, cacheCreation1hTokens: 0, messageCount: 1,
        }] }],
      });
      expect(leaderboard()).toMatchObject({ lastRank: 4, lastDisplayName: '@windows-user' });
      expect(JSON.stringify(leaderboard())).not.toContain(REMOTE.machineId);
    });

    it('refuses to send a half-read index or no usage, and says why', async () => {
      mocks.getStatus.mockReturnValue({ scanning: true });
      await expect(service.submit()).rejects.toThrow('still reading');
      mocks.getStatus.mockReturnValue({ scanning: false });
      mocks.getLeaderboardSnapshot.mockResolvedValue(snapshot(0));
      await expect(service.submit()).rejects.toThrow('No agent usage');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('creates the install id when there is none', async () => {
      await configManager.updateConfig({ analytics: { enabled: true, installId: undefined } });
      await service.submit();
      expect(sent().body.installId).toMatch(/^install_[0-9a-f-]{36}$/);
    });

    it('keeps the model name of an id longer than the server takes', async () => {
      const usage = snapshot(5);
      const arn = `arn:aws:bedrock:us-east-1:000000000000:inference-profile/${'x'.repeat(40)}/us.anthropic.claude-sonnet-5`;
      usage.daily[0].models[0].model = arn;
      usage.byModel[0].model = arn;
      mocks.getLeaderboardSnapshot.mockResolvedValue(usage);
      await service.submit();
      const body = JSON.stringify(sent().body);
      expect(body).toContain('us.anthropic.claude-sonnet-5"');
      expect(body).not.toContain('arn:aws');
    });
  });

  describe('joining and leaving', () => {
    beforeEach(() => configManager.updateConfig({ leaderboard: undefined }));

    it("opts in once the server accepts, sending the machine's own secret", async () => {
      await service.join();
      expect(leaderboard()).toMatchObject({ optIn: true, lastRank: 4 });
      expect(sent(0).body.submitSecret).toBe(LOCAL.submitSecret);
    });

    it('stays out when the first submission fails', async () => {
      fetchMock.mockResolvedValue(new Response('no', { status: 500 }));
      await expect(service.join()).rejects.toThrow('500');
      expect(await service.getStatus()).toMatchObject({ optIn: false, lastRank: null });
    });

    it('explains a refused secret', async () => {
      fetchMock.mockResolvedValue(new Response('forbidden', { status: 403 }));
      await expect(service.join()).rejects.toThrow('another Pane install');
    });

    it("removes this computer's entry", async () => {
      await service.join();
      fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

      await service.leave();

      expect(sent(1)).toEqual({ method: 'DELETE', body: { installId: INSTALL_ID, ...LOCAL } });
      expect(await service.getStatus()).toMatchObject({ optIn: false, lastRank: null, lastDisplayName: null, lastSubmittedAtMs: null });
      expect(leaderboard()?.pendingLeave).toBeUndefined();
    });

    // Earlier versions saved the id and secret of the host the window showed.
    it.each([
      ['leaving', { optIn: true, lastMachineId: REMOTE.machineId, lastSubmitSecret: REMOTE.submitSecret }],
      ['retrying a removal', { optIn: false, pendingLeave: { installId: INSTALL_ID, ...REMOTE } }],
    ])("removes this computer's entry, not a host's an earlier version saved, when %s", async (action, saved) => {
      await configManager.updateConfig({ leaderboard: saved });
      fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

      await (action === 'leaving' ? service.leave() : service.submitAfterScan());

      expect(fetchMock).toHaveBeenCalledOnce();
      expect(sent()).toEqual({ method: 'DELETE', body: { installId: INSTALL_ID, ...LOCAL } });
      expect(JSON.stringify(leaderboard())).not.toContain(REMOTE.machineId);
    });

    it('keeps a removal the server did not confirm, and retries it after the next scan', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      await service.join();
      fetchMock.mockResolvedValue(new Response('down', { status: 503 }));
      await service.leave();
      expect(leaderboard()).toMatchObject({ optIn: false, pendingLeave: { installId: INSTALL_ID } });

      fetchMock.mockResolvedValue(new Response(null, { status: 404 }));
      await service.submitAfterScan();
      expect(sent(2)).toEqual({ method: 'DELETE', body: { installId: INSTALL_ID, ...LOCAL } });
      expect(leaderboard()?.pendingLeave).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('drops a pending removal on joining again', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      await service.join();
      fetchMock.mockResolvedValueOnce(new Response('down', { status: 503 }));
      await service.leave();
      await service.join();
      expect(leaderboard()).toMatchObject({ optIn: true });
      expect(leaderboard()?.pendingLeave).toBeUndefined();
    });

    it('stays out when leaving overlaps a submission in flight', async () => {
      await service.join();
      await Promise.all([service.submit(), service.leave()]);
      expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'POST', 'DELETE']);
      expect(sent(2).body).toMatchObject(LOCAL);
      expect(leaderboard()?.optIn).toBe(false);
    });
  });

  describe('after a usage scan', () => {
    it('submits, then not again for 15 minutes', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      await service.submitAfterScan();
      vi.setSystemTime(Date.now() + 14 * MINUTE_MS);
      await service.submitAfterScan();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + MINUTE_MS);
      await service.submitAfterScan();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('passes quietly over a machine without usage, and tries again next time', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mocks.getLeaderboardSnapshot.mockResolvedValue(snapshot(0));
      await service.submitAfterScan();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();

      mocks.getLeaderboardSnapshot.mockResolvedValue(snapshot(12));
      await service.submitAfterScan();
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('does not reject when the server is unreachable', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      fetchMock.mockRejectedValue(new Error('offline'));
      await expect(service.submitAfterScan()).resolves.toBeUndefined();
    });
  });

  it.each(['not opted in', 'DO_NOT_TRACK'])('does not read usage or submit when %s', async reason => {
    if (reason === 'DO_NOT_TRACK') {
      vi.stubEnv('DO_NOT_TRACK', '1');
      service = new LeaderboardService(configManager, mocks);
      await expect(service.join()).rejects.toThrow('DO_NOT_TRACK');
    } else {
      await configManager.updateConfig({ leaderboard: { optIn: false } });
    }
    await expect(service.submit()).rejects.toThrow();
    await service.submitAfterScan();
    expect(mocks.getLeaderboardSnapshot).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')('starts no shell when built, and joins only after the login shell answered DO_NOT_TRACK', async () => {
    const shell = path.join(paneDir, 'sh');
    const started = path.join(paneDir, 'started');
    const release = path.join(paneDir, 'release');
    await fs.writeFile(shell, `#!/bin/sh\ntouch '${started}'\nwhile ! test -e '${release}'; do sleep 0.01; done\nexport DO_NOT_TRACK=1\neval "$4"\n`, { mode: 0o755 });
    vi.stubEnv('DO_NOT_TRACK', '');
    vi.stubEnv('RUNPANE_TELEMETRY_DISABLED', '');
    vi.stubEnv('SHELL', shell);
    ShellDetector.getDefaultShell(undefined, true);
    try {
      service = new LeaderboardService(configManager, mocks);
      await expect(fs.access(started)).rejects.toThrow();

      const joining = service.join().catch((error: Error) => error.message);
      await vi.waitFor(() => fs.access(started));
      expect(mocks.getLeaderboardSnapshot).not.toHaveBeenCalled();
      await fs.writeFile(release, '');
      expect(await joining).toContain('DO_NOT_TRACK');
      expect(await service.getStatus()).toMatchObject({ doNotTrack: true });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      ShellDetector.getDefaultShell(undefined, true);
    }
  });

  it('reads the board for the asked window, past the CDN copy once this app changed it', async () => {
    await service.fetchLeaderboard();
    await service.fetchLeaderboard('7d');
    await service.submit();
    await service.fetchLeaderboard('7d');

    const urls = fetchMock.mock.calls.map(([url]) => String(url)).filter(url => !url.endsWith('/submit'));
    expect(urls[0]).toMatch(/\/api\/runpane\/leaderboard\?window=30d$/);
    expect(urls[1]).toMatch(/\?window=7d$/);
    expect(urls[2]).toMatch(/\?window=7d&changed=\d+$/);
  });
});

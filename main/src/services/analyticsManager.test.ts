import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsManager } from './analyticsManager';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import type { AnalyticsEnvironment } from '../../../shared/types/analyticsEnvironment';
import * as optOut from '../utils/environmentOptOut';

const environment: AnalyticsEnvironment = {
  ci: true, ci_provider: 'github_actions', container: true, display: 'virtual',
  in_wsl: false, packaged: true, custom_pane_dir: false, automated: true,
};

const send = vi.fn<(url: string, options: RequestInit) => Promise<Response>>().mockResolvedValue(new Response());

function setup(appPath = '/Applications/Pane.app/Contents/Resources/app.asar', isInstalledApp = true) {
  const config = {
    isAnalyticsEnabled: vi.fn(() => true),
    getOrCreateAnalyticsInstallId: vi.fn(async () => 'install_11111111-1111-4111-8111-111111111111'),
    isVerbose: () => false,
    getAnalyticsSettings: () => ({
      installId: 'install_11111111-1111-4111-8111-111111111111',
      distinctId: 'email:private@example.com',
      githubUsername: 'private-user',
      gitUserName: 'Private Name',
    }),
  };
  return { config, analytics: new AnalyticsManager(config, {
    fetch: send,
    getVersion: () => '2.4.152',
    getAppPath: () => appPath,
    isInstalledApp: () => isInstalledApp,
    getEnvironment: () => environment,
  }) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  send.mockReset().mockResolvedValue(new Response());
});

describe('before the login shell has said whether DO_NOT_TRACK is set', () => {
  it.each([['allows it', 'allowed', 3], ['says no', 'opted-out', 0]] as const)('sends nothing, and once the shell %s: %s', async (_name, answer, expected) => {
    let state: ReturnType<typeof optOut.environmentOptOut> = 'asking';
    let answered!: () => void;
    const asked = new Promise<void>((resolve) => { answered = resolve; });
    vi.spyOn(optOut, 'environmentOptOut').mockImplementation(() => state);
    vi.spyOn(optOut, 'askEnvironmentOptOut').mockReturnValue(asked);
    const { config, analytics } = setup();
    config.isAnalyticsEnabled.mockImplementation(() => state === 'allowed');
    try {
      analytics.track('runpane_local_control_failed', { action: 'panels:input', status: 'failure' });
      analytics.captureException(new Error('early'), 'main-uncaught');
      analytics.startHeartbeat();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(send).not.toHaveBeenCalled();

      state = answer;
      answered();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(send).toHaveBeenCalledTimes(expected);
    } finally {
      analytics.stopHeartbeat();
      vi.restoreAllMocks();
    }
  });
});

describe('app error telemetry', () => {
  it('sends handled CLI failures as ordinary events without account or SDK context', async () => {
    const { analytics } = setup();
    analytics.track('runpane_local_control_failed', {
      action: 'panels:input', status: 'failure', command_ok: false, failure_kind: 'handled',
      error_type: 'Error', error_code: 'EACCES', failure_category: 'permission',
      error: 'secret', input: 'private prompt', repo_path: '/Users/private/repo',
    });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const options = decodeBoundary(send.mock.calls[0][1], boundary.object({ body: boundary.string }));
    expect(JSON.parse(options.body)).toMatchObject({ event: 'runpane_local_control_failed', properties: {
      action: 'panels:input', error_code: 'EACCES', failure_kind: 'handled',
      distinct_id: 'install:install_11111111-1111-4111-8111-111111111111',
    } });
    expect(options.body).not.toMatch(/secret|private|Users|\$exception|\$current_url|github/);
  });

  it('sends only allowlisted exception context and packaged frames without a renderer', async () => {
    const { analytics } = setup();
    const error = Object.assign(new TypeError('secret token prompt source /Users/private/repo'), { code: 'secret-token' });
    error.stack = 'TypeError: secret token prompt source\n' +
      '    at privateFunction (file:///Applications/Pane.app/Contents/Resources/app.asar/frontend/dist/assets/main-abc123.js:24:8)\n' +
      '    at privateFunction (/Users/private/repo/source.js:9:1)\n' +
      '    at envSecret (node:internal/foo:1:2)\n' +
      '    at doWork (/Applications/Pane.app/Contents/Resources/app.asar/main/dist/main/src/index.js:12:3)';
    analytics.captureException(error, 'react-boundary');
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const options = decodeBoundary(send.mock.calls[0][1], boundary.object({ body: boundary.string }));
    const payload = decodeBoundary(JSON.parse(options.body), boundary.jsonObject);
    expect(payload.event).toBe('$exception');
    expect(payload.properties).toMatchObject({
      distinct_id: 'install:install_11111111-1111-4111-8111-111111111111',
      $process_person_profile: false,
      app_version: '2.4.152',
      error_type: 'TypeError',
      error_code: 'unknown',
      source: 'react-boundary',
      $exception_list: [{
        type: 'TypeError', value: 'Pane react-boundary (unknown)',
        mechanism: { handled: true, synthetic: false },
        stacktrace: { type: 'raw', frames: [
          { platform: 'custom', lang: 'javascript', function: '[app]', filename: 'main/dist/main/src/index.js', lineno: 12, colno: 3, in_app: true },
          { platform: 'custom', lang: 'javascript', function: '[app]', filename: 'frontend/dist/assets/main-abc123.js', lineno: 24, colno: 8, in_app: true },
        ] },
      }],
    });
    expect(options.body).not.toMatch(/secret|private|Users|Applications|prompt|source\.js/);
    expect(send.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('honors opt-out before both ordinary events and exceptions', async () => {
    const { config, analytics } = setup();
    config.isAnalyticsEnabled.mockReturnValue(false);
    analytics.track('app_opened');
    analytics.captureException(new Error('private'), 'main-uncaught');
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
    config.isAnalyticsEnabled.mockReturnValue(true);
    analytics.captureException(new Error('private'), 'main-uncaught');
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });

  it('keeps a Windows packaged frame after a malformed file URL without leaking its absolute path', async () => {
    const { analytics } = setup('C:\\Users\\private\\AppData\\Local\\Pane\\resources\\app.asar');
    const error = new TypeError('private prompt');
    error.stack = 'TypeError: private prompt\n' +
      '    at secret (file:///C:/Users/private/%ZZ/frontend/dist/assets/main.js:1:2)\n' +
      '    at secret (file:///C:/Users/private/AppData/Local/Pane/resources/app.asar/frontend/dist/assets/main-abc123.js:17:4)\n' +
      '    at secret (C:\\Users\\private\\repo\\source.js:99:8)';
    analytics.captureException(error, 'renderer-error');
    expect(send).toHaveBeenCalledTimes(1);
    const options = decodeBoundary(send.mock.calls[0][1], boundary.object({ body: boundary.string }));
    const payload = decodeBoundary(JSON.parse(options.body), boundary.jsonObject);
    expect(payload.properties).toMatchObject({ $exception_list: [{ stacktrace: { frames: [
      { platform: 'custom', lang: 'javascript', function: '[app]', filename: 'frontend/dist/assets/main-abc123.js', lineno: 17, colno: 4, in_app: true },
    ] } }] });
    expect(options.body).not.toMatch(/private|Users|AppData|C:|%ZZ|prompt/);
  });

  it('deduplicates crashes, caps an error loop, and starts a new hourly budget', async () => {
    vi.useFakeTimers();
    const { analytics } = setup();
    for (let i = 0; i < 100; i++) analytics.captureException(new Error('ignored'), 'renderer-crash');
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    for (let minute = 0; minute < 55; minute += 5) {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      analytics.captureException(new Error('ignored'), 'renderer-crash');
      analytics.captureException(new Error('ignored'), 'renderer-oom');
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(send).toHaveBeenCalledTimes(20);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    analytics.captureException(new Error('ignored'), 'renderer-crash');
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(21);
  });

  it('keeps duplicate suppression across an hourly budget reset', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { analytics } = setup();
    await vi.advanceTimersByTimeAsync(3_599_000);
    analytics.captureException(undefined, 'renderer-crash');
    await vi.advanceTimersByTimeAsync(1_000);
    analytics.captureException(undefined, 'renderer-crash');
    expect(send).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(299_000);
    analytics.captureException(undefined, 'renderer-crash');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('bounds simultaneous requests and contains synchronous transport failures', async () => {
    const { analytics } = setup();
    let complete: (response: Response) => void = () => {};
    send.mockReturnValue(new Promise<Response>(resolve => { complete = resolve; }));
    for (const source of ['main-uncaught', 'renderer-error', 'renderer-rejection', 'react-boundary', 'renderer-crash'] as const) {
      expect(() => analytics.captureException(new Error('private'), source)).not.toThrow();
    }
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(4));
    complete(new Response());
    await Promise.resolve();
    await Promise.resolve();
    send.mockImplementation(() => { throw new Error('network failure'); });
    expect(() => analytics.captureException(undefined, 'shutdown')).not.toThrow();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(5));
  });
});

describe('install heartbeat', () => {
  const DAY = 24 * 60 * 60 * 1000;

  function heartbeatBody(call: number) {
    const options = decodeBoundary(send.mock.calls[call][1], boundary.object({ body: boundary.string }));
    return decodeBoundary(JSON.parse(options.body), boundary.jsonObject);
  }

  it('sends only the install ID, version, OS and environment tags at start and every 24 hours', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-19T12:00:00.000Z'));
    const { analytics } = setup();
    analytics.startHeartbeat();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe('https://runpane.com/api/c/capture/');
    expect(heartbeatBody(0)).toEqual({
      api_key: 'phc_wir25CCsjr2NsZGEdlWNdvwcNG1XDjhxc9RyL5KDCf1',
      event: 'app_heartbeat',
      properties: {
        distinct_id: 'install:install_11111111-1111-4111-8111-111111111111',
        app_version: '2.4.152',
        platform: process.platform,
        ...environment,
        $process_person_profile: false,
      },
      timestamp: '2026-10-19T12:00:00.000Z',
    });

    await vi.advanceTimersByTimeAsync(DAY - 1);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(send).toHaveBeenCalledTimes(3);
    expect(heartbeatBody(2).event).toBe('app_heartbeat');
  });

  it('creates an install ID when the install has none', async () => {
    const { config, analytics } = setup();
    config.getOrCreateAnalyticsInstallId.mockResolvedValue('install_22222222-2222-4222-8222-222222222222');
    analytics.startHeartbeat();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(config.getOrCreateAnalyticsInstallId).toHaveBeenCalled();
    expect(heartbeatBody(0).properties).toMatchObject({ distinct_id: 'install:install_22222222-2222-4222-8222-222222222222' });
  });

  it('sends nothing outside the installed app', async () => {
    vi.useFakeTimers();
    const { config, analytics } = setup(undefined, false);
    analytics.startHeartbeat();
    await vi.advanceTimersByTimeAsync(2 * DAY);
    expect(send).not.toHaveBeenCalled();
    expect(config.getOrCreateAnalyticsInstallId).not.toHaveBeenCalled();
  });

  it('follows the analytics toggle at each beat', async () => {
    vi.useFakeTimers();
    const { config, analytics } = setup();
    config.isAnalyticsEnabled.mockReturnValue(false);
    analytics.startHeartbeat();
    await vi.advanceTimersByTimeAsync(DAY);
    expect(send).not.toHaveBeenCalled();
    expect(config.getOrCreateAnalyticsInstallId).not.toHaveBeenCalled();

    config.isAnalyticsEnabled.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(send).toHaveBeenCalledTimes(1);

    config.isAnalyticsEnabled.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(send).toHaveBeenCalledTimes(1);
    analytics.stopHeartbeat();
  });

  it('cancels a request that hangs past 1.5 seconds', async () => {
    const { analytics } = setup();
    const started = performance.now();
    let abortedAfter: number | undefined;
    send.mockImplementationOnce((_url, { signal }) => new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener('abort', () => {
        abortedAfter = performance.now() - started;
        reject(signal.reason);
      });
    }));
    analytics.startHeartbeat();
    await vi.waitFor(() => expect(abortedAfter).toBeDefined(), { timeout: 3000 });
    expect(abortedAfter).toBeGreaterThanOrEqual(1400);
    expect(abortedAfter).toBeLessThan(2500);
    analytics.stopHeartbeat();
  });

  it('survives failing requests, and stops on shutdown', async () => {
    vi.useFakeTimers();
    const { analytics } = setup();
    send.mockRejectedValueOnce(new Error('offline'));
    expect(() => analytics.startHeartbeat()).not.toThrow();
    await vi.advanceTimersByTimeAsync(DAY);
    expect(send).toHaveBeenCalledTimes(2);

    analytics.stopHeartbeat();
    await vi.advanceTimersByTimeAsync(2 * DAY);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

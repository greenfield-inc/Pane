import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => {
  let cleanup: (() => void) | undefined;
  let effectRun: (() => void | (() => void)) | undefined;
  const invokeCalls: Array<{ channel: string; args: unknown[] }> = [];
  let onInvoke: (channel: string, args: unknown[]) => Promise<unknown> = async () => ({});
  return {
    invokeCalls,
    setOnInvoke(fn: (channel: string, args: unknown[]) => Promise<unknown>) {
      onInvoke = fn;
    },
    invoke(channel: string, args: unknown[]) {
      invokeCalls.push({ channel, args });
      return onInvoke(channel, args);
    },
    runEffects() {
      cleanup = effectRun?.() ?? undefined;
    },
    unmount() {
      cleanup?.();
      cleanup = undefined;
      effectRun = undefined;
    },
    hooks: {
      useState<T>(initial: T | (() => T)) {
        // SAFETY: lazy initializers are functions; other values are initial state directly.
        const value = typeof initial === 'function' ? (initial as () => T)() : initial;
        return [value, () => undefined] as const;
      },
      useRef: <T>(initial: T) => ({ current: initial }),
      useEffect(run: () => void | (() => void)) {
        // Capture the second effect (streaming loop) when `on` is true; watch effect runs first.
        effectRun = run;
      },
    },
  };
});

vi.mock('react', () => state.hooks);
vi.mock('@/daemon', () => ({
  useDaemon: () => ({ client: {} }),
  invokeChannel: (_client: unknown, channel: string, args: unknown[]) => state.invoke(channel, args),
}));

const { useBrowserStream } = await import('./useBrowserStream');

describe('useBrowserStream', () => {
  afterEach(() => {
    state.unmount();
    state.invokeCalls.length = 0;
    vi.useRealTimers();
  });

  it('pauses 2 s instead of tight-spinning when browser:view replies stopped: gone', async () => {
    vi.useFakeTimers();
    state.setOnInvoke(async (channel) => {
      if (channel === 'browser:view') {
        return {
          version: 1,
          title: '',
          url: '',
          canGoBack: false,
          canGoForward: false,
          loading: false,
          pointer: 'default',
          downloads: [],
          host: 'studio',
          stopped: 'gone',
        };
      }
      return { stopped: 'gone' };
    });

    useBrowserStream('panel-1', true, undefined);
    state.runEffects();

    await vi.advanceTimersByTimeAsync(1_500);
    const viewCallsBefore = state.invokeCalls.filter(call => call.channel === 'browser:view');
    expect(viewCallsBefore).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(600);
    const viewCallsAfter = state.invokeCalls.filter(call => call.channel === 'browser:view');
    expect(viewCallsAfter).toHaveLength(2);
  });

  it('bounds a stalled browser:view call with the 15 s deadline and retries with jittered backoff', async () => {
    vi.useFakeTimers();
    let viewCount = 0;
    state.setOnInvoke(async (channel) => {
      if (channel === 'browser:view') {
        viewCount += 1;
        return new Promise(() => undefined);
      }
      return new Promise(() => undefined);
    });

    useBrowserStream('panel-1', true, undefined);
    state.runEffects();

    await vi.advanceTimersByTimeAsync(14_900);
    expect(viewCount).toBe(1);

    // Past 15 s deadline + jittered 500 ms backoff (max 600 ms) triggers a second attempt.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(viewCount).toBe(2);
  });
});

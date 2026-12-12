import { afterEach, describe, expect, it, vi } from 'vitest';
import { withTimeout, withTimeoutFallback } from './withTimeout';

describe('withTimeout utilities', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('clears the timer when the promise resolves or rejects before the deadline', async () => {
    vi.useFakeTimers();
    const result = await withTimeout(Promise.resolve('ok'), 60_000, 'timed out');
    expect(result).toBe('ok');
    expect(vi.getTimerCount()).toBe(0);

    await expect(withTimeout(Promise.reject(new Error('boom')), 60_000, 'timed out')).rejects.toThrow('boom');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects when the deadline elapses first', async () => {
    vi.useFakeTimers();
    const pending = withTimeout(new Promise<string>(() => undefined), 500, 'operation timed out');
    const assertion = expect(pending).rejects.toThrow('operation timed out');
    await vi.advanceTimersByTimeAsync(500);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns the fallback on timeout and clears timers on settlement', async () => {
    vi.useFakeTimers();
    expect(await withTimeoutFallback(Promise.resolve(true), 5_000, false)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    const pending = withTimeoutFallback(new Promise<boolean>(() => undefined), 250, false);
    await vi.advanceTimersByTimeAsync(250);
    expect(await pending).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

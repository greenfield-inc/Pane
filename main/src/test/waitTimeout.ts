/**
 * How long expect.poll (vitest.config.ts) and vi.waitFor (setup.ts) wait when a test names no limit.
 * Vitest's own second is less than a busy CI runner needs to start a process and hear back, so tests
 * failed on work that was only slow. A wait that starts in the test's first 2 s and never comes true still
 * fails as that wait, inside the 5 s test limit; one that starts later is cut off by the test limit
 * instead, which names no wait. A test that checks speed names its own limit.
 */
export const DEFAULT_WAIT_TIMEOUT_MS = 3_000;

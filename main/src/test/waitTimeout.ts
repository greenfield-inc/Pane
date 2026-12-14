/**
 * How long expect.poll (vitest.config.ts) and vi.waitFor (setup.ts) wait when a test names no limit.
 * Vitest's own second is less than a busy CI runner needs to start a process and hear back, so tests
 * failed on work that was only slow. Stays under the 5 s test limit, so a wait that never comes true
 * still fails as that wait. A test that checks speed names its own limit.
 */
export const DEFAULT_WAIT_TIMEOUT_MS = 3_000;

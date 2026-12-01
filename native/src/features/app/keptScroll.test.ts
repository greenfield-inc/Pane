import { beforeEach, describe, expect, it } from 'vitest';

import { forgetScrolls, noteRestart, noteScroll, takeScroll } from './keptScroll';

describe('putting a list back where it was after a restart', () => {
  beforeEach(forgetScrolls);

  it('starts a list at the top when the app did not restart', () => {
    noteScroll('host-a:sessions', 420);

    expect(takeScroll('host-a:sessions', 1_000)).toBe(0);
  });

  it('gives a list its place back, once, when it reopens right after a restart', () => {
    noteScroll('host-a:sessions', 420);
    noteRestart(1_000);

    expect(takeScroll('host-a:sessions', 1_200)).toBe(420);
    expect(takeScroll('host-a:sessions', 1_300)).toBe(0);
  });

  it('keeps each list its own place', () => {
    noteScroll('host-a:sessions', 420);
    noteScroll('host-a:history', 90);
    noteRestart(1_000);

    expect(takeScroll('host-a:history', 1_100)).toBe(90);
    expect(takeScroll('host-a:sessions', 1_100)).toBe(420);
  });

  it('starts at the top for a list opened by hand later, long after the restart', () => {
    noteScroll('host-a:sessions', 420);
    noteRestart(1_000);

    expect(takeScroll('host-a:sessions', 60_000)).toBe(0);
  });

  it('never scrolls above the top', () => {
    noteScroll('host-a:sessions', -30);
    noteRestart(1_000);

    expect(takeScroll('host-a:sessions', 1_100)).toBe(0);
  });
});

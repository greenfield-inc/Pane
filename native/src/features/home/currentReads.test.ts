import { describe, expect, it } from 'vitest';

import { waitingKnown } from './currentReads';

const SINCE = 1_000;
const answered = { isError: false, isFetching: false, error: null, dataUpdatedAt: SINCE + 1 };
const failed = { isError: true, isFetching: false, error: new Error('timed out'), dataUpdatedAt: SINCE + 1 };
const known = (over: Partial<Parameters<typeof waitingKnown>[0]> = {}, connected = true) =>
  waitingKnown({ projects: answered, statuses: answered, permissions: answered, notify: answered, ...over }, { connected, listsSince: SINCE });

describe('waitingKnown', () => {
  it('knows what waits once every list answered since the connection came up', () => {
    expect(known()).toEqual({ missed: [], checking: false });
    // A list being read again after an event was true a moment ago.
    expect(known({ notify: { ...answered, isFetching: true } })).toEqual({ missed: [], checking: false });
  });

  it('is still checking while a list is from before: saved on the phone at launch, or read before a drop', () => {
    for (const list of ['projects', 'statuses', 'permissions', 'notify'] as const) {
      expect(known({ [list]: { ...answered, dataUpdatedAt: SINCE - 1 } })).toEqual({ missed: [], checking: true });
    }
  });

  it('is still checking until the live connection opens, however new the lists are', () => {
    const reads = { projects: answered, statuses: answered, permissions: answered, notify: answered };
    expect(waitingKnown(reads, { connected: false, listsSince: Infinity })).toEqual({ missed: [], checking: true });
  });

  it('names a list whose read failed, and the statuses when the Panes themselves could not be read', () => {
    expect(known({ permissions: failed, notify: failed }).missed).toEqual(['permissions', 'notify']);
    expect(known({ projects: failed }).missed).toEqual(['statuses']);
  });

  it('does not call a list out of date for a short drop, or while it is read again', () => {
    expect(known({ notify: failed }, false)).toEqual({ missed: [], checking: true });
    expect(known({ notify: { ...failed, isFetching: true } })).toEqual({ missed: [], checking: true });
  });

  it('counts nothing as missing on a host from before permission requests and approvals', () => {
    const lacks = { ...failed, dataUpdatedAt: 0, error: new Error('No Pane daemon command registered for notify:remote-snapshot') };
    expect(known({ permissions: lacks, notify: lacks })).toEqual({ missed: [], checking: false });
    // Every host has statuses.
    expect(known({ statuses: lacks }).missed).toEqual(['statuses']);
  });
});

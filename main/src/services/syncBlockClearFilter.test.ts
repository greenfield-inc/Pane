import { describe, expect, it } from 'vitest';
import { filterSyncBlockClears, type SyncBlockClearFilterState } from './syncBlockClearFilter';

const SYNC_START = '\x1b[?2026h';
const SYNC_END = '\x1b[?2026l';
const ALT_ENTER = '\x1b[?1049h';
const ALT_LEAVE = '\x1b[?1049l';
const CLEAR = '\x1b[2J';

const fresh = (): SyncBlockClearFilterState => ({ inSyncBlock: false, filterInAltScreen: false });

describe('filterSyncBlockClears', () => {
  it('passes data through untouched outside sync blocks', () => {
    const state = fresh();
    expect(filterSyncBlockClears(state, `a${CLEAR}b`)).toBe(`a${CLEAR}b`);
    expect(state.inSyncBlock).toBe(false);
  });

  it('strips clears inside sync blocks on the normal buffer', () => {
    const state = fresh();
    expect(filterSyncBlockClears(state, `${SYNC_START}${CLEAR}frame${SYNC_END}`))
      .toBe(`${SYNC_START}frame${SYNC_END}`);
  });

  it('tracks sync block state across chunks', () => {
    const state = fresh();
    filterSyncBlockClears(state, SYNC_START);
    expect(state.inSyncBlock).toBe(true);
    expect(filterSyncBlockClears(state, `${CLEAR}x`)).toBe('x');
    filterSyncBlockClears(state, SYNC_END);
    expect(state.inSyncBlock).toBe(false);
  });

  it('sees markers split across chunks', () => {
    const state = fresh();
    expect(filterSyncBlockClears(state, `a${SYNC_START.slice(0, 3)}`)).toBe(`a${SYNC_START.slice(0, 3)}`);
    expect(filterSyncBlockClears(state, `${SYNC_START.slice(3)}${CLEAR}x${SYNC_END.slice(0, 7)}`))
      .toBe(`${SYNC_START.slice(3)}x${SYNC_END.slice(0, 7)}`);
    expect(state.inSyncBlock).toBe(true);
    filterSyncBlockClears(state, `${SYNC_END.slice(7)}${CLEAR}`);
    expect(state.inSyncBlock).toBe(false);
    filterSyncBlockClears(state, ALT_ENTER.slice(0, 1));
    filterSyncBlockClears(state, ALT_ENTER.slice(1, 4));
    filterSyncBlockClears(state, ALT_ENTER.slice(4));
    expect(state.filterInAltScreen).toBe(true);
  });

  it('keeps clears inside sync blocks while the alternate screen is active', () => {
    const state = fresh();
    filterSyncBlockClears(state, ALT_ENTER);
    expect(state.filterInAltScreen).toBe(true);
    const frame = `${SYNC_START}${CLEAR}fullscreen${SYNC_END}`;
    expect(filterSyncBlockClears(state, frame)).toBe(frame);
    expect(state.inSyncBlock).toBe(false);
  });

  it('handles alt-screen enter and a clear in the same chunk in stream order', () => {
    const state = fresh();
    const chunk = `${SYNC_START}${CLEAR}${ALT_ENTER}${CLEAR}ui${SYNC_END}`;
    expect(filterSyncBlockClears(state, chunk)).toBe(`${SYNC_START}${ALT_ENTER}${CLEAR}ui${SYNC_END}`);
    expect(state.filterInAltScreen).toBe(true);
  });

  it('resumes stripping after leaving the alternate screen', () => {
    const state = fresh();
    filterSyncBlockClears(state, ALT_ENTER);
    expect(filterSyncBlockClears(state, `${ALT_LEAVE}${SYNC_START}${CLEAR}tail${SYNC_END}`))
      .toBe(`${ALT_LEAVE}${SYNC_START}tail${SYNC_END}`);
    expect(state.filterInAltScreen).toBe(false);
  });

  it('keeps sync-block state current while on the alternate screen', () => {
    const state = fresh();
    filterSyncBlockClears(state, `${ALT_ENTER}${SYNC_START}`);
    expect(state.inSyncBlock).toBe(true);
    // Leaving alt screen inside an open sync block: subsequent clear is stripped
    expect(filterSyncBlockClears(state, `${ALT_LEAVE}${CLEAR}done${SYNC_END}`))
      .toBe(`${ALT_LEAVE}done${SYNC_END}`);
  });

  it.each([SYNC_START, SYNC_END, ALT_ENTER, ALT_LEAVE])('applies %j wherever it is split between two chunks', marker => {
    const inSyncBlock = marker === SYNC_START;
    for (let at = 1; at < marker.length; at += 1) {
      const state: SyncBlockClearFilterState = { inSyncBlock: marker === SYNC_END, filterInAltScreen: marker === ALT_LEAVE };
      expect(filterSyncBlockClears(state, `a${marker.slice(0, at)}`)).toBe(`a${marker.slice(0, at)}`);
      expect(filterSyncBlockClears(state, `${marker.slice(at)}b`)).toBe(`${marker.slice(at)}b`);
      expect(state).toEqual({ inSyncBlock, filterInAltScreen: marker === ALT_ENTER, filterSequenceTail: '' });
    }
  });

  it('strips only the clears that are in a sync block on the normal buffer at that point in the stream', () => {
    const state = fresh();
    const chunk = `${CLEAR}1${SYNC_START}\x1b[1;32m${CLEAR}2${CLEAR}\x1b[0m${ALT_ENTER}${CLEAR}3${ALT_LEAVE}${CLEAR}4${SYNC_END}${CLEAR}5`;
    expect(filterSyncBlockClears(state, chunk))
      .toBe(`${CLEAR}1${SYNC_START}\x1b[1;32m2\x1b[0m${ALT_ENTER}${CLEAR}3${ALT_LEAVE}4${SYNC_END}${CLEAR}5`);
  });
});

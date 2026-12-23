import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { STATUS_HISTORY_SLOT_MS, STATUS_HISTORY_SLOTS } from '../../../shared/types/statusHistory';
import { StatusHistoryRecorder } from './statusHistory';

const MINUTE = 60_000;
/** A slot boundary. */
const START = 1_800_000_000_000;

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function temporaryFile(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-status-history-'));
  directories.push(directory);
  return path.join(directory, 'status-history.json');
}

/** A recorder on a clock the test moves; `run` ticks once a minute, as the owner does. */
function recorder(file?: string, startMinute = 0) {
  let now = START + startMinute * MINUTE;
  const history = new StatusHistoryRecorder({ now: () => now, file });
  return {
    history,
    at(minute: number) { now = START + minute * MINUTE; },
    run(toMinute: number) {
      while (now + MINUTE <= START + toMinute * MINUTE) {
        now += MINUTE;
        history.tick();
      }
    },
    /** The letters from the slot the clock started in to the current one. */
    recent() {
      const slots = Math.floor((now - START) / STATUS_HISTORY_SLOT_MS) + 1;
      return history.read().slots.slice(-slots);
    },
  };
}

describe('StatusHistoryRecorder', () => {
  it('reads not running before Pane started, then idle', () => {
    const clock = recorder();
    clock.run(12);

    const read = clock.history.read();
    expect(read.slotMs).toBe(STATUS_HISTORY_SLOT_MS);
    expect(read.endsAt).toBe(START + 15 * MINUTE);
    expect(read.slots).toHaveLength(STATUS_HISTORY_SLOTS);
    expect(read.slots).toBe('o'.repeat(21) + 'iii');
  });

  it('reads working, then finished once, then idle', () => {
    const clock = recorder();
    clock.run(1);
    clock.history.observe('p1', 'working');
    clock.run(11);
    clock.history.observe('p1', 'idle');
    clock.run(17);

    expect(clock.recent()).toBe('wwdi');
  });

  it('reads blocked for a slot an agent was blocked in at any moment', () => {
    const clock = recorder();
    clock.run(1);
    clock.history.observe('p1', 'blocked');
    clock.run(2);
    clock.history.observe('p1', 'working');
    clock.run(6);

    expect(clock.recent()).toBe('bw');
  });

  it('reads blocked while a question waits on the person', () => {
    const clock = recorder();
    clock.run(1);
    clock.history.setWaiting(1);
    clock.run(6);
    clock.history.setWaiting(0);
    clock.run(11);

    expect(clock.recent()).toBe('bbi');
  });

  it('carries the standing state across slots with no events', () => {
    const working = recorder();
    working.history.observe('p1', 'working');
    working.run(16);
    expect(working.recent()).toBe('wwww');

    const blocked = recorder();
    blocked.history.observe('p1', 'blocked');
    blocked.run(16);
    expect(blocked.recent()).toBe('bbbb');
  });

  it('stops counting a tab that reads unknown or was closed', () => {
    const clock = recorder();
    clock.history.observe('p1', 'working');
    clock.history.observe('p2', 'blocked');
    clock.run(6);
    clock.history.observe('p1', 'unknown');
    clock.history.forget('p2');
    clock.run(11);

    // The slot they left in still saw the blocked tab; neither finished.
    expect(clock.recent()).toBe('bbi');
    expect(clock.history.tracked()).toEqual([]);
  });

  it('reads not running for whole slots inside a silence longer than three minutes', () => {
    const clock = recorder();
    clock.run(1);
    clock.history.observe('p1', 'working');
    clock.run(2);
    clock.at(32);

    expect(clock.recent()).toBe('wooooow');
  });

  it('keeps a short silence as the carried state', () => {
    const clock = recorder();
    clock.history.observe('p1', 'working');
    clock.run(4);
    clock.at(7);

    expect(clock.recent()).toBe('ww');
  });

  it('saves only when a slot finishes, and keeps at most two hours', () => {
    const file = temporaryFile();
    const clock = recorder(file);
    clock.run(4);
    expect(fs.existsSync(file)).toBe(false);
    clock.run(5);
    expect(fs.existsSync(file)).toBe(true);
    const saved = fs.readFileSync(file, 'utf8');
    clock.run(9);
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);

    clock.run(150);
    const stored = decodeBoundary(JSON.parse(fs.readFileSync(file, 'utf8')), boundary.object({ version: boundary.number, slots: boundary.array(boundary.json) }));
    expect(stored.version).toBe(1);
    expect(stored.slots.length).toBeLessThanOrEqual(STATUS_HISTORY_SLOTS);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['status-history.json']);
  });

  it('brings saved slots back after a restart and reads the closed gap as not running', () => {
    const file = temporaryFile();
    const first = recorder(file);
    first.run(1);
    first.history.observe('p1', 'working');
    first.run(6);
    first.history.observe('p1', 'idle');
    first.run(11);

    const second = recorder(file, 31);
    expect(second.recent()).toBe('wdooooi');
  });

  it('saves the slot Pane quit in when flushed', () => {
    const file = temporaryFile();
    const first = recorder(file);
    first.history.observe('p1', 'working');
    first.run(7);
    first.history.flush();

    const later = recorder(file, 31);
    expect(later.recent()).toBe('wwooooi');
    // Started again in the slot it quit in: what the slot already saw stays.
    const sameSlot = recorder(file, 8);
    expect(sameSlot.recent()).toBe('ww');
  });

  it.each([
    ['text that is not JSON', 'not json'],
    ['another version', JSON.stringify({ version: 99, slots: [{ slot: START / STATUS_HISTORY_SLOT_MS, state: 'w' }] })],
    ['a letter it does not know', JSON.stringify({ version: 1, slots: [{ slot: START / STATUS_HISTORY_SLOT_MS, state: 'x' }] })],
  ])('ignores a saved file holding %s', (_name, content) => {
    const file = temporaryFile();
    fs.writeFileSync(file, content);
    const clock = recorder(file, 6);

    expect(clock.history.read().slots).toBe('o'.repeat(23) + 'i');
    clock.run(11);
    expect(clock.recent().slice(-2)).toBe('ii');
  });

  it('keeps recording when the file cannot be written', () => {
    const file = path.join(temporaryFile(), 'under-a-missing-file', 'status-history.json');
    fs.writeFileSync(path.dirname(path.dirname(file)), 'a file where the folder should be');
    const clock = recorder(file);
    clock.history.observe('p1', 'working');
    clock.run(6);

    expect(clock.recent()).toBe('ww');
  });
});

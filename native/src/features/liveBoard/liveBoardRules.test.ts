import { describe, expect, it } from 'vitest';

import type { WidgetQuestion, WidgetSnapshot } from '@/features/widgets/widgetSnapshot';

import { LIVE_BOARD_REMOVE_MS, LIVE_BOARD_STALE_MS } from './liveBoard';
import { BOARD_IDLE_END_MS, BOARD_LINGER_MS, BOARD_RENEW_AFTER_MS, boardDismissed, boardEndedBySystem, decideBoard, NO_BOARD, parseBoardMemory, type BoardMemory, type DecideBoardInput } from './liveBoardRules';

const T0 = Date.parse('2026-12-02T09:04:00Z');
const MIN = 60_000;
const clock = (at: number) => new Date(at).toISOString().slice(11, 16);
const color = { light: '#000', dark: '#fff' };

type Mood = 'working' | 'needs' | 'clear' | 'offline';
const question: WidgetQuestion = { id: 'box:question:q', kind: 'approval', from: 'p', question: 'Go?', title: 'Go?', at: T0, choices: [], quick: [], options: [], reply: false, headline: 'Go?', subhead: null, words: [], open: null, revision: 1, answerable: false, link: 'pane://approval/q?host=box' };

const snapshot = (mood: Mood, updatedAt: number, over: Partial<WidgetSnapshot> = {}): WidgetSnapshot => ({
  version: 1, updatedAt, state: 'ready', unreachable: null, unsure: null,
  counts: { all: 3, needs: 0, working: 0, ready: 0, pinned: 0 },
  machines: [{ key: 'box', name: 'studio-mac', color, reachable: mood !== 'offline', label: '', labelNeeds: false, strip: null, link: 'pane://machine/box' }],
  pinned: [], recent: [], working: [], ready: [], menu: [], lastOpened: null, topPin: null,
  waiting: mood === 'needs' ? [question] : [],
  live: {
    counts: { all: 3, needs: mood === 'needs' ? 1 : 0, working: mood === 'working' ? 2 : 0, pinned: 0 },
    longest: null,
    offline: mood === 'offline' ? [{ name: 'studio-mac', since: '09:40' }] : [],
  },
  ...over,
});

/** Runs the rules over a day of reads, carrying the memory, as the app does. */
function run(memory: BoardMemory, mood: Mood, now: number, over: Partial<DecideBoardInput> = {}) {
  return decideBoard({ snapshot: snapshot(mood, now), memory, enabled: true, canStart: true, now, clock, ...over });
}

describe('when the board starts', () => {
  it('starts when an agent works or something waits, and keeps the time it went up', () => {
    const { step, memory } = run(NO_BOARD, 'working', T0);
    expect(step).toMatchObject({ kind: 'start', board: { state: 'working', since: T0 } });
    expect(memory).toMatchObject({ since: T0, startedAt: T0 });
    expect(run(NO_BOARD, 'needs', T0).step.kind).toBe('start');
  });

  it('does not start with nothing working or waiting, or with no computer answering', () => {
    expect(run(NO_BOARD, 'clear', T0).step.kind).toBe('none');
    expect(run(NO_BOARD, 'offline', T0).step.kind).toBe('none');
  });

  it('starts on iPhone only while Pane is on screen', () => {
    expect(run(NO_BOARD, 'working', T0, { canStart: false }).step.kind).toBe('none');
  });

  it('does not start with the switch off, before a read, or with no computer paired', () => {
    expect(run(NO_BOARD, 'working', T0, { enabled: false }).step.kind).toBe('none');
    expect(run(NO_BOARD, 'working', T0, { snapshot: snapshot('working', T0, { state: 'loading' }) }).step.kind).toBe('none');
    expect(run(NO_BOARD, 'working', T0, { snapshot: snapshot('working', T0, { state: 'unpaired' }) }).step.kind).toBe('none');
  });
});

describe('when the board updates', () => {
  it('sends an update only when something on the card changes', () => {
    const up = run(NO_BOARD, 'working', T0).memory;
    // A fresh read with the same content: the clocks count on the phone, nothing is sent.
    const same = run(up, 'working', T0 + 2 * MIN);
    expect(same.step.kind).toBe('none');
    const needs = run(same.memory, 'needs', T0 + 4 * MIN);
    expect(needs.step).toMatchObject({ kind: 'update', board: { state: 'needs', since: T0 } });
  });

  it('sends an unchanged card again before it would call itself out of date', () => {
    const up = run(NO_BOARD, 'working', T0).memory;
    expect(run(up, 'working', T0 + 20 * MIN).step.kind).toBe('none');
    // 15 minutes before the 45 minutes run out, the fresher read goes out.
    const resent = run(up, 'working', T0 + 30 * MIN);
    expect(resent.step).toMatchObject({ kind: 'update', board: { staleAt: T0 + 30 * MIN + LIVE_BOARD_STALE_MS } });
  });

  it('keeps an unchanged card when reads fail (the phone is offline): the card dates itself', () => {
    const up = run(NO_BOARD, 'working', T0).memory;
    // No fresh read: updatedAt stays at T0, so there is nothing newer to send.
    expect(decideBoard({ snapshot: snapshot('working', T0), memory: up, enabled: true, canStart: true, now: T0 + 40 * MIN, clock }).step.kind).toBe('none');
  });
});

describe('the loud needs-you moment (S-5)', () => {
  const other = { ...question, id: 'box:question:r' };
  it('a question the board did not show before is loud; the same one again, and every other update, is quiet', () => {
    const start = run(NO_BOARD, 'working', T0);
    expect(start.step).toMatchObject({ kind: 'start', alert: false });
    const asks = run(start.memory, 'needs', T0 + MIN);
    expect(asks.step).toMatchObject({ kind: 'update', alert: true });
    // The count changes, the same question still leads.
    const more = decideBoard({ snapshot: snapshot('needs', T0 + 2 * MIN, { counts: { all: 4, needs: 1, working: 0, ready: 0, pinned: 0 }, live: { counts: { all: 4, needs: 1, working: 1, pinned: 0 }, longest: null, offline: [] } }), memory: asks.memory, enabled: true, canStart: true, now: T0 + 2 * MIN, clock });
    expect(more.step).toMatchObject({ kind: 'update', alert: false });
    const next = decideBoard({ snapshot: snapshot('needs', T0 + 3 * MIN, { waiting: [other] }), memory: more.memory, enabled: true, canStart: true, now: T0 + 3 * MIN, clock });
    expect(next.step).toMatchObject({ kind: 'update', alert: true });
  });

  it('a board that starts on a question starts loud', () => {
    expect(run(NO_BOARD, 'needs', T0).step).toMatchObject({ kind: 'start', alert: true });
  });
});

describe('the saved memory', () => {
  it('reads what any build saved, and anything unreadable as no board', () => {
    const memory = run(run(NO_BOARD, 'working', T0).memory, 'needs', T0 + MIN).memory;
    expect(parseBoardMemory(JSON.stringify(memory))).toEqual(memory);
    expect(parseBoardMemory(JSON.stringify({ since: T0, startedAt: T0 }))).toEqual({ ...NO_BOARD, since: T0, startedAt: T0 });
    expect(parseBoardMemory('not json')).toEqual(NO_BOARD);
    expect(parseBoardMemory(null)).toEqual(NO_BOARD);
  });
});

describe('when the board ends', () => {
  it('ends ten minutes after nothing works or waits, and lingers 15 more on the Lock Screen', () => {
    let memory = run(NO_BOARD, 'working', T0).memory;
    const clear = run(memory, 'clear', T0 + 5 * MIN);
    expect(clear.step).toMatchObject({ kind: 'update', board: { state: 'clear' } });
    memory = clear.memory;
    expect(run(memory, 'clear', T0 + 5 * MIN + BOARD_IDLE_END_MS - 1).step.kind).toBe('none');
    const end = run(memory, 'clear', T0 + 5 * MIN + BOARD_IDLE_END_MS);
    expect(end.step).toEqual({ kind: 'end', lingerMs: BOARD_LINGER_MS });
    expect(end.memory).toEqual(NO_BOARD);
  });

  it('the All clear board carries its own ten-minute end, so Android removes it with Pane in the background', () => {
    const clear = run(run(NO_BOARD, 'working', T0).memory, 'clear', T0 + 5 * MIN);
    expect(clear.step).toMatchObject({ kind: 'update', board: { removeAt: T0 + 5 * MIN + BOARD_IDLE_END_MS } });
    // A board that works sends the D-37 hour.
    expect(run(NO_BOARD, 'working', T0).step).toMatchObject({ kind: 'start', board: { removeAt: T0 + LIVE_BOARD_REMOVE_MS } });
  });

  it('work starting again before the ten minutes keeps the board', () => {
    const quiet = run(run(NO_BOARD, 'working', T0).memory, 'clear', T0 + MIN).memory;
    const back = run(quiet, 'working', T0 + 8 * MIN);
    expect(back.memory.quietSince).toBeNull();
    expect(run(back.memory, 'clear', T0 + 12 * MIN).step.kind).toBe('update');
  });

  it('does not count the time no computer answers as quiet', () => {
    const up = run(NO_BOARD, 'working', T0).memory;
    const lost = run(up, 'offline', T0 + MIN);
    expect(lost.step).toMatchObject({ kind: 'update', board: { state: 'offline' } });
    expect(run(lost.memory, 'offline', T0 + 30 * MIN).step.kind).not.toBe('end');
  });

  it('ends on time when the computers that answered are quiet and another is away', () => {
    const away = (at: number, memory: BoardMemory) => {
      const quiet = snapshot('clear', at);
      const partly: WidgetSnapshot = { ...quiet, counts: { ...quiet.counts, needs: null }, machines: [...quiet.machines, { ...quiet.machines[0]!, key: 'old', reachable: false }], live: { ...quiet.live, offline: [{ name: 'old-laptop', since: '09:40' }] } };
      return decideBoard({ snapshot: partly, memory, enabled: true, canStart: true, now: at, clock });
    };
    const quiet = away(T0 + 5 * MIN, run(NO_BOARD, 'working', T0).memory);
    expect(quiet.step).toMatchObject({ kind: 'update', board: { state: 'offline', counts: null, offline: 'old-laptop offline since 09:40' } });
    expect(away(T0 + 5 * MIN + BOARD_IDLE_END_MS, quiet.memory).step).toEqual({ kind: 'end', lingerMs: BOARD_LINGER_MS });
  });

  it('with nothing fresh read for an hour (no computer answering, D-37), the board goes', () => {
    const up = run(NO_BOARD, 'working', T0).memory;
    // Reads keep failing: the snapshot's updatedAt stays at the last answer.
    const lost = decideBoard({ snapshot: snapshot('offline', T0), memory: up, enabled: true, canStart: true, now: T0 + LIVE_BOARD_REMOVE_MS - 1, clock });
    expect(lost.step.kind).not.toBe('end');
    const gone = decideBoard({ snapshot: snapshot('offline', T0), memory: lost.memory, enabled: true, canStart: true, now: T0 + LIVE_BOARD_REMOVE_MS, clock });
    expect(gone.step).toEqual({ kind: 'end', lingerMs: 0 });
    expect(gone.memory).toEqual(NO_BOARD);
    // The phone's own copy takes itself down at the same time, with Pane not running.
    expect(run(NO_BOARD, 'working', T0).step).toMatchObject({ board: { staleAt: T0 + 45 * MIN, removeAt: T0 + 60 * MIN } });
  });

  it('measures that hour from the last answer, also when a failed read dates the snapshot now', () => {
    const up = run(NO_BOARD, 'working', T0).memory;
    // Nothing kept: the all-offline snapshot carries the failed read's own time.
    const lost = run(up, 'offline', T0 + 30 * MIN);
    expect(lost.step).toMatchObject({ kind: 'update', board: { state: 'offline', staleAt: T0 + 45 * MIN, removeAt: T0 + 60 * MIN } });
    expect(run(lost.memory, 'offline', T0 + 59 * MIN).step.kind).not.toBe('end');
    expect(run(lost.memory, 'offline', T0 + 60 * MIN).step).toEqual({ kind: 'end', lingerMs: 0 });
    // An answer in between starts the hour again.
    const back = run(lost.memory, 'working', T0 + 50 * MIN);
    expect(run(back.memory, 'offline', T0 + 100 * MIN).step.kind).not.toBe('end');
    expect(run(back.memory, 'offline', T0 + 110 * MIN).step).toEqual({ kind: 'end', lingerMs: 0 });
  });

  it('ends at once when the switch is turned off or the last computer is unpaired', () => {
    const up = run(NO_BOARD, 'working', T0).memory;
    expect(run(up, 'working', T0 + MIN, { enabled: false }).step).toEqual({ kind: 'end', lingerMs: 0 });
    expect(run(up, 'working', T0 + MIN, { snapshot: snapshot('working', T0 + MIN, { state: 'unpaired' }) }).step).toEqual({ kind: 'end', lingerMs: 0 });
  });
});

describe('dismissing and the 8-hour limit', () => {
  it('a swiped-away board stays away while the same agents work, and returns after they go idle and work again', () => {
    let memory = boardDismissed();
    memory = run(memory, 'working', T0 + MIN).memory;
    expect(run(memory, 'needs', T0 + 2 * MIN).step.kind).toBe('none');
    memory = run(memory, 'clear', T0 + 3 * MIN).memory;
    expect(memory.dismissed).toBe(false);
    expect(run(memory, 'working', T0 + 4 * MIN).step.kind).toBe('start');
  });

  it('replaces a board over 6 hours old when Pane comes to the front, keeping since', () => {
    const up = run(NO_BOARD, 'working', T0).memory;
    const later = T0 + BOARD_RENEW_AFTER_MS;
    // In the background it can't start a fresh one.
    expect(run(up, 'needs', later, { canStart: false }).step.kind).toBe('update');
    const renewed = run(up, 'working', later);
    expect(renewed.step).toMatchObject({ kind: 'renew', board: { since: T0 } });
    expect(renewed.memory).toMatchObject({ since: T0, startedAt: later });
  });

  it('after the system ends a board, the next run starts a fresh one', () => {
    const up = run(NO_BOARD, 'working', T0).memory;
    expect(run(boardEndedBySystem(up), 'working', T0 + 8 * 60 * MIN).step).toMatchObject({ kind: 'start', board: { since: T0 + 8 * 60 * MIN } });
  });
});

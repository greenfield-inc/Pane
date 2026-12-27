import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonActivity } from '../services/personActivity';
import { LISTEN_FIRST_MS, PersonPresence, PHONE_LASTS_MS, REPORT_LASTS_MS } from './personPresence';

const HOUR = 3_600_000;
const START = new Date('2027-01-01T09:00:00Z').getTime();

beforeEach(() => { vi.useFakeTimers({ now: START, toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] }); });
afterEach(() => { vi.useRealTimers(); });

function presence() {
  const person = new PersonPresence();
  const away = vi.fn();
  person.onAway(away);
  return { person, away };
}

describe('PersonPresence', () => {
  it('stays active while any device is, and says away once when the last one stops', () => {
    const { person, away } = presence();
    person.report('computer:book', true);
    person.set('phone:one', HOUR);
    person.report('computer:book', false);
    expect(person.isActive()).toBe(true);

    person.set('phone:one', 0);
    expect(person.isActive()).toBe(false);
    person.report('computer:book', false);
    expect(away).toHaveBeenCalledTimes(1);
  });

  it('counts a computer that stops saying anything as away', () => {
    const { person, away } = presence();
    person.report('computer:book', true);
    vi.advanceTimersByTime(REPORT_LASTS_MS - 1);
    expect(away).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2);
    expect(away).toHaveBeenCalledTimes(1);
  });

  it('gives a dropped connection 5 seconds to come back, a phone in front included', () => {
    const { person, away } = presence();
    person.set('phone:one', HOUR);
    person.disconnected('phone:one');
    vi.advanceTimersByTime(4_000);
    person.set('phone:one', HOUR);
    vi.advanceTimersByTime(60_000);
    expect(away).not.toHaveBeenCalled();

    person.disconnected('phone:one');
    vi.advanceTimersByTime(5_001);
    expect(away).toHaveBeenCalledTimes(1);
  });

  it('forgets what it heard before this computer slept, though no timer ran meanwhile', () => {
    const { person } = presence();
    person.report('computer:book', true);
    vi.setSystemTime(START + 3_600_000);
    expect(person.isActive()).toBe(false);
  });

  it('drops a device whose newest connection closed, though an older one never did', () => {
    const { person, away } = presence();
    const closeOld = person.connect('phone:one');
    const closeNew = person.connect('phone:one');
    person.set('phone:one', PHONE_LASTS_MS);
    closeNew();
    vi.advanceTimersByTime(5_001);
    expect(away).toHaveBeenCalledTimes(1);

    // The dead one closing much later changes nothing for a phone that is back.
    person.connect('phone:one');
    person.set('phone:one', PHONE_LASTS_MS);
    closeOld();
    vi.advanceTimersByTime(30_000);
    expect(away).toHaveBeenCalledTimes(1);
  });

  it('is away in time though the clock is set back', () => {
    const { person, away } = presence();
    person.listenFirst();
    vi.setSystemTime(START - HOUR);
    vi.advanceTimersByTime(LISTEN_FIRST_MS + 1);
    expect(away).toHaveBeenCalledTimes(1);
    expect(person.isActive()).toBe(false);
  });

  it('listens for the other devices before it calls silence away, after a start or a sleep', () => {
    const { person, away } = presence();
    person.listenFirst();
    expect(person.isActive()).toBe(true);
    vi.advanceTimersByTime(LISTEN_FIRST_MS + 1);
    expect(away).toHaveBeenCalledTimes(1);
  });
});

describe('PersonActivity', () => {
  /** A computer whose person last used it at `lastInput`, connected to `connected`. */
  function computer() {
    const { person, away } = presence();
    const state = { lastInput: START, locked: false, connected: ['mini'], unknown: false };
    const told: Array<[string, boolean, number]> = [];
    const activity = new PersonActivity({
      presence: person,
      idleSeconds: () => (state.locked ? Infinity : state.unknown ? 0 : Math.floor((Date.now() - state.lastInput) / 1000)),
      computers: () => state.connected.map(id => ({ id, tell: async active => { told.push([id, active, Date.now() - START]); return null; } })),
    });
    // The first number above 0 shows this system counts idle time.
    vi.advanceTimersByTime(1_000);
    activity.check();
    return { activity, state, told, person, away };
  }

  it('is away 30 seconds after the last input, here and on the computers it is connected to', () => {
    const { told, away } = computer();
    vi.advanceTimersByTime(28_900);
    expect(away).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_200);
    expect(away).toHaveBeenCalledTimes(1);
    expect(told.at(-1)).toEqual(['mini', false, 30_000]);
    expect(told.filter(([, active]) => active).length).toBeGreaterThan(1);
  });

  it('says only whether this computer is in use, never what another one said', () => {
    const { state, told, person } = computer();
    person.report('computer:other', true);
    state.locked = true;
    vi.advanceTimersByTime(5_000);
    expect(person.isActive()).toBe(true);
    expect(told.at(-1)?.[1]).toBe(false);
  });

  it('keeps saying active after the clock is set back', () => {
    const { state, told } = computer();
    vi.setSystemTime(START - HOUR);
    state.lastInput = Date.now();
    told.length = 0;
    vi.advanceTimersByTime(20_000);
    expect(told.filter(([, active]) => active).length).toBeGreaterThan(0);
  });

  it('is away at once when the screen locks or the computer sleeps, and back with the next input', () => {
    const { activity, state, told, person } = computer();
    state.locked = true;
    activity.check();
    expect(person.isActive()).toBe(false);
    expect(told.at(-1)?.[1]).toBe(false);

    state.locked = false;
    state.lastInput = Date.now();
    activity.check();
    expect(person.isActive()).toBe(true);
    activity.sleep();
    expect(person.isActive()).toBe(false);
    expect(told.at(-1)?.[1]).toBe(false);
    activity.wake();
    expect(person.isActive()).toBe(true);
  });

  it('tells a computer that connects, or connects again, right away', () => {
    const { activity, state, told } = computer();
    state.connected = [];
    activity.check();
    state.connected = ['mini', 'studio'];
    told.length = 0;
    activity.check();
    expect(told.map(([id, active]) => [id, active])).toEqual([['mini', true], ['studio', true]]);
  });

  it('tells the others Pane is quitting, and leaves this computer\'s own alerts held', () => {
    const { activity, told, away } = computer();
    activity.quit();
    // Another connection closing meanwhile.
    activity.check();
    expect(told.at(-1)?.slice(0, 2)).toEqual(['mini', false]);
    expect(away).not.toHaveBeenCalled();
  });

  it('counts as away where the system always answers 0 seconds', () => {
    const person = new PersonPresence();
    const activity = new PersonActivity({ presence: person, idleSeconds: () => 0, computers: () => [] });
    activity.check();
    vi.advanceTimersByTime(60_000);
    expect(person.isActive()).toBe(false);
  });
});

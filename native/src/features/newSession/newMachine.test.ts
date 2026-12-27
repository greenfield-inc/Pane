import { describe, expect, it } from 'vitest';

import type { Machine } from '../machines/machines';
import { creatable, machineBlocked, machineDetail, startMachine } from './newMachine';

const machine = (key: string, over: Partial<Machine> = {}): Machine => ({
  key, name: key, os: null, slot: 0, state: 'solid', status: 'Ready', current: false, selectable: true, readOnly: false, separate: false,
  // SAFETY: New reads only whether a machine is saved.
  profile: { id: key } as Machine['profile'], ...over,
});
const here = machine('here', { current: true });
const last = machine('last');

describe('where New starts', () => {
  it('follows a link, then the last pick, then the machine the phone is on', () => {
    expect(startMachine([here, last, machine('link')], { named: 'link', last: 'last', here: false })).toBe('link');
    expect(startMachine([here, last], { last: 'last', here: false })).toBe('last');
    expect(startMachine([here, last], { last: null, here: false })).toBe('here');
  });
  it('goes back to the machine the message in New was for, also while that is offline', () => {
    const off = machine('off', { state: 'dimmed', status: 'Offline' });
    expect(startMachine([here, last, off], { draft: 'off', last: 'last', here: false })).toBe('off');
    expect(startMachine([here, last], { draft: 'gone', last: 'last', here: false })).toBe('last');
    expect(startMachine([here, last, off], { named: 'last', draft: 'off', last: null, here: false })).toBe('last');
    expect(startMachine([here, last], { draft: 'last', last: null, here: true })).toBe('here');
  });
  it('stays on this machine for a repository or a Session of its own', () => {
    expect(startMachine([here, last], { last: 'last', here: true })).toBe('here');
  });
  it('passes over offline, read only and unsaved machines', () => {
    const off = machine('off', { state: 'dimmed', status: 'Offline' });
    const watched = machine('watched', { readOnly: true });
    expect(startMachine([watched, here, off], { named: 'watched', last: 'off', here: false })).toBe('here');
    expect(creatable([watched, machine('new', { profile: undefined })])).toEqual([]);
    expect(startMachine([watched], { last: null, here: false })).toBeUndefined();
  });
});

describe('why a machine can\'t take it now', () => {
  const gaveUp = { message: "Can't reach here.", canRetry: true };
  const off = machine('here', { current: true, state: 'dimmed' });
  it('says nothing while it can, and only waits while it reconnects', () => {
    expect(machineBlocked(here, { notice: null, others: true })).toBeUndefined();
    expect(machineBlocked({ ...off, state: 'pulsing' }, { notice: null, others: true })).toEqual({ message: 'Reconnecting to here…', canRetry: false });
  });
  it('offers Home\'s Retry once the phone stopped trying, and not for a computer that removed it', () => {
    expect(machineBlocked(off, { notice: gaveUp, others: true })).toEqual({ message: "Can't reach here. You can pick another computer.", canRetry: true });
    expect(machineBlocked(off, { notice: { message: 'here removed this device.', canRetry: false }, others: true })?.canRetry).toBe(false);
  });
  it('ends Home\'s words with a full stop before its own', () => {
    expect(machineBlocked(off, { notice: { message: 'here: Asleep since 3:04 PM', canRetry: true }, others: true })?.message).toBe('here: Asleep since 3:04 PM. You can pick another computer.');
  });
  it('names no other computer when none can be picked', () => {
    expect(machineBlocked(off, { notice: gaveUp, others: false })?.message).toBe("Can't reach here.");
    expect(machineBlocked(machine('mini', { state: 'dimmed' }), { notice: gaveUp, others: false })).toEqual({ message: 'mini is offline.', canRetry: false });
  });
});

it('says how a machine is connected in Run on', () => {
  expect(machineDetail(machine('mini', { readOnly: true }), 'mini')).toContain('Read only');
  expect(machineDetail(last, 'last')).toBe('Ready · your last pick');
});

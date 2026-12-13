import { describe, expect, it } from 'vitest';

import type { Machine } from '../machines/machines';
import { creatable, machineBlocked, machineDetail, startMachine } from './newMachine';

const machine = (key: string, over: Partial<Machine> = {}): Machine => ({
  key, name: key, os: null, slot: 0, state: 'solid', status: 'Ready', current: false, selectable: true, readOnly: false,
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

it('says why a machine can\'t take it now', () => {
  expect(machineBlocked(here)).toBeUndefined();
  expect(machineBlocked(machine('mini', { state: 'pulsing' }))).toBe('Reconnecting to mini…');
  expect(machineBlocked(machine('mini', { state: 'dimmed' }))).toContain('mini is offline');
  expect(machineDetail(machine('mini', { readOnly: true }), 'mini')).toContain('Read only');
  expect(machineDetail(last, 'last')).toBe('Ready · your last pick');
});

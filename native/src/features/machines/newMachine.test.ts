import { describe, expect, it } from 'vitest';

import type { Machine } from './machines';
import { newMachineRow, startingNewMachine } from './newMachine';

function machine(key: string, extra: Partial<Machine> = {}): Machine {
  return { key, name: key, os: 'macOS', slot: 0, state: 'solid', status: 'Ready', current: false, selectable: true, readOnly: false, ...extra };
}

const macbook = machine('macbook');
const miniCurrent = machine('mini', { current: true });

describe('startingNewMachine', () => {
  it('starts on the machine picked in the sidebar, over the last pick', () => {
    const start = startingNewMachine({ saved: [macbook, miniCurrent], all: false, lastNew: 'macbook' });
    expect(start).toEqual({ key: 'mini', fromLastPick: false });
  });

  it('starts on the sidebar machine with no hint when it is also the last pick', () => {
    expect(startingNewMachine({ saved: [macbook, miniCurrent], all: false, lastNew: 'mini' })).toEqual({ key: 'mini', fromLastPick: false });
  });

  it('starts on the last pick when the sidebar shows All machines', () => {
    expect(startingNewMachine({ saved: [macbook, miniCurrent], all: true, lastNew: 'macbook' })).toEqual({ key: 'macbook', fromLastPick: true });
  });

  it('starts on the machine the phone is on under All when the last pick is offline', () => {
    const offline = machine('macbook', { state: 'dimmed', selectable: false });
    expect(startingNewMachine({ saved: [offline, miniCurrent], all: true, lastNew: 'macbook' })).toEqual({ key: 'mini', fromLastPick: false });
  });

  it('starts on the machine the phone is on under All with no last pick, or one no longer saved', () => {
    expect(startingNewMachine({ saved: [macbook, miniCurrent], all: true, lastNew: null })).toEqual({ key: 'mini', fromLastPick: false });
    expect(startingNewMachine({ saved: [macbook, miniCurrent], all: true, lastNew: 'gone' })).toEqual({ key: 'mini', fromLastPick: false });
  });

  it("starts on the machine the phone is on for a repository's own +", () => {
    expect(startingNewMachine({ saved: [macbook, miniCurrent], all: true, lastNew: 'macbook', fromRepository: true })).toEqual({ key: 'mini', fromLastPick: false });
  });

  it('falls back to the last pick, then the first machine, when the sidebar machine is read-only here', () => {
    // New offers only machines it can create on, so a read-only current machine is not in `saved`.
    expect(startingNewMachine({ saved: [macbook], all: false, lastNew: 'macbook' })).toEqual({ key: 'macbook', fromLastPick: true });
    expect(startingNewMachine({ saved: [macbook], all: false, lastNew: null })).toEqual({ key: 'macbook', fromLastPick: false });
  });

  it('starts on a reachable machine a link names, over the sidebar machine and the last pick', () => {
    const build = machine('build');
    expect(startingNewMachine({ saved: [macbook, miniCurrent, build], all: false, lastNew: 'macbook', named: 'build' })).toEqual({ key: 'build', fromLastPick: false });
    expect(startingNewMachine({ saved: [macbook, miniCurrent, build], all: true, lastNew: 'macbook', named: 'build' })).toEqual({ key: 'build', fromLastPick: false });
  });

  it('leaves the usual pick when the named machine is offline or not one New can create on', () => {
    const offline = machine('build', { state: 'dimmed', selectable: false });
    expect(startingNewMachine({ saved: [macbook, miniCurrent, offline], all: false, lastNew: 'macbook', named: 'build' })).toEqual({ key: 'mini', fromLastPick: false });
    expect(startingNewMachine({ saved: [macbook, miniCurrent], all: true, lastNew: 'macbook', named: 'gone' })).toEqual({ key: 'macbook', fromLastPick: true });
  });
});

describe('newMachineRow', () => {
  it('shows no machine row when New can create on only one machine', () => {
    expect(newMachineRow({ machines: 1, all: false, changing: false })).toBe('none');
    expect(newMachineRow({ machines: 1, all: true, changing: true })).toBe('none');
  });

  it('shows one line naming the machine when one machine is picked in home\'s chips', () => {
    expect(newMachineRow({ machines: 2, all: false, changing: false })).toBe('line');
  });

  it('shows the picker under All, where no one machine was picked', () => {
    expect(newMachineRow({ machines: 2, all: true, changing: false })).toBe('picker');
  });

  it('shows the picker in place of the line once the person presses Change', () => {
    expect(newMachineRow({ machines: 3, all: false, changing: true })).toBe('picker');
  });
});

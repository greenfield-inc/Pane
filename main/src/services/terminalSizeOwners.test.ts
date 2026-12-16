import { beforeEach, describe, expect, it } from 'vitest';
import { TerminalSizeOwners } from './terminalSizeOwners';

const DESKTOP = 'local:window';
const PHONE = 'remote:phone:run:viewer:a';
const OLD_PHONE = 'remote:old:run';
const desktopGrid = { cols: 125, rows: 30 };
const phoneGrid = { cols: 48, rows: 27 };

describe('TerminalSizeOwners', () => {
  let now: number;
  let owners: TerminalSizeOwners;
  const owner = () => owners.owner('tab')?.id;
  const desktop = (claim: boolean, grid = desktopGrid) => owners.report('tab', DESKTOP, { grid, claim, label: 'studio' });
  const phone = (claim: boolean, grid = phoneGrid) => owners.report('tab', PHONE, { grid, claim, label: 'iPhone' });

  beforeEach(() => {
    now = 1_000;
    owners = new TerminalSizeOwners(() => now);
  });

  it('gives the size to the screen used last', () => {
    desktop(true);
    expect(owners.owner('tab')).toEqual({ id: DESKTOP, grid: desktopGrid, label: 'studio' });
    phone(true);
    expect(owners.owner('tab')).toEqual({ id: PHONE, grid: phoneGrid, label: 'iPhone' });
    desktop(true);
    expect(owner()).toBe(DESKTOP);
  });

  it('only notes the new shape of a screen that does not own the size', () => {
    desktop(true);
    phone(true);
    desktop(false, { cols: 200, rows: 50 });
    expect(owner()).toBe(PHONE);
    owners.gone('tab', PHONE, [DESKTOP]);
    expect(owners.owner('tab')?.grid).toEqual({ cols: 200, rows: 50 });
  });

  it('follows its owner\'s new shape', () => {
    phone(true);
    phone(false, { cols: 90, rows: 20 });
    expect(owners.owner('tab')?.grid).toEqual({ cols: 90, rows: 20 });
  });

  it('gives the size to the most recently used screen still showing the terminal', () => {
    desktop(true);
    owners.report('tab', 'remote:tablet:run:viewer:b', { grid: { cols: 80, rows: 40 }, claim: true, label: 'iPad' });
    phone(true);
    owners.gone('tab', PHONE, [DESKTOP, 'remote:tablet:run:viewer:b']);
    expect(owner()).toBe('remote:tablet:run:viewer:b');
  });

  it('returns to this computer\'s last size when no screen shows the terminal', () => {
    desktop(true);
    owners.gone('tab', DESKTOP, []);
    phone(true);
    owners.gone('tab', PHONE, []);
    expect(owner()).toBe(DESKTOP);
  });

  it('has no owner, so the size stays, when the only screen was a phone that left', () => {
    phone(true);
    owners.gone('tab', PHONE, []);
    expect(owners.owner('tab')).toBeNull();
  });

  it('forgets a phone that left, so coming back without using the terminal never takes the size', () => {
    desktop(true);
    phone(true);
    expect(owners.goneByPrefix('remote:phone:run')).toEqual(['tab']);
    expect(owner()).toBe(DESKTOP);
    // The desktop owns it now, so typing there sends no claim: the phone's old one must not win.
    owners.seen('tab', PHONE);
    phone(false);
    expect(owner()).toBe(DESKTOP);
    phone(true);
    expect(owner()).toBe(PHONE);

    now += 60_000;
    owners.expire();
    phone(false);
    expect(owner()).toBe(DESKTOP);
    owners.gone('tab', PHONE, [DESKTOP]);
    phone(false);
    expect(owner()).toBe(DESKTOP);
  });

  it('stops waiting for a silent phone within a minute, and never for this computer', () => {
    desktop(true);
    phone(true);
    now += 40_000;
    owners.seen('tab', PHONE);
    now += 40_000;
    expect(owners.expire()).toEqual([]);
    now += 10_000;
    expect(owners.expire()).toEqual(['tab']);
    expect(owner()).toBe(DESKTOP);
    now += 3_600_000;
    expect(owners.expire()).toEqual([]);
  });

  it('waits longer for an older phone, which announces itself once a minute', () => {
    desktop(true);
    owners.report('tab', OLD_PHONE, { grid: phoneGrid, claim: true, label: 'iPhone' });
    now += 70_000;
    expect(owners.expire()).toEqual([]);
    owners.seen('tab', `${OLD_PHONE}:viewer:x`);
    // Past the first deadline, but the announcement renewed it.
    now += 100_000;
    expect(owners.expire()).toEqual([]);
    expect(owner()).toBe(OLD_PHONE);
    now += 51_000;
    expect(owners.expire()).toEqual(['tab']);
  });

  it('keeps an older phone while any of its viewers still shows the terminal', () => {
    desktop(true);
    owners.report('tab', OLD_PHONE, { grid: phoneGrid, claim: true, label: 'iPhone' });
    owners.gone('tab', `${OLD_PHONE}:viewer:x`, [DESKTOP, `${OLD_PHONE}:viewer:y`]);
    expect(owner()).toBe(OLD_PHONE);
    owners.gone('tab', `${OLD_PHONE}:viewer:y`, [DESKTOP]);
    expect(owner()).toBe(DESKTOP);
  });

  it('keeps no remote screen that left, and at most a few screens for a terminal', () => {
    desktop(true);
    for (let i = 0; i < 40; i++) {
      const id = `remote:p${i}:run:viewer:a`;
      owners.report('tab', id, { grid: phoneGrid, claim: true, label: 'p' });
      if (i % 2 === 0) owners.gone('tab', id, [DESKTOP]);
    }
    expect(owners.screenCount('tab')).toBeLessThanOrEqual(8);
    // The newest screen, and this computer's, are never the ones dropped.
    expect(owner()).toBe('remote:p39:run:viewer:a');
    owners.goneByPrefix('remote:p39:run');
    expect(owner()).toBe('remote:p37:run:viewer:a');
    owners.forget('tab');
    expect(owners.owner('tab')).toBeNull();
    expect(owners.hasRemoteScreens()).toBe(false);
  });

  it('only looks at terminals that a remote screen shows when it checks for silent ones', () => {
    desktop(true);
    expect(owners.hasRemoteScreens()).toBe(false);
    phone(true);
    expect(owners.hasRemoteScreens()).toBe(true);
    now += 60_000;
    expect(owners.expire()).toEqual(['tab']);
    expect(owners.hasRemoteScreens()).toBe(false);
    expect(owner()).toBe(DESKTOP);
  });
});

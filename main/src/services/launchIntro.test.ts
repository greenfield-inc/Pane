import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { LAUNCH_COLORS, LAUNCH_INTRO_ARG, LAUNCH_INTRO_SEEN_KEY } from '../../../shared/constants/launchIntro';
import { claimLaunchIntro, shouldPlayLaunchIntro } from './launchIntro';

function store(initial: Record<string, string> = {}, lastAppVersion: string | null = null) {
  const prefs = new Map(Object.entries(initial));
  return {
    prefs,
    getUserPreference: vi.fn((key: string) => prefs.get(key) ?? null),
    setUserPreference: vi.fn((key: string, value: string) => { prefs.set(key, value); }),
    getLastAppVersion: vi.fn(() => lastAppVersion),
  };
}

describe('the first-launch animation', () => {
  it('plays on a fresh install only', () => {
    expect(shouldPlayLaunchIntro({ disabled: undefined, seen: null, lastAppVersion: null })).toBe(true);
    expect(shouldPlayLaunchIntro({ disabled: undefined, seen: 'true', lastAppVersion: null })).toBe(false);
    // Upgrading an install that has opened before is not a first launch.
    expect(shouldPlayLaunchIntro({ disabled: undefined, seen: null, lastAppVersion: '2.4.268' })).toBe(false);
  });

  it('is off when the test harness turns it off', () => {
    expect(shouldPlayLaunchIntro({ disabled: '1', seen: null, lastAppVersion: null })).toBe(false);
    expect(shouldPlayLaunchIntro({ disabled: 'true', seen: null, lastAppVersion: null })).toBe(false);
  });

  it('marks itself seen the moment it is chosen, so it never plays twice', () => {
    const db = store();
    const first = claimLaunchIntro(db, {});
    expect(first.additionalArguments).toEqual([LAUNCH_INTRO_ARG]);
    expect(first.backgroundColor).toBe(LAUNCH_COLORS.background);
    expect(first.overlayColors).toEqual({ color: LAUNCH_COLORS.background, symbolColor: LAUNCH_COLORS.text });
    expect(db.prefs.get(LAUNCH_INTRO_SEEN_KEY)).toBe('true');

    const second = claimLaunchIntro(db, {});
    expect(second).toEqual({ additionalArguments: [] });
  });

  it('leaves the window as it was when it does not play', () => {
    const db = store({}, '2.4.268');
    expect(claimLaunchIntro(db, {})).toEqual({ additionalArguments: [] });
    expect(claimLaunchIntro(store(), { PANE_DISABLE_LAUNCH_INTRO: '1' })).toEqual({ additionalArguments: [] });
    expect(db.setUserPreference).not.toHaveBeenCalled();
  });

  it('skips the animation rather than fail the launch when the preference cannot be saved', () => {
    const db = store();
    db.setUserPreference.mockImplementation(() => { throw new Error('database is locked'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(claimLaunchIntro(db, {})).toEqual({ additionalArguments: [] });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('uses one ground colour in the window, the inline first frame and the animation', () => {
    const html = readFileSync(path.resolve(__dirname, '../../../frontend/index.html'), 'utf8');
    const ground = html.slice(html.indexOf("ground.id = 'pane-launch-intro'"));
    expect(ground).toContain(`background: '${LAUNCH_COLORS.background}'`);
  });
});

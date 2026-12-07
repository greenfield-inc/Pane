import { describe, expect, it } from 'vitest';
import { isRetiredProfile, retiredProfileError, retiredProfileFailure } from './retiredProfiles';

describe('profile names Agent Farm 0.3.0 retired (D-510)', () => {
  it('knows every dcouple and bigbrain name and greenfield 0.0.46 profiles other than the three kept', () => {
    for (const ref of ['dcouple/raw', 'bigbrain/teacher', 'greenfield/free-range', 'greenfield/implementer:opus', 'greenfield/ui-polish']) expect(isRetiredProfile(ref)).toBe(true);
    for (const ref of ['greenfield/orchestrator', 'greenfield/business:codex', 'greenfield/seo', 'pane/claude', 'team/free-range', 'greenfield', '']) expect(isRetiredProfile(ref)).toBe(false);
  });

  it('explains a retired name only when Agent Farm says it is not found', () => {
    expect(retiredProfileFailure('greenfield/free-range', 'error: Plugin greenfield has no profile or agent named free-range')?.code).toBe('AGENT_FARM_PROFILE_RETIRED');
    expect(retiredProfileFailure('dcouple/raw', 'error: Missing plugin dcouple required by dcouple/raw')?.code).toBe('AGENT_FARM_PROFILE_RETIRED');
    // A dcouple plugin made on this computer still runs; another failure keeps Agent Farm's own words.
    expect(retiredProfileFailure('dcouple/raw', 'error: ACP adapter not found, or not a file: /x.js')).toBeUndefined();
    expect(retiredProfileFailure('team/x', 'error: Missing plugin team required by team/x')).toBeUndefined();
    expect(retiredProfileError('greenfield/orchestrator')).toBeUndefined();
  });
});

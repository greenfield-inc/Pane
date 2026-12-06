import { describe, expect, it } from 'vitest';
import type { PluginUpdateRun } from '../../../../shared/types/pluginUpdates';
import { bannerText, checkedText, keepsText, progressText, reloadLabel, runText, sessionsKeepingOld } from './profileUpdatesText';

const NOW = Date.parse('2026-12-05T12:00:00Z');

describe('profile update words (T-164 concept C states 2–4)', () => {
  it('counts profiles in the banner', () => {
    expect(bannerText(1)).toBe('Updates for 1 profile');
    expect(bannerText(3)).toBe('Updates for 3 profiles');
  });

  it('says when Pane last checked, or that it is checking', () => {
    expect(checkedText(null, NOW)).toBe('Not checked yet');
    expect(checkedText({ checking: false }, NOW)).toBe('Not checked yet');
    expect(checkedText({ checking: true, checkedAt: NOW }, NOW)).toBe('Checking…');
    expect(checkedText({ checking: false, checkedAt: NOW - 20_000 }, NOW)).toBe('Checked just now');
    expect(checkedText({ checking: false, checkedAt: NOW - 12 * 60_000 }, NOW)).toBe('Checked 12 min ago');
    expect(checkedText({ checking: false, checkedAt: NOW - 7 * 3_600_000 }, NOW)).toBe('Checked 7 h ago');
    expect(checkedText({ checking: false, checkedAt: NOW - 50 * 3_600_000 }, NOW)).toBe('Checked 2 days ago');
  });

  it('shows progress with the place in Update all only when there are several', () => {
    expect(progressText({ plugin: 'orchestra', step: 'validate', index: 2, total: 3 })).toBe('Updating orchestra… (2 of 3) · checking');
    expect(progressText({ plugin: 'orchestra', step: 'fetch', index: 1, total: 1 })).toBe('Updating orchestra… · fetching');
  });

  const ok = (plugin: string, profiles: string[]) => ({ plugin, ok: true, from: { version: '0.1.1' }, to: { version: '0.1.2' }, profiles });
  const bad = (plugin: string) => ({ plugin, ok: false, from: { version: '0.1.10' }, to: { version: '0.1.12' }, profiles: ['overseer'], reason: 'skill page is missing', file: 'profiles/overseer.yaml' });
  const run = (results: PluginUpdateRun['results'], kind: PluginUpdateRun['kind'] = 'update'): PluginUpdateRun => ({ kind, results, at: NOW });

  it('says what an Update all did', () => {
    expect(runText(run([ok('greenfield', ['orchestrator', 'business']), ok('orchestra', ['overseer'])]))).toBe('Updated 3 profiles.');
    expect(runText(run([ok('greenfield', ['orchestrator', 'business']), ok('a', ['x']), bad('orchestra')]))).toBe('Updated 2 of 3 · orchestra didn\'t pass its checks.');
    expect(runText(run([ok('a', ['x']), bad('orchestra'), bad('b')]))).toBe('Updated 1 of 3 · orchestra and b didn\'t pass their checks.');
    expect(runText(run([bad('orchestra')]))).toBe('orchestra 0.1.12 didn\'t pass its checks, so it wasn\'t installed: you\'re still on 0.1.10, which works.');
  });

  it('says what a Roll back did', () => {
    expect(runText(run([{ plugin: 'orchestra', ok: true, from: { version: '0.1.12' }, to: { version: '0.1.10' }, profiles: [] }], 'rollback'))).toBe('Rolled back orchestra to 0.1.10. 0.1.12 is skipped until a newer version comes out.');
  });

  it('names the running Sessions still on the old version', () => {
    const sessions = [
      { id: '1', name: 'Nightly overseer', agentProfileChanged: true as const, agentProfile: { ref: 'orchestra/overseer' } },
      { id: '2', name: 'Unchanged', agentProfile: { ref: 'orchestra/overseer' } },
      { id: '3', name: 'Archived', archived: true, agentProfileChanged: true as const, agentProfile: { ref: 'orchestra/overseer' } },
      { id: '4', name: 'Other', agentProfileChanged: true as const, agentProfile: { ref: 'greenfield/orchestrator:fast' } },
    ];
    const keeping = sessionsKeepingOld(sessions, ['orchestra']);
    expect(keeping.map(session => session.id)).toEqual(['1']);
    expect(keepsText(keeping)).toBe('Nightly overseer keeps its old version until you reload it.');
    expect(keepsText(sessionsKeepingOld(sessions, ['orchestra', 'greenfield']))).toBe('Nightly overseer and Other keep their old version until you reload them.');
  });

  it('names the version in Reload profile only when the profile changed and Profiles is on (R18)', () => {
    const updates = { versions: { orchestra: [{ version: '0.1.12', commit: 'e03b9a1', installedAt: 2, inUse: true, skipped: false }] } };
    const changed = { agentProfileChanged: true as const, agentProfile: { ref: 'orchestra/overseer' } };
    expect(reloadLabel(changed, updates, true)).toBe('Reload profile orchestra 0.1.12');
    expect(reloadLabel(changed, updates, false)).toBe('Reload profile');
    expect(reloadLabel({ agentProfile: { ref: 'orchestra/overseer' } }, updates, true)).toBe('Reload profile');
    expect(reloadLabel({ ...changed, agentProfile: { ref: 'greenfield/orchestrator' } }, updates, true)).toBe('Reload profile');
  });
});

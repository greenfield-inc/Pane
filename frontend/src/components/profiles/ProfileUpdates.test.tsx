import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PluginUpdate, PluginUpdatesState } from '../../../../shared/types/pluginUpdates';
import { DotBox, ProfileUpdateSectionView, UpdatesBannerView, UpdatesCheckedView, UpdateSheetContent } from './ProfileUpdates';
import type { UpdateSession } from './profileUpdatesText';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const noop = () => undefined;

const greenfield: PluginUpdate = { plugin: 'greenfield', from: { version: '0.1.1', commit: 'bundle-aaa' }, to: { version: '0.1.2', commit: 'bundle-bbb' }, changes: [], profiles: ['orchestrator', 'business'], bundled: true, skipped: false };
const orchestra: PluginUpdate = {
  plugin: 'orchestra',
  from: { version: '0.1.10', commit: 'cd3d468aaaa' },
  to: { version: '0.1.12', commit: 'e03b9a1bbbb' },
  changes: [{ commit: 'e03b9a1bbbb', message: 'overseer: page on two failed runs' }, { commit: '4c2d8f0cccc', message: 'triage skill: group by repo' }],
  profiles: ['overseer'],
  bundled: false,
  skipped: false,
  source: 'dcouple/orchestra · plugins/orchestra',
  files: ['agents/overseer.md', 'skills/triage/SKILL.md'],
};

const state = (fields: Partial<PluginUpdatesState> = {}): PluginUpdatesState => ({
  checking: false,
  checkedAt: NOW - 12 * 60_000,
  updates: [greenfield, orchestra],
  pending: ['greenfield', 'orchestra'],
  profiles: 3,
  versions: {},
  upstream: {},
  ...fields,
});

const banner = (updates: PluginUpdatesState | null, sessions: UpdateSession[] = []) => renderToStaticMarkup(
  <UpdatesBannerView updates={updates} sessions={sessions} onUpdateAll={noop} onDismissResult={noop} onDismissNotice={noop} onReload={noop} />,
);

describe('profile update signals (T-164 concept C)', () => {
  it('shows one banner with the profiles count, Update all and the quiet Checked line', () => {
    const html = banner(state());
    expect(html).toMatch(/data-testid="profiles-updates-banner-text"[^>]*>Updates for 3 profiles</);
    expect(html).toContain('data-testid="profiles-update-all"');
    // Checked sits on the Installed heading line (states 2 and 3, QA F-2), not in the banner.
    expect(html).not.toContain('profiles-updates-checked');
    const checked = (updates: PluginUpdatesState | null) => renderToStaticMarkup(<UpdatesCheckedView updates={updates} now={NOW} onCheck={noop} />);
    expect(checked(state())).toMatch(/data-testid="profiles-updates-checked"[^>]*>Checked 12 min ago</);
    expect(checked(null)).toMatch(/data-testid="profiles-updates-checked"[^>]*>Not checked yet</);
  });

  it('shows no banner with nothing to update, and the result line after a run', () => {
    const html = banner(state({ updates: [], pending: [], profiles: 0, lastRun: { kind: 'update', at: 1, results: [
      { plugin: 'greenfield', ok: true, from: {}, to: { version: '0.1.2' }, profiles: ['orchestrator', 'business'] },
      { plugin: 'orchestra', ok: false, from: { version: '0.1.10' }, to: { version: '0.1.12' }, profiles: ['overseer'], reason: 'skill page is missing' },
    ] } }));
    expect(html).not.toContain('profiles-updates-banner');
    expect(html).toContain('Updated 1 of 2 · orchestra didn&#x27;t pass its checks.');
    expect(html).toContain('data-testid="profiles-update-result-details"');
  });

  it('offers Reload for running Sessions on the old version after an Update', () => {
    const html = banner(
      state({ updates: [], pending: [], profiles: 0, lastRun: { kind: 'update', at: 1, results: [{ plugin: 'orchestra', ok: true, from: {}, to: { version: '0.1.12' }, profiles: ['overseer'] }] } }),
      [{ id: 's1', name: 'Nightly overseer', agentProfileChanged: true, agentProfile: { ref: 'orchestra/overseer' } }],
    );
    expect(html).toContain('Updated 1 profile.');
    const mixed = banner(
      state({ updates: [], pending: [], profiles: 0, lastRun: { kind: 'update', at: 1, results: [
        { plugin: 'orchestra', ok: true, from: {}, to: { version: '0.1.12' }, profiles: ['overseer'] },
        { plugin: 'pager', ok: false, from: {}, to: { version: '0.2.1' }, profiles: ['pager'], reason: 'x' },
      ] } }),
      [{ id: 's1', name: 'Nightly overseer', agentProfileChanged: true, agentProfile: { ref: 'orchestra/overseer' } }],
    );
    // Two sentences (QA F-4).
    expect(mixed).toContain('pager didn&#x27;t pass its checks.</span><span data-testid="profiles-update-result-keeps"> Nightly overseer keeps');
    expect(html).toContain('Nightly overseer keeps its old version until you reload it.');
    expect(html).toContain('data-testid="profiles-update-result-reload"');
  });

  it('shows the progress line while an update runs, instead of the banner', () => {
    const html = banner(state({ running: { plugin: 'orchestra', step: 'install', index: 2, total: 2 } }));
    expect(html).toContain('Updating orchestra… (2 of 2) · installing');
    expect(html).not.toContain('profiles-updates-banner-text');
  });

  it('shows the greenfield reinstall notice', () => {
    expect(banner(state({ notice: { plugin: 'greenfield', reason: 'variant fast is unknown', from: '0.1.1', to: '0.1.2', at: 1 } }))).toContain('Pane reinstalled greenfield 0.1.2, which ships with it, because 0.1.1 no longer passed this Agent Farm’s checks: variant fast is unknown.');
  });

  it('keeps the dot’s box the same size with or without a dot, and shows no count', () => {
    const withDot = renderToStaticMarkup(<DotBox shown label="Update available" testId="dot" />);
    const without = renderToStaticMarkup(<DotBox shown={false} label="Update available" testId="dot" />);
    const box = (html: string) => /class="([^"]*)"/.exec(html)?.[1] ?? '';
    expect(box(withDot)).toBe(box(without));
    expect(box(withDot)).toContain('h-3 w-3');
    expect(withDot).toContain('h-[7px] w-[7px]');
    expect(withDot).toContain('data-pending="true"');
    expect(without).not.toContain('h-[7px]');
    expect(withDot).not.toMatch(/>\d+</);
  });

  it('opens a profile with Update, what’s new and the profiles updating with it', () => {
    const html = renderToStaticMarkup(<ProfileUpdateSectionView profile="orchestrator" update={greenfield} busy={false} onUpdate={noop} onRollback={noop} />);
    expect(html).toContain('Update to 0.1.2');
    expect(html).toContain('Updates with it: business');
    const opened = renderToStaticMarkup(<ProfileUpdateSectionView profile="overseer" update={orchestra} busy={false} onUpdate={noop} onRollback={noop} />);
    expect(opened).toContain('overseer: page on two failed runs');
    expect(opened).toContain('e03b9a1');
    expect(renderToStaticMarkup(<ProfileUpdateSectionView profile="overseer" busy={false} onUpdate={noop} onRollback={noop} />)).toBe('');
  });

  it('warns about a failed check, offers Update anyway for a skipped version, and Roll back', () => {
    const html = renderToStaticMarkup(
      <ProfileUpdateSectionView
        profile="overseer"
        update={{ ...orchestra, skipped: true, failed: { commit: orchestra.to.commit, reason: 'skill page is missing', file: 'profiles/overseer.yaml', at: 1 } }}
        versions={[
          { version: '0.1.10', commit: 'cd3d468aaaa', installedAt: 3, inUse: true, skipped: false },
          { version: '0.1.9', commit: '8a1f0e2cccc', installedAt: 1, inUse: false, skipped: false },
        ]}
        busy={false}
        onUpdate={noop}
        onRollback={noop}
      />,
    );
    expect(html).toContain('0.1.12 didn’t pass its checks (profiles/overseer.yaml): skill page is missing');
    // A version that failed its checks can't be tried again from here until the source changes (review).
    expect(html).toMatch(/data-testid="profile-update-anyway"[^>]*disabled=""/);
    expect(html).toContain('Update to 0.1.12 anyway');
    expect(html).toContain('0.1.10 · in use');
    expect(html).toContain('Roll back to 0.1.9');
  });

  it('shows the Update sheet’s R4 content before anything installs', () => {
    const html = renderToStaticMarkup(
      <UpdateSheetContent updates={[orchestra]} sessions={[{ id: 's1', name: 'Nightly overseer', agentProfile: { ref: 'orchestra/overseer' } }]} all={false} working={false} error={null} onCancel={noop} onConfirm={noop} />,
    );
    expect(html).toContain('Update orchestra to 0.1.12?');
    expect(html).toContain('0.1.10 (cd3d468) → 0.1.12 (e03b9a1) · 2 changes');
    expect(html).toContain('Pane checks the new version before installing it. If a check fails, nothing changes.');
    expect(html).toContain('From dcouple/orchestra · plugins/orchestra');
    expect(html).toContain('Show files (2)');
    expect(html).toContain('1 running Session (Nightly overseer) keeps 0.1.10 until you reload it.');
    expect(html).toContain('You can roll back to 0.1.10 afterwards.');
    const all = renderToStaticMarkup(<UpdateSheetContent updates={[greenfield, orchestra]} sessions={[]} all working={false} error={null} onCancel={noop} onConfirm={noop} />);
    expect(all).toContain('Update 2 plugins?');
    expect(all).toContain('data-testid="profiles-update-sheet-greenfield"');
    expect(all).toContain('comes with this Pane');
  });
});

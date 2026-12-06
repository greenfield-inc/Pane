import { describe, expect, it } from 'vitest';
import type { PluginManagement } from '../../../../shared/types/pluginManagement';
import type { ProfilePlugin, ProfileSummary } from '../../../../shared/types/profileEditor';
import { profileOwnership } from './profileOwnership';

const summary = (plugin: string, name: string, title: string): ProfileSummary => ({ name, ref: `${plugin}/${name}`, entry: '', harness: 'claude', title, tree: [] });

function plugin(name: string, management: PluginManagement | undefined, bundled = false, profiles = [summary(name, name, name)]): ProfilePlugin {
  const entry: ProfilePlugin = { name, version: '0.1.10', bundled, edited: false, profiles, files: [] };
  if (management) entry.management = management;
  return entry;
}

describe('who an opened profile belongs to (T-164 states 4, 6, 7)', () => {
  it('a profile managed by its source is read-only and says where it is from', () => {
    const orchestra = plugin('orchestra', { managedBy: 'plugin', source: { repository: 'https://github.com/dcouple/orchestra.git', commit: 'c' } });
    expect(profileOwnership(orchestra, orchestra.profiles[0])).toEqual({
      kind: 'source', line: 'From dcouple · read-only', readOnly: true,
      about: [{ label: 'From', value: 'dcouple/orchestra' }, { label: 'Version', value: '0.1.10' }],
    });
    const greenfield = plugin('greenfield', { managedBy: 'plugin' }, true);
    expect(profileOwnership(greenfield, greenfield.profiles[0])).toMatchObject({ line: 'From Greenfield · read-only', about: [{ label: 'From', value: 'Pane (greenfield)' }, { label: 'Version', value: '0.1.10' }] });
  });

  it('a source on this computer says so, with its path\'s tail (QA F2)', () => {
    const local = plugin('tools', { managedBy: 'plugin', source: { repository: '/Users/me/src/tools', commit: 'c', path: 'plugin' } });
    expect(profileOwnership(local, local.profiles[0])).toMatchObject({ line: 'From this computer · read-only', about: [{ label: 'From', value: 'a folder on this computer (src/tools)' }, { label: 'Version', value: '0.1.10' }] });
    const fork = plugin('support', { managedBy: 'me', source: { repository: '/tmp/work/support.git', commit: 'c' } });
    expect(profileOwnership(fork, fork.profiles[0]).line).toBe('Your copy, from a folder on this computer (work/support.git)');
  });

  it('a profile made in Pane says Made by you once', () => {
    const standup = plugin('standup', { managedBy: 'me' });
    expect(profileOwnership(standup, standup.profiles[0])).toMatchObject({ kind: 'made', line: 'Made by you', readOnly: false });
  });

  it('a fork names whose copy it is, its base, and what was copied with it', () => {
    const dcouple = plugin('dcouple', { managedBy: 'me', source: { repository: 'https://github.com/greenfield-inc/skills', commit: '31eeb54aa' }, base: { version: '0.1.10', commit: '31eeb54aa' } }, false, [summary('dcouple', 'support', 'Support'), summary('dcouple', 'writer', 'Writer')]);
    expect(profileOwnership(dcouple, dcouple.profiles[0])).toEqual({
      kind: 'fork', line: 'Your copy, from greenfield-inc/skills', readOnly: false,
      about: [{ label: 'Copied from', value: 'greenfield-inc/skills' }, { label: 'Based on', value: '0.1.10 · 31eeb54' }, { label: 'Copied with it', value: 'Writer' }],
    });
  });
});

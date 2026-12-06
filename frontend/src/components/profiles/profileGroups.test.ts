import { describe, expect, it } from 'vitest';
import type { PluginManagement } from '../../../../shared/types/pluginManagement';
import type { ProfilePlugin, ProfileSummary, ProfileTreeNode } from '../../../../shared/types/profileEditor';
import { groupProfiles, isFork, profileMatches } from './profileGroups';

function profile(plugin: string, name: string, title: string, description: string, tree: ProfileTreeNode[] = []): ProfileSummary {
  return { name, ref: `${plugin}/${name}`, entry: `agents/${name}.md`, harness: 'claude', title, description, tree };
}

function plugin(name: string, profiles: ProfileSummary[], management?: PluginManagement, bundled = false): ProfilePlugin {
  const entry: ProfilePlugin = { name, version: '0.1.0', bundled, edited: false, profiles, files: [] };
  if (management) entry.management = management;
  return entry;
}

const support = profile('dcouple', 'support', 'Support', 'First reply on new help-desk tickets', [
  { kind: 'folder', id: 's/skills', label: 'Skills', children: [{ kind: 'folder', id: 's/skills/refunds', label: 'refunds', children: [] }] },
  { kind: 'subagent', id: 's/sub:triage', alias: 'triage', agent: 'dcouple/triage', label: 'Triage', mode: 'native', children: [] },
]);

const PLUGINS: ProfilePlugin[] = [
  plugin('greenfield', [profile('greenfield', 'orchestrator', 'Orchestrator', 'Coordinate planners'), profile('greenfield', 'business', 'Business', 'Research to a reviewed final draft')], { managedBy: 'plugin' }, true),
  plugin('dcouple', [support], { managedBy: 'me', source: { repository: 'https://github.com/greenfield-inc/skills', commit: 'c' }, base: { version: '0.1.0', commit: 'c' } }),
  plugin('orchestra', [profile('orchestra', 'overseer', 'Overseer', 'Watches a fleet of agents overnight')], { managedBy: 'plugin', source: { repository: 'https://github.com/dcouple/orchestra', commit: 'c' } }),
  plugin('acme', [profile('acme', 'billing', 'Billing desk', 'Refunds and chargebacks')], { managedBy: 'plugin', source: { repository: 'https://github.com/acme/agent-plugins', commit: 'c' } }),
  plugin('standup', [profile('standup', 'standup', 'Standup', 'Morning summary')], { managedBy: 'me' }),
];

const refs = (items: { profile: ProfileSummary }[]) => items.map(item => item.profile.ref);

describe('the Profiles list: Mine, then Installed by source (T-164 simplified)', () => {
  it('puts forks and plugins made in Pane under Mine, and the rest under Installed, Greenfield first, then by name', () => {
    const groups = groupProfiles(PLUGINS, []);
    expect(refs(groups.mine)).toEqual(['dcouple/support', 'standup/standup']);
    expect(groups.installed.map(group => group.owner)).toEqual(['Greenfield', 'acme', 'dcouple']);
    expect(refs(groups.installed[0].items)).toEqual(['greenfield/orchestrator', 'greenfield/business']);
  });

  it('keeps pinned profiles first inside their group', () => {
    const groups = groupProfiles(PLUGINS, ['standup/standup', 'greenfield/business']);
    expect(refs(groups.mine)).toEqual(['standup/standup', 'dcouple/support']);
    expect(refs(groups.installed[0].items)).toEqual(['greenfield/business', 'greenfield/orchestrator']);
  });

  it('searches title, description, plugin, skills and agents, and drops groups with no match', () => {
    // "refund" matches Support by its skill and Billing desk by its description.
    const refund = groupProfiles(PLUGINS, [], 'refund');
    expect(refs(refund.mine)).toEqual(['dcouple/support']);
    expect(refund.installed.map(group => group.owner)).toEqual(['acme']);
    expect(profileMatches({ plugin: PLUGINS[1], profile: support }, 'triage')).toBe(true);
    // By its plugin's name.
    expect(refs(groupProfiles(PLUGINS, [], 'acme').installed.flatMap(group => group.items))).toEqual(['acme/billing']);
    expect(groupProfiles(PLUGINS, [], 'nothing like this')).toEqual({ mine: [], installed: [] });
  });

  it('marks forks, not plugins made in Pane', () => {
    expect(isFork(PLUGINS[1])).toBe(true);
    expect(isFork(PLUGINS[4])).toBe(false);
    expect(isFork(PLUGINS[0])).toBe(false);
  });

  it('works out management for a Pane that sends none: Pane\'s own unedited plugin is Installed, others are Mine', () => {
    const groups = groupProfiles([plugin('greenfield', [profile('greenfield', 'seo', 'SEO', '')], undefined, true), plugin('labtest', [profile('labtest', 'writer', 'Writer', '')])], []);
    expect(refs(groups.mine)).toEqual(['labtest/writer']);
    expect(groups.installed.map(group => group.owner)).toEqual(['Greenfield']);
  });
});

describe('the same order as main lists plugins in (QA F3)', () => {
  it('puts a plugin made just now where a restart would: by plugin name, not at the end', () => {
    const made = plugin('qanewprof', [profile('qanewprof', 'qanewprof', 'Qanewprof', '')], { managedBy: 'me' });
    // The store appends a new plugin; main lists by name.
    const appended = refs(groupProfiles([...PLUGINS, made], []).mine);
    const restarted = refs(groupProfiles([PLUGINS[0], PLUGINS[3], PLUGINS[1], PLUGINS[2], made, PLUGINS[4]], []).mine);
    expect(appended).toEqual(['dcouple/support', 'qanewprof/qanewprof', 'standup/standup']);
    expect(restarted).toEqual(appended);
  });
});

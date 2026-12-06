import { GREENFIELD_OWNER, pluginOwner, sourceRepository } from '../../../../shared/types/pluginManagement';
import { comparePlugins, pluginManagementOf, type ProfilePlugin, type ProfileSummary, type ProfileTreeNode } from '../../../../shared/types/profileEditor';
import { profileDisplayName } from '../../utils/profileAvatar';
import { pinnedFirst } from './profilePins';

/**
 * The Profiles screen's list (T-164, concept C simplified): **Mine** (made in Pane, and forks), then
 * **Installed**, grouped under small source labels, Greenfield first and then the others by name.
 * Pinned profiles come first inside their group. Search narrows every group to the profiles whose
 * title, description, plugin, skills or agents match.
 */

export interface ProfileItem {
  plugin: ProfilePlugin;
  profile: ProfileSummary;
}

/** One source's profiles under Installed. */
interface InstalledGroup {
  /** The small grey label: Greenfield, or the source's owner. */
  owner: string;
  items: ProfileItem[];
}

export interface ProfileGroups {
  mine: ProfileItem[];
  installed: InstalledGroup[];
}

/** The label of an Installed group whose plugin names no source (shouldn't happen once the pass ran). */
const OTHER_OWNER = 'Other';

/** A profile's name as people see it: its title from Edit details, else the one Pane makes from its ref. */
export function profileTitle(profile: ProfileSummary): string {
  return profile.title ?? profileDisplayName(profile.ref);
}

/** A plugin you manage that came from somewhere: a fork, which the list marks. */
export function isFork(plugin: ProfilePlugin): boolean {
  const management = pluginManagementOf(plugin);
  return management.managedBy === 'me' && (plugin.bundled || sourceRepository(management.source) !== undefined);
}

/** Every skill and agent a profile's tree names, at any depth: what search reads besides its own words. */
function treeWords(nodes: readonly ProfileTreeNode[], words: string[] = [], inSkills = false): string[] {
  for (const node of nodes) {
    if (node.kind === 'folder') {
      if (inSkills) words.push(node.label);
      treeWords(node.children, words, node.label === 'Skills');
    } else if (node.kind === 'subagent') {
      words.push(node.label, node.alias, node.agent);
      treeWords(node.children, words);
    }
  }
  return words;
}

/** Whether a profile matches a search: its title, description, plugin, skills or agents contain every word of it. */
export function profileMatches(item: ProfileItem, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const { plugin, profile } = item;
  const haystack = [profileTitle(profile), profile.description ?? '', plugin.name, profile.name, profile.ref, ...treeWords(profile.tree)].join('\n').toLowerCase();
  return words.every(word => haystack.includes(word));
}

/** The list's groups, pinned first inside each, narrowed by `query`. Empty groups are left out. */
export function groupProfiles(plugins: readonly ProfilePlugin[], pins: readonly string[], query = ''): ProfileGroups {
  const mine: ProfileItem[] = [];
  const byOwner = new Map<string, ProfileItem[]>();
  // The order main lists them in, so a plugin made just now sits where it will after a restart.
  for (const plugin of [...plugins].sort(comparePlugins)) {
    const management = pluginManagementOf(plugin);
    for (const profile of plugin.profiles) {
      const item = { plugin, profile };
      if (!profileMatches(item, query)) continue;
      if (management.managedBy === 'me') { mine.push(item); continue; }
      const owner = pluginOwner(management, plugin.bundled) ?? OTHER_OWNER;
      byOwner.set(owner, [...(byOwner.get(owner) ?? []), item]);
    }
  }
  const pinned = (items: ProfileItem[]) => pinnedFirst(items, pins, item => item.profile.ref);
  const rank = (owner: string) => (owner === GREENFIELD_OWNER ? 0 : owner === OTHER_OWNER ? 2 : 1);
  const installed = [...byOwner.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .map(([owner, items]) => ({ owner, items: pinned(items) }));
  return { mine: pinned(mine), installed };
}

import { LOCAL_OWNER, pluginOwner, sourceLabel } from '../../../../shared/types/pluginManagement';
import { pluginManagementOf, type ProfilePlugin, type ProfileSummary } from '../../../../shared/types/profileEditor';
import { profileTitle } from './profileGroups';

/**
 * What the opened profile says about who it belongs to (T-164, simplified design states 4, 6 and 7):
 * one line under its name, whether it is read-only, and the About rows.
 */
export interface ProfileOwnership {
  /** `made`: made in Pane; `fork`: your copy of someone's; `source`: managed by its source, read-only. */
  kind: 'made' | 'fork' | 'source';
  /** "Made by you", "Your copy, from greenfield-inc/skills", "From dcouple · read-only". */
  line: string;
  readOnly: boolean;
  /** About, in order; Used by is added by the view, which knows the Sessions. */
  about: Array<{ label: string; value: string }>;
}

export function profileOwnership(plugin: ProfilePlugin, profile: ProfileSummary): ProfileOwnership {
  const management = pluginManagementOf(plugin);
  const from = plugin.bundled ? 'Pane' : sourceLabel(management.source);
  if (management.managedBy === 'plugin') {
    const owner = pluginOwner(management, plugin.bundled) ?? from ?? 'its source';
    return {
      kind: 'source',
      line: `From ${owner === LOCAL_OWNER ? 'this computer' : owner} · read-only`,
      readOnly: true,
      about: [
        { label: 'From', value: plugin.bundled ? `Pane (${plugin.name})` : from ?? owner },
        { label: 'Version', value: plugin.version || 'unknown' },
      ],
    };
  }
  if (!from) {
    return { kind: 'made', line: 'Made by you', readOnly: false, about: [{ label: 'Made by', value: 'You' }, { label: 'Updates', value: 'None: it’s yours' }] };
  }
  const about = [{ label: 'Copied from', value: plugin.bundled ? `Pane (${plugin.name})` : from }];
  if (management.base) about.push({ label: 'Based on', value: management.base.commit ? `${management.base.version} · ${management.base.commit.slice(0, 7)}` : management.base.version });
  const others: string[] = [];
  for (const entry of plugin.profiles) if (entry.ref !== profile.ref) others.push(profileTitle(entry));
  if (others.length) about.push({ label: 'Copied with it', value: others.join(', ') });
  return { kind: 'fork', line: `Your copy, from ${from}`, readOnly: false, about };
}

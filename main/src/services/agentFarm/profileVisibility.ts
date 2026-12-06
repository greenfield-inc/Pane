import type { ProfileSyncRecord } from '../../../../shared/types/profileSync';
import { readProfileSync } from './profileSyncFile';

/**
 * Which installed profiles show (T-164 Q-4): Install and Uninstall work per profile, and Agent Farm
 * installs whole plugins, so a plugin's record in sync.json lists the profiles you installed and Pane
 * hides the rest from Profiles, New Session, profile pickers and runpane. A record without a list
 * shows every profile, as for any plugin from before T-164. Read only while the Profiles switch is on.
 */

/** The profiles of a plugin that show: its record's list, or every profile it has when the record lists none. */
export function shownProfiles(record: Pick<ProfileSyncRecord, 'profiles' | 'state'> | undefined, all: readonly string[]): string[] {
  if (!record?.profiles || record.state === 'deleted') return [...all];
  return record.profiles.filter(name => all.includes(name));
}

/** Whether `plugin/profile` shows, by the plugin's record. */
export function profileShown(records: Record<string, Pick<ProfileSyncRecord, 'profiles' | 'state'>>, ref: string): boolean {
  const [plugin, profile] = ref.split(':')[0].split('/');
  const record = records[plugin];
  if (!record?.profiles || record.state === 'deleted' || !profile) return true;
  return record.profiles.includes(profile);
}

/** The records that hide profiles, for filtering a listing; empty when none do. */
export async function profileVisibility(configRoot: string): Promise<Record<string, Pick<ProfileSyncRecord, 'profiles' | 'state'>>> {
  const { plugins } = await readProfileSync(configRoot);
  return Object.fromEntries(Object.entries(plugins).filter(([, record]) => record.profiles && record.state !== 'deleted'));
}

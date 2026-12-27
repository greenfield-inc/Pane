import type { PaneSecretReferenceSummary, PaneSecretsOverview, PaneSecretSummary } from '../../../../shared/types/paneSecrets';
import type { SessionGroup } from '../../../../shared/types/sessionGroups';

/** Where a secret works: the ids of its only groups, or null for every group. */
export type SecretGroups = string[] | null;

export type ListedSecret = PaneSecretSummary | PaneSecretReferenceSummary;

/** Whether a choice can be saved: every group, or at least one that still exists. */
export function canSaveGroups(value: SecretGroups, groups: readonly SessionGroup[]): boolean {
  return value === null || groups.some((group) => value.includes(group.id));
}

/** "Every group", "Only in Clinic and Personal", or that its groups are gone. */
export function whereItWorks(value: SecretGroups, groups: readonly SessionGroup[]): string {
  if (value === null) return 'Every group';
  const names = groups.filter((group) => value.includes(group.id)).map((group) => group.name);
  if (names.length === 0) return 'Works in no group';
  return `Only in ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`}`;
}

/** The secrets a group's Sessions may use: the ones kept to it, and the shared ones. */
export function secretsOfGroup(overview: PaneSecretsOverview, groupId: string) {
  const all: ListedSecret[] = [...overview.secrets, ...overview.references].sort((a, b) => a.project.localeCompare(b.project) || a.name.localeCompare(b.name));
  return { own: all.filter((secret) => secret.groups?.includes(groupId)), shared: all.filter((secret) => !secret.groups) };
}

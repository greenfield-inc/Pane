import { repositoryName, sourceRepository } from '../../../../shared/types/pluginManagement';
import {
  hasConflictMarkers,
  type PluginPullChoice,
  type PluginPullFile,
  type PluginPullPreview,
  type PluginPullResolution,
  type PluginUpstream,
} from '../../../../shared/types/pluginPull';
import { pluginManagementOf, type ProfilePlugin } from '../../../../shared/types/profileEditor';

/**
 * Pull from source and Propose changes (T-164 P-14, R9, R10; simplified design state 7): the words
 * and rules the opened fork's card and the two sheets share, apart from the components.
 */

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Whether a fork can open a pull request: Pane's own plugin (to Agent Farm) or a GitHub source. */
export function canPropose(plugin: ProfilePlugin): boolean {
  const management = pluginManagementOf(plugin);
  if (management.managedBy !== 'me') return false;
  if (plugin.bundled) return true;
  const repository = sourceRepository(management.source);
  return !!repository && !!repositoryName(repository) && (/github\.com[/:]/i.test(repository) || /^[^/:]+\/[^/:]+$/.test(repository));
}

/** How a file comes in, as the pull sheet's list says it. */
export function fileStatusLabel(file: PluginPullFile, resolved: boolean): string {
  switch (file.status) {
    case 'clean': return 'Merges cleanly';
    case 'merged': return 'You both changed it · merges';
    case 'added': return 'New file';
    case 'removed': return 'Removed in the source';
    case 'conflict': return resolved ? 'You both changed it · resolved' : 'You both changed it';
  }
}

/** The card's main line for a fork's source (state 7), or undefined when it has nothing to say. */
export function upstreamLine(upstream: PluginUpstream): string | undefined {
  if (upstream.lastPull) return `Pulled ${plural(upstream.lastPull.changes, 'change')} from ${sourceName(upstream)}.`;
  if (upstream.changes > 0) return `${plural(upstream.changes, 'new change')} in ${sourceName(upstream)}`;
  if (upstream.matches) return `Your copy matches ${sourceName(upstream)} now.`;
  return undefined;
}

/** The source as the card names it: `owner/repo`, or Pane's bundle with its version. */
export function sourceName(upstream: Pick<PluginUpstream, 'kind' | 'source' | 'to'>): string {
  return upstream.kind === 'bundle' ? `Pane’s greenfield ${upstream.to}` : upstream.source;
}

/** The text a choice leaves in a conflicted file; null removes the file. */
export function resolvedText(file: PluginPullFile, resolution: PluginPullResolution | undefined): string | null | undefined {
  const conflict = file.conflict;
  if (!conflict || !resolution) return undefined;
  switch (resolution.choice) {
    case 'mine': return conflict.mine;
    case 'source': return conflict.source;
    case 'both': return conflict.both;
    case 'edit': return resolution.content ?? conflict.merged;
  }
}

/** Whether a conflict's choice is complete: an edited result without conflict markers. */
export function isResolved(resolution: PluginPullResolution | undefined): boolean {
  if (!resolution) return false;
  return resolution.choice !== 'edit' || (resolution.content !== undefined && !hasConflictMarkers(resolution.content));
}

/** The conflicted files still waiting for a choice. */
export function openConflicts(preview: PluginPullPreview, resolutions: Record<string, PluginPullResolution>): PluginPullFile[] {
  return preview.files.filter(file => file.status === 'conflict' && !isResolved(resolutions[file.path]));
}

/** A conflict's choices: a file Git can't merge as text has only Keep mine and Take source. */
export function choicesFor(file: PluginPullFile): { choice: PluginPullChoice; label: string }[] {
  const all: { choice: PluginPullChoice; label: string }[] = [
    { choice: 'mine', label: 'Keep mine' },
    { choice: 'source', label: 'Take source' },
    { choice: 'both', label: 'Keep both' },
    { choice: 'edit', label: 'Edit result' },
  ];
  return file.conflict?.binary ? all.slice(0, 2) : all;
}

/** A unified diff's lines to show, each with its kind; Git's header lines are left out. */
export function diffLines(diff: string): { kind: 'add' | 'remove' | 'hunk' | 'context'; text: string }[] {
  const lines = diff.split('\n');
  const start = lines.findIndex(line => line.startsWith('@@'));
  if (start < 0) return [];
  return lines.slice(start).filter((line, index, all) => index < all.length - 1 || line !== '').map(line => ({
    kind: line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'remove' : 'context',
    text: line,
  }));
}

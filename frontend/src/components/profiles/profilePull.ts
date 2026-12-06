import { repositoryName, sourceRepository } from '../../../../shared/types/pluginManagement';
import {
  hasConflictMarkers,
  proposalText,
  type PluginProposal,
  type PluginProposalText,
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

/**
 * What the card leads with (state 7): the source's new changes first, then a copy that matches it,
 * then the last pull. Undo pull is offered beside any of them while it can run (review 6209439263).
 */
export function upstreamKind(upstream: PluginUpstream): 'changes' | 'matches' | 'pulled' | undefined {
  if (upstream.changes > 0) return 'changes';
  if (upstream.matches) return 'matches';
  if (upstream.lastPull) return 'pulled';
  return undefined;
}

/** The card's main line for a fork's source (state 7), or undefined when it has nothing to say. */
export function upstreamLine(upstream: PluginUpstream): string | undefined {
  switch (upstreamKind(upstream)) {
    case 'changes': return `${plural(upstream.changes, 'new change')} in ${sourceName(upstream)}`;
    case 'matches': return `Your copy matches ${sourceName(upstream)} now.`;
    case 'pulled': return upstream.lastPull ? `Pulled ${plural(upstream.lastPull.changes, 'change')} from ${sourceName(upstream)}.` : undefined;
    default: return undefined;
  }
}

/** Why unsaved edits stop Pull and Undo pull: either would put files back under them. */
export function unsavedLine(plugin: string, unsaved: number): string {
  return `Save or discard your unsaved ${unsaved === 1 ? 'edit' : 'edits'} in ${plugin} first.`;
}

/**
 * The proposal's title and description after the chosen files changed: what Pane wrote is written
 * again for the files still chosen, and what you wrote stays as you wrote it.
 */
export function withChosenFiles(proposal: PluginProposal, before: ReadonlySet<string>, after: ReadonlySet<string>, current: PluginProposalText): PluginProposalText {
  const text = (chosen: ReadonlySet<string>) => proposalText(proposal.plugin, proposal.files.filter(file => chosen.has(file.path)));
  const was = text(before);
  const now = text(after);
  return { title: current.title === was.title ? now.title : current.title, body: current.body === was.body ? now.body : current.body };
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
  const shown = lines.slice(start);
  if (shown.at(-1) === '') shown.pop();
  return shown.map(line => ({
    kind: line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'remove' : 'context',
    text: line,
  }));
}

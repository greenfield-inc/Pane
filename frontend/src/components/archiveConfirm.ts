import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import { create as createStore } from 'zustand';
import { API } from '../utils/api';
import { showActionError, useErrorStore } from '../stores/errorStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import type { Session } from '../types/session';
import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import { archivePausesText, scheduledTriggers } from './triggers/triggerView';

/** An archive waiting for the person to confirm it. */
export interface ArchiveRequest {
  /** Shown in the title, "Archive <name>?": the label the person clicked. */
  name: string;
  message: string;
  archive: () => Promise<void>;
  /** Takes focus on close when the control that opened the dialog is gone, such as a closed menu item. */
  returnFocus?: HTMLElement | null;
}

export const useArchiveConfirmStore = createStore<{ request: ArchiveRequest | null }>(() => ({ request: null }));

// A dialog opened for one host must never archive on another: a host change cancels it.
useOrchestrationSessionStore.subscribe((state, previous) => {
  if (state.hostRevision !== previous.hostRevision) useArchiveConfirmStore.setState({ request: null });
});

/** Opens the archive confirm; `archive` runs only when the person confirms. */
function confirmArchive(request: ArchiveRequest): void {
  useArchiveConfirmStore.setState({ request });
}

/** The name a Pane row shows: its pull request's title when it has one. */
function paneLabel(pane: Pick<Session, 'name' | 'gitStatus'>): string {
  return pane.gitStatus?.prTitle || pane.name || 'Untitled';
}

/** What archiving does, and what Restore brings back; `where` is where the archive icon is. */
function paneArchiveMessage(pane: Pick<Session, 'isMainRepo' | 'worktreeOwnership' | 'gitStatus'>, where: string): string {
  const restore = (what: string) => `\n\nYou can restore ${what} from the archive icon ${where}.`;
  if (pane.isMainRepo) return `Its agents stop. The repository folder stays as it is.${restore('it')}`;
  if (pane.worktreeOwnership === 'external') return `Its agents stop. The externally managed worktree stays as it is.${restore('it')}`;
  const changed = pane.gitStatus?.hasUncommittedChanges || pane.gitStatus?.hasUntrackedFiles;
  return `Its agents stop and its git worktree is removed. ${changed ? 'Its' : 'Any'} uncommitted changes will be lost.${restore('the Pane and its commits')}`;
}

/** What deleting a project takes, for every place that asks. */
export const DELETE_PROJECT_EFFECT = 'Its agents stop. Its Panes, archived ones too, and the git worktrees Pane made for them are deleted for good, uncommitted changes included. The repository folder and its branches stay as they are. If Pane leaves a worktree on disk, it tells you where.';

const keptFoldersSchema = boundary.object({ keptFolders: boundary.array(boundary.object({ path: boundary.string, reason: boundary.string })) });

/** Deletes a project. Throws when it is still there; names the folders that stayed on disk, and why, when it is gone. */
export async function deleteProject(projectId: number): Promise<void> {
  const response = await API.projects.delete(String(projectId));
  if (!response.success) throw new Error(response.error || 'Failed to delete project');
  // A host older than this answer says only that the project went.
  const kept = decodeOptionalBoundary(response.data, keptFoldersSchema)?.keptFolders ?? [];
  if (kept.length === 0) return;
  useErrorStore.getState().showError({
    title: 'The project is deleted, but some folders are still on disk',
    error: 'Pane left these folders alone. Delete them yourself once you no longer need them.',
    details: kept.map(({ path, reason }) => `${path}: ${reason}`).join('\n'),
  });
}

/** Asks before archiving a Pane on this machine. */
export function confirmPaneArchive(pane: Session, options: { label?: string; returnFocus?: HTMLElement | null } = {}): void {
  confirmArchive({
    name: options.label ?? paneLabel(pane),
    message: paneArchiveMessage(pane, 'at the bottom of the sidebar'),
    returnFocus: options.returnFocus,
    archive: async () => {
      try {
        const response = await API.sessions.delete(pane.id);
        if (!response.success) showActionError('Could not archive the Pane', response.error);
      } catch (cause) {
        showActionError('Could not archive the Pane', cause);
      }
    },
  });
}

/** Asks before archiving a Pane or Session on another machine, from All machines. */
export function confirmMachineArchive(
  target: { kind: 'pane'; pane: Session } | { kind: 'session'; session: Pick<OrchestrationSessionSummary, 'name' | 'triggers'> },
  machineName: string,
  archive: () => Promise<void>,
  returnFocus?: HTMLElement | null,
): void {
  confirmArchive(target.kind === 'pane'
    ? { name: paneLabel(target.pane), message: `On ${machineName}: ${paneArchiveMessage(target.pane, 'on that machine')}`, archive, returnFocus }
    : {
      name: target.session.name || 'Untitled',
      message: [`On ${machineName}: archiving this Session also archives its Panes, except ones with work in progress.`, archivePausesText(scheduledTriggers(target.session)), 'You can restore it from the archive icon on that machine.'].filter(Boolean).join(' '),
      archive, returnFocus,
    });
}

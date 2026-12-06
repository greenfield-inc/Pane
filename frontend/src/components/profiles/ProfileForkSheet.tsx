import { useRef, useState, type RefObject } from 'react';
import { pluginOwner, repositoryName, sourceLabel, sourceRepository, type PluginManagement } from '../../../../shared/types/pluginManagement';
import { pluginManagementOf, type ProfilePlugin } from '../../../../shared/types/profileEditor';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { useProfilesStore } from '../../stores/profilesStore';
import { profileDisplayName } from '../../utils/profileAvatar';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';

/**
 * Fork to edit and Go back to the original (T-164 rev 2, P-14; simplified design states 4 and 7;
 * sheet R7): a plugin someone else manages is read-only, and forking makes the whole plugin yours,
 * under Mine, with its own history. A fork goes back to its source with its edits kept in history.
 */

/** A quiet text control (simplified design): no fill or border, the secondary text colour. */
export const QUIET_TEXT_CONTROL = 'rounded px-1.5 py-0.5 text-[12.5px] text-text-secondary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive disabled:opacity-50';

/** How many Sessions on this computer use one of the plugin's profiles. */
export function useSessionsOnPlugin(plugin: ProfilePlugin): number {
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const refs = new Set(plugin.profiles.map(profile => profile.ref));
  return sessions.filter(session => !session.archived && session.agentProfile && refs.has(session.agentProfile.ref.split(':')[0])).length;
}

/** Whether a plugin is someone else's (read-only, Fork to edit), as the Profiles screen groups it. */
export function managedByPlugin(plugin: ProfilePlugin): boolean {
  return pluginManagementOf(plugin).managedBy === 'plugin';
}

/** Whether a plugin you manage has a source to go back to: a fork, or Pane's own plugin you changed. */
export function canGoBack(plugin: ProfilePlugin): boolean {
  const management = pluginManagementOf(plugin);
  return management.managedBy === 'me' && (plugin.bundled || sourceRepository(management.source) !== undefined);
}

function ownerOf(plugin: ProfilePlugin, management: PluginManagement): string {
  return pluginOwner(management, plugin.bundled) ?? 'its source';
}

/** "Overseer", "Orchestrator and Business", "A, B and C". */
function listed(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** A pending update the sheet offers to install first (Phase 3 supplies it). */
export interface PendingUpdate {
  version: string;
}

/**
 * The Fork sheet (R7): names every profile that moves with the plugin, what changes, the Sessions
 * that keep their version, and a pending update ("Update, then fork" or "Fork" from the installed
 * version). Fork runs on the plugin; its result is a notice.
 */
export function ForkSheet({ plugin, onClose, notify, onForked, pendingUpdate, onUpdateThenFork }: {
  plugin: ProfilePlugin;
  onClose: () => void;
  notify: (text: string) => void;
  /** After the fork, so a Fork to edit from a file can open it in Edit. */
  onForked?: () => void;
  pendingUpdate?: PendingUpdate;
  /** Installs the pending update through Update's own sheet, then forks; absent until Update exists. */
  onUpdateThenFork?: () => void;
}) {
  const fork = useProfilesStore(state => state.fork);
  const sessions = useSessionsOnPlugin(plugin);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const forkRef = useRef<HTMLButtonElement>(null);

  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fork(plugin.name);
      notify(`${plugin.name} is yours now. It moved to Mine. Edit any file; Pane won’t offer updates for it.`);
      onClose();
      onForked?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} size="md" ariaLabel={`Fork ${plugin.name}`} initialFocusRef={forkRef}>
      <ForkSheetContent plugin={plugin} sessions={sessions} busy={busy} error={error} forkRef={forkRef} pendingUpdate={pendingUpdate}
        onCancel={onClose} onFork={() => { void run(); }} onUpdateThenFork={onUpdateThenFork ? () => { onClose(); onUpdateThenFork(); } : undefined} />
    </Modal>
  );
}

/** The Fork sheet's words and buttons, apart from the dialog around them. */
export function ForkSheetContent({ plugin, sessions, busy, error, forkRef, pendingUpdate, onCancel, onFork, onUpdateThenFork }: {
  plugin: ProfilePlugin;
  sessions: number;
  busy: boolean;
  error: string | null;
  forkRef?: RefObject<HTMLButtonElement | null>;
  pendingUpdate?: PendingUpdate;
  onCancel: () => void;
  onFork: () => void;
  onUpdateThenFork?: () => void;
}) {
  const management = pluginManagementOf(plugin);
  const owner = ownerOf(plugin, management);
  const names = plugin.profiles.map(profile => profile.title ?? profileDisplayName(profile.ref));
  const source = sourceRepository(management.source);
  const name = source ? repositoryName(source) : undefined;
  const repository = plugin.bundled ? 'greenfield-inc/agent-farm' : name ? `${name.owner}/${name.repo}` : undefined;
  return (
    <div className="p-6 pt-2" data-testid="profiles-fork-sheet">
      <h3 className="mb-3 text-lg font-medium text-text-primary">Fork {plugin.name} to edit it?</h3>
      <p className="mb-3 text-[13px] text-text-primary" data-testid="profiles-fork-moves">
        {plugin.name} moves from Managed by {owner} to <strong className="font-semibold">Mine</strong>. The whole plugin moves, so {listed(names)} {names.length === 1 ? 'comes' : 'come'} with it.
      </p>
      <ul className="mb-3 list-disc space-y-1.5 pl-5 text-[13px] text-text-secondary">
        <li><span className="text-text-primary">Your own copy</span>, kept in Pane and synced to your other computers. Edit any file; every save is kept in its history.</li>
        <li>No more Update button. Pane still tells you when {owner} publishes changes; Pull from source brings them in when you ask.</li>
        {repository && <li>Like your changes? Propose changes opens a pull request to {repository}.</li>}
        <li>Go back to the original whenever you like. Your edits stay in its history.</li>
      </ul>
      {pendingUpdate && (
        <p className="mb-3 text-[13px] text-text-secondary" data-testid="profiles-fork-pending">
          The pending update ({pendingUpdate.version}) isn’t installed first. Want it? Update, then fork.
        </p>
      )}
      {sessions > 0 && (
        <p className="mb-3 text-[13px] text-text-secondary" data-testid="profiles-fork-sessions">
          {sessions} Session{sessions === 1 ? ' uses' : 's use'} {listed(names)}. {sessions === 1 ? 'It keeps its' : 'They keep their'} version until you reload {sessions === 1 ? 'it' : 'them'}.
        </p>
      )}
      {error && <p role="alert" className="mb-3 text-[12.5px] text-status-error">{error}</p>}
      <div className="mt-5 flex justify-end gap-3">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        {pendingUpdate && onUpdateThenFork && (
          <Button type="button" variant="secondary" disabled={busy} data-testid="profiles-fork-update-first" onClick={onUpdateThenFork}>Update, then fork</Button>
        )}
        <Button ref={forkRef} type="button" disabled={busy} data-testid="profiles-fork-confirm" onClick={onFork}>{busy ? 'Forking…' : 'Fork'}</Button>
      </div>
    </div>
  );
}

/**
 * Go back to the original (Return to managed by <owner>): the fork's files become exactly what its
 * source installed, it moves back to Installed, here and on your other computers, and its edits stay
 * in its history.
 */
export function ReturnSheet({ plugin, onClose, notify }: { plugin: ProfilePlugin; onClose: () => void; notify: (text: string) => void }) {
  const returnToSource = useProfilesStore(state => state.returnToSource);
  const sessions = useSessionsOnPlugin(plugin);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const management = pluginManagementOf(plugin);
  const owner = ownerOf(plugin, management);
  const from = plugin.bundled ? 'this Pane ships them' : `${sourceLabel(management.source) ?? owner} installed them`;

  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await returnToSource(plugin.name);
      notify(`${plugin.name} is managed by ${owner} again, here and on your other computers. Your edits are kept in its history.${sessions ? ` ${sessions} Session${sessions === 1 ? '' : 's'} can reload it.` : ''}`);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} size="md" ariaLabel="Go back to the original">
      <div className="p-6 pt-2" data-testid="profiles-return-sheet">
        <h3 className="mb-3 text-lg font-medium text-text-primary">Go back to the original?</h3>
        <p className="mb-3 text-[13px] text-text-primary">
          {plugin.name}’s files become exactly what {from}, and it’s managed by {owner} again, read-only, with Update. Your edits stay in its history.
        </p>
        {sessions > 0 && (
          <p className="mb-3 text-[13px] text-text-secondary">{sessions} Session{sessions === 1 ? ' keeps its' : 's keep their'} version until you reload {sessions === 1 ? 'it' : 'them'}.</p>
        )}
        {error && <p role="alert" className="mb-3 text-[12.5px] text-status-error">{error}</p>}
        <div className="mt-5 flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={busy} data-testid="profiles-return-confirm" onClick={() => { void run(); }}>{busy ? 'Going back…' : 'Go back'}</Button>
        </div>
      </div>
    </Modal>
  );
}

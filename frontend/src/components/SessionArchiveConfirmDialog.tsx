import { useRef } from 'react';
import { Archive } from 'lucide-react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { ConfirmDialog } from './ConfirmDialog';
import { useSessionArchiveConfirmStore } from './orchestrationSessionActions';
import type { RunpanePaneArchiveBlockCode } from '../../../shared/types/runpaneOrchestration';

const BLOCK_REASONS = {
  'agent-busy': 'An agent is working or waiting for an answer',
  'unsent-input': 'A tab has text typed but not sent, or unsaved edits',
  'uncommitted-changes': 'Uncommitted changes',
  'unpushed-commits': 'Commits not pushed',
  'uncommitted-and-unpushed': 'Uncommitted changes and commits not pushed',
  'status-unknown': 'Pane could not check for unsaved work',
} satisfies Record<RunpanePaneArchiveBlockCode, string>;

/** "api-fix, web-fix and docs", or the first three and how many more. */
function paneNames(panes: ReadonlyArray<{ name: string }>): string {
  const names = panes.slice(0, 3).map(pane => pane.name);
  const more = panes.length - names.length;
  if (more > 0) return `${names.join(', ')} and ${more} more`;
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Confirms archiving a Session. One that hosts loops first offers to keep them running instead; then
 * it asks whether the Session's Panes go too, naming the ones with work in progress.
 */
export function SessionArchiveConfirmDialog() {
  const confirm = useSessionArchiveConfirmStore(state => state.confirm);
  const focusRef = useRef<HTMLButtonElement>(null);
  if (!confirm) return null;
  const title = `Archive ${confirm.sessionName}?`;

  if (confirm.kind === 'loops') {
    const one = confirm.loops.length === 1;
    return (
      // Wide enough for its three buttons on one row.
      <Modal isOpen onClose={() => confirm.choose(null)} size="lg" ariaLabel={title} initialFocusRef={focusRef}>
        <div className="p-6 pt-2">
          <div className="mb-4 flex items-start gap-3 pr-6">
            <Archive className="h-6 w-6 flex-shrink-0 text-status-warning" />
            <h3 className="min-w-0 break-words text-lg font-medium text-text-primary">{title}</h3>
          </div>
          <p className="mb-3 select-text break-words leading-relaxed text-text-secondary">
            {confirm.loops.join('; ')}.
          </p>
          <p className="mb-6 select-text break-words text-sm leading-relaxed text-text-tertiary">
            {one ? 'Keep the loop running' : 'Keep the loops running'}: the Session leaves your list and its agent stops{confirm.hasPanes ? '; its Panes keep running' : ''}. Each run starts the agent again.
          </p>
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="secondary" onClick={() => confirm.choose(null)}>Cancel</Button>
            <Button variant="secondary" onClick={() => confirm.choose('archive')}>{one ? 'Archive and pause the loop' : 'Archive and pause the loops'}</Button>
            <Button variant="primary" onClick={() => confirm.choose('keep-running')} ref={focusRef}>{one ? 'Keep the loop running' : 'Keep the loops running'}</Button>
          </div>
        </div>
      </Modal>
    );
  }

  const unsafe = confirm.panes.flatMap(pane => pane.blocked ? [{ ...pane, blocked: pane.blocked }] : []);
  const total = confirm.panes.length;

  const archiveAll = total === 1 ? 'Archive both' : 'Archive all';

  if (total === 0) {
    return (
      <ConfirmDialog
        isOpen
        onClose={() => confirm.choose(null)}
        onConfirm={() => confirm.choose('session')}
        title={title}
        message="It has no Panes. You can undo right after."
        confirmText="Archive"
        variant="warning"
        icon={<Archive className="h-6 w-6 flex-shrink-0 text-status-warning" />}
      />
    );
  }

  if (unsafe.length === 0) {
    return (
      <Modal isOpen onClose={() => confirm.choose(null)} size="sm" ariaLabel={title} initialFocusRef={focusRef}>
        <div className="p-6 pt-2">
          <div className="mb-4 flex items-start gap-3 pr-6">
            <Archive className="h-6 w-6 flex-shrink-0 text-status-warning" />
            <h3 className="min-w-0 break-words text-lg font-medium text-text-primary">{title}</h3>
          </div>
          <p className="mb-6 select-text break-words leading-relaxed text-text-secondary">
            This Session has {total} {total === 1 ? 'Pane' : 'Panes'} inside it: {paneNames(confirm.panes)}.{' '}
            {total === 1 ? 'Archive the Pane too, or keep it under its project?' : 'Archive the Panes too, or keep them under their projects?'} You can undo right after.
          </p>
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="secondary" onClick={() => confirm.choose(null)}>Cancel</Button>
            <Button variant="secondary" onClick={() => confirm.choose('session')}>Session only</Button>
            {/* `keep`, not `archive`: a Pane that gets work in progress while this is open stays open. */}
            <Button variant="warning" onClick={() => confirm.choose('keep')} ref={focusRef}>{archiveAll}</Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal isOpen onClose={() => confirm.choose(null)} size="md" ariaLabel={title} initialFocusRef={focusRef}>
      <div className="p-6 pt-2">
        <h3 className="mb-3 text-lg font-medium text-text-primary">{title}</h3>
        <p className="mb-3 text-text-secondary">
          This Session has {total} {total === 1 ? 'Pane' : 'Panes'} inside it. Archive {total === 1 ? 'it' : 'them'} too, or only the Session?{' '}
          {unsafe.length === 1 ? 'This one has' : `These ${unsafe.length} have`} work in progress:
        </p>
        <ul className="mb-3 max-h-60 space-y-1.5 overflow-y-auto">
          {unsafe.map(pane => (
            <li key={pane.paneId} className="min-w-0">
              <span className="font-medium text-text-primary">{pane.name}</span>
              <span className="text-text-secondary"> · {BLOCK_REASONS[pane.blocked]}</span>
            </li>
          ))}
        </ul>
        <p className="mb-6 text-sm text-text-tertiary">
          Archiving {unsafe.length === 1 ? 'it' : 'them'} stops agents, drops unsent text and removes the worktree, uncommitted changes included. Undo brings the Panes back, not those changes.
        </p>
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="secondary" onClick={() => confirm.choose(null)}>Cancel</Button>
          <Button variant="secondary" onClick={() => confirm.choose('session')}>Session only</Button>
          <Button variant="secondary" onClick={() => confirm.choose('keep')} ref={focusRef}>
            Keep {unsafe.length === 1 ? 'it' : 'them'} open
          </Button>
          <Button variant="danger" onClick={() => confirm.choose('archive')}>{archiveAll}</Button>
        </div>
      </div>
    </Modal>
  );
}

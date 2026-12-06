import { useReadOnlyHost } from '../stores/readOnlyHostStore';
import { API } from '../utils/api';
import { Modal, ModalBody, ModalHeader, ModalFooter } from './ui/Modal';
import { Input } from './ui/Input';
import { Button } from './ui/Button';
import { useSessionStore } from '../stores/sessionStore';
import { useErrorStore } from '../stores/errorStore';
import { useState } from 'react';
import { PromotePaneDialog } from './PromotePaneDialog';
import { Archive, Pin, ArrowUpRight, Pencil, FolderPlus, FolderMinus, ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import { runPauseAction } from '../utils/pause';
import { isArchivedOrchestrationSession, useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import type { Session } from '../types/session';
import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import { useTodoSessionIds } from '../stores/todosStore';
import { isTodoSession } from './orchestrationSessionVisibility';
import { PopoverButton, TerminalPopover } from './terminal/TerminalPopover';

export interface CompactSessionMenuState {
  session: Session;
  x: number;
  y: number;
}

interface CompactSessionMenuProps {
  menu: CompactSessionMenuState | null;
  onClose: () => void;
  /** Absent for a loop's run Pane, which is never pinned: the menu has no Pin. */
  onTogglePinned?: () => void;
  onArchive: () => void;
}

/** Right-click actions for a pane in the collapsed sidebar rail. */
export function CompactSessionMenu({ menu, onClose, onTogglePinned, onArchive }: CompactSessionMenuProps) {
  const [promoting, setPromoting] = useState<Session | null>(null);
  const [renaming, setRenaming] = useState<Session | null>(null);
  const showError = useErrorStore(state => state.showError);
  const orchestrationSessions = useOrchestrationSessionStore(state => state.sessions);
  const refreshOrchestrationSessions = useOrchestrationSessionStore(state => state.refresh);
  const todoSessionIds = useTodoSessionIds();
  const readOnly = useReadOnlyHost();
  const paneId = menu?.session.id;
  const memberOf: OrchestrationSessionSummary[] = [];
  const addableTo: OrchestrationSessionSummary[] = [];
  for (const session of orchestrationSessions) {
    if (isArchivedOrchestrationSession(session)) continue;
    const member = session.associations.some(association => association.paneId === paneId);
    // A to-do's own Session is not offered to join: the to-do runs it (D-409, T-7).
    if (member) memberOf.push(session);
    else if (!isTodoSession(session, todoSessionIds)) addableTo.push(session);
  }
  // "Add to Session" swaps the menu to a Session list in place, so the menu stays short however many Sessions exist.
  const [picking, setPicking] = useState(false);

  function close() {
    setPicking(false);
    onClose();
  }

  async function changeMembership(sessionId: string, action: 'add' | 'remove') {
    if (!paneId) return;
    close();
    try {
      const result = action === 'add'
        ? await API.orchestrationSessions.associate({ sessionId }, { paneId })
        : await API.orchestrationSessions.detach({ sessionId }, paneId);
      if (!result.success) showError({ title: 'Session update failed', error: result.error || 'Could not update the Session' });
    } catch (failure) {
      showError({ title: 'Session update failed', error: failure instanceof Error ? failure.message : 'Could not update the Session' });
    }
    await refreshOrchestrationSessions();
  }

  return (<>
    <TerminalPopover
      // Remounting on the swap re-measures the menu, so a long Session list repositions to fit the viewport.
      key={picking ? 'picker' : 'actions'}
      visible={menu !== null && !readOnly}
      x={menu?.x ?? 0}
      y={menu?.y ?? 0}
      onClose={close}
    >
      {picking ? (
        <div role="menu" aria-label={`Add ${menu?.session.name || 'Untitled'} to a Session`}>
          <PopoverButton role="menuitem" onClick={() => setPicking(false)}>
            <span className="flex items-center gap-2"><ChevronLeft className="h-4 w-4" />Back</span>
          </PopoverButton>
          <div className="pane-glass-divider my-1 border-t border-border-primary" />
          {addableTo.map(session => (
            <PopoverButton key={session.id} role="menuitem" onClick={() => void changeMembership(session.id, 'add')}>
              <span className="block max-w-64 truncate">{session.name}</span>
            </PopoverButton>
          ))}
        </div>
      ) : (
      <div role="menu" aria-label={`Pane actions for ${menu?.session.name || 'Untitled'}`}>
        {onTogglePinned && (
          <PopoverButton role="menuitem" onClick={onTogglePinned}>
            <span className="flex items-center gap-2">
              <Pin className="h-4 w-4 rotate-45" />
              {menu?.session.isFavorite ? 'Unpin' : 'Pin'}
            </span>
          </PopoverButton>
        )}
        {/* Pause sits under Pin: it is safe to undo, so the reflex slot is fine. */}
        <PopoverButton role="menuitem" onClick={() => {
          if (menu) void runPauseAction({ kind: 'pane', id: menu.session.id }, !menu.session.paused);
          close();
        }}>
          <span className="flex items-center gap-2">
            {menu?.session.paused ? <Play className="h-4 w-4 fill-current" /> : <Pause className="h-4 w-4" />}
            {menu?.session.paused ? 'Resume' : 'Pause'}
          </span>
        </PopoverButton>
        <PopoverButton role="menuitem" onClick={() => { if (menu) setPromoting(menu.session); onClose(); }}>
          <span className="flex items-center gap-2"><ArrowUpRight className="h-4 w-4" />Move chat to Session…</span>
        </PopoverButton>
        <PopoverButton role="menuitem" onClick={() => { if (menu) setRenaming(menu.session); onClose(); }}>
          <span className="flex items-center gap-2"><Pencil className="h-4 w-4" />Rename Pane…</span>
        </PopoverButton>
        {(addableTo.length > 0 || memberOf.length > 0) && <div className="pane-glass-divider my-1 border-t border-border-primary" />}
        {addableTo.length > 0 && (
          <PopoverButton role="menuitem" aria-haspopup="menu" onClick={() => setPicking(true)}>
            <span className="flex items-center gap-2"><FolderPlus className="h-4 w-4" />Add to Session<ChevronRight className="ml-auto h-4 w-4" /></span>
          </PopoverButton>
        )}
        {memberOf.map(session => (
          <PopoverButton key={`remove-${session.id}`} role="menuitem" onClick={() => void changeMembership(session.id, 'remove')}>
            <span className="flex min-w-0 items-center gap-2"><FolderMinus className="h-4 w-4 flex-shrink-0" /><span className="truncate">Remove from {session.name}</span></span>
          </PopoverButton>
        ))}
        {/* Archive sits last, past the divider: the menu opens under the cursor,
            so the top slot is the one clicked by reflex. */}
        <div className="pane-glass-divider my-1 border-t border-border-primary" />
        <PopoverButton role="menuitem" variant="danger" onClick={onArchive}>
          <span className="flex items-center gap-2">
            <Archive className="h-4 w-4" />
            Archive
          </span>
        </PopoverButton>
      </div>
      )}
    </TerminalPopover>
    {renaming && <RenameWorktreeDialog key={renaming.id} session={renaming} onClose={() => setRenaming(null)} />}
    {promoting && <PromotePaneDialog key={promoting.id} paneId={promoting.id} paneName={promoting.name} onClose={() => setPromoting(null)} />}
  </>);
}


function RenameWorktreeDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const save = async (name: string) => {
    const result = await API.sessions.rename(session.id, name);
    if (!result.success) throw new Error(result.error || 'Could not rename Pane');
    const current = useSessionStore.getState().sessions.find(item => item.id === session.id) ?? session;
    useSessionStore.getState().updateSession({ ...current, name });
  };
  return <RenameDialog noun="Pane" initialName={session.name} save={save} onClose={onClose} />;
}

/** Asks for a new name and saves it with `save`, which throws to show why it failed. */
export function RenameDialog({ noun, initialName, save, onClose, selectOnOpen = false }: {
  noun: 'Pane' | 'Session';
  initialName: string;
  save: (name: string) => Promise<void>;
  onClose: () => void;
  /** Opens with the name selected, so typing replaces it (the title's double-click, T-63 build 18 QA). */
  selectOnOpen?: boolean;
}) {
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    if (busy || !name.trim()) return;
    setBusy(true); setError(null);
    try {
      await save(name.trim());
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : `Could not rename ${noun}`);
    } finally { setBusy(false); }
  }
  return <Modal isOpen onClose={() => { if (!busy) onClose(); }} ariaLabel={`Rename ${noun}`}>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <ModalHeader title={`Rename ${noun}`} />
      <ModalBody>
        <Input label={`${noun} name`} autoFocus value={name} disabled={busy} onChange={event => setName(event.target.value)} fullWidth
          onFocus={selectOnOpen ? event => event.currentTarget.select() : undefined} />
        {error && <p role="alert" className="mt-2 text-sm text-status-error">{error}</p>}
      </ModalBody>
      <ModalFooter>
        <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Save name'}</Button>
      </ModalFooter>
    </form>
  </Modal>;
}

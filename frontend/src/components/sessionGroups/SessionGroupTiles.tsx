import { useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { Image as ImageIcon, LayoutGrid, MoreHorizontal, PanelRight, Pencil, Plus, Trash2 } from 'lucide-react';
import type { SessionGroup } from '../../../../shared/types/sessionGroups';
import { useSessionGroupsStore } from '../../stores/sessionGroupsStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { sessionWaitingCount, useNotifyStore } from '../../stores/notifyStore';
import { useSessionMachineScope } from '../../stores/todosStore';
import { carriesSession, readDraggedSessionId } from '../../utils/sessionDrag';
import { requestOpenNewSession } from '../../utils/openNewSession';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { PopoverButton, TerminalPopover } from '../terminal/TerminalPopover';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../ui/Modal';
import { Button } from '../ui/Button';
import { cn } from '../../utils/cn';
import { GroupIcon } from './GroupIcon';

const GROUP_DRAG_MIME = 'application/x-pane-session-group';
const TILE = 'relative flex h-12 w-12 items-center justify-center rounded-xl transition-colors';

interface TileMenu { group: SessionGroup; x: number; y: number }

/**
 * The Session Group tiles under Search: All, each group, and +. Choosing one filters the Sessions list
 * in this window; dropping a Session on a tile moves it into that group; dragging a tile reorders them.
 */
export function SessionGroupTiles() {
  const groups = useSessionGroupsStore(state => state.groups);
  const chosen = useSessionGroupsStore(state => state.chosenGroupId);
  const hintSeen = useSessionGroupsStore(state => state.hintSeen);
  const { choose, openPage, dismissHint, reorder, assign, remove } = useSessionGroupsStore.getState();
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const snapshot = useNotifyStore(state => state.snapshot);
  const machineScope = useSessionMachineScope();
  const [menu, setMenu] = useState<TileMenu | null>(null);
  const [deleting, setDeleting] = useState<SessionGroup | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const draggedGroup = useRef<string | null>(null);

  // The amber count on a tile: cards waiting on you from its Sessions.
  const waiting = useMemo(() => {
    const counts = new Map<string, number>();
    for (const session of sessions) {
      if (!session.groupId || session.archived) continue;
      counts.set(session.groupId, (counts.get(session.groupId) ?? 0) + sessionWaitingCount(snapshot, session.id, machineScope));
    }
    return counts;
  }, [sessions, snapshot, machineScope]);

  const fail = (cause: unknown, what: string) => setError(`${what} ${ipcErrorMessage(cause, 'The host did not answer.')}`);

  const onDragOver = (event: DragEvent, groupId: string | null) => {
    const isGroup = event.dataTransfer.types.includes(GROUP_DRAG_MIME);
    if (!isGroup && !carriesSession(event.dataTransfer)) return;
    if (isGroup && groupId === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDropTarget(groupId ?? 'all');
  };

  const onDrop = (event: DragEvent, groupId: string | null) => {
    event.preventDefault();
    setDropTarget(null);
    const movedGroup = event.dataTransfer.getData(GROUP_DRAG_MIME);
    if (movedGroup && groupId && movedGroup !== groupId) {
      const ids = groups.map(group => group.id).filter(id => id !== movedGroup);
      ids.splice(ids.indexOf(groupId), 0, movedGroup);
      void reorder(ids).catch(cause => fail(cause, 'The tile order was not saved.'));
      return;
    }
    const sessionId = readDraggedSessionId(event.dataTransfer);
    // Dropping on All takes the Session out of its group.
    if (sessionId) void assign([sessionId], groupId).catch(cause => fail(cause, 'The Session was not moved.'));
  };

  const openMenu = (event: ReactMouseEvent, group: SessionGroup) => {
    event.preventDefault();
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    setMenu({ group, x: event.type === 'contextmenu' ? event.clientX : box.left, y: event.type === 'contextmenu' ? event.clientY : box.bottom + 4 });
  };

  const firstRun = groups.length === 0;

  return (
    <div className="relative" data-testid="session-group-tiles">
      <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 pt-1 [scrollbar-width:none]" role="tablist" aria-label="Session Groups">
        <Tile
          label="All" selected={chosen === null} dropping={dropTarget === 'all'}
          onClick={() => choose(null)}
          onDragOver={event => onDragOver(event, null)} onDragLeave={() => setDropTarget(null)} onDrop={event => onDrop(event, null)}
        >
          <span className={cn(TILE, 'bg-surface-secondary text-text-secondary')}><LayoutGrid className="h-5 w-5" /></span>
        </Tile>
        {groups.map(group => (
          <Tile
            key={group.id} label={group.name} selected={chosen === group.id} dropping={dropTarget === group.id}
            testId={`session-group-tile-${group.id}`}
            onClick={() => choose(group.id)}
            onContextMenu={event => openMenu(event, group)}
            draggable
            onDragStart={event => {
              draggedGroup.current = group.id;
              event.dataTransfer.setData(GROUP_DRAG_MIME, group.id);
              event.dataTransfer.effectAllowed = 'move';
            }}
            onDragEnd={() => { draggedGroup.current = null; setDropTarget(null); }}
            onDragOver={event => onDragOver(event, group.id)} onDragLeave={() => setDropTarget(null)} onDrop={event => onDrop(event, group.id)}
            count={waiting.get(group.id) ?? 0}
            more={(
              <button
                type="button" aria-label={`${group.name} actions`}
                onClick={event => openMenu(event, group)}
                className="absolute -bottom-1 -right-1 hidden h-5 w-5 items-center justify-center rounded-full bg-surface-primary text-text-secondary shadow ring-1 ring-border-primary hover:text-text-primary focus:flex focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive group-hover/tile:flex"
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            )}
          >
            <GroupIcon group={group} size={48} className="rounded-xl" />
          </Tile>
        ))}
        <Tile label="New" selected={false} testId="session-group-new" onClick={() => { dismissHint(); openPage({ kind: 'edit', groupId: null }); }}>
          <span className={cn(TILE, 'border border-dashed border-border-primary text-text-tertiary hover:text-text-primary')}><Plus className="h-5 w-5" /></span>
        </Tile>
      </div>
      {firstRun && !hintSeen && (
        // In the sidebar's flow, not over it: floating, it covered New and Loops and took their clicks.
        <div role="note" className="mt-1.5 rounded-lg border border-border-primary bg-bg-tertiary px-3 py-2.5 text-[13px] leading-snug text-text-primary" data-testid="session-group-hint">
          <p className="font-medium">Make your first group</p>
          <p className="mt-0.5 opacity-90">Name it, give it an icon and instructions, then drag Sessions onto it. Groups are optional.</p>
          <button type="button" onClick={dismissHint} className="mt-1.5 text-[12px] underline opacity-80 hover:opacity-100">Got it</button>
        </div>
      )}
      {error && <p role="alert" className="mt-1 text-xs text-status-error">{error} <button type="button" className="underline" onClick={() => setError(null)}>Dismiss</button></p>}
      <TerminalPopover visible={menu !== null} x={menu?.x ?? 0} y={menu?.y ?? 0} onClose={() => setMenu(null)} className="w-60">
        {menu && (
          <div role="menu" aria-label={`${menu.group.name} actions`}>
            <PopoverButton role="menuitem" onClick={() => { openPage({ kind: 'edit', groupId: menu.group.id }); setMenu(null); }}>
              <span className="flex items-center gap-2"><Pencil className="h-4 w-4" />Edit group…</span>
            </PopoverButton>
            <PopoverButton role="menuitem" onClick={() => { openPage({ kind: 'details', groupId: menu.group.id }); setMenu(null); }}>
              <span className="flex w-full items-center gap-2"><PanelRight className="h-4 w-4" />Show details<span className="ml-auto text-xs text-text-tertiary">in the sidebar</span></span>
            </PopoverButton>
            <PopoverButton role="menuitem" onClick={() => { openPage({ kind: 'edit', groupId: menu.group.id }); setMenu(null); }}>
              <span className="flex items-center gap-2"><ImageIcon className="h-4 w-4" />Change icon…</span>
            </PopoverButton>
            <PopoverButton role="menuitem" onClick={() => { choose(menu.group.id); setMenu(null); requestOpenNewSession(); }}>
              <span className="flex items-center gap-2"><Plus className="h-4 w-4" />New Session here</span>
            </PopoverButton>
            <div className="my-1 border-t border-border-primary" />
            <PopoverButton role="menuitem" variant="danger" onClick={() => { setDeleting(menu.group); setMenu(null); }}>
              <span className="flex items-center gap-2"><Trash2 className="h-4 w-4" />Delete group…</span>
            </PopoverButton>
          </div>
        )}
      </TerminalPopover>
      <Modal isOpen={deleting !== null} onClose={() => setDeleting(null)} ariaLabel="Delete group">
        <ModalHeader title={`Delete ${deleting?.name ?? 'group'}?`} />
        <ModalBody>
          <p className="text-sm text-text-secondary">Its Sessions stay, in no group. The group goes from every computer.</p>
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="secondary" onClick={() => setDeleting(null)}>Cancel</Button>
          <Button type="button" variant="danger" onClick={() => {
            const group = deleting;
            setDeleting(null);
            if (group) void remove(group.id).catch(cause => fail(cause, 'The group was not deleted.'));
          }}>Delete group</Button>
        </ModalFooter>
      </Modal>
    </div>
  );
}

interface TileProps {
  label: string;
  selected: boolean;
  dropping?: boolean;
  count?: number;
  testId?: string;
  more?: React.ReactNode;
  children: React.ReactNode;
  onClick: () => void;
  onContextMenu?: (event: ReactMouseEvent) => void;
  draggable?: boolean;
  onDragStart?: (event: DragEvent) => void;
  onDragEnd?: () => void;
  onDragOver?: (event: DragEvent) => void;
  onDragLeave?: () => void;
  onDrop?: (event: DragEvent) => void;
}

function Tile({ label, selected, dropping, count = 0, testId, more, children, onClick, onContextMenu, draggable, onDragStart, onDragEnd, onDragOver, onDragLeave, onDrop }: TileProps) {
  return (
    <div
      className="group/tile flex w-[60px] shrink-0 flex-col items-center gap-1"
      draggable={draggable} onDragStart={onDragStart} onDragEnd={onDragEnd}
      onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop} onContextMenu={onContextMenu}
      data-testid={testId}
    >
      <div className="relative">
        <button
          type="button" role="tab" aria-selected={selected} aria-label={count > 0 ? `${label}, ${count} waiting` : label}
          onClick={onClick}
          className={cn(
            'block rounded-[14px] p-[2px] ring-2 focus:outline-none focus-visible:ring-interactive',
            selected ? 'ring-text-primary' : 'ring-transparent hover:ring-border-primary',
            dropping && 'ring-interactive',
          )}
        >
          {children}
        </button>
        {count > 0 && (
          <span className="pointer-events-none absolute -right-1.5 -top-1.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-status-warning px-[5px] text-[11px] font-semibold tabular-nums text-text-on-status-warning ring-2 ring-surface-primary">{count}</span>
        )}
        {more}
      </div>
      <span className={cn('w-full truncate text-center text-[12px]', selected ? 'font-medium text-text-primary' : 'text-text-secondary')}>{label}</span>
    </div>
  );
}

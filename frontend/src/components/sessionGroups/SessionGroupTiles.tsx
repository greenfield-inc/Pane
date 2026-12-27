import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Cloud, LayoutGrid, MoreHorizontal, Plus, SquareDashed } from 'lucide-react';
import type { SwitchGroupId } from '../../../../shared/constants/keyboardShortcuts';
import type { SessionGroup } from '../../../../shared/types/sessionGroups';
import { useHotkeyStore } from '../../stores/hotkeyStore';
import { moveSessionsToGroup } from '../../stores/groupMoveStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { useOrganizationName, usePaneCloudStore } from '../../stores/paneCloudStore';
import { useSessionGroupsStore } from '../../stores/sessionGroupsStore';
import { carriesMachineSession, carriesSession, readDraggedMachineSessions, readDraggedSessionIds } from '../../utils/sessionDrag';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { Kbd } from '../ui/Kbd';
import { Tooltip } from '../ui/Tooltip';
import { cn } from '../../utils/cn';
import { GroupIcon } from './GroupIcon';
import { NewGroupDialog } from './NewGroupDialog';
import { useGroupCounts } from './useGroupCounts';

const GROUP_DRAG_MIME = 'application/x-pane-session-group';
/** The first tile: All, or No group once there is a group. */
const FIRST = 'all';

/**
 * The Session Group tiles under Search: All (No group once there is one), each group, and New at the
 * end. A click filters the Sessions list in this window to the group; another click, or the tile's •••, opens its page.
 * ⌃1–9 (Alt+1–9 off macOS) pick a group by its place, and 0 picks the first tile.
 * Dropping Sessions on a tile moves them into that group; dragging a tile reorders them.
 */
export function SessionGroupTiles() {
  const groups = useSessionGroupsStore(state => state.groups);
  const chosen = useSessionGroupsStore(state => state.chosenGroupId);
  const creating = useSessionGroupsStore(state => state.creating);
  const { choose, openPage, setCreating, reorder } = useSessionGroupsStore.getState();
  const counts = useGroupCounts();
  const cloud = usePaneCloudStore(state => state.cloud?.available === true);
  const nameOf = useOrganizationName();
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const firstTile = groups.length > 0 ? { label: 'No group', Icon: SquareDashed } : { label: 'All', Icon: LayoutGrid };
  const { rowRef, more } = useMoreToTheRight(groups.length);

  useGroupKeys(groups);

  // The chosen tile stays in view, such as a group just made at the end of a long row.
  useEffect(() => {
    rowRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [chosen, groups.length, rowRef]);

  const fail = (what: string) => (cause: unknown) => setError(`${what} ${ipcErrorMessage(cause, 'The host did not answer.')}`);

  const onDragOver = (event: DragEvent, target: string) => {
    const movesGroup = event.dataTransfer.types.includes(GROUP_DRAG_MIME);
    if (movesGroup ? target === FIRST : !carriesSession(event.dataTransfer) && !carriesMachineSession(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDropTarget(target);
  };

  const onDrop = (event: DragEvent, target: string) => {
    event.preventDefault();
    setDropTarget(null);
    const movedGroup = event.dataTransfer.getData(GROUP_DRAG_MIME);
    if (movedGroup) {
      if (movedGroup === target || target === FIRST) return;
      const ids = groups.map(group => group.id).filter(id => id !== movedGroup);
      // It takes the target's place: after it when dragged right, before it when dragged left.
      ids.splice(groups.findIndex(group => group.id === target), 0, movedGroup);
      void reorder(ids).catch(fail('The tile order was not saved.'));
      return;
    }
    // Dropping on the first tile takes the Sessions out of their group.
    const groupId = target === FIRST ? null : target;
    const onMachines = readDraggedMachineSessions(event.dataTransfer);
    const { sessions } = useOrchestrationSessionStore.getState();
    const dragged = onMachines.length > 0 ? onMachines : readDraggedSessionIds(event.dataTransfer)
      .map(sessionId => ({ sessionId, name: sessions.find(session => session.id === sessionId)?.name ?? '' }));
    void moveSessionsToGroup(dragged, groupId).then(failure => { if (failure) setError(failure); });
  };

  const dropOn = (target: string) => ({
    dropping: dropTarget === target,
    onDragOver: (event: DragEvent) => onDragOver(event, target),
    onDragLeave: () => setDropTarget(null),
    onDrop: (event: DragEvent) => onDrop(event, target),
  });

  return (
    <div data-testid="session-group-tiles">
      <div className="-mt-1 flex">
        <div ref={rowRef} role="tablist" aria-label="Session Groups"
          className={cn('flex min-w-0 overflow-x-auto pt-2 [scrollbar-width:none]', more && '[mask-image:linear-gradient(to_right,black_calc(100%-32px),transparent)]')}>
          <Tile label={firstTile.label} keyId="switch-group-all" selected={chosen === null} waiting={groups.length > 0 ? counts.get(null)?.waiting : undefined} onClick={() => choose(null)} {...dropOn(FIRST)}>
            <firstTile.Icon className="h-[18px] w-[18px] text-text-secondary" aria-hidden="true" />
          </Tile>
          {groups.map((group, index) => (
            <Tile
              key={group.id} label={group.name} selected={chosen === group.id} testId={`session-group-tile-${group.id}`}
              keyId={GROUP_KEY_IDS[index]}
              waiting={counts.get(group.id)?.waiting}
              savedTo={cloud && group.save?.to ? nameOf(group.save.to) : undefined}
              onClick={() => chosen === group.id ? openPage(group.id) : choose(group.id)}
              onMore={() => { choose(group.id); openPage(group.id); }}
              onDragStart={event => { event.dataTransfer.setData(GROUP_DRAG_MIME, group.id); event.dataTransfer.effectAllowed = 'move'; }}
              {...dropOn(group.id)}
            >
              <GroupIcon group={group} size={20} />
            </Tile>
          ))}
        </div>
        <div className={cn(TILE_COLUMN, 'pt-2')}>
          <button type="button" data-testid="session-group-new" aria-label="New group" aria-expanded={creating} onClick={() => setCreating(true)}
            data-bare data-chosen={creating || undefined}
            className={cn(TILE, 'text-text-secondary')}>
            <Plus className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>
          <span className={cn(TILE_LABEL, creating ? 'text-text-primary' : 'text-text-tertiary')}>New</span>
        </div>
      </div>
      {error && <p role="alert" className="mt-1 text-xs text-status-error">{error} <button type="button" className="underline" onClick={() => setError(null)}>Dismiss</button></p>}
      {creating && <NewGroupDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

const TILE_COLUMN = 'group-tile-column group/tile relative flex w-[57px] shrink-0 flex-col items-center gap-1 pb-1';
const TILE = 'group-tile relative flex h-10 w-10 items-center justify-center rounded-[10px] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive';
const TILE_LABEL = 'max-w-full truncate text-center text-[11px]';

interface TileProps {
  label: string;
  /** The command that picks it; tiles after the ninth have none. */
  keyId?: SwitchGroupId;
  selected: boolean;
  dropping: boolean;
  /** Cards waiting on you from its Sessions: their count, on the tile's corner. */
  waiting?: number;
  /** The organization its Sessions are saved to: a cloud on the tile's other corner. */
  savedTo?: string;
  testId?: string;
  children: React.ReactNode;
  onClick: () => void;
  /** Opens the group's page. */
  onMore?: () => void;
  onDragStart?: (event: DragEvent) => void;
  onDragOver: (event: DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (event: DragEvent) => void;
}

function Tile({ label, keyId, selected, dropping, waiting = 0, savedTo, testId, children, onClick, onMore, onDragStart, onDragOver, onDragLeave, onDrop }: TileProps) {
  const keys = useHotkeyStore(state => keyId && state.hotkeys.get(keyId)?.keys);
  return (
    <div className={TILE_COLUMN} draggable={Boolean(onDragStart)} onDragStart={onDragStart} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop} data-testid={testId}>
      <div className="relative">
        <Tooltip content={keys ? <span className="flex items-center gap-2">{label}<Kbd>{formatKeyDisplay(keys)}</Kbd></span> : label} side="bottom">
          <button type="button" role="tab" aria-selected={selected} aria-label={[label, savedTo && `saved to ${savedTo}`, waiting > 0 && `${waiting} waiting on you`].filter(Boolean).join(', ')} onClick={onClick}
            data-chosen={selected || undefined}
            className={cn(TILE, dropping && 'ring-2 ring-inset ring-interactive')}>
            {children}
          </button>
        </Tooltip>
        {/* As the Session rows' count looks (SessionApprovalsCount). It ends above the icon, so more digits grow over the tile's edge only. */}
        {waiting > 0 && <span aria-hidden="true" data-testid="session-group-waiting" className="pointer-events-none absolute -right-2 -top-2 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-status-warning px-[5px] text-[11px] font-semibold tabular-nums text-text-on-status-warning">{waiting}</span>}
        {savedTo && <span aria-hidden="true" data-testid="session-group-cloud" className="pointer-events-none absolute -bottom-1 -left-1.5 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-surface-primary text-text-secondary ring-1 ring-border-primary"><Cloud className="h-3 w-3" /></span>}
        {onMore && (
          <button type="button" aria-label={`Open ${label}`} onClick={onMore}
            className="absolute -bottom-1 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-surface-primary text-text-secondary opacity-0 shadow ring-1 ring-border-primary hover:text-text-primary focus:outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-interactive group-hover/tile:opacity-100">
            <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
      <span className={cn(TILE_LABEL, selected ? 'font-medium text-text-primary' : 'text-text-tertiary')}>{label}</span>
    </div>
  );
}

const GROUP_KEY_IDS = [
  'switch-group-1', 'switch-group-2', 'switch-group-3', 'switch-group-4', 'switch-group-5',
  'switch-group-6', 'switch-group-7', 'switch-group-8', 'switch-group-9',
] as const satisfies readonly SwitchGroupId[];

/** The keys that pick a tile, while the tiles show. With no group at a key's place it does nothing. */
function useGroupKeys(groups: readonly SessionGroup[]) {
  useEffect(() => {
    const { register, unregister } = useHotkeyStore.getState();
    const { choose } = useSessionGroupsStore.getState();
    const picks: { id: SwitchGroupId; group: SessionGroup | null }[] = groups.slice(0, GROUP_KEY_IDS.length)
      .map((group, index) => ({ id: GROUP_KEY_IDS[index], group }));
    if (groups.length > 0) picks.push({ id: 'switch-group-all', group: null });
    for (const { id, group } of picks) {
      register({ id, label: group ? `Switch to group ${group.name}` : 'Switch to No group', category: 'navigation', action: () => choose(group?.id ?? null) });
    }
    return () => picks.forEach(({ id }) => unregister(id));
  }, [groups]);
}

/** Whether the row has tiles scrolled out of view at its right end, where it fades before New. */
function useMoreToTheRight(count: number) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const read = () => setMore(row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
    read();
    row.addEventListener('scroll', read, { passive: true });
    const observer = new ResizeObserver(read);
    observer.observe(row);
    return () => { row.removeEventListener('scroll', read); observer.disconnect(); };
  }, [count]);
  return { rowRef, more };
}

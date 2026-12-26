import { useEffect, useRef } from 'react';
import { Check, ChevronLeft, ChevronRight, FolderInput } from 'lucide-react';
import { useSessionGroupsStore } from '../../stores/sessionGroupsStore';
import { PopoverButton } from '../terminal/TerminalPopover';
import { GroupIcon } from './GroupIcon';

/** Move to group in a Session's menu: what dropping it on a tile does, for the keyboard. */
export function MoveToGroupItem({ onOpen }: { onOpen: () => void }) {
  return (
    <PopoverButton role="menuitem" aria-haspopup="menu" data-move-to-group onClick={onOpen}>
      <span className="flex items-center gap-2"><FolderInput className="h-4 w-4" />Move to group<ChevronRight className="ml-auto h-4 w-4" /></span>
    </PopoverButton>
  );
}

/** The groups, in place of the menu's items, so the menu stays short however many there are. */
export function MoveToGroupList({ groupId = null, onPick, onBack }: { groupId?: string | null; onPick: (groupId: string | null) => void; onBack: () => void }) {
  const groups = useSessionGroupsStore(state => state.groups);
  const firstRef = useRef<HTMLButtonElement>(null);
  // The item that opened the list is gone, and keyboard focus with it.
  useEffect(() => { firstRef.current?.focus(); }, []);
  return (<>
    <PopoverButton role="menuitem" onClick={onBack}>
      <span className="flex items-center gap-2"><ChevronLeft className="h-4 w-4" />Back</span>
    </PopoverButton>
    <div className="pane-glass-divider my-1 border-t border-border-primary" />
    {[...groups, null].map((group, index) => {
      const current = groupId === (group?.id ?? null);
      return (
        <PopoverButton key={group?.id ?? 'none'} ref={index === 0 ? firstRef : undefined} role="menuitemradio" aria-checked={current} onClick={() => onPick(group?.id ?? null)}>
          <span className="flex items-center gap-2">
            <span className="flex h-4 w-4 shrink-0 items-center justify-center">{group && <GroupIcon group={group} size={16} />}</span>
            <span className="min-w-0 flex-1 truncate">{group?.name ?? 'No group'}</span>
            <span className="flex h-4 w-4 shrink-0 items-center justify-center">{current && <Check className="h-3.5 w-3.5" aria-hidden="true" />}</span>
          </span>
        </PopoverButton>
      );
    })}
  </>);
}

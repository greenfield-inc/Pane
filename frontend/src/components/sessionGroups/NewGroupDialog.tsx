import { useRef, useState, type FormEvent } from 'react';
import { CircleAlert, SmilePlus } from 'lucide-react';
import { nextSessionGroupColor, sessionGroupLetter, type SessionGroup, type SessionGroupIconInput } from '../../../../shared/types/sessionGroups';
import { groupNameTaken, useSessionGroupsStore } from '../../stores/sessionGroupsStore';
import { organizationLabel } from '../../../../shared/types/paneCloud';
import { setSaveRule, usePaneCloudStore } from '../../stores/paneCloudStore';
import { showActionError } from '../../stores/errorStore';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { Button } from '../ui/Button';
import { Modal, ModalHeader } from '../ui/Modal';
import { GroupIcon } from './GroupIcon';
import { IconPicker } from './IconPicker';

/** A group as it will look with this icon, before it is saved. */
function previewOf(name: string, icon: SessionGroupIconInput | undefined, color: string): Pick<SessionGroup, 'icon' | 'glyph' | 'color'> {
  const letter = sessionGroupLetter(name);
  if (icon?.kind === 'glyph') return { icon: { kind: 'letter', letter }, glyph: { name: icon.glyph, letter, at: 0 }, color };
  return { icon: icon ?? { kind: 'letter', letter }, color };
}

/** New under the tiles: a name, and optionally an icon and what it's for. Creating opens the group's page. */
export function NewGroupDialog({ onClose }: { onClose: () => void }) {
  const groups = useSessionGroupsStore(state => state.groups);
  const cloud = usePaneCloudStore(state => state.cloud);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [icon, setIcon] = useState<SessionGroupIconInput>();
  const [color, setColor] = useState(() => nextSessionGroupColor(groups.length));
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [iconButton, setIconButton] = useState<HTMLButtonElement | null>(null);
  const taken = groupNameTaken(groups, name);
  const preview = previewOf(name, icon, color);
  const problem = taken ?? error;

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || taken || busy) return;
    setBusy(true);
    try {
      const store = useSessionGroupsStore.getState();
      const group = await store.create({ name: name.trim(), description: description.trim(), icon, color });
      store.choose(group.id);
      store.openPage(group.id);
      onClose();
      // It starts with the default's rule, but nobody has said yes to it for this group.
      if (group.save?.to) void setSaveRule(group, group.save.to).catch(cause => showActionError(`${group.name}’s Sessions aren’t saved yet`, cause));
    } catch (cause) {
      setError(ipcErrorMessage(cause, 'The group was not created.'));
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} className="max-w-[480px]" showCloseButton={false} initialFocusRef={nameRef} closeOnOverlayClick={!picking} restoreFocusOnClose={false}>
      <form onSubmit={event => void create(event)} data-testid="new-group-dialog">
        <ModalHeader title="New group" onClose={onClose} className="border-b-0 px-[22px] pb-0 pt-[18px] [&_h2]:text-[13px] [&_h2]:font-medium [&_h2]:text-text-secondary" />
        <div className="flex items-center gap-4 px-[22px] pt-4">
          <button ref={setIconButton} type="button" aria-label="Choose an icon" aria-expanded={picking} onClick={() => setPicking(open => !open)}
            className="group-tile flex h-14 w-14 shrink-0 items-center justify-center rounded-[14px] text-text-tertiary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
            {icon || name.trim() ? <GroupIcon group={preview} size={27} /> : <SmilePlus className="h-6 w-6" aria-hidden="true" />}
          </button>
          <div className="min-w-0 flex-1">
            <input ref={nameRef} value={name} onChange={event => { setName(event.target.value); setError(null); }} aria-label="Group name" placeholder="Group name" aria-invalid={Boolean(taken)}
              className="w-full bg-transparent text-[22px] font-semibold leading-tight tracking-[-0.01em] text-text-primary placeholder:text-text-muted focus:outline-none" />
            {problem
              ? <p role="alert" className="mt-1 flex h-5 items-center gap-1.5 truncate text-[14px] text-status-error" title={problem}><CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{problem}</p>
              : <input value={description} onChange={event => setDescription(event.target.value)} aria-label="What it’s for (optional)" placeholder="What it’s for (optional)"
                className="mt-1 h-5 w-full bg-transparent text-[14px] text-text-secondary placeholder:text-text-muted focus:outline-none" />}
          </div>
        </div>
        {cloud?.on && <p className="px-[22px] pt-4 text-[13px] text-text-tertiary">Its Sessions start as {cloud.noGroup ? `saved to ${organizationLabel(cloud.noGroup)}, where everyone can read them` : 'not saved'}, your default. Change it on the group’s page.</p>}
        <div className="flex justify-end gap-2 px-4 pb-4 pt-5">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!name.trim() || Boolean(taken)} loading={busy} loadingText="Creating…">Create group</Button>
        </div>
      </form>
      {picking && iconButton && (
        <IconPicker group={icon ? preview : { ...preview, icon: { kind: 'letter', letter: '' } }} anchor={iconButton} side="below" onClose={() => setPicking(false)}
          onChange={change => { if (change.icon) setIcon(change.icon); if (change.color) setColor(change.color); }} />
      )}
    </Modal>
  );
}

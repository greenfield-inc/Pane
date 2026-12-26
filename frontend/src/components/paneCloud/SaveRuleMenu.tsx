import { useState } from 'react';
import { ChevronDown, Cloud, CloudOff } from 'lucide-react';
import { organizationLabel } from '../../../../shared/types/paneCloud';
import { askingFirst, changeCloud, offerToDelete, stoppedBy, usePaneCloudStore } from '../../stores/paneCloudStore';
import { cn } from '../../utils/cn';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { requestOpenSettings } from '../../utils/openSettings';
import { useListedSessions } from '../sessionGroups/useGroupCounts';
import { Dropdown, type DropdownItem } from '../ui/Dropdown';

/** "Not saved" or "Saved to Acme": where a group's Sessions (null: those in no group) are saved. Click to change it. */
export function SaveRuleMenu({ group, to, className, onOpenChange }: { group: { id: string; name: string } | null; to: string | null; className?: string; onOpenChange?: (open: boolean) => void }) {
  const signedIn = usePaneCloudStore(state => state.cloud?.signedIn);
  const sessions = useListedSessions();
  const [error, setError] = useState<string | null>(null);

  const save = async (next: string | null) => {
    if (next === to) return;
    setError(null);
    // An unknown group counts as none for the list, but never as saved.
    const stopped = stoppedBy(sessions.filter(({ session }) => (session.groupId ?? null) === (group?.id ?? null)), next);
    try {
      const changed = await askingFirst(async confirmed => { await changeCloud({ kind: 'rule', group: group?.id ?? null, to: next }, confirmed); }, { is: 'rule', group: group?.name ?? null });
      if (changed) offerToDelete(stopped);
    } catch (cause) {
      setError(ipcErrorMessage(cause, 'The rule was not changed.'));
    }
  };

  const organizations = [...new Set([...signedIn?.organizations ?? [], ...to ? [to] : []])];
  const items: DropdownItem[] = [
    { id: '', label: 'Not saved', description: 'Stays on your computers.', icon: CloudOff, onClick: () => void save(null) },
    ...organizations.map(name => ({ id: name, label: `Saved to ${organizationLabel(name)}`, description: `Everyone in ${organizationLabel(name)} can read it.`, icon: Cloud, onClick: () => void save(name) })),
    ...signedIn ? [] : [{ id: 'sign-in', label: 'Sign in to Pane Cloud…', separatorBefore: true, onClick: () => requestOpenSettings({ category: 'privacy', setting: 'pane-cloud-account' }) }],
  ];
  const Icon = to ? Cloud : CloudOff;
  return (
    <>
      <Dropdown position="bottom-left" width="auto" menuLabel="Pane Cloud" menuClassName="min-w-[16rem]" selectedMark="check" selectedId={to ?? ''} items={items} onOpenChange={onOpenChange}
        trigger={
          <button type="button" data-testid="save-rule" className={cn('needs-full-access inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive aria-expanded:bg-surface-hover', className)}>
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />{to ? `Saved to ${organizationLabel(to)}` : 'Not saved'}<ChevronDown className="h-3 w-3" aria-hidden="true" />
          </button>
        } />
      {error && <span role="alert" className="text-[14px] text-status-error">{error}</span>}
    </>
  );
}

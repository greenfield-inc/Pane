import { useId, useState } from 'react';
import type { SessionGroup } from '../../../../shared/types/sessionGroups';
import { GroupIcon } from '../sessionGroups/GroupIcon';
import { canSaveGroups, type SecretGroups } from './secretGroups';

/** Every group, or only the ticked ones. A deleted group's id stays in the value: it matches nothing. */
export function WhereItWorks({ address, value, groups, onChange }: {
  address: string;
  value: SecretGroups;
  groups: readonly SessionGroup[];
  onChange: (value: SecretGroups) => void;
}) {
  const radio = useId();
  // What was ticked comes back when the person picks "Only in these groups" again.
  const [ticked, setTicked] = useState<string[]>(value ?? []);
  const only = (next: string[]) => { setTicked(next); onChange(next); };
  return (
    <fieldset className="min-w-0 space-y-2" aria-label={`Where ${address} works`}>
      <legend className="mb-2 text-xs font-medium text-text-secondary">Where it works</legend>
      <label className="flex items-center gap-2.5 text-sm text-text-primary">
        <input type="radio" name={radio} checked={value === null} onChange={() => onChange(null)} className="h-4 w-4 shrink-0 accent-interactive" />
        In every group
      </label>
      <label className="flex items-center gap-2.5 text-sm text-text-primary">
        <input type="radio" name={radio} checked={value !== null} onChange={() => onChange(ticked)} className="h-4 w-4 shrink-0 accent-interactive" />
        Only in these groups
      </label>
      {value !== null && (
        <div className="space-y-2 pl-[26px]">
          {groups.map((group) => (
            <label key={group.id} className="flex items-center gap-2 text-sm text-text-secondary">
              <input
                type="checkbox"
                checked={value.includes(group.id)}
                onChange={(event) => only(event.target.checked ? [...value, group.id] : value.filter((id) => id !== group.id))}
                className="h-4 w-4 shrink-0 rounded border-border-primary accent-interactive"
              />
              <GroupIcon group={group} size={15} />
              <span className="min-w-0 truncate">{group.name}</span>
            </label>
          ))}
          {!canSaveGroups(value, groups) && <p className="text-xs text-text-tertiary">{groups.length > 0 ? 'Tick at least one group.' : 'There are no groups. Pick In every group to use it again.'}</p>}
        </div>
      )}
    </fieldset>
  );
}

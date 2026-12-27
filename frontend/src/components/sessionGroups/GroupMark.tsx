import type { SessionGroup } from '../../../../shared/types/sessionGroups';
import { cn } from '../../utils/cn';
import { GroupIcon } from './GroupIcon';

/** A Session's group at the end of its row In groups, in the 18px box the row's other marks have. */
export function GroupMark({ group, className }: { group: SessionGroup; className?: string }) {
  return (
    <span role="img" aria-label={`In ${group.name}`} title={group.name} data-testid="session-group-mark" className={cn('flex h-[18px] w-[18px] flex-none items-center justify-center', className)}>
      <GroupIcon group={group} size={15} />
    </span>
  );
}

import type { HTMLAttributes } from 'react';
import { cn } from '../../utils/cn';

/** How many approvals wait on the person, in amber: the same badge on a Session's row and a Pane's. */
export function AmberCount({ count, className, ...rest }: { count: number } & HTMLAttributes<HTMLSpanElement>) {
  return (
    <span {...rest} className={cn('pane-row-fades inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-status-warning px-[5px] text-[11px] font-semibold tabular-nums text-text-on-status-warning', className)}>
      {count}
    </span>
  );
}

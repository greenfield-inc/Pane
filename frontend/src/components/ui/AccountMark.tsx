import type { AccountVendor } from '../../../../shared/types/agentAccounts';
import { cn } from '../../utils/cn';
import { agentIdIcon } from './brandIconRegistry';

/** The vendor's mark in its own colour, where a row or chip stands for one account. */
export function AccountMark({ vendor, size }: { vendor: AccountVendor; size: string }) {
  return <span className={cn('inline-flex', vendor === 'claude' && 'text-[color:var(--ember-accent-500)]')}>{agentIdIcon(vendor, size)}</span>;
}

import { cn } from '../../utils/cn';

/** The gray ring that turns while an agent works, in the sidebar rows' fixed 12px box. */
export function WorkingRing({ className }: { className?: string }) {
  return <span data-testid="working-ring" className={cn('box-border inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-text-tertiary/35 border-t-text-secondary', className)} />;
}

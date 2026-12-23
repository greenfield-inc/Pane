import * as Dialog from '@radix-ui/react-dialog';
import { ChevronLeft, X } from 'lucide-react';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';
import type { SessionTrigger } from '../../../../shared/types/sessionTrigger';
import { sessionWhenPast } from '../../../../shared/utils/sessionWhen';

/** The dialog's top line, on the list and on one trigger: the title, its Session, Back and Close. */
export function TriggerHeader({ title, session, onBack, onClose }: { title: string; session: OrchestrationSessionSummary; onBack?: () => void; onClose: () => void }) {
  return (
    <div className="flex items-center gap-2 px-6 pb-2.5 pt-4">
      {onBack && (
        <button type="button" aria-label="Back to Triggers" onClick={onBack} className="-ml-1.5 flex-shrink-0 rounded text-text-tertiary transition-colors hover:text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        </button>
      )}
      <Dialog.Title className="min-w-0 truncate text-heading-2 text-text-primary">{title}</Dialog.Title>
      <span className="min-w-0 max-w-[50%] flex-shrink-0 truncate pt-0.5 text-sm text-text-tertiary">{session.name}</span>
      <button type="button" aria-label="Close modal" onClick={onClose} className="ml-auto flex-shrink-0 rounded p-1 text-text-tertiary transition-colors hover:text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
        <X className="h-5 w-5" aria-hidden="true" />
      </button>
    </div>
  );
}

/** "Claude scheduled this at 10:04 AM. The supplier said the file comes by 1 PM." */
export function SetByAgent({ trigger, now, zone }: { trigger: SessionTrigger; now: number; zone: string | undefined }) {
  const setBy = trigger.setBy;
  if (setBy?.by !== 'agent') return null;
  return <span className="mt-0.5 block text-text-secondary" data-testid="trigger-set-by">{setBy.agent ?? 'The agent'} scheduled this {sessionWhenPast(Date.parse(setBy.at), now, zone)}.{setBy.why ? ` ${setBy.why}` : ''}</span>;
}

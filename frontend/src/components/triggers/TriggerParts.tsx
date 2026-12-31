import * as Dialog from '@radix-ui/react-dialog';
import { ChevronLeft, X } from 'lucide-react';
import type { SessionTrigger } from '../../../../shared/types/sessionTrigger';
import { sessionWhenPast } from '../../../../shared/utils/sessionWhen';
import { ExpandButton } from '../expand/ExpandButton';
import { TRIGGER_EXPAND_ID } from './triggerView';

/**
 * The top line of the list, one trigger and what to keep: the title, what it is of, Back, Expand and Close.
 * `expanded`: over the main area, where there is no dialog for the title to name.
 */
export function TriggerHeader({ title, of, backLabel = 'Back to Triggers', expandable, expanded, onBack, onClose }: {
  title: string; of: string; backLabel?: string; expandable?: boolean; expanded?: boolean; onBack?: () => void; onClose: () => void;
}) {
  const Title = expanded ? 'h2' : Dialog.Title;
  return (
    <div className="flex items-center gap-2 px-6 pb-2.5 pt-4">
      {onBack && (
        <button type="button" aria-label={backLabel} onClick={onBack} className="-ml-1.5 flex-shrink-0 rounded text-text-tertiary transition-colors hover:text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        </button>
      )}
      <Title className="min-w-0 truncate text-heading-2 text-text-primary">{title}</Title>
      <span className="min-w-0 max-w-[50%] flex-shrink-0 truncate pt-0.5 text-sm text-text-tertiary">{of}</span>
      <span className="ml-auto flex flex-shrink-0 items-center gap-2">
        {expandable && <ExpandButton id={TRIGGER_EXPAND_ID} />}
        <button type="button" aria-label="Close modal" onClick={onClose} className="flex-shrink-0 rounded p-1 text-text-tertiary transition-colors hover:text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}

/** "Claude scheduled this at 10:04 AM. The supplier said the file comes by 1 PM." */
export function SetByAgent({ trigger, now, zone }: { trigger: SessionTrigger; now: number; zone: string | undefined }) {
  const setBy = trigger.setBy;
  if (setBy?.by !== 'agent') return null;
  return <span className="mt-0.5 block text-text-secondary" data-testid="trigger-set-by">{setBy.agent ?? 'The agent'} scheduled this {sessionWhenPast(Date.parse(setBy.at), now, zone)}{setBy.stops && ' and set when it stops'}.{setBy.why ? ` ${setBy.why}` : ''}</span>;
}

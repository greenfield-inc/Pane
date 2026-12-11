import type { NotifyItem } from '../../../../shared/types/notify';
import { cn } from '../../utils/cn';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import type { ApprovalReply } from '../approvals/useApprovalReply';

/**
 * A card that asks several questions, where there is no room for their options: each question with
 * what is picked, so Send never sends a pick that can't be seen. Picking another is done in Pane.
 */
export function QuestionPicks({ item, reply, className }: { item: NotifyItem; reply: ApprovalReply; className?: string }) {
  if (!item.questions?.length) return null;
  return (
    <div className={cn('space-y-1.5 text-[14px]', className)} data-testid="notify-question-picks">
      {item.questions.map((question, at) => {
        const pick = reply.picks[at];
        const words = reply.words[at]?.trim();
        const recommended = question.choices.find((choice) => choice.recommended)?.label;
        return (
          <div key={question.title} className="flex items-baseline gap-2">
            <span className="min-w-0 break-words text-text-secondary">{question.title}</span>
            <span className={cn('ml-auto max-w-[60%] shrink-0 break-words text-right', pick ? 'font-medium text-text-primary' : 'text-text-tertiary')}>
              {pick ? (words ? `${pick}: ${words}` : pick) : recommended ? `${recommended} is recommended` : 'Not picked'}
            </span>
          </div>
        );
      })}
      <div className="text-[13px] text-text-tertiary">
        {reply.recommended && 'picks' in reply.recommended ? `${formatKeyDisplay('shift+Enter')} picks the recommended ones. ` : ''}See every option in Pane.
      </div>
    </div>
  );
}

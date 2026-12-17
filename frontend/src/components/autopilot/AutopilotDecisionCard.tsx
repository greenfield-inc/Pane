import { useRef, useState } from 'react';
import { useApprovalColumnStore } from '../../stores/approvalColumnStore';
import { ChevronRight, CircleCheck, CircleHelp, Navigation, PanelRight, ShieldAlert } from 'lucide-react';
import { notifyAnswerCommand, type NotifyAnswer, type NotifyItem } from '../../../../shared/types/notify';
import { canClose, canOverride, canReopen, decisionLine, receiptLine } from '../../../../shared/approvalReceipts';
import { decisionModel, type DecisionModel } from '../../../../shared/autopilotDecision';
import { needsText } from '../../../../shared/approvalReply';
import { setBoxText } from '../../stores/approvalDrafts';
import { ReplyBox } from '../approvals/ReplyBox';
import { useApprovalReply } from '../approvals/useApprovalReply';
import { cn } from '../../utils/cn';
import { useAllMachinesStore } from '../../stores/allMachinesStore';
import { runNotify, sendNotify } from '../../stores/notifyStore';
import { shownStackEntry, useAutopilotStore } from '../../stores/autopilotStore';
import { relayReadOnlyLine } from '../approvals/approvalGroups';
import { ItemCloseForm } from '../notify/NotifyCard';
import { machineLabel, originOf, relativeAge } from '../notify/notifyFormat';
import { useNow } from '../notify/useNow';
import { ClampedText } from '../notify/ClampedText';

function KindIcon({ model }: { model: DecisionModel }) {
  const className = 'h-4 w-4 shrink-0';
  if (model.byAutopilot) return <Navigation className={cn(className, 'text-autopilot')} aria-hidden="true" />;
  if (model.kind === 'Permission') return <ShieldAlert className={cn(className, 'text-status-error')} aria-hidden="true" />;
  if (model.kind === 'Approval') return <CircleCheck className={cn(className, 'text-status-warning')} aria-hidden="true" />;
  return <CircleHelp className={cn(className, 'text-status-warning')} aria-hidden="true" />;
}

function Meta({ model, origin, now }: { model: DecisionModel; origin: string; now: number }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[12.5px] text-text-tertiary">
      <KindIcon model={model} />
      <span className={cn('shrink-0 font-semibold', model.byAutopilot ? 'text-autopilot-on-tint' : 'text-text-secondary')}>{model.kind}</span>
      {model.qn && <span className="shrink-0">· {model.qn}</span>}
      {origin === 'Autopilot' ? <span>· its own</span> : <span className="min-w-0 truncate" data-testid="autopilot-decision-origin">· {origin}</span>}
      <span className="ml-auto shrink-0 tabular-nums">{relativeAge(model.createdAt, now)}</span>
    </div>
  );
}

/** The options and the reply box, for answering and for an Override: an option is picked, then Send sends it. */
function AnswerControls({ item, model, override = false, onAnswer }: { item: NotifyItem; model: DecisionModel; override?: boolean; onAnswer: (answer: NotifyAnswer) => Promise<boolean> }) {
  const reply = useApprovalReply(item, override);
  const picked = reply.picks[0];
  // The pick asks for the person's words: Send waits until the reply box has some.
  const asks = needsText(item, 0, picked);
  // A permission prompt, or a question that takes only its options, has nowhere to send words.
  const takesReply = !item.agentPrompt && !item.optionsOnly;
  const send = () => {
    if (reply.finishDictation()) return;
    const { answer, sent } = reply.read();
    if (!answer) {
      if (asks) field.current?.focus();
      return;
    }
    void onAnswer(answer).then((accepted) => { if (accepted) reply.clear(sent); });
  };
  const canSend = reply.canSend && !item.unreachable;
  const field = useRef<HTMLTextAreaElement>(null);
  const choose = (label: string) => {
    if (model.freeText) setBoxText(reply.card, 'reply', label);
    else reply.pick(0, label);
    // Once drawn: the reply box, for the person's words.
    if (model.freeText || needsText(item, 0, label)) requestAnimationFrame(() => field.current?.focus());
  };
  return (
    <>
      {model.options.length > 0 && (
        <div role={model.freeText ? 'group' : 'radiogroup'} aria-label={`Answer: ${model.title}`} className="border-t border-border-primary">
          {model.options.map((option) => {
            // On an open question an option is a suggested answer: it fills the box.
            const selected = model.freeText ? reply.text === option.label : picked === option.label;
            return (
              <button key={option.key} type="button" data-testid="autopilot-decision-option"
                role={model.freeText ? undefined : 'radio'} aria-checked={model.freeText ? undefined : selected}
                onClick={() => choose(option.label)}
                className={cn('flex w-full items-start gap-2.5 border-t border-border-primary px-3.5 py-2.5 text-left first:border-t-0 hover:bg-surface-hover focus:outline-none focus-visible:bg-surface-hover', selected && 'bg-interactive/5')}>
                {/* Fixed box: the ring swaps its fill, never its size. Nothing is chosen beforehand, recommended or not (D-385). */}
                <span className={cn('mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2', selected ? 'border-interactive' : 'border-border-secondary')} aria-hidden="true">
                  <span className={cn('h-2 w-2 rounded-full', selected ? 'bg-interactive' : 'bg-transparent')} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5 text-[13.5px] font-medium text-text-primary">
                    {option.label}
                    {option.recommended && <span className="rounded-full bg-status-success/15 px-1.5 text-[11px] font-medium text-status-success-on-tint">Recommended</span>}
                  </span>
                  {option.detail && <span className="block text-[12.5px] text-text-tertiary">{option.detail}</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}
      <div className="flex justify-end border-t border-border-primary px-3 py-2.5 [&>.reply-box]:flex-1">
        {takesReply
          ? <ReplyBox card={reply.card} box="reply" label="Your answer" enterSends boxRef={field}
            placeholder={asks ? 'What should change?' : model.freeText ? 'Type your answer' : 'Reply, or ask about it'} onSend={send} canSend={canSend} testId="autopilot-decision-reply" sendTestId="autopilot-decision-send" />
          : <button type="button" disabled={!canSend} onClick={send} data-testid="autopilot-decision-send" className="h-8 rounded-lg bg-interactive px-4 text-[13px] font-medium text-text-on-interactive hover:bg-interactive-hover disabled:opacity-50">Send</button>}
      </div>
    </>
  );
}

/**
 * Autopilot's decision card in its chat (D-91, the phone's card, D-75/D-77): the question, its why,
 * and the options with the recommended one first. Send answers with the option picked and any words. The current card
 * is the one whose context fills the right side; any other card opens as current when clicked.
 */
export function AutopilotDecisionCard({ item, current, onMakeCurrent }: { item: NotifyItem; current: boolean; onMakeCurrent?: () => void }) {
  const now = useNow();
  const machines = useAllMachinesStore((state) => state.entries);
  const [overriding, setOverriding] = useState(false);
  const [closing, setClosing] = useState(false);
  const model = decisionModel(item);
  const origin = originOf(item, machines);
  // The right side holds the shown entry's documents; with none, the card doesn't point there.
  const contextShown = useAutopilotStore((state) => !!shownStackEntry(state.snapshot)?.tabs.some((tab) => tab.kind !== 'item'));

  if (model.state === 'answered' || model.state === 'expired' || model.state === 'info') {
    const receipt = receiptLine(item);
    const decision = decisionLine(item);
    const correction = item.corrections?.at(-1);
    return (
      <div className="overflow-hidden rounded-2xl bg-surface-primary ring-1 ring-border-secondary" data-testid="autopilot-decision" data-state={model.state}>
        <div className="flex items-start gap-2.5 px-3.5 py-2.5">
          <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-text-tertiary" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] text-text-tertiary">{model.kind}{model.qn ? ` · ${model.qn}` : ''} · {origin}</span>
            <span className="block truncate text-[13.5px] text-text-secondary">{model.title}</span>
            <span className="block text-[12.5px] text-text-tertiary" data-testid="autopilot-decision-receipt">
              {model.state === 'expired'
                ? receipt ?? 'The agent stopped asking.'
                : <><b className="font-medium text-text-secondary">{model.answerSummary ?? 'Answered'}</b> · {receipt ?? (item.answeredOn ? `on ${item.answeredOn}` : 'by you')}</>}
              {decision ? ` · ${decision}` : ''}
            </span>
            {correction && <span className="block text-[12.5px] text-text-tertiary">You corrected it: {correction.summary}</span>}
          </span>
          {canOverride(item) && !item.unreachable && (
            <button type="button" onClick={() => setOverriding((open) => !open)} aria-expanded={overriding} data-testid="autopilot-decision-override" className="shrink-0 text-[12.5px] font-medium text-text-secondary underline hover:text-text-primary">Override</button>
          )}
          {canReopen(item) && !item.unreachable && (
            <button type="button" onClick={() => runNotify({ type: 'reopen', id: item.id })} data-testid="autopilot-decision-reopen" className="shrink-0 text-[12.5px] font-medium text-text-secondary underline hover:text-text-primary">Reopen</button>
          )}
        </div>
        {overriding && canOverride(item) && (
          <AnswerControls item={item} model={model} override onAnswer={(answer) => { setOverriding(false); return sendNotify({ type: 'override', id: item.id, answer }); }} />
        )}
      </div>
    );
  }

  if (!current && onMakeCurrent) {
    // Not the one in front of you: one line, and clicking it brings it up with its context.
    return (
      <button type="button" onClick={onMakeCurrent} data-testid="autopilot-decision" data-state="waiting" data-current="false"
        className="flex w-full items-center gap-2.5 rounded-2xl px-3.5 py-2.5 text-left ring-1 ring-border-secondary hover:bg-surface-hover">
        <KindIcon model={model} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] text-text-primary">{model.title}</span>
          <span className="block truncate text-[12px] text-text-tertiary">{model.qn ? `${model.qn} · ` : ''}{origin === 'Autopilot' ? 'written by Autopilot' : origin}</span>
        </span>
        <span className="shrink-0 text-[12px] text-text-tertiary">{model.state === 'sent' ? 'sent · Undo' : relativeAge(model.createdAt, now)}</span>
        <ChevronRight className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden="true" />
      </button>
    );
  }

  return (
    <div
      className={cn('overflow-hidden rounded-2xl bg-surface-primary shadow-card ring-1', model.byAutopilot ? 'ring-autopilot-border' : current ? 'ring-status-warning' : 'ring-border-secondary')}
      data-testid="autopilot-decision" data-state={model.state} data-current={current ? 'true' : 'false'} data-item-id={item.id}
    >
      <div className="px-3.5 pb-2.5 pt-3">
        <Meta model={model} origin={origin} now={now} />
        <h3 className="mt-1 text-[15px] font-semibold leading-snug text-text-primary">{model.title}</h3>
        {model.why && <ClampedText text={model.why} className="mt-1 text-[13.5px] leading-relaxed text-text-secondary" />}
        {receiptLine(item) && <p className="mt-1 text-[12.5px] text-text-tertiary" data-testid="autopilot-decision-receipt">{receiptLine(item)}</p>}
      </div>
      {model.state === 'sent' ? (
        <div className="flex items-center gap-2 border-t border-border-primary px-3.5 py-2.5 text-[13px]" role="status" data-testid="autopilot-decision-sent">
          <CircleCheck className="h-4 w-4 shrink-0 text-status-success" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-text-primary"><b className="font-semibold">{model.answerSummary ?? 'Answered'}</b> · by you</span>
          <button type="button" onClick={() => runNotify({ type: 'undo', id: item.id })} className="shrink-0 font-medium text-text-secondary underline hover:text-text-primary">Undo</button>
        </div>
      ) : !model.answerable ? (
        <p className="border-t border-border-primary px-3.5 py-2.5 text-[13px] text-text-tertiary">
          {item.relay ? relayReadOnlyLine({ ...item, machine: machineLabel(item, machines) }) : `${item.source.agent} is asking in the terminal now.`}
        </p>
      ) : (
        <AnswerControls item={item} model={model} onAnswer={(answer) => sendNotify(notifyAnswerCommand(item, answer))} />
      )}
      {closing ? (
        <ItemCloseForm item={item} onCommand={runNotify} onCancel={() => setClosing(false)} className="border-t border-border-primary px-3.5 py-2.5" />
      ) : (
        (!current || contextShown || model.state === 'waiting' || (canClose(item) && !item.unreachable)) && <div className="flex items-center gap-1.5 border-t border-border-primary px-3.5 py-2 text-[12.5px] text-text-tertiary">
          {(!current || contextShown) && <PanelRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
          {!current ? <button type="button" onClick={onMakeCurrent} className="min-w-0 truncate hover:text-text-primary">{model.contextLabel} and related docs ›</button>
            : contextShown && <span className="min-w-0 truncate">{model.contextLabel} and related docs are on the right</span>}
          {canClose(item) && !item.unreachable && (
            <button type="button" onClick={() => setClosing(true)} data-testid="autopilot-decision-close" className="ml-auto shrink-0 hover:text-text-primary">Close</button>
          )}
          {/* The approval column covers the Stack (J16); ✕ shows the Stack again. */}
          {model.state === 'waiting' && (
            <button type="button" onClick={() => useApprovalColumnStore.getState().openApproval('autopilot', item.id)} data-testid="autopilot-decision-open"
              className={cn('shrink-0 font-medium text-interactive hover:underline', !(canClose(item) && !item.unreachable) && 'ml-auto')}>Open ›</button>
          )}
        </div>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { Maximize2 } from 'lucide-react';
import type { NotifyChoice, NotifyItem, NotifySubQuestion } from '../../../../shared/types/notify';
import { cn } from '../../utils/cn';
import { endsTextSelection, notePress } from '../../utils/textSelection';
import { Kbd } from '../ui/Kbd';
import { Bone } from '../ui/Skeleton';
import { openImageViewer } from './imageViewer/imageViewerStore';
import { choiceTabKey } from './imageViewer/useApprovalImages';
import { readMachineDoc } from './machineDoc';

/**
 * One question's options are a radio group (WAI-ARIA): one Tab stop, ↑↓ move and pick, Space or ↩
 * picks the focused option. ← → stay put, so they never page away from a focused option. A click on the
 * picked option still clears it.
 */
function radioGroupKey(event: React.KeyboardEvent<HTMLDivElement>, onChoose: (label: string) => void, onTabOut?: () => boolean): void {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'));
  const at = options.findIndex((option) => option === document.activeElement);
  if (at === -1) return;
  if (event.key === 'Tab') {
    if (!event.shiftKey && onTabOut?.()) event.preventDefault();
    return;
  }
  if (event.key === 'Enter' || (event.key === ' ' && !event.shiftKey)) {
    // Picks, never clears: Space or ↩ on the picked option leaves it picked, and neither sends (D-653).
    event.preventDefault();
    event.stopPropagation();
    onChoose(options[at].dataset.choice ?? '');
    return;
  }
  if (event.shiftKey) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    event.stopPropagation();
    const next = options[(at + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length];
    next.focus();
    onChoose(next.dataset.choice ?? '');
  }
}

/** An option picture as far as it is read: `undefined` while it is, null when it can't be shown. */
type Picture = string | null | undefined;

/** Each option's picture, read from the machine that holds the approval. One that can't be read leaves its option as it is without one. */
function usePictures(item: NotifyItem, choices: readonly NotifyChoice[]): Map<string, Picture> {
  const [pictures, setPictures] = useState<Map<string, Picture>>(new Map());
  const files = [...new Set(choices.flatMap((choice) => choice.image ?? []))].join('\n');
  useEffect(() => {
    let live = true;
    for (const file of files ? files.split('\n') : []) {
      void readMachineDoc(item, file).then((doc) => {
        if (live) setPictures((current) => new Map(current).set(file, doc.kind === 'image' ? doc.dataUrl : null));
      });
    }
    return () => { live = false; };
  }, [item.id, item.machineId, files]); // oxlint-disable-line react/exhaustive-deps -- read again only for another approval or other files
  return pictures;
}

export function QuestionBlock({ item, question, number, picked, disabled, onPick, onChoose, onTabOut, showTitle }: {
  item: NotifyItem; question: NotifySubQuestion; /** Its place, when the card asks several. */ number?: number;
  picked?: string; disabled: boolean; onPick: (label: string) => void;
  onChoose: (label: string) => void; onTabOut?: () => boolean; showTitle: boolean;
}) {
  // Roving focus: the picked option is the group's one Tab stop, else the first.
  const stop = question.choices.some((choice) => choice.label === picked) ? picked : question.choices[0]?.label;
  // The pick before the last click: the double click that only selects a word puts it back.
  const pickedBefore = useRef(picked);
  const pictures = usePictures(item, question.choices);
  const pictureOf = (choice: NotifyChoice): Picture => (choice.image ? pictures.get(choice.image) : null);
  const tiles = question.choices.some((choice) => pictureOf(choice) !== null);
  return (
    <section className="mt-6 first-of-type:mt-[18px]" data-testid="approval-question">
      {showTitle && (
        <p className="flex gap-2 text-[15px] font-semibold leading-snug text-text-primary">
          {number !== undefined && <span className="shrink-0 font-normal text-text-tertiary">{number}</span>}
          <span className="min-w-0">{question.title}</span>
        </p>
      )}
      {question.why && <p className="mt-0.5 text-[13px] leading-relaxed text-text-secondary" data-testid="approval-question-why">{question.why}</p>}
      <div
        className={cn((showTitle || question.why) && 'mt-2.5', tiles ? 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,170px),1fr))] gap-3' : 'divide-y divide-border-secondary overflow-hidden rounded-xl border border-border-secondary')}
        role="radiogroup" aria-label={question.title} onKeyDown={(event) => radioGroupKey(event, onChoose, onTabOut)}
      >
        {question.choices.map((choice, at) => {
          const selected = picked === choice.label;
          // 1 to 9 pick an option of the question with focus (T-88); the number shows on the option.
          const digit = at < 9 ? String(at + 1) : undefined;
          const picture = pictureOf(choice);
          const option = (
            <button
              key={choice.label}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              tabIndex={choice.label === stop ? 0 : -1}
              data-choice={choice.label}
              // Space picks on key down (above); its key-up click would clear the pick again.
              onKeyUp={(event) => { if (event.key === ' ') event.preventDefault(); }}
              // A drag across its label or note selects the text to copy, and picks nothing (T-180).
              data-copyable=""
              onMouseDown={notePress}
              onClick={(event) => {
                if (!endsTextSelection(event)) {
                  pickedBefore.current = picked;
                  onPick(choice.label);
                } else if (event.detail === 2) onChoose(pickedBefore.current ?? '');
              }}
              className={cn(
                'flex w-full items-start text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive disabled:cursor-default',
                tiles ? 'flex-1 gap-2.5 rounded-xl px-3 pb-3 pt-2.5' : 'gap-3 px-3.5 py-[11px] first:rounded-t-xl last:rounded-b-xl',
                selected ? !tiles && 'bg-interactive/[0.08]' : 'enabled:hover:bg-surface-hover',
              )}
              data-testid="approval-choice"
              aria-keyshortcuts={digit}
            >
              {/* Fixed box: the radio swaps its fill, never its size. */}
              <span className={cn('mt-[3px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2', selected ? 'border-interactive' : 'border-border-hover')} aria-hidden="true">
                <span className={cn('h-2 w-2 rounded-full', selected ? 'bg-interactive' : 'bg-transparent')} />
              </span>
              <span className="min-w-0 flex-1 break-words">
                <span className={cn('flex flex-wrap items-baseline gap-x-2', tiles && 'flex-col')}>
                  <span className="min-w-0 max-w-full text-[14.5px] font-semibold leading-[22px] text-text-primary">{choice.label}</span>
                  {choice.recommended && <span className="text-[12.5px] text-status-success-on-tint" data-testid="approval-recommended">Recommended</span>}
                </span>
                {choice.detail && <span className="mt-px block text-[13px] leading-[1.55] text-text-secondary">{choice.detail}</span>}
              </span>
              {digit && !disabled && <Kbd size="xs" className="mt-0.5 shrink-0 text-text-tertiary">{digit}</Kbd>}
            </button>
          );
          if (!tiles) return option;
          return (
            <div key={choice.label} className={cn('flex min-w-0 flex-col overflow-hidden rounded-xl border', selected ? 'border-interactive ring-1 ring-interactive' : 'border-border-secondary')}>
              {picture !== null && (
                <button
                  type="button"
                  disabled={!picture}
                  onClick={() => { if (picture && choice.image) openImageViewer({ itemId: item.id, tabKey: choiceTabKey(choice.image), src: picture }); }}
                  aria-label={`Open the picture of ${choice.label} full screen`}
                  className="group/picture relative block aspect-[3/2] w-full border-b border-border-secondary bg-surface-tertiary focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive"
                  data-testid="approval-choice-picture"
                >
                  {picture ? <img src={picture} alt="" className="absolute inset-0 h-full w-full object-contain" /> : <Bone className="absolute inset-0 h-full w-full rounded-none" />}
                  {picture && (
                    <span className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-md bg-surface-primary text-text-secondary opacity-0 shadow-card group-hover/picture:opacity-100 group-focus-visible/picture:opacity-100" aria-hidden="true">
                      <Maximize2 className="h-3.5 w-3.5" />
                    </span>
                  )}
                </button>
              )}
              {option}
            </div>
          );
        })}
      </div>
    </section>
  );
}

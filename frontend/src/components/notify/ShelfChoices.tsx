import { useEffect, useState, type ReactNode } from 'react';
import { Maximize2 } from 'lucide-react';
import type { NotifyChoice, NotifyItem } from '../../../../shared/types/notify';
import { cn } from '../../utils/cn';
import { readMachineDoc } from '../approvals/machineDoc';

/** A picture option's image, as a data URL; `failed` falls back to the option's text (missing, too large, unreadable). */
type Picture = string | 'loading' | 'failed';

const pictures = new Map<string, Promise<string | null>>();

/** Reads an option's picture once per approval, through the read every machine serves for an approval's linked files. */
function readPicture(item: NotifyItem, path: string): Promise<string | null> {
  const key = `${item.machineId ?? 'local'}\n${item.id}\n${path}`;
  let read = pictures.get(key);
  if (!read) {
    read = readMachineDoc(item, path).then((doc) => (doc.kind === 'image' ? doc.dataUrl : null));
    pictures.set(key, read);
  }
  return read;
}

/** Each choice's picture, by index; choices without one are absent. */
export function useChoicePictures(item: NotifyItem, choices: readonly NotifyChoice[]): Map<number, Picture> {
  const paths = choices.map((choice) => choice.image ?? '').join('\n');
  const [shown, setShown] = useState<Map<number, Picture>>(() => new Map());
  useEffect(() => {
    let live = true;
    const next = new Map<number, Picture>();
    choices.forEach((choice, index) => { if (choice.image) next.set(index, 'loading'); });
    setShown(next);
    choices.forEach((choice, index) => {
      if (!choice.image) return;
      void readPicture(item, choice.image).then((url) => {
        if (!live) return;
        setShown((current) => new Map(current).set(index, url ?? 'failed'));
      });
    });
    return () => { live = false; };
    // oxlint-disable-next-line react/exhaustive-deps -- the paths stand for the choices: a new version with the same pictures keeps them
  }, [item.id, item.machineId, paths]);
  return shown;
}

function KeyCap({ children, selected }: { children: ReactNode; selected?: boolean }) {
  return (
    <span className={cn(
      'inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md border px-1 font-mono text-[11.5px] font-medium',
      selected ? 'border-interactive bg-interactive text-text-on-interactive' : 'border-border-primary bg-surface-primary text-text-tertiary',
    )}
    >
      {children}
    </span>
  );
}

interface ShelfChoicesProps {
  item: NotifyItem;
  choices: readonly NotifyChoice[];
  /** Words the chip shows: the choice's short word, else its label. */
  words: readonly string[];
  selected: number;
  /** Where J/K are; ringed. */
  lit: number;
  needsWords: (choice: NotifyChoice) => boolean;
  onSelect: (index: number) => void;
  /** A double click on the picked one sends it. */
  onSend: () => void;
  /** Takes the place of the detail line: the box for a picked option's words, or the reply. */
  box?: ReactNode;
}

/**
 * The shelf card's choices: one row of numbered chips with a fixed two-line detail under them, or,
 * when the options carry pictures, the pictures as the options, each with its number.
 */
export function ShelfChoices({ item, choices, words, selected, lit, needsWords, onSelect, onSend, box }: ShelfChoicesProps) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [peek, setPeek] = useState<number | null>(null);
  const shown = useChoicePictures(item, choices);
  const withPictures = [...shown.values()].some((picture) => picture !== 'failed');
  const recommended = choices.findIndex((choice) => choice.recommended);
  const detailAt = hovered ?? (selected >= 0 ? selected : recommended);
  const detailChoice = detailAt >= 0 ? choices[detailAt] : undefined;
  const click = (index: number, event: React.MouseEvent) => {
    if (event.detail === 2 && index === selected) onSend();
    else onSelect(index);
  };
  const peekUrl = peek !== null ? shown.get(peek) : undefined;

  return (
    <>
      <div className="px-[22px] pt-3.5" onMouseLeave={() => setHovered(null)}>
        {withPictures ? (
          <div role="radiogroup" aria-label="Choices" className="relative grid gap-2.5" style={{ gridTemplateColumns: `repeat(${choices.length}, minmax(0, 1fr))` }}>
            {choices.map((choice, index) => {
              const picture = shown.get(index);
              const url = picture && picture !== 'loading' && picture !== 'failed' ? picture : undefined;
              return (
                <div key={choice.label} className="relative h-[188px]" onMouseEnter={() => setHovered(index)}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={index === selected}
                    aria-label={`${index + 1}: ${choice.label}`}
                    data-testid="shelf-picture"
                    onClick={(event) => click(index, event)}
                    className="group/tile absolute inset-0 overflow-hidden rounded-[14px] bg-surface-tertiary text-left"
                  >
                    {url && <img src={url} alt="" draggable={false} className={cn('block h-full w-full object-cover transition-opacity duration-200', selected >= 0 && index !== selected && 'opacity-60')} />}
                    {!url && <span className="block px-3 pt-3 text-[13px] text-text-secondary">{picture === 'loading' ? '' : choice.detail}</span>}
                    <span className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-border-secondary" />
                    <span className={cn('pointer-events-none absolute inset-0 rounded-[inherit] ring-[2.5px] ring-inset ring-interactive transition-opacity duration-150', index === selected ? 'opacity-100' : index === lit ? 'opacity-45' : 'opacity-0 group-hover/tile:opacity-45')} />
                    <span className="absolute bottom-2 left-2 inline-flex max-w-[calc(100%-16px)] items-center gap-[7px] rounded-[9px] bg-surface-primary py-1 pl-[5px] pr-2.5 text-[13px] font-semibold leading-tight text-text-primary shadow-card ring-1 ring-border-secondary">
                      <KeyCap selected={index === selected}>{index + 1}</KeyCap>
                      <span className="min-w-0">
                        <span className="block truncate">{words[index]}{needsWords(choice) ? '…' : ''}</span>
                        {choice.recommended && <span className="block text-[12px] font-medium text-status-success-on-tint">Recommended</span>}
                      </span>
                    </span>
                  </button>
                  {url && (
                    <button
                      type="button"
                      aria-label={`See ${choice.label} bigger`}
                      title="See it bigger"
                      onClick={() => setPeek(index)}
                      className="absolute right-2 top-2 inline-flex h-7 w-7 items-center justify-center rounded-lg bg-surface-primary text-text-secondary opacity-0 shadow-card ring-1 ring-border-secondary transition-opacity duration-150 hover:text-text-primary focus-visible:opacity-100 [div:hover>&]:opacity-100"
                    >
                      <Maximize2 className="h-[15px] w-[15px]" />
                    </button>
                  )}
                </div>
              );
            })}
            {peek !== null && peekUrl && peekUrl !== 'loading' && peekUrl !== 'failed' && (
              <button
                type="button"
                data-shelf-peek=""
                aria-label="Back to the choices"
                title="Back (Esc)"
                onClick={() => setPeek(null)}
                className="absolute inset-0 z-10 cursor-zoom-out overflow-hidden rounded-2xl bg-surface-tertiary"
              >
                <img src={peekUrl} alt={choices[peek]?.label ?? ''} className="absolute inset-0 h-full w-full object-contain" />
              </button>
            )}
          </div>
        ) : (
          <div role="radiogroup" aria-label="Choices" className="flex flex-wrap gap-2">
            {choices.map((choice, index) => (
              <button
                key={choice.label}
                type="button"
                role="radio"
                aria-checked={index === selected}
                aria-label={`${index + 1}: ${choice.label}`}
                title={choice.label}
                onMouseEnter={() => setHovered(index)}
                onClick={(event) => click(index, event)}
                className={cn(
                  'relative inline-flex h-10 max-w-full items-center gap-[9px] whitespace-nowrap rounded-xl pl-[11px] pr-[15px] text-[14.5px] ring-1 ring-inset hover:bg-surface-hover',
                  index === selected ? 'bg-interactive/5 text-text-primary ring-[1.5px] ring-interactive hover:bg-interactive/5' : 'text-text-secondary ring-border-secondary',
                  index === lit && index !== selected && 'ring-2 ring-focus-ring-subtle',
                )}
              >
                <KeyCap selected={index === selected}>{index + 1}</KeyCap>
                <span className="min-w-0 truncate">{words[index]}{needsWords(choice) ? '…' : ''}</span>
                {choice.recommended && <span className="text-[12px] font-medium text-status-success-on-tint">Recommended</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      {box ?? (
        <div className="mx-[22px] mt-2.5 line-clamp-2 h-10 text-[13.5px] leading-5 text-text-secondary" aria-live="polite" data-testid="shelf-choice-detail">
          {detailChoice && (
            <>
              <span className="font-semibold text-text-primary">{detailChoice.label}.</span>
              {detailChoice.detail ? ` ${detailChoice.detail}` : ''}
            </>
          )}
        </div>
      )}
    </>
  );
}

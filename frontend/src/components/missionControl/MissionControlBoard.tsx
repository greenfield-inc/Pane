import { BOARD_COLUMNS, BOARD_COLUMN_LABEL, type MissionControlBoardCardModel, type MissionControlBoardColumns } from '../../utils/missionControlBoard';
import type { MissionControlBoardColumn } from '../../../../shared/types/missionControl';
import { MissionControlBoardCard } from './MissionControlBoardCard';

const EMPTY_TEXT = {
  'needs-you': 'Nothing is waiting on you.',
  working: 'No Pane is in progress.',
  'in-review': 'No open pull requests.',
  done: 'Nothing merged or closed yet.',
} satisfies Record<MissionControlBoardColumn, string>;

/** Column heading counts take the same tone as the grid's status pills. */
const COUNT_TONE = {
  'needs-you': 'bg-status-error/15 text-status-error-on-tint',
  working: 'bg-interactive/15 text-interactive-on-tint',
  'in-review': 'bg-surface-tertiary text-text-muted',
  done: 'bg-surface-tertiary text-text-muted',
} satisfies Record<MissionControlBoardColumn, string>;

export interface MissionControlBoardProps {
  columns: MissionControlBoardColumns;
  previewSessionId: string | null;
  livePanelId: string | null;
  onHoverStart: (card: MissionControlBoardCardModel) => void;
  onHoverEnd: (card: MissionControlBoardCardModel) => void;
  onOpen: (card: MissionControlBoardCardModel) => void;
}

/**
 * Mission Control's Board layout: one card per Pane, sorted into columns from
 * state Pane already tracks. Nothing is dragged; a card moves when its agent
 * blocks or its PR opens or merges.
 */
export function MissionControlBoard({
  columns, previewSessionId, livePanelId, onHoverStart, onHoverEnd, onOpen,
}: MissionControlBoardProps) {
  return (
    <div
      data-testid="mission-control-board"
      className="grid h-full min-h-0 gap-3"
      // Four columns share the width, and stop shrinking where a card name
      // still reads: below that the board scrolls sideways instead.
      style={{ gridTemplateColumns: `repeat(${BOARD_COLUMNS.length}, minmax(14rem, 1fr))` }}
    >
      {BOARD_COLUMNS.map(column => {
        const cards = columns[column];
        return (
          <section
            key={column}
            aria-label={BOARD_COLUMN_LABEL[column]}
            data-testid={`mission-control-board-column-${column}`}
            className="flex min-h-0 min-w-0 flex-col rounded-md bg-surface-primary"
          >
            <h2 className="flex flex-shrink-0 items-center gap-2 px-2 py-1.5 text-[11px] font-medium uppercase tracking-wider text-text-tertiary">
              {BOARD_COLUMN_LABEL[column]}
              <span className={`rounded-full px-1.5 text-[10px] tabular-nums ${cards.length > 0 ? COUNT_TONE[column] : 'bg-surface-tertiary text-text-muted'}`}>
                {cards.length}
              </span>
            </h2>
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
              {cards.length === 0 ? (
                <p className="px-1 py-3 text-center text-[11px] text-text-muted">{EMPTY_TEXT[column]}</p>
              ) : cards.map(card => (
                <MissionControlBoardCard
                  key={card.sessionId}
                  card={card}
                  isPreviewing={previewSessionId === card.sessionId}
                  isLiveView={card.previewTile !== null && livePanelId === card.previewTile.panelId}
                  onHoverStart={onHoverStart}
                  onHoverEnd={onHoverEnd}
                  onOpen={onOpen}
                />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

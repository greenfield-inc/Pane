import { memo } from 'react';
import { GitBranch, GitPullRequest, MessageSquareWarning } from 'lucide-react';
import { AgentStatusDot } from '../ui/AgentStatusDot';
import { useConfigStore } from '../../stores/configStore';
import { toAgentDisplayStatus } from '../../../../shared/utils/agentStatus';
import { buildTerminalFontFamily, DEFAULT_TERMINAL_FONT_FAMILY } from '../../utils/terminalTheme';
import { MIN_TILE_FONT_SIZE, rowHeight } from '../../utils/terminalFit';
import { formatTimeAgo } from '../../../../shared/utils/timestampUtils';
import type { MissionControlBoardCardModel } from '../../utils/missionControlBoard';
import { LiveTerminalSurface, SnapshotSurface } from './MissionControlTile';

/** Rows of the agent's screen a hovered card shows. */
const BOARD_PREVIEW_LINES = 12;

/** The PR pill's tone: open green, merged blue, closed red, anything else neutral. */
function prTone(prState: string | null): string {
  switch (prState) {
    case 'OPEN': return 'bg-status-success/15 text-status-success-on-tint';
    case 'MERGED': return 'bg-interactive/15 text-interactive-on-tint';
    case 'CLOSED': return 'bg-status-error/15 text-status-error-on-tint';
    default: return 'bg-surface-tertiary text-text-tertiary';
  }
}

export interface MissionControlBoardCardProps {
  card: MissionControlBoardCardModel;
  /** The card is hovered or keyboard-focused, so its agent's screen shows. */
  isPreviewing: boolean;
  /** The preview is promoted to a real read-only terminal. */
  isLiveView: boolean;
  onHoverStart: (card: MissionControlBoardCardModel) => void;
  onHoverEnd: (card: MissionControlBoardCardModel) => void;
  onOpen: (card: MissionControlBoardCardModel) => void;
}

/**
 * One Pane on the board. Compact by default; hovering shows its most urgent
 * agent's screen with the same bodies a grid tile uses, so the board costs one
 * live terminal at most, like the grid.
 */
export const MissionControlBoardCard = memo(function MissionControlBoardCard({
  card,
  isPreviewing,
  isLiveView,
  onHoverStart,
  onHoverEnd,
  onOpen,
}: MissionControlBoardCardProps) {
  const userFont = useConfigStore(state => state.config?.terminalFontFamily) || DEFAULT_TERMINAL_FONT_FAMILY;
  const fontFamily = buildTerminalFontFamily(userFont);
  const status = toAgentDisplayStatus(card.agentState, false);
  const tile = card.previewTile;
  const snapshot = tile?.snapshot ?? null;
  const ptyDims = tile?.isLive && snapshot?.cols != null && snapshot.rows != null
    ? { cols: snapshot.cols, rows: snapshot.rows }
    : null;
  const previewHeight = BOARD_PREVIEW_LINES * rowHeight(MIN_TILE_FONT_SIZE, fontFamily);
  const lastActivity = formatTimeAgo(card.lastActivity);

  return (
    <article
      data-testid="mission-control-board-card"
      data-session-id={card.sessionId}
      className={`group relative flex min-w-0 flex-col overflow-hidden rounded-md border bg-surface-secondary transition-colors ${
        isPreviewing ? 'border-interactive/50' : 'border-border-primary hover:border-border-secondary'
      } ${card.dimmed && !isPreviewing ? 'opacity-60' : ''}`}
      onMouseEnter={() => onHoverStart(card)}
      onMouseLeave={() => onHoverEnd(card)}
    >
      <button
        type="button"
        onClick={() => onOpen(card)}
        onFocus={() => onHoverStart(card)}
        onBlur={() => onHoverEnd(card)}
        title={card.projectName ? `${card.projectName} / ${card.name}` : card.name}
        className="flex min-w-0 flex-col gap-1 px-2.5 py-2 text-left focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-interactive"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <AgentStatusDot status={status} size="sm" className="flex-shrink-0" />
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-text-primary group-hover:text-interactive">
            {card.name}
          </span>
          {card.prNumber !== null && (
            <span
              className={`flex flex-shrink-0 items-center gap-0.5 rounded-full px-1.5 py-px text-[10px] font-medium ${
                prTone(card.prState)
              }`}
              title={card.prState ? `PR #${card.prNumber}: ${card.prState.toLowerCase()}` : `PR #${card.prNumber}`}
            >
              <GitPullRequest className="h-2.5 w-2.5" aria-hidden="true" />
              #{card.prNumber}
            </span>
          )}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-[10px] text-text-muted">
          {card.branchLabel && (
            <span className="flex min-w-0 items-center gap-0.5">
              <GitBranch className="h-2.5 w-2.5 flex-shrink-0" aria-hidden="true" />
              <span className="truncate">{card.branchLabel}</span>
            </span>
          )}
          {card.projectName && <span className="min-w-0 truncate">{card.projectName}</span>}
          {card.waitingApprovals > 0 && (
            <span className="flex flex-shrink-0 items-center gap-0.5 text-status-error-on-tint">
              <MessageSquareWarning className="h-2.5 w-2.5" aria-hidden="true" />
              {card.waitingApprovals}
            </span>
          )}
          <span className="ml-auto flex-shrink-0 whitespace-nowrap">
            {card.agentCount === 0 ? 'no agent' : lastActivity}
          </span>
        </span>
      </button>

      {isPreviewing && tile && (
        <div className="border-t border-border-primary" aria-hidden="true">
          {isLiveView && ptyDims ? (
            <LiveTerminalSurface
              panelId={tile.panelId}
              sessionId={tile.sessionId}
              isCliPanel
              cols={ptyDims.cols}
              rows={ptyDims.rows}
              height={previewHeight}
              interactive={false}
              fitWholeGrid={false}
              sendEscape={false}
              onEscapeExit={() => undefined}
            />
          ) : (
            <SnapshotSurface
              text={snapshot?.text ?? ''}
              height={previewHeight}
              fontFamily={fontFamily}
              ptyCols={snapshot?.cols ?? null}
              isLive={tile.isLive}
            />
          )}
        </div>
      )}
    </article>
  );
});

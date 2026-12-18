import type { AgentState } from '../../../shared/types/agentStatus';
import type {
  MissionControlBoardColumn,
  MissionControlTileModel,
} from '../../../shared/types/missionControl';
import { rollupAgentState } from '../../../shared/utils/agentStatus';
import { compareMissionControlTiles } from './missionControlGrouping';

/**
 * The Board layout: one card per Pane, in the column that says where its work
 * stands. Every input is state Pane already tracks; nothing is dragged, so the
 * column is a pure function of that state and the card moves on its own.
 */

export const BOARD_COLUMNS: readonly MissionControlBoardColumn[] = ['needs-you', 'working', 'in-review', 'done'];

export const BOARD_COLUMN_LABEL = {
  'needs-you': 'Needs you',
  working: 'Working',
  'in-review': 'In review',
  done: 'Done',
} satisfies Record<MissionControlBoardColumn, string>;

/** What one Pane's column is decided from. */
export interface BoardColumnInput {
  /** Every agent in the Pane rolled up: blocked > working > idle > unknown. */
  agentState: AgentState;
  /** The Pane is in the attention inbox (waiting, errored, or finished a turn). */
  inAttentionInbox: boolean;
  /** Approvals from this Pane still waiting for an answer. */
  waitingApprovals: number;
  /** GitHub's PR state, as `GitStatus.prState` carries it. */
  prState: string | undefined;
}

export interface BoardPlacement {
  column: MissionControlBoardColumn;
  /**
   * Shown faded: the Pane sits in Working because it has unfinished work, not
   * because an agent is running right now.
   */
  dimmed: boolean;
}

/**
 * Which column a Pane belongs in. The first matching rule wins:
 *
 * 1. Needs you: an agent is blocked, the Pane is in the attention inbox, or an
 *    approval from it is waiting.
 * 2. Working: an agent is working.
 * 3. In review: its PR is open (and, by rule 2, no agent is working).
 * 4. Done: its PR was merged or closed.
 * 5. Otherwise Working, dimmed: nothing runs and nothing has shipped, so the
 *    work is still in progress, just paused.
 */
export function boardColumnFor(input: BoardColumnInput): BoardPlacement {
  if (input.agentState === 'blocked' || input.inAttentionInbox || input.waitingApprovals > 0) {
    return { column: 'needs-you', dimmed: false };
  }
  if (input.agentState === 'working') return { column: 'working', dimmed: false };

  const prState = input.prState?.toUpperCase();
  if (prState === 'OPEN') return { column: 'in-review', dimmed: false };
  if (prState === 'MERGED' || prState === 'CLOSED') return { column: 'done', dimmed: false };

  return { column: 'working', dimmed: true };
}

/** The slice of a session the board reads. */
export interface BoardSession {
  id: string;
  name: string;
  worktreePath: string;
  projectId?: number;
  archived?: boolean;
  isHidden?: boolean;
  lastActivity?: string;
  createdAt: string;
  gitStatus?: {
    prState?: string;
    prNumber?: number;
    prUrl?: string;
    prTitle?: string;
  };
}

export interface MissionControlBoardCardModel {
  sessionId: string;
  name: string;
  /** The worktree's folder name, when it says something the Pane name does not. */
  branchLabel: string | null;
  projectName: string | null;
  column: MissionControlBoardColumn;
  dimmed: boolean;
  agentState: AgentState;
  waitingApprovals: number;
  prNumber: number | null;
  prState: string | null;
  prUrl: string | null;
  /** The agent the hover preview shows: the Pane's most urgent one. */
  previewTile: MissionControlTileModel | null;
  agentCount: number;
  lastActivity: string;
}

export interface BoardSources {
  sessions: readonly BoardSession[];
  /** Mission Control's agent tiles, which carry each panel's state and snapshot. */
  tiles: readonly MissionControlTileModel[];
  /** Panel id → state, including panels the roster has not listed yet. */
  agentStatus: Readonly<Record<string, AgentState>>;
  /** Panel id → session id, as carried on each status event. */
  agentStatusSession: Readonly<Record<string, string>>;
  inboxMembers: ReadonlySet<string>;
  waitingApprovals: (sessionId: string) => number;
  projectNames: ReadonlyMap<number, string>;
  /** Sessions that are not a feature Pane (Pane Chat). */
  excludedSessionIds: ReadonlySet<string>;
}

function lastPathSegment(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/** One card per visible Pane, each exactly once. */
export function buildBoardCards(sources: BoardSources): MissionControlBoardCardModel[] {
  const tilesBySession = new Map<string, MissionControlTileModel[]>();
  for (const tile of sources.tiles) {
    const list = tilesBySession.get(tile.sessionId) ?? [];
    list.push(tile);
    tilesBySession.set(tile.sessionId, list);
  }

  const statesBySession = new Map<string, AgentState[]>();
  for (const [panelId, state] of Object.entries(sources.agentStatus)) {
    const sessionId = sources.agentStatusSession[panelId];
    if (!sessionId) continue;
    const list = statesBySession.get(sessionId) ?? [];
    list.push(state);
    statesBySession.set(sessionId, list);
  }

  const seen = new Set<string>();
  const cards: MissionControlBoardCardModel[] = [];

  for (const session of sources.sessions) {
    if (session.archived || session.isHidden) continue;
    if (sources.excludedSessionIds.has(session.id) || seen.has(session.id)) continue;
    seen.add(session.id);

    const tiles = [...(tilesBySession.get(session.id) ?? [])].sort(compareMissionControlTiles);
    const agentState = rollupAgentState([
      ...(statesBySession.get(session.id) ?? []),
      ...tiles.map(tile => tile.agentState),
    ]);
    const waitingApprovals = sources.waitingApprovals(session.id);
    const prState = session.gitStatus?.prState ?? undefined;
    const placement = boardColumnFor({
      agentState,
      inAttentionInbox: sources.inboxMembers.has(session.id),
      waitingApprovals,
      prState,
    });
    const folder = lastPathSegment(session.worktreePath);

    cards.push({
      sessionId: session.id,
      name: session.name,
      branchLabel: folder && folder !== session.name ? folder : null,
      projectName: session.projectId === undefined ? null : sources.projectNames.get(session.projectId) ?? null,
      column: placement.column,
      dimmed: placement.dimmed,
      agentState,
      waitingApprovals,
      prNumber: session.gitStatus?.prNumber ?? null,
      prState: prState?.toUpperCase() ?? null,
      prUrl: session.gitStatus?.prUrl ?? null,
      previewTile: tiles[0] ?? null,
      agentCount: tiles.length,
      lastActivity: tiles[0]?.snapshot?.lastActivityAt ?? session.lastActivity ?? session.createdAt,
    });
  }

  return cards;
}

/** Sessions and snapshots stamp times in different formats; an unreadable one sorts last. */
function timeOf(value: string): number {
  const time = Date.parse(value);
  return Number.isNaN(time) ? 0 : time;
}

/** The board's cards, split by column. */
export interface MissionControlBoardColumns {
  'needs-you': MissionControlBoardCardModel[];
  working: MissionControlBoardCardModel[];
  'in-review': MissionControlBoardCardModel[];
  done: MissionControlBoardCardModel[];
}

/** Cards split into the board's columns, most recently active first in each. */
export function groupBoardCards(cards: readonly MissionControlBoardCardModel[]): MissionControlBoardColumns {
  const columns: MissionControlBoardColumns = {
    'needs-you': [],
    working: [],
    'in-review': [],
    done: [],
  };
  for (const card of cards) columns[card.column].push(card);
  for (const column of BOARD_COLUMNS) {
    columns[column].sort((a, b) => {
      // Dimmed cards sink below the ones with an agent running.
      if (a.dimmed !== b.dimmed) return a.dimmed ? 1 : -1;
      return timeOf(b.lastActivity) - timeOf(a.lastActivity);
    });
  }
  return columns;
}

/**
 * Did a terminal Session agent's turn end with a message the person can read? (T-117 D-1.) Only
 * such a turn makes its Session unread, whatever started it: the person, a worker report, a
 * `[From Pane …]`, watcher or Autopilot line. Chat tabs answer this themselves at the turn's end
 * (ChatTranscript.endTurn); this probe is for terminal tabs.
 *
 * - Claude and Codex: the agent's own transcript, split into turns at its own prompt rows
 *   (agentTranscripts.readFinishedTurns). Per tab, one judgment runs at a time, from where the last
 *   one stopped (a cursor saved with the Session, tied to the transcript's identity), so a turn is
 *   judged once: never a turn still working, never one already judged, and never by the clock. With
 *   no cursor for the transcript (a restart without one, another file, a rewrite), the judgment only
 *   sets a fresh start at its end and credits nothing. A transcript written just after the tab went idle is read again, and a
 *   positive read is believed only when the next read agrees (a turn's last tool call can land
 *   after its progress text). Without evidence the turn does not count.
 * - Any other terminal agent has no transcript Pane can read, so each finished turn counts. That
 *   is a known limit (D-2, docs/SESSIONS.md).
 */

import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import { agentTranscripts, isTranscriptAgent, type FinishedTurns, type TranscriptCursor, type TranscriptLocator } from './agentTranscript';
import { panelTranscriptLocator } from './agentTranscript/panelLocator';
import { panelManager } from './panelManager';
import { terminalPanelManager } from './terminalPanelManager';

export interface TurnReply {
  /** Whether the turn counts as a message the person can read. */
  replied: boolean;
  /** That message; absent for an agent whose transcript Pane can't read. */
  text?: string;
  /** The turn was stopped or failed partway, so what it wrote is not a finished message. */
  cutOff?: boolean;
}

const NO_REPLY: TurnReply = { replied: false };

export interface ReplyProbe {
  /** How the tab's turn that just ended (with any others finished since the last judgment) ended. */
  turnEnded(panelId: string): Promise<TurnReply>;
}

export interface ReplyProbeSources {
  /** The CLI agent in the tab; undefined when Pane did not recognise one. */
  agentTypeOf(panelId: string): string | undefined;
  /** Where the tab's transcript is; undefined when Pane cannot tell. */
  locatorOf(panelId: string): TranscriptLocator | undefined;
  /** The tab's agent is idle now, so its last turn has finished. */
  isIdle(panelId: string): boolean;
  /** `seen`: every transcript path the tab read in this Pane run, kept or not. */
  readTurns(locator: TranscriptLocator, known: readonly TranscriptCursor[], idleNow: boolean, runStartedAtMs: number, seen: ReadonlySet<string>): Promise<FinishedTurns>;
  /** When this Pane run started; a transcript created since is new and read from its start. Defaults to the probe's creation. */
  runStartedAtMs?: number;
  wait(ms: number): Promise<void>;
  /** The tab's cursors (one per transcript it read) as saved with its Session, so a restart starts where the last judgment stopped. */
  loadCursors(panelId: string): Promise<readonly TranscriptCursor[]>;
  saveCursors(panelId: string, cursors: readonly TranscriptCursor[]): Promise<void>;
}

/** Cursors kept per tab: the transcripts it read most recently. */
const MAX_TRANSCRIPT_CURSORS = 8;

/** Reads after the tab went idle: at once, then after these waits. A positive read needs the next one to agree. */
const TRANSCRIPT_READ_WAITS_MS = [1_000, 1_000, 2_000];

export function createReplyProbe(sources: ReplyProbeSources): ReplyProbe {
  const cursors = new Map<string, readonly TranscriptCursor[]>();
  /** Per tab, every transcript path it read in this Pane run, including ones whose cursor was dropped. */
  const seen = new Map<string, Set<string>>();
  const runStartedAtMs = sources.runStartedAtMs ?? Date.now();
  /** Per tab, the judgment running now: the next one waits for it. */
  const running = new Map<string, Promise<TurnReply>>();

  /** Records where reading `cursor.file` stopped, in place of that path's earlier cursor, newest last. */
  const keep = async (panelId: string, known: readonly TranscriptCursor[], cursor: TranscriptCursor) => {
    const next = [...known.filter(candidate => candidate.file !== cursor.file), cursor].slice(-MAX_TRANSCRIPT_CURSORS);
    cursors.set(panelId, next);
    seen.set(panelId, (seen.get(panelId) ?? new Set()).add(cursor.file));
    await sources.saveCursors(panelId, next).catch(error => { console.warn(`[Sessions] Could not save where panel ${panelId}'s turns were read to:`, error); });
  };

  const judge = async (panelId: string): Promise<TurnReply> => {
    if (!isTranscriptAgent(sources.agentTypeOf(panelId))) return { replied: true };
    const locator = sources.locatorOf(panelId);
    if (!locator) return NO_REPLY;
    const known = cursors.get(panelId) ?? await sources.loadCursors(panelId).catch(() => []);
    let previous: boolean | undefined;
    let last: FinishedTurns | undefined;
    let settled = false;
    for (const delay of [0, ...TRANSCRIPT_READ_WAITS_MS]) {
      if (delay > 0) await sources.wait(delay);
      try {
        last = await sources.readTurns(locator, known, sources.isIdle(panelId), runStartedAtMs, seen.get(panelId) ?? new Set());
      } catch (error) {
        console.warn(`[Sessions] Could not read panel ${panelId}'s transcript, so its turn does not mark the Session unread:`, error);
        return NO_REPLY;
      }
      // No cursor for this transcript: keep the fresh start, credit nothing.
      if (last.missed) {
        if (last.cursor) await keep(panelId, known, last.cursor);
        return NO_REPLY;
      }
      settled = last.endedWithText === true && previous === true;
      if (settled) break;
      previous = last.endedWithText;
    }
    // Judged: the next turn is read from where this judgment stopped. Nothing found leaves the cursor.
    if (last?.endedWithText !== undefined && last.cursor) await keep(panelId, known, last.cursor);
    if (!settled) return NO_REPLY;
    // Its text was read, so a turn without any finished message was cut off.
    return last?.text === undefined ? { replied: true, cutOff: true } : { replied: true, text: last.text };
  };

  return {
    turnEnded(panelId) {
      const next = (running.get(panelId) ?? Promise.resolve(NO_REPLY)).catch(() => NO_REPLY).then(() => judge(panelId));
      running.set(panelId, next);
      void next.finally(() => { if (running.get(panelId) === next) running.delete(panelId); }).catch(() => undefined);
      return next;
    },
  };
}

const savedAgentType = boundary.object({ agentType: boundary.optional(boundary.string) });

/** The agent the terminal shows, else the one Pane saved on the tab (as the workspace journal reads it). */
function terminalAgentType(panelId: string): string | undefined {
  const saved = decodeOptionalBoundary(panelManager.getPanel(panelId)?.state.customState ?? {}, savedAgentType)?.agentType;
  return terminalPanelManager.getTerminalSnapshot(panelId)?.agentType ?? saved;
}

/** The host's sources: `worktreeOf` gives a Pane's working directory, where its agent's transcript is kept. */
export function hostReplyProbeSources(
  worktreeOf: (paneId: string) => string | undefined,
  saved: Pick<ReplyProbeSources, 'loadCursors' | 'saveCursors'>,
): ReplyProbeSources {
  return {
    ...saved,
    agentTypeOf: terminalAgentType,
    locatorOf: panelId => {
      const panel = panelManager.getPanel(panelId);
      return panel ? panelTranscriptLocator(panel, worktreeOf(panel.sessionId), terminalAgentType(panelId)) : undefined;
    },
    isIdle: panelId => terminalPanelManager.getAgentStatus(panelId) === 'idle',
    readTurns: agentTranscripts.readFinishedTurns,
    wait: ms => new Promise<void>(resolve => { setTimeout(resolve, ms).unref?.(); }),
  };
}

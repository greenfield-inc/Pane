import type { AgentMessageParty } from '../../../../shared/types/agentMessages';
import type { SessionEventKind } from '../../../../shared/types/sessionEvents';
import type { WorkerStatus } from '../../../../shared/types/orchestrationSession';
import type { TerminalAgentReport } from '../../../../shared/types/panels';
import type { RunpaneWorkspaceEntry } from '../../../../shared/types/runpaneOrchestration';
import type { WorkspaceJournal } from '../workspaceJournal';
import type { SessionEvents } from './sessionEvents';

/** A prompt or a usage limit must last this long, as Auto-continue waits. */
export const SETTLE_MS = 30_000;
/** An exit waits for the tab's close or pause, or for the missing report it brings. */
const EXIT_SETTLE_MS = 3_000;
/** Workers an app restart brings back are back by then. */
export const STRANDED_MS = 60_000;

export interface SessionEventRecorderHost {
  /** Open Sessions this Pane (and tab) works for. */
  sessionsOf(paneId: string, panelId?: string): string[];
  /** The tab's report as its worker sent it; the journal cuts it. Undefined for a tab on another computer. */
  fullReport(panelId: string): TerminalAgentReport | undefined;
  /** What a tab of this computer is doing. */
  workerStatus(panelId: string): Promise<WorkerStatus | undefined>;
  /** Whether a worker whose process ended still needs its orchestrator (SessionWakerHost.needsLook). */
  needsLook(entry: RunpaneWorkspaceEntry): boolean;
  strandedWorkers(): Promise<Array<{ since: string; entry: Pick<RunpaneWorkspaceEntry, 'paneId' | 'panelId'> }>>;
  /** The inbox item a blocked report became, which its card is relayed by. */
  inboxItem(sessionId: string, entry: RunpaneWorkspaceEntry): string | undefined;
  log(message: string, error?: Error): void;
}

/** Turns what the watch journal says about a Session's workers and pull requests into its events. */
export class SessionEventRecorder {
  private readonly settling = new Map<string, ReturnType<typeof setTimeout>>();
  /** The usage limit each tab was last reported at: a redraw is no news, a new turn is. */
  private readonly limits = new Map<string, string>();
  private readonly unsubscribe: () => void;
  private readonly strandedTimer: ReturnType<typeof setTimeout>;

  constructor(private readonly journal: WorkspaceJournal, private readonly events: Pick<SessionEvents, 'record' | 'repeatsReply'>, private readonly host: SessionEventRecorderHost) {
    this.unsubscribe = journal.subscribe(entry => this.observe(entry));
    this.strandedTimer = setTimeout(() => this.attempt(this.recordStranded()), STRANDED_MS);
  }

  dispose(): void {
    this.unsubscribe();
    clearTimeout(this.strandedTimer);
    for (const timer of this.settling.values()) clearTimeout(timer);
  }

  private observe(entry: RunpaneWorkspaceEntry): void {
    if (entry.replay || entry.baseline) return;
    const { panelId } = entry;
    if (entry.kind === 'pr.merged' || entry.kind === 'pr.closed') {
      const how = entry.kind === 'pr.merged' ? 'was merged' : 'was closed without merging';
      this.record(entry, 'pr', `PR #${entry.pr?.number} ${how}: ${entry.pr?.url}`);
      return;
    }
    if (!panelId || !(entry.kind.startsWith('agent.') || entry.kind.startsWith('panel.'))) return;
    // A progress line can come from a command the worker left running, so it settles nothing.
    if (entry.kind === 'agent.idle' || entry.kind === 'agent.progress') return;
    // Whatever the tab does next settles what it was doing before.
    clearTimeout(this.settling.get(panelId));
    this.settling.delete(panelId);
    if (entry.kind === 'agent.ready' && entry.worked) this.limits.delete(panelId);
    switch (entry.kind) {
      case 'agent.report': this.recordReport(entry, panelId); return;
      case 'agent.report.missing': this.attempt(this.recordMissing(entry, panelId)); return;
      case 'agent.blocked': case 'agent.ready': case 'agent.unknown': this.settle(entry, panelId, SETTLE_MS); return;
      case 'panel.exited': this.settle(entry, panelId, EXIT_SETTLE_MS); return;
      default:
    }
  }

  private settle(entry: RunpaneWorkspaceEntry, panelId: string, ms: number): void {
    if (this.host.sessionsOf(entry.paneId, panelId).length === 0) return;
    this.settling.set(panelId, setTimeout(() => {
      this.settling.delete(panelId);
      this.attempt(this.recordStuck(entry, panelId));
    }, ms));
  }

  private recordReport(entry: RunpaneWorkspaceEntry, panelId: string): void {
    const full = entry.machine ? undefined : this.host.fullReport(panelId);
    const report = full?.reportedAt === entry.report?.reportedAt ? full : entry.report;
    if (!report) return;
    const head = [`report ${report.state}`, report.pr && `PR #${report.pr}`, report.head && `head ${report.head}`].filter(Boolean).join(', ');
    const choices = [report.choices, ...report.questions?.map(question => question.choices) ?? []].flatMap(list => list?.map(choice => choice.label) ?? []);
    const cut = report.summaryTruncated && (entry.machine ? `(cut; the rest: runpane workspace ${JSON.stringify(entry.machine.label)} agents status --panel ${panelId} --json)` : report.summaryPath && `(cut; the rest: ${report.summaryPath})`);
    for (const sessionId of this.host.sessionsOf(entry.paneId, panelId)) {
      if (report.state !== 'blocked' && report.summary && this.events.repeatsReply(sessionId, panelId, report.summary)) continue;
      const item = report.state === 'blocked' ? this.host.inboxItem(sessionId, entry) : undefined;
      const body = [
        head, report.question && `Question: ${report.question}`, choices.length > 0 && `Choices: ${choices.join(' / ')}`,
        item && `Ask the person with runpane ask --relays ${item}, or answer it with runpane send.`, report.summary, cut,
      ].filter(Boolean).join('\n');
      this.recordIn(sessionId, entry, 'report', body);
    }
  }

  private async recordMissing(entry: RunpaneWorkspaceEntry, panelId: string): Promise<void> {
    const status = entry.machine ? undefined : await this.host.workerStatus(panelId);
    if (status?.state === 'usage-limit') return this.recordLimit(entry, panelId, status.detail);
    const how = entry.reason === 'exited' ? 'its agent ended without a report' : 'ended its turn without a report';
    this.record(entry, 'no-report', entry.lastOutput ? `${how}. It last showed:\n${entry.lastOutput}` : how);
  }

  private async recordStuck(entry: RunpaneWorkspaceEntry, panelId: string): Promise<void> {
    // A worker on another computer can't be looked at from here: nothing newer came, so it still waits, or ended.
    const status: WorkerStatus | undefined = entry.machine
      ? { state: entry.kind === 'panel.exited' ? 'exited' : entry.kind === 'agent.blocked' ? 'waiting' : 'unknown' }
      : await this.host.workerStatus(panelId);
    if (this.settling.has(panelId)) return;
    if (status?.state === 'usage-limit') this.recordLimit(entry, panelId, status.detail);
    else if (status?.state === 'waiting') this.record(entry, 'blocked', ['waits at a prompt on its screen', ...entry.screenLines ?? []].join('\n'));
    else if (status?.state === 'exited' && this.host.needsLook(entry)) this.record(entry, 'exited', 'its agent ended; runpane send starts it again');
  }

  private recordLimit(entry: RunpaneWorkspaceEntry, panelId: string, detail = 'at its usage limit'): void {
    if (this.limits.get(panelId) === detail) return;
    this.limits.set(panelId, detail);
    this.record(entry, 'blocked', `is at its usage limit: ${detail}`);
  }

  /** A worker that owed a report when Pane stopped, and did not come back. */
  private async recordStranded(): Promise<void> {
    for (const { since, entry } of await this.host.strandedWorkers()) {
      for (const sessionId of this.host.sessionsOf(entry.paneId, entry.panelId)) {
        this.events.record({ sessionId, kind: 'exited', key: `stranded:${entry.panelId}:${since}`, sender: senderOf(entry, sessionId), body: 'stopped when Pane restarted, before it reported; runpane send starts it again' });
      }
    }
  }

  private record(entry: RunpaneWorkspaceEntry, kind: SessionEventKind, body: string): void {
    for (const sessionId of this.host.sessionsOf(entry.paneId, entry.panelId)) this.recordIn(sessionId, entry, kind, body);
  }

  private recordIn(sessionId: string, entry: RunpaneWorkspaceEntry, kind: SessionEventKind, body: string): void {
    this.events.record({ sessionId, kind, key: `${this.journal.epoch}:${entry.gen}`, sender: senderOf(entry, sessionId), body });
  }

  private attempt(work: Promise<void>): void {
    void work.catch(error => this.host.log('[Events] An event could not be recorded', error instanceof Error ? error : undefined));
  }
}

function senderOf(entry: Pick<RunpaneWorkspaceEntry, 'paneId' | 'panelId'> & { paneName?: string }, sessionId: string): AgentMessageParty {
  return { panelId: entry.panelId ?? null, paneId: entry.paneId, sessionId, name: entry.paneName ?? 'a worker', orchestrator: false };
}

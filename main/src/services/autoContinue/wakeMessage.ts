import type { RunpaneWorkspaceEntry } from '../../../../shared/types/runpaneOrchestration';

const MAX_LINES = 10;
const MAX_TEXT = 140;
/** What an orchestrator's own watch waits for, as the pane-orchestration guide gives it. */
const WATCH_KINDS = 'agent.report,agent.report.missing,agent.blocked,agent.ready,panel.exited,panel.stopped,panel.paused,pane.gone';
const PREFIX = '[From Pane, workers]';

/** Worker and GitHub text becomes one short line: no control characters, no line breaks. */
function oneLine(text: string, limit = MAX_TEXT): string {
  const line = text.replace(/[\p{C}\p{Z}\s]+/gu, ' ').trim();
  const characters = [...line];
  return characters.length > limit ? `${characters.slice(0, limit - 1).join('')}…` : line;
}

function quoted(text: string | null | undefined): string[] {
  const line = oneLine(text ?? '');
  return line ? [`"${line}"`] : [];
}

const PR_LABELS: Partial<Record<RunpaneWorkspaceEntry['kind'], string>> = {
  'pr.conflicted': 'CONFLICT',
  'pr.review': 'REVIEW',
  'pr.comment': 'COMMENT',
  'pr.merged': 'MERGED',
  'pr.closed': 'CLOSED',
  'pr.base_changed': 'BASE CHANGED',
  'pr.base_deleted': 'BASE DELETED',
  'pr.stopped': 'PR WATCH STOPPED',
};

function updateLine(entry: RunpaneWorkspaceEntry): string {
  const worker = [oneLine(entry.paneName, 60), ...(entry.machine ? [`on ${oneLine(entry.machine.label, 40)}`] : [])].join(' ');
  const pr = entry.pr ? [`PR #${entry.pr.number}`] : [];
  const parts = (): string[] => {
    switch (entry.kind) {
      case 'agent.report': {
        const report = entry.report;
        const asks = report?.state === 'blocked';
        const at = report?.pr ? [`PR #${report.pr}${report.head ? ` at ${oneLine(report.head).slice(0, 7)}` : ''}`] : [];
        return [asks ? 'ASKING' : (report?.state ?? 'report').toUpperCase(), worker, ...at, ...(asks ? quoted(report?.question) : [])];
      }
      case 'agent.report.missing': return ['NO REPORT', worker, entry.reason === 'exited' ? 'its agent stopped without reporting' : 'its turn ended without a report'];
      case 'agent.blocked': return ['BLOCKED', worker, 'waiting on a question on its screen'];
      case 'panel.exited': return ['EXITED', worker, ...(entry.exitCode === undefined ? [] : [`exit code ${entry.exitCode}`])];
      case 'panel.stopped': return ['STOPPED', worker, "didn't come back after Pane restarted"];
      case 'pr.checks': return ['CHECKS', worker, ...pr, entry.checks === 'failed' ? `${(entry.failingChecks ?? []).map(name => `"${oneLine(name, 60)}"`).join(', ') || 'a check'} failed` : 'passed'];
      default: return [PR_LABELS[entry.kind] ?? entry.kind, worker, ...pr];
    }
  };
  return `- ${parts().join(' · ')}`;
}

/** The message that starts the orchestrator's next turn: one line per update, and where to read them. */
export function updatesMessage(session: { id: string; name: string }, entries: readonly RunpaneWorkspaceEntry[], stopWatching: boolean): string {
  const shown = entries.slice(0, MAX_LINES).map(updateLine);
  if (entries.length > shown.length) shown.push(`- and ${entries.length - shown.length} more`);
  const inInbox = entries.some(entry => entry.kind === 'agent.report' || entry.kind === 'agent.report.missing' || entry.kind === 'agent.blocked');
  return [
    `${PREFIX} ${entries.length} update${entries.length === 1 ? '' : 's'} in "${oneLine(session.name, 80)}":`,
    ...shown,
    `Read ${entries.length === 1 ? 'it' : 'them'}: runpane ${inInbox ? 'inbox' : 'sessions overview'} --session ${session.id} --json`,
    ...(stopWatching ? [STOP_WATCHING] : []),
  ].join('\n');
}

const STOP_WATCHING = 'Auto-continue Sessions is on: Pane types these updates here and starts your next turn, so don\'t run runpane watch for this Session.';

/** Told once to an orchestrator whose own watch is still running when the switch goes on. */
export function stopWatchingMessage(): string {
  return `${PREFIX} ${STOP_WATCHING} Stop the one you have running, then end your turn when nothing else needs you.`;
}

/** Told once when the switch goes off, with the watch that carries on from where Pane stopped. */
export function watchAgainMessage(sessionId: string, cursor: string): string {
  return `${PREFIX} Auto-continue Sessions is off: Pane no longer types updates here. Start your watch again as a background command that wakes you when it exits; it carries on from where Pane stopped: runpane watch --session ${sessionId} --as ${cursor} --until-event --json --kinds ${WATCH_KINDS}`;
}

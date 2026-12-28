import { boundary, type BoundarySchema } from '../../../shared/validation/boundaryDecoder';
import type { RunpaneWorkspaceEntry, RunpaneWorkspacePanelSummary } from '../../../shared/types/runpaneOrchestration';
const reportChoiceSchema = boundary.object({
  label: boundary.nonEmptyString,
  detail: boundary.optional(boundary.string),
  recommended: boundary.optional(boundary.boolean),
  short: boundary.optional(boundary.string),
  needsText: boundary.optional(boundary.boolean),
  image: boundary.optional(boundary.string),
});
/** What a report carries beyond its result, wherever a report is kept: a blocked one's buttons, a done one's `--keep`. */
export const agentReportOptionFields = {
  choices: boundary.optional(boundary.array(reportChoiceSchema)),
  questions: boundary.optional(boundary.array(boundary.object({
    title: boundary.string,
    choices: boundary.array(reportChoiceSchema),
    why: boundary.optional(boundary.string),
  }))),
  /** The question card's small text (--headline, --subhead), checked when the report is made. */
  compact: boundary.optional(boundary.object({ headline: boundary.optional(boundary.string), subhead: boundary.optional(boundary.string) })),
  /** The tab the person must act in (--act-in): its panel id, and its title when the report was made. */
  actIn: boundary.optional(boundary.object({ panel: boundary.nonEmptyString, label: boundary.nonEmptyString })),
  keep: boundary.optional(boundary.string),
};
/** A `runpane report` as the journal and overviews carry it. */
export const agentReportFields = {
  state: boundary.enumeration('ready', 'blocked', 'failed', 'done'),
  pr: boundary.optional(boundary.number),
  head: boundary.optional(boundary.string),
  summary: boundary.optional(boundary.string),
  summaryTruncated: boundary.optional(boundary.literal(true)),
  summaryPath: boundary.optional(boundary.string),
  question: boundary.optional(boundary.string),
  ...agentReportOptionFields,
  todo: boundary.optional(boundary.string),
  installId: boundary.optional(boundary.string),
  reportedAt: boundary.nonEmptyString,
};
const agentReportSchema = boundary.object(agentReportFields);
const workspaceEntryKindSchema = boundary.enumeration(
  'agent.ready',
  'agent.busy',
  'agent.blocked',
  'agent.unknown',
  'agent.idle',
  'pane.created',
  'pane.gone',
  'panel.exited',
  'panel.stopped',
  'panel.paused',
  'panel.unpaused',
  'pane.associated',
  'pane.detached',
  'pr.conflicted',
  'pr.checks',
  'pr.merged',
  'pr.closed',
  'pr.head',
  'pr.base_changed',
  'pr.base_deleted',
  'pr.review',
  'pr.comment',
  'pr.stopped',
  'github.unavailable',
  'github.recovered',
  'agent.report',
  'agent.progress',
  'agent.report.missing',
);
const agentStateSchema = boundary.enumeration('blocked', 'working', 'idle', 'unknown');
const workspacePanelSummarySchema: BoundarySchema<RunpaneWorkspacePanelSummary> = boundary.object({
  panelId: boundary.string,
  title: boundary.string,
  agentType: boundary.optional(boundary.string),
  agentState: boundary.optional(agentStateSchema),
  running: boundary.optional(boundary.boolean),
});
/** The journal keeps this bit across restarts and strips it from watch output. */
export type JournalEntry = RunpaneWorkspaceEntry & { reportedTurn?: boolean };

export const workspaceEntrySchema: BoundarySchema<JournalEntry> = boundary.object({
  gen: boundary.number,
  at: boundary.string,
  kind: workspaceEntryKindSchema,
  paneId: boundary.string,
  paneName: boundary.string,
  repoId: boundary.optional(boundary.number),
  repoName: boundary.optional(boundary.string),
  worktreePath: boundary.optional(boundary.string),
  panelId: boundary.optional(boundary.string),
  panelTitle: boundary.optional(boundary.string),
  agentType: boundary.optional(boundary.string),
  from: boundary.optional(agentStateSchema),
  to: boundary.optional(agentStateSchema),
  source: boundary.enumeration('agent', 'exit', 'session', 'github'),
  reason: boundary.optional(boundary.nullable(boundary.string)),
  settledMs: boundary.optional(boundary.number),
  worked: boundary.optional(boundary.literal(true)),
  idleMs: boundary.optional(boundary.number),
  idleCount: boundary.optional(boundary.number),
  heldInput: boundary.optional(boundary.string),
  heldInputPresent: boundary.optional(boundary.boolean),
  reportedTurn: boundary.optional(boundary.boolean),
  screenLines: boundary.optional(boundary.array(boundary.string)),
  lastOutput: boundary.optional(boundary.string),
  lastOutputSource: boundary.optional(boundary.enumeration('transcript', 'screen')),
  expectedSince: boundary.optional(boundary.string),
  machine: boundary.optional(boundary.object({ id: boundary.string, label: boundary.string, epoch: boundary.string, gen: boundary.number })),
  exitCode: boundary.optional(boundary.number),
  running: boundary.optional(boundary.boolean),
  baseline: boundary.optional(boundary.literal(true)),
  replay: boundary.optional(boundary.literal(true)),
  changedWhileAway: boundary.optional(boundary.boolean),
  sessionId: boundary.optional(boundary.string),
  sessionName: boundary.optional(boundary.string),
  pr: boundary.optional(boundary.object({ number: boundary.number, url: boundary.string, headOid: boundary.string })),
  base: boundary.optional(boundary.object({ from: boundary.string, to: boundary.string })),
  checks: boundary.optional(boundary.enumeration('passed', 'failed')),
  failingChecks: boundary.optional(boundary.array(boundary.string)),
  progress: boundary.optional(boundary.string),
  report: boundary.optional(agentReportSchema),
  panels: boundary.optional(boundary.array(workspacePanelSummarySchema)),
});

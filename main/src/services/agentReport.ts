import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import type { JsonObject, JsonValue } from '../../../shared/validation/boundaryDecoder';
import type { TerminalAgentReport, TerminalAgentReportState, ToolPanel } from '../../../shared/types/panels';
import type { NotifyChoice, NotifyCompact, NotifySubQuestion } from '../../../shared/types/notify';
import { agentReportOptionFields } from './workspaceJournalSchema';

/**
 * Worker reports (`runpane report`): a worker's structured hand-back of its
 * state, PR, head commit, summary, and question. The latest report per panel
 * lives in the panel's custom state (`agentReport`).
 */

export const AGENT_REPORT_STATES = ['ready', 'blocked', 'failed', 'done'] as const satisfies readonly TerminalAgentReportState[];
/** The panel keeps this much summary; the CLIs send one character more so an overflow still reads as truncated. */
export const MAX_AGENT_REPORT_SUMMARY_LENGTH = 16_000;
/** A summary nested deeper than this (objects and arrays) has no `data`, so every reader and CLI can decode it. */
export const MAX_AGENT_REPORT_DATA_DEPTH = 64;
/** An `agent.report` journal entry carries this much summary, so watch lines stay small. */
export const MAX_JOURNAL_REPORT_SUMMARY_LENGTH = 2_000;
const MAX_QUESTION_LENGTH = 2_000;
const MAX_SUMMARY_PATH_LENGTH = 4_096;
const MAX_KEEP_LENGTH = 500;
const TRUNCATION_MARKER = '\n[summary truncated]';
const HEAD_PATTERN = /^[0-9a-f]{7,40}$/u;

export interface AgentReportInput {
  state: TerminalAgentReportState;
  pr?: number;
  head?: string;
  summary?: string;
  summaryPath?: string;
  question?: string;
  choices?: NotifyChoice[];
  questions?: NotifySubQuestion[];
  /** The question card's small text: --headline, --subhead. */
  compact?: NotifyCompact;
  /** --act-in, resolved: the tab the person must act in and its title. */
  actIn?: { panel: string; label: string };
  /** --keep: why what the tab still runs was left running. */
  keep?: string;
  /** To-dos (D-408): the to-do this report is about, "T-14". */
  todo?: string;
}

const agentReportSchema = boundary.object({
  state: boundary.enumeration(...AGENT_REPORT_STATES),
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
});

/** Validates a report request and bounds its text; throws a message the CLI prints as is. */
/** Why a report that isn't blocked can't name a tab to act in. */
export const ACT_IN_NOT_BLOCKED = 'act-in goes only with state blocked: it is the tab the person must act in to answer its question';

export function normalizeAgentReport(input: AgentReportInput, reportedAt: string): TerminalAgentReport {
  if (!AGENT_REPORT_STATES.includes(input.state)) {
    throw new Error(`state must be one of: ${AGENT_REPORT_STATES.join(', ')}`);
  }
  if (input.pr !== undefined && (!Number.isInteger(input.pr) || input.pr <= 0)) {
    throw new Error('pr must be a positive integer');
  }
  const head = input.head?.trim().toLowerCase();
  if (head !== undefined && !HEAD_PATTERN.test(head)) {
    throw new Error('head must be a commit SHA of 7 to 40 hex characters');
  }
  const question = input.question?.trim();
  if (input.state === 'blocked' && !question) {
    throw new Error('A blocked report needs a question: pass --question "<what you need answered>"');
  }
  if (input.state !== 'blocked' && (input.choices !== undefined || input.questions !== undefined)) {
    throw new Error('choices and questions go only with state blocked: they are the buttons on its question card');
  }
  if (input.state !== 'blocked' && input.compact !== undefined) {
    throw new Error('headline and subhead go only with state blocked: they are the small text of its question card');
  }
  if (input.state !== 'blocked' && input.actIn !== undefined) {
    throw new Error(ACT_IN_NOT_BLOCKED);
  }
  const keep = input.keep?.trim();
  if (input.keep !== undefined && (!keep || keep.length > MAX_KEEP_LENGTH)) {
    throw new Error(`keep needs the reason what you left running stays up, in up to ${MAX_KEEP_LENGTH} characters`);
  }
  if (keep && input.state !== 'done') {
    throw new Error('keep goes only with state done: it is why what this tab still runs stays up after its work is finished');
  }
  const summaryPath = input.summaryPath?.trim();
  if (summaryPath !== undefined && summaryPath.length > MAX_SUMMARY_PATH_LENGTH) {
    throw new Error('summaryPath is too long');
  }

  const report: TerminalAgentReport = { state: input.state, reportedAt };
  if (input.pr !== undefined) report.pr = input.pr;
  if (head) report.head = head;
  const summary = input.summary?.trim();
  if (summary) {
    const bounded = boundSummary(summary, MAX_AGENT_REPORT_SUMMARY_LENGTH);
    report.summary = bounded.text;
    if (bounded.truncated) report.summaryTruncated = true;
  }
  if (summaryPath) report.summaryPath = summaryPath;
  if (question) report.question = question.length > MAX_QUESTION_LENGTH ? `${question.slice(0, MAX_QUESTION_LENGTH - 1)}…` : question;
  if (input.questions?.length) report.questions = input.questions;
  else if (input.choices?.length) report.choices = input.choices;
  if (input.compact && (input.compact.headline !== undefined || input.compact.subhead !== undefined)) report.compact = input.compact;
  if (input.actIn) report.actIn = input.actIn;
  if (keep) report.keep = keep;
  const todo = input.todo?.trim();
  if (todo) report.todo = todo;
  return report;
}

/** The report as an `agent.report` journal entry carries it: the same fields, with the summary cut shorter. */
export function journalAgentReport(report: TerminalAgentReport): TerminalAgentReport {
  if (!report.summary || report.summary.length <= MAX_JOURNAL_REPORT_SUMMARY_LENGTH) return { ...report };
  return { ...report, summary: boundSummary(report.summary, MAX_JOURNAL_REPORT_SUMMARY_LENGTH).text, summaryTruncated: true };
}

const panelReportSchema = boundary.object({ agentReport: agentReportSchema });

/** The panel's latest report, or undefined when it has none (or an unreadable one). */
export function readPanelAgentReport(panel: Pick<ToolPanel, 'state'> | undefined): TerminalAgentReport | undefined {
  return decodeOptionalBoundary(panel?.state?.customState, panelReportSchema)?.agentReport;
}

/**
 * The summary as a JSON object, returned exactly as the worker sent it, or
 * undefined when the summary is absent, truncated, not a JSON object, or
 * nested deeper than `MAX_AGENT_REPORT_DATA_DEPTH`.
 * Pane never reads or renames the fields inside it.
 */
export function agentReportData(report: TerminalAgentReport): JsonObject | undefined {
  if (!report.summary || report.summaryTruncated) return undefined;
  try {
    // The decoder itself fails cleanly past its own (deeper) limit; the cap here keeps data small enough for every CLI.
    const data = decodeOptionalBoundary(JSON.parse(report.summary), boundary.jsonObject);
    return data && !jsonDepthExceeds(data, MAX_AGENT_REPORT_DATA_DEPTH) ? data : undefined;
  } catch {
    // One worker's summary must never make the overview unreadable.
    return undefined;
  }
}

/** Counts nested objects and arrays without recursion. */
function jsonDepthExceeds(value: JsonValue, limit: number): boolean {
  const pending: Array<{ value: JsonValue; depth: number }> = [{ value, depth: 0 }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    if (!(next.value instanceof Object)) continue;
    const depth = next.depth + 1;
    if (depth > limit) return true;
    for (const child of Object.values(next.value)) pending.push({ value: child, depth });
  }
  return false;
}

interface BoundedSummary {
  text: string;
  truncated: boolean;
}

function boundSummary(text: string, limit: number): BoundedSummary {
  if (text.length <= limit) return { text, truncated: false };
  return { text: `${text.slice(0, limit - TRUNCATION_MARKER.length)}${TRUNCATION_MARKER}`, truncated: true };
}

import { boundary, type BoundarySchema } from './boundaryDecoder';
import type { ParsedArgs } from './commands';
import { invokeDaemon, routedOtherMachine } from './daemonClient';
import { getPanePanelId, getPaneSessionId } from './env';
import { describeFailure, RunpaneError } from './errors';

/** The wait passed --timeout; the command is still running. */
const EXIT_TIMED_OUT = 124;
/** Pane could not start the command, or lost it, so it has no status of its own. */
export const EXIT_NOT_RUN = 125;

const DEFAULT_OUTPUT_LINES = 200;
/** One wait call; the loop repeats it until the command ends or --timeout passes. */
const WAIT_SLICE_MS = 25_000;
/** How long Pane may stay out of reach (a restart) before its command counts as lost. A Pane that only stays quiet is waited for until --timeout. */
const LOST_PANE_MS = 5_000;
const RETRY_MS = 250;
/** How long past its own timeout a wait may take to answer, while --timeout is further away than that. */
const ANSWER_GRACE_MS = 2_000;
/** How long before --timeout Pane is asked to answer, so the output so far is back in time. */
const LAST_ANSWER_MS = 500;

/** How a `runpane run` tab's command stands. */
export interface PanelCommand {
  state: 'running' | 'exited' | 'stopped' | 'failed-to-start' | 'unknown';
  exitCode?: number;
  signal?: number;
  startedAt?: string;
  finishedAt?: string;
  reason?: string;
}

export const panelCommandSchema: BoundarySchema<PanelCommand> = boundary.object({
  state: boundary.enumeration('running', 'exited', 'stopped', 'failed-to-start', 'unknown'),
  exitCode: boundary.optional(boundary.number),
  signal: boundary.optional(boundary.number),
  startedAt: boundary.optional(boundary.string),
  finishedAt: boundary.optional(boundary.string),
  reason: boundary.optional(boundary.string),
});

const startedSchema = boundary.object({
  paneId: boundary.string,
  panelId: boundary.string,
  title: boundary.string,
  command: panelCommandSchema,
  nextCommand: boundary.string,
});
const waitSchema = boundary.object({
  command: panelCommandSchema,
  output: boundary.optional(boundary.object({ text: boundary.string, hasMore: boundary.boolean })),
  nextCommand: boundary.optional(boundary.string),
});

/** Where a run stands: its state, the output that came with it, and Pane's next step. */
interface RunProgress {
  command: PanelCommand;
  timedOut?: boolean;
  output?: { text: string; hasMore: boolean };
  nextCommand?: string;
}

interface RunResult extends Omit<PanelCommand, 'state'> {
  ok: boolean;
  paneId: string;
  panelId: string;
  title: string;
  command: string;
  outcome: PanelCommand['state'] | 'timeout';
  output?: string;
  outputTruncated?: boolean;
  nextCommand?: string;
}

/** Runs a command in its own tab. With --wait, exits with the command's own status. */
export async function runCommandInTab(parsed: ParsedArgs): Promise<number> {
  const line = parsed.execCommand?.join(' ') ?? '';
  if (!line.trim()) {
    throw new RunpaneError('ERR_RUNPANE_RUN_NO_COMMAND', 'runpane run needs a command. Nothing was run.', 'Put the command after --, for example: runpane run --wait -- pnpm test');
  }
  const paneId = parsed.paneId ?? callingPane();
  const started = await invokeDaemon('runpane:panels:run', [{
    paneId,
    command: line,
    title: parsed.title,
    focus: parsed.focus === true ? true : undefined,
    source: parsed.source,
    callerPanelId: getPanePanelId(),
  }], startedSchema, { paneDir: parsed.paneDir });

  const tab = { paneId: started.paneId, panelId: started.panelId, title: started.title };
  let progress: RunProgress = started;
  if (parsed.waitForResult && started.command.state !== 'failed-to-start') {
    if (!parsed.json) console.error(`Running in tab "${tab.title}" (${tab.panelId}).`);
    progress = await waitForEnd(parsed, tab.panelId, started);
  }

  const { state, ...ending } = progress.command;
  const result: RunResult = {
    ok: parsed.waitForResult ? state === 'exited' && ending.exitCode === 0 : state !== 'failed-to-start',
    ...tab,
    command: line,
    outcome: progress.timedOut ? 'timeout' : state,
    ...ending,
    output: progress.output?.text,
    outputTruncated: progress.output?.hasMore,
    nextCommand: progress.nextCommand,
  };
  if (parsed.json) console.log(JSON.stringify(result, null, 2));
  else printRunResult(result, parsed);
  return exitCodeOf(result, parsed);
}

/** This terminal's own Pane. Its id means nothing on another machine. */
function callingPane(): string {
  const machine = routedOtherMachine();
  const paneId = machine ? undefined : getPaneSessionId();
  if (paneId) return paneId;
  throw new RunpaneError(
    'ERR_RUNPANE_RUN_NO_PANE',
    machine ? `runpane run on ${machine} needs the Pane to run in. Nothing was run.` : 'runpane run needs a Pane to run in, and this terminal is not in one. Nothing was run.',
    'Pass --pane <pane-id>; see the ids with `runpane panes list`.',
  );
}

/**
 * Waits for this run of the command to end, through a Pane restart, until --timeout passes. Its
 * output comes in the same answer, so it is never another run's. However the wait ends, it keeps
 * the last output Pane sent.
 */
async function waitForEnd(parsed: ParsedArgs, panelId: string, started: RunProgress): Promise<RunProgress> {
  const deadline = parsed.waitTimeoutMs ? Date.now() + parsed.waitTimeoutMs : Infinity;
  const { startedAt } = started.command;
  let progress = started;
  let lostSince: number | undefined;
  const lost = (state: 'stopped' | 'unknown', reason: string): RunProgress => ({ command: { ...progress.command, state, reason }, output: progress.output });
  for (;;) {
    // One deadline for every call. Close to it the calls get shorter, and each brings back the output so far.
    const leftMs = Math.max(1, deadline - Date.now());
    const timeoutMs = Math.max(1, Math.floor(Math.min(WAIT_SLICE_MS, leftMs - Math.min(LAST_ANSWER_MS, leftMs / 2))));
    const callMs = Math.min(leftMs, timeoutMs + ANSWER_GRACE_MS);
    const askedAt = Date.now();
    try {
      progress = await invokeDaemon('runpane:panels:wait', [{ panelId, condition: 'exit', timeoutMs, startedAt, outputLimit: parsed.limit ?? DEFAULT_OUTPUT_LINES }], waitSchema, {
        paneDir: parsed.paneDir,
        timeoutMs: callMs,
        oneDeadline: deadline !== Infinity,
      });
      lostSince = undefined;
    } catch (error) {
      if (describeFailure(error).code === 'ERR_RUNPANE_PANEL_NOT_FOUND') {
        return lost('stopped', 'Pane stopped it when its tab was closed.');
      }
      const now = Date.now();
      // A call that used up its time says Pane is quiet, not gone. Timers can fire a few ms early.
      const quiet = now - askedAt >= callMs - 5;
      if (quiet && deadline !== Infinity) lostSince = undefined;
      else lostSince ??= now;
      if (now < deadline) {
        if (lostSince !== undefined && now - lostSince >= LOST_PANE_MS) {
          return lost('unknown', 'Pane quit or stopped answering, so how it ended is unknown.');
        }
        await new Promise(resolve => setTimeout(resolve, Math.min(RETRY_MS, deadline - now)));
        continue;
      }
    }
    if (progress.command.state !== 'running') return progress;
    if (Date.now() >= deadline) return { ...progress, timedOut: true };
  }
}

function exitCodeOf(result: RunResult, parsed: ParsedArgs): number {
  if (result.outcome === 'timeout') return EXIT_TIMED_OUT;
  if (!parsed.waitForResult) return result.ok ? 0 : EXIT_NOT_RUN;
  return result.outcome === 'exited' ? result.exitCode ?? EXIT_NOT_RUN : EXIT_NOT_RUN;
}

/** The command's output goes to stdout; what runpane says about it goes to stderr. */
function printRunResult(result: RunResult, parsed: ParsedArgs): void {
  if (!parsed.waitForResult && result.ok) {
    console.log(`Started in tab "${result.title}" (${result.panelId}).\nNext: ${result.nextCommand}`);
    return;
  }
  if (result.output) process.stdout.write(result.output.endsWith('\n') ? result.output : `${result.output}\n`);
  if (result.outputTruncated) console.error(`(earlier output not shown; raise --limit above ${parsed.limit ?? DEFAULT_OUTPUT_LINES}, or read the tab with runpane panels output)`);
  if (result.outcome === 'timeout') console.error(`Stopped waiting; the command is still running in tab "${result.title}".\nNext: ${result.nextCommand}`);
  else if (result.outcome === 'failed-to-start') console.error(`Pane could not start the command. ${result.reason ?? ''}`.trim());
  else if (result.outcome !== 'exited') console.error(`The command has no exit status. ${result.reason ?? ''}`.trim());
}

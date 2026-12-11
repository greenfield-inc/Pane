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
/** How long Pane may stay out of reach (a restart) before its command counts as lost. */
const LOST_PANE_MS = 5_000;
const RETRY_MS = 250;

/** How a `runpane run` tab's command stands. */
export interface PanelCommand {
  line: string;
  state: 'running' | 'exited' | 'stopped' | 'failed-to-start' | 'unknown';
  exitCode?: number;
  signal?: number;
  startedAt?: string;
  finishedAt?: string;
  reason?: string;
}

export const panelCommandSchema: BoundarySchema<PanelCommand> = boundary.object({
  line: boundary.string,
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
const waitSchema = boundary.object({ command: boundary.optional(panelCommandSchema) });
const outputSchema = boundary.object({ hasMore: boundary.boolean, text: boundary.string });

interface RunResult extends Omit<PanelCommand, 'line' | 'state'> {
  ok: boolean;
  paneId: string;
  panelId: string;
  title: string;
  command: string;
  outcome: PanelCommand['state'] | 'timeout';
  output?: string;
  outputTruncated?: boolean;
  nextCommand: string;
}

/** Runs a command in its own tab. With --wait, exits with the command's own status. */
export async function runCommandInTab(parsed: ParsedArgs): Promise<number> {
  const line = parsed.execCommand?.join(' ').trim();
  if (!line) {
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
  let command = started.command;
  let timedOut = false;
  if (parsed.waitForResult && command.state === 'running') {
    if (!parsed.json) console.error(`Running in tab "${tab.title}" (${tab.panelId}).`);
    ({ command, timedOut } = await waitForEnd(parsed, tab.panelId, command));
  }
  const output = parsed.waitForResult ? await readOutput(parsed, tab.panelId) : undefined;

  const { line: ranLine, state, ...ending } = command;
  const result: RunResult = {
    ok: parsed.waitForResult ? state === 'exited' && command.exitCode === 0 : state !== 'failed-to-start',
    ...tab,
    command: ranLine,
    outcome: timedOut ? 'timeout' : state,
    ...ending,
    output: output?.text,
    outputTruncated: output?.hasMore,
    nextCommand: state === 'running' ? `runpane panels wait --panel ${tab.panelId} --for exit` : `runpane panels output --panel ${tab.panelId}`,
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

/** Waits for the command to end, through a Pane restart, until --timeout passes. */
async function waitForEnd(parsed: ParsedArgs, panelId: string, started: PanelCommand): Promise<{ command: PanelCommand; timedOut: boolean }> {
  const deadline = parsed.waitTimeoutMs ? Date.now() + parsed.waitTimeoutMs : Infinity;
  let command = started;
  let lostSince: number | undefined;
  for (;;) {
    const timeoutMs = Math.max(1, Math.min(WAIT_SLICE_MS, deadline - Date.now()));
    try {
      const answer = await invokeDaemon('runpane:panels:wait', [{ panelId, condition: 'exit', timeoutMs }], waitSchema, {
        paneDir: parsed.paneDir,
        timeoutMs: timeoutMs + 5_000,
      });
      lostSince = undefined;
      command = answer.command ?? command;
    } catch (error) {
      const failure = describeFailure(error);
      if (failure.code === 'ERR_RUNPANE_PANEL_NOT_FOUND') {
        return { command: { ...command, state: 'stopped', reason: 'Pane stopped it when its tab was closed.' }, timedOut: false };
      }
      lostSince ??= Date.now();
      if (Date.now() - lostSince >= LOST_PANE_MS) {
        return { command: { ...command, state: 'unknown', reason: `Pane quit or stopped answering, so how it ended is unknown. ${failure.message}` }, timedOut: false };
      }
      await new Promise(resolve => setTimeout(resolve, RETRY_MS));
      continue;
    }
    if (command.state !== 'running') return { command, timedOut: false };
    if (Date.now() >= deadline) return { command, timedOut: true };
  }
}

/** The tab's text, or nothing once the tab or Pane is gone. */
async function readOutput(parsed: ParsedArgs, panelId: string): Promise<{ text: string; hasMore: boolean } | undefined> {
  try {
    return await invokeDaemon('runpane:panels:output', [{ panelId, limit: parsed.limit ?? DEFAULT_OUTPUT_LINES }], outputSchema, { paneDir: parsed.paneDir });
  } catch {
    return undefined;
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

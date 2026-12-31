import { boundary, type BoundarySchema } from './boundaryDecoder';
import type { ParsedArgs } from './commands';
import { callersProjectLimit, invokeDaemon, routeDaemonCallsTo, routedOtherMachine } from './daemonClient';
import { getPanePanelId } from './env';
import { describeFailure, RunpaneError, type RunpaneFailure } from './errors';
import { buildToolSpec, readInputSource, readWorkers, remoteAssociationResultSchema, requireWorkersSession } from './localControl';
import { findMachine, workspaceTarget } from './workspace';

/** `runpane start` and `runpane send`: a Session's workers, started and messaged by name. */

const failureSchema = boundary.optional(boundary.object({ code: boundary.string, message: boundary.string, next: boundary.string }));
/** `note`: what a worker of this Session is told after its brief. */
const namedSchema = boundary.object({ name: boundary.string, problem: failureSchema, note: boundary.optional(boundary.string) });

interface StartResult {
  ok: boolean;
  name: string;
  paneId: string;
  panelId?: string;
  branch: string;
  worktreePath?: string;
  reused?: string;
  warnings: string[];
  machine?: string;
  error?: RunpaneFailure;
}
const startResultSchema: BoundarySchema<StartResult> = boundary.object({
  ok: boundary.boolean, name: boundary.string, paneId: boundary.string, panelId: boundary.optional(boundary.string), branch: boundary.string,
  worktreePath: boundary.optional(boundary.string), reused: boundary.optional(boundary.string),
  warnings: boundary.array(boundary.string), error: failureSchema,
});
const sendResultSchema = boundary.object({
  ok: boundary.boolean, delivered: boundary.boolean, restarted: boundary.boolean,
  delivery: boundary.optional(boundary.object({ state: boundary.string, evidence: boundary.string, message: boundary.optional(boundary.string) })),
  messageId: boundary.optional(boundary.string), screen: boundary.optional(boundary.string), error: failureSchema,
});

/** A worktree's setup can take minutes; Pane's own limit for it is ten. */
const START_TIMEOUT_MS = 600_000;
/** Past the worktree: the agent getting ready, its brief confirmed, and the cleanup when it ends at once. */
const START_MARGIN_MS = 240_000;
const SEND_TIMEOUT_MS = 150_000;

function invalid(message: string, next: string): RunpaneError {
  return new RunpaneError('ERR_RUNPANE_INVALID_ARGUMENT', message, next);
}

export async function runStart(parsed: ParsedArgs, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const usage = 'runpane start <name> --profile <profile> --repo <repo> --branch <branch> --brief <file>';
  const [name, ...extra] = parsed.messageArgs ?? [];
  const { repo, branch, switchProfile: profile, initialInputFile: brief } = parsed;
  if (!name || extra.length > 0 || !repo || !branch || !brief) throw invalid('runpane start needs one worker name, --repo, --branch and --brief. Nothing was started.', `Run ${usage}.`);
  if ([profile, parsed.toolCommand ?? parsed.agent].filter(Boolean).length !== 1) throw invalid('runpane start needs either --profile, or --agent or --tool-command. Nothing was started.', `Run ${usage}.`);
  if (profile && !/^[\w.:/-]+$/.test(profile)) throw invalid(`"${profile}" is not a profile. Nothing was started.`, 'Pass its name, such as greenfield/builder.');
  const sessionId = requireWorkersSession(parsed, env);
  const tool = await buildToolSpec({ ...parsed, toolCommand: profile ? `agent-farm run ${profile}` : parsed.toolCommand, title: name, asFilePointer: true }, 'start');

  // The Session and its names are on this computer, also when the worker runs on another (`runpane workspace <machine> start`).
  const here = { paneDir: parsed.paneDir, thisMachine: true };
  const { note } = await invokeDaemon('runpane:sessions:name-worker', [{ sessionId, name }], namedSchema, here);
  if (note) tool.initialInput = `${tool.initialInput?.trimEnd() ?? ''}\n\n${note}\n`;
  const machine = routedOtherMachine() ?? undefined;
  const timeoutMs = parsed.timeoutMs ?? START_TIMEOUT_MS;
  const result = await invokeDaemon('runpane:workers:start', [{
    name, repo, branch, baseBranch: parsed.baseBranch, tool, associateSession: machine ? undefined : sessionId, callerPanelId: getPanePanelId(), timeoutMs,
    projectLimit: machine && await callersProjectLimit(parsed.paneDir),
  }], startResultSchema, { paneDir: parsed.paneDir, timeoutMs: timeoutMs + START_MARGIN_MS });

  if (machine) {
    result.machine = machine;
    try {
      const joined = await invokeDaemon('runpane:sessions:associate-remote', [{ selector: { sessionId }, machine, paneId: result.paneId, name }], remoteAssociationResultSchema, here);
      result.machine = joined.machine.label;
      if (joined.warning) result.warnings.push(joined.warning.message);
      if (result.panelId) {
        const named = await invokeDaemon('runpane:sessions:name-worker', [{ sessionId, name, panelId: result.panelId }], namedSchema, here);
        result.name = named.name;
        if (named.problem) Object.assign(result, { ok: false, error: result.error ?? named.problem });
      }
    } catch (error) {
      const failure = describeFailure(error);
      result.ok = false;
      result.error = { ...failure, message: `${name} runs on ${machine} but could not be added to the Session: ${failure.message}` };
    }
  }

  if (parsed.json) console.log(JSON.stringify(result, null, 2));
  else if (result.ok) console.log(`Started ${name} on ${branch}${machine ? ` (${machine})` : ''}${result.reused ? `, in the ${result.reused} it already had` : ''}.`);
  report(result.error, result.warnings, parsed.json);
  return result.ok ? 0 : 1;
}

export async function runSend(parsed: ParsedArgs, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const [name, ...words] = parsed.messageArgs ?? [];
  const usage = 'runpane send <name> "<message>"';
  if (!name) throw invalid('runpane send needs the worker\'s name. Nothing was sent.', `Run ${usage}.`);
  if (words.length > 0 && parsed.panelInputFile) throw invalid('Pass the message as text or with --input-file, not both. Nothing was sent.', `Run ${usage}.`);
  const input = parsed.panelInputFile ? readInputSource(parsed.panelInputFile) : words.join(' ');
  if (!input.trim()) throw invalid('The message is empty. Nothing was sent.', `Run ${usage}, or pass --input-file <path>.`);

  const { session, workers } = await readWorkers(parsed, requireWorkersSession(parsed, env));
  const worker = workers.find(candidate => candidate.name === name);
  if (!worker) {
    throw new RunpaneError('ERR_WORKER_NOT_FOUND', `${session.name} has no worker named ${name}. Nothing was sent.`,
      workers.length > 0 ? `Its workers: ${workers.map(candidate => candidate.name).join(', ')}.` : 'It has no workers; start one with runpane start.');
  }
  const { machine, paneId, panelId } = worker;
  const send = () => invokeDaemon('runpane:workers:send', [{ panelId, input, expectReply: parsed.expectReply === true }], sendResultSchema, { paneDir: parsed.paneDir, timeoutMs: SEND_TIMEOUT_MS });
  const sent = machine ? await onMachine(parsed, machine, send) : await send();

  if (parsed.json) console.log(JSON.stringify({ ...sent, name, machine, paneId, panelId }, null, 2));
  else if (sent.ok) console.log(`Delivered to ${name}${sent.restarted ? ', restarted first' : ''}${sent.delivery?.state === 'queued' ? '; it reads this when its turn ends' : ''}.`);
  else if (sent.screen) console.error(`${sent.screen}\n`);
  report(sent.error, [], parsed.json);
  return sent.ok ? 0 : 1;
}

/** Runs one daemon call on the linked computer a worker lives on, over the link `runpane workspace` uses. */
async function onMachine<T>(parsed: ParsedArgs, label: string, call: () => Promise<T>): Promise<T> {
  const machine = await findMachine(label, parsed.paneDir);
  routeDaemonCallsTo(workspaceTarget(machine));
  try {
    return await call();
  } finally {
    routeDaemonCallsTo(null);
  }
}

function report(error: RunpaneFailure | undefined, warnings: readonly string[], json: boolean): void {
  for (const warning of warnings) console.error(`Warning: ${warning}`);
  if (error && !json) console.error(error.next ? `${error.message}\nNext: ${error.next}` : error.message);
}

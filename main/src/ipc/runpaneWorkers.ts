import type { AppServices } from './types';
import type { Project } from '../database/models';
import type { PaneCommandRegistry, PaneCommandValue } from '../daemon/commandRegistry';
import type { CommandRunner } from '../utils/commandRunner';
import type { WorkerStatus } from '../../../shared/types/orchestrationSession';
import type { RunpaneDelivery, RunpaneToolSpec } from '../../../shared/types/runpaneOrchestration';
import type { TerminalPausedMark } from '../../../shared/types/panels';
import type { ProjectLimit } from '../../../shared/types/sessionGroups';
import { PaneError, reasonOf } from '../../../shared/paneError';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { explainPaneAgentFarmLaunch } from '../services/agentFarm/bundledAgentFarm';
import { profilesOn } from '../services/agentFarm/profilesFeature';
import { snapshotLocation } from '../services/agentFarm/sessionSnapshot';
import { tokenizeShellCommand, type CliAgentType } from '../services/agents/agentIdentity';
import { sessionWorkspacePath } from '../services/sessionWorkspace';
import { requestedBranchExists } from '../services/worktreeManager';
import { getAppDirectory } from '../utils/appDirectory';
import { withLock } from '../utils/mutex';
import { PathResolver } from '../utils/pathResolver';

/**
 * `runpane start` and `runpane send`: a worker started, or messaged, in one call. Both go through the
 * commands that already create Panes and tabs, resume them and submit to them; what is here is only the
 * order, the checks before, and the cleanup after.
 */

/** What these commands share with the ones in runpane.ts. */
export interface WorkerCommandHost {
  services: AppServices;
  commands: Pick<PaneCommandRegistry, 'invoke'>;
  /** The worktree that has the branch checked out, and the Pane on it. */
  branchPlace(repo: Project, branch: string): Promise<{ worktreePath: string; pane?: { id: string; name: string } } | undefined>;
  /** Refuses a worker in a Pane its Session doesn't have, in a project outside the Session's group (groupProjects.ts). */
  checkProject(request: WorkerStartRequest, repo: Project, paneId: string): Promise<void>;
  /** Refuses a worker whose tab would be refused for its account (terminalPanelManager.ts). */
  checkAccount(request: WorkerStartRequest, repo: Project, paneId?: string): Promise<void>;
  /** The agent a terminal tab runs. */
  agentOf(panelId: string): CliAgentType | undefined;
  composerFor(panelId: string): 'empty' | 'holds' | 'other';
  pausedMark(panelId: string): TerminalPausedMark | undefined;
  /** The Pane's terminal and chat tabs. */
  tabsIn(paneId: string): string[];
  submitOnlyToAgent<T>(panelId: string, submit: () => Promise<T>, wanted?: () => boolean): Promise<T>;
}

export interface WorkerStartRequest {
  name: string;
  branch: string;
  baseBranch?: string;
  tool: RunpaneToolSpec;
  /** The launch command `tool` stands for. */
  command: string;
  /** Joined by the worker's Pane; absent when the Session is on the computer that asked. */
  associateSession?: string;
  callerPanelId?: string;
  /** From another computer: as `RunpanePaneCreateRequest.projectLimit`. */
  projectLimit?: ProjectLimit;
  timeoutMs?: number;
}

interface WorkerProblem { code: string; message: string; next: string }

export interface WorkerStartResult {
  ok: boolean;
  name: string;
  paneId: string;
  panelId?: string;
  branch: string;
  worktreePath?: string;
  /** What the branch already had, which this call used instead of making it. */
  reused?: 'pane' | 'worktree' | 'branch';
  warnings: string[];
  /** Why the worker, which is kept, has not begun. */
  error?: WorkerProblem;
}

export interface WorkerSendResult {
  ok: boolean;
  delivered: boolean;
  /** The agent had ended, and was started again first. */
  restarted: boolean;
  delivery?: RunpaneDelivery;
  messageId?: string;
  /** What the worker shows, when the message was refused or not confirmed. */
  screen?: string;
  error?: WorkerProblem;
}

const START_TIMEOUT_MS = 600_000;
const READY_TIMEOUT_MS = 60_000;
const LAUNCH_SETTLE_MS = 12_000;
const GITHUB_TIMEOUT_MS = 20_000;
const SCREEN_LINES = 30;

const messageSchema = boundary.optional(boundary.object({ message: boundary.string }));
const readinessSchema = boundary.optional(boundary.object({
  ok: boundary.boolean,
  blocked: messageSchema,
  reason: boundary.optional(boundary.object({ code: boundary.string, message: boundary.string })),
}));
const createdSchema = boundary.object({
  paneId: boundary.optional(boundary.string),
  panelId: boundary.optional(boundary.string),
  worktreePath: boundary.optional(boundary.string),
  error: boundary.optional(boundary.object({ code: boundary.optional(boundary.string), message: boundary.string })),
  setupPending: messageSchema,
  readiness: readinessSchema,
  initialInput: boundary.optional(boundary.object({
    submitted: boundary.boolean,
    verifiedSubmitted: boundary.optional(boundary.boolean),
    verification: boundary.optional(boundary.string),
    error: messageSchema,
    blocked: messageSchema,
  })),
  association: boundary.optional(boundary.object({ ok: boundary.boolean, error: boundary.optional(boundary.string) })),
  base: boundary.optional(boundary.object({ commit: boundary.optional(boundary.string), notice: boundary.optional(boundary.string) })),
});
const createdItemsSchema = boundary.object({ items: boundary.array(createdSchema) });
const resumedSchema = boundary.object({ ok: boundary.boolean, action: boundary.string, readiness: readinessSchema });
const submittedSchema = boundary.object({
  ok: boundary.boolean,
  verifiedSubmitted: boundary.optional(boundary.boolean),
  blocked: messageSchema,
  messageId: boundary.optional(boundary.string),
  delivery: boundary.optional(boundary.object({
    state: boundary.enumeration('taken', 'queued', 'in-composer', 'unknown'),
    evidence: boundary.enumeration('transcript', 'screen', 'argv', 'acp-receipt'),
    message: boundary.optional(boundary.string),
  })),
});
const archivedSchema = boundary.object({
  ok: boundary.boolean,
  blocked: boundary.optional(boundary.object({ code: boundary.string, message: boundary.string })),
});
type Created = ReturnType<typeof createdSchema.decode>;

/** What a start made, and so may undo. */
interface Made {
  sessionId?: string;
  /** The Pane is in the Session only because of this call. */
  joined: boolean;
  /** The branch's tip before the start, when it existed. */
  tip?: string;
  /** The tabs its Pane had before the start. */
  tabs?: string[];
}

export async function startWorker(host: WorkerCommandHost, repo: Project, request: WorkerStartRequest): Promise<WorkerStartResult> {
  const { services, commands } = host;
  const context = services.sessionManager.getProjectContextByProjectId(repo.id);
  if (!context) throw new Error(`Project context is unavailable for ${repo.name}`);
  const run = context.commandRunner;
  const { name, branch, associateSession, callerPanelId, projectLimit } = request;
  const branchExists = await requestedBranchExists(repo.path, branch, run);
  const session = associateSession ? await services.orchestrationSessionManager?.get({ sessionId: associateSession }) : undefined;
  await checkLaunch(request.command, repo, run, session?.agentFarmSnapshot && snapshotLocation(sessionWorkspacePath(session.id), session.agentFarmSnapshot));
  const warnings = await refuseOthersBranch(repo, branch, run);

  const place = await host.branchPlace(repo, branch);
  // Before the Pane joins the Session, after which its new tabs are allowed.
  if (place?.pane) await host.checkProject(request, repo, place.pane.id);
  await host.checkAccount(request, repo, place?.pane?.id);
  const common = { waitReady: true, readyTimeoutMs: READY_TIMEOUT_MS, noFocus: true, source: 'agent' as const, callerPanelId };
  const made: Made = { sessionId: associateSession, joined: associateSession !== undefined };
  let created: Created;
  let reused: WorkerStartResult['reused'];
  if (place?.pane) {
    reused = 'pane';
    made.tabs = host.tabsIn(place.pane.id);
    made.joined = associateSession !== undefined && await joinSession(services, associateSession, place.pane.id);
    try {
      created = decodeBoundary(await commands.invoke('runpane:panels:create', [{ ...common, paneId: place.pane.id, type: 'terminal', tool: request.tool }]), createdSchema);
    } catch (error) {
      if (made.joined) await services.orchestrationSessionManager?.detach({ sessionId: associateSession }, place.pane.id);
      throw error;
    }
  } else {
    const shared = { ...common, repo: { id: repo.id }, associateSession, noAssociate: associateSession ? undefined : true, projectLimit };
    if (place) {
      if (place.worktreePath === repo.path) {
        throw new PaneError('ERR_WORKER_BRANCH_IN_USE', `Branch ${branch} is checked out in the repository's own folder, not in a worktree. Nothing was started.`, 'Start the worker on another --branch, or switch that folder to another branch first.');
      }
      reused = 'worktree';
      ({ items: [created] } = decodeBoundary(await commands.invoke('runpane:panes:adopt', [{
        ...shared, panes: [{ path: place.worktreePath, name, baseBranch: request.baseBranch, pinned: false, launch: true, tool: request.tool }],
      }]), createdItemsSchema));
    } else {
      if (branchExists) {
        reused = 'branch';
        made.tip = await tipOf(repo, branch, run);
      }
      const onOrigin = !branchExists && await isOnOrigin(repo, branch, run);
      if (onOrigin) reused = 'branch';
      ({ items: [created] } = decodeBoundary(await commands.invoke('runpane:panes:create', [{
        ...shared, waitSetup: true, timeoutMs: request.timeoutMs ?? START_TIMEOUT_MS,
        panes: [{ name, branch, existingBranch: branchExists || undefined, baseBranch: onOrigin ? `origin/${branch}` : request.baseBranch, pinned: false, tool: request.tool }],
      }]), createdItemsSchema));
    }
  }

  const { paneId, panelId, readiness, initialInput } = created;
  if (!paneId) {
    throw new PaneError('ERR_WORKER_NOT_STARTED', created.error?.message ?? 'Pane did not say what it created.', created.error?.code === 'ERR_PANE_CREATE_TIMEOUT'
      ? 'Look for it with `runpane panes list --json`. Do not start it again unless `lateCreations` there says it failed, or it is in neither list.'
      : 'Fix what it says, then start the worker again.');
  }
  if (created.base?.notice) warnings.push(created.base.notice);
  if (created.association?.error) warnings.push(created.association.error);
  const result: WorkerStartResult = { ok: false, name, paneId, panelId, branch, worktreePath: created.worktreePath ?? place?.worktreePath, reused, warnings };
  if (created.setupPending) {
    result.error = { code: 'ERR_WORKER_SETUP_RUNNING', message: `${name} has not started yet: its worktree is still being set up. It starts, with its brief, when that is done.`, next: 'Check on it with runpane workers. Do not start it again.' };
    return result;
  }

  let status = panelId ? await workerStatus(services, paneId, panelId) : undefined;
  // Pane calls a launch starting for its first moments, in which the agent may still end.
  for (const until = Date.now() + LAUNCH_SETTLE_MS; panelId && status?.state === 'starting' && Date.now() < until;) {
    await new Promise(resolve => setTimeout(resolve, 250));
    status = await workerStatus(services, paneId, panelId);
  }
  if (!panelId || status?.state === 'exited' || readiness?.reason?.code === 'command-exited') {
    const said = panelId ? await screenOf(commands, panelId) : created.error?.message ?? '';
    const kept = await undoStart(host, repo, branch, run, created, reused, made);
    throw new PaneError('ERR_WORKER_DIED',
      `${panelId ? `${name}'s agent ended before it began` : `${name} could not be started`}. ${kept?.message ?? 'What this call made was removed.'}${said ? ` It showed:\n${said}` : ''}`,
      kept && !kept.inUse ? `Look at it in Pane, then archive it with \`runpane panes archive --pane ${paneId}\`.` : 'Fix what it showed, then start the worker again.');
  }

  const named = associateSession ? await services.orchestrationSessionManager?.nameWorker({ sessionId: associateSession }, name, panelId) : undefined;
  if (named) result.name = named.name;
  const delivered = initialInput?.verifiedSubmitted === true || (initialInput?.verification === 'unverifiable' && initialInput.submitted);
  if (delivered && status?.state !== 'usage-limit') return { ...result, ok: !named?.problem, error: named?.problem };
  const why = status?.state === 'usage-limit' ? status.detail : (initialInput?.error ?? initialInput?.blocked)?.message ?? readiness?.reason?.message;
  result.error = {
    code: 'ERR_WORKER_NOT_BEGUN',
    message: `${result.name} is running but has not begun its brief${why ? `: ${why}` : '.'}`,
    next: `See it with \`runpane panels screen --panel ${panelId}\`. The worker is kept: do not start it again.`,
  };
  return result;
}

export async function sendToWorker(host: WorkerCommandHost, panelId: string, paneId: string, input: string, expectReply: boolean): Promise<WorkerSendResult> {
  const { services, commands } = host;
  return withLock(`worker-send-${panelId}`, async () => {
    const refused = async (code: string, message: string, next: string, restarted = false): Promise<WorkerSendResult> => (
      { ok: false, delivered: false, restarted, screen: await screenOf(commands, panelId), error: { code, message, next } });
    const look = `See it with \`runpane panels screen --panel ${panelId}\`.`;
    const atPrompt = (restarted = false) => refused('ERR_WORKER_WAITING', 'The worker is waiting on a prompt, so nothing was sent.',
      `Answer it with \`runpane panels input --panel ${panelId} --keys <keys> --yes\`, then send again.`, restarted);

    // Auto-pause only saves memory, so a message wakes that worker; a moving one is refused by the resume.
    if (host.pausedMark(panelId)?.by === 'manual') {
      return refused('ERR_WORKER_PAUSED', 'The person paused this worker, so nothing was sent.', `It stays stopped until \`runpane panels resume --panel ${panelId} --yes\`. Send again after that.`);
    }
    const { state, detail } = await workerStatus(services, paneId, panelId) ?? { state: 'unknown' as const };
    if (state === 'waiting') return atPrompt();
    if (state === 'usage-limit') {
      return refused('ERR_WORKER_USAGE_LIMIT', `The worker is at its usage limit, so nothing was sent${detail ? `: ${detail}` : '.'}`,
        `Once the limit has reset, close its menu if one is open (\`runpane panels input --panel ${panelId} --keys escape --yes\`), then use \`runpane panels submit --panel ${panelId} --text <message> --yes\`.`);
    }
    if (state === 'starting') return refused('ERR_WORKER_STARTING', 'The worker is still starting, so nothing was sent.', 'Send again once runpane workers says it is busy or idle.');
    if (state === 'unknown') return refused('ERR_WORKER_UNKNOWN', `Pane can't tell whether the worker's agent is running, so nothing was sent${detail ? `: ${detail}` : '.'}`, look);

    let restarted = false;
    // Done says nothing of whether its agent still runs; resuming one that does changes nothing.
    if (state === 'exited' || state === 'done') {
      const resumed = decodeBoundary(await commands.invoke('runpane:panels:resume', [{ panelId, waitReady: true, readyTimeoutMs: READY_TIMEOUT_MS }]), resumedSchema);
      restarted = resumed.action === 'resumed';
      if (resumed.readiness?.blocked) return atPrompt(restarted);
      if (!resumed.ok) return refused('ERR_WORKER_NOT_RESTARTED', `The worker's agent had ended and did not come back, so nothing was sent${resumed.readiness?.reason ? `: ${resumed.readiness.reason.message}` : '.'}`, look, restarted);
    }

    // One that still owes the report for its brief adds this to that work; Pane refuses to expect a second.
    const expectReport = expectReply && !services.expectedReportTracker?.expectation(panelId);
    const submit = () => commands.invoke('runpane:panels:submit', [{ panelId, input, expectReport, expectReply }]);
    const agent = host.agentOf(panelId);
    const hasComposer = agent === 'claude' || agent === 'codex';
    if (hasComposer && host.composerFor(panelId) !== 'empty') return refused('ERR_WORKER_INPUT_IN_USE', 'The worker\'s input box holds text nobody sent, or is not on screen, so nothing was sent.', look, restarted);
    let answer: PaneCommandValue;
    try {
      answer = await host.submitOnlyToAgent(panelId, submit, hasComposer ? () => true : undefined);
    } catch (error) {
      if (!(error instanceof PaneError && error.code === 'ERR_NOTIFY_TAB_NOT_AGENT')) throw error;
      return refused('ERR_WORKER_NOT_AGENT', 'A shell, not the worker\'s agent, has its tab, so nothing was sent.', look, restarted);
    }
    const sent = decodeBoundary(answer, submittedSchema);
    if (sent.ok && sent.verifiedSubmitted) return { ok: true, delivered: true, restarted, delivery: sent.delivery, messageId: sent.messageId };
    return { ...await refused('ERR_WORKER_NOT_CONFIRMED', `Pane could not confirm that the worker got the message${sent.blocked ? `: ${sent.blocked.message}` : '.'}`, `${look} Do not send it again before looking.`, restarted), messageId: sent.messageId };
  }, READY_TIMEOUT_MS);
}

/** What the tab's agent is doing, as `runpane workers` says it. */
async function workerStatus(services: AppServices, paneId: string, panelId: string): Promise<WorkerStatus | undefined> {
  const pane = await services.orchestrationSessionManager?.paneOverview(paneId);
  return pane?.panels.find(panel => panel.panelId === panelId)?.worker;
}

async function screenOf(commands: WorkerCommandHost['commands'], panelId: string): Promise<string> {
  try {
    return decodeBoundary(await commands.invoke('runpane:panels:screen', [{ panelId, limit: SCREEN_LINES }]), boundary.object({ text: boundary.string })).text.trim();
  } catch {
    return '';
  }
}

/** Adds the Pane to the Session; whether it was not in it before. Refused when another Session has it. */
async function joinSession(services: AppServices, sessionId: string, paneId: string): Promise<boolean> {
  const sessions = services.orchestrationSessionManager;
  if (!sessions || (await sessions.get({ sessionId })).associations.some(association => association.paneId === paneId)) return false;
  await sessions.associate({ sessionId }, { paneId });
  return true;
}

/** Refuses a launch command that can't start, before anything is made. `snapshot` is the Session's, which its workers' tabs read profiles from. */
async function checkLaunch(command: string, repo: Project, run: CommandRunner, snapshot: string | undefined): Promise<void> {
  const refuse = (reason: string) => new PaneError('ERR_WORKER_LAUNCH', `The launch command can't start: ${reason}. Nothing was started.`, 'Fix the command, or pick another --profile, then start the worker again.');
  const environment = new PathResolver(repo).environment;
  const words = tokenizeShellCommand(command, process.platform) ?? [];
  const at = words.findIndex(word => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
  const program = words[at];
  if (!program) throw refuse('it names no program');
  if (profilesOn() && program === 'agent-farm') {
    // Pane's terminals run Pane's own Agent Farm, which says itself whether it would start. One with its own --config-root is not Pane's to ask.
    const args = words.slice(at + 1);
    if (args[0] !== 'run' || args.some(arg => arg.startsWith('--config-root'))) return;
    const refused = await explainPaneAgentFarmLaunch(getAppDirectory(), args.slice(1), repo.path, { ...process.env, AGENT_FARM_SNAPSHOT: snapshot });
    if (refused !== undefined) throw refuse(refused.replace(/\.$/, ''));
    return;
  }
  // Only a plain name is looked up; anything else is for the tab's shell to read.
  if (!/^[\w./+-]+$/.test(program)) return;
  const lookup = `command -v ${program}`;
  try {
    // `$PATH:` keeps `where` from finding a file of that name in the repository.
    if (environment !== 'windows') await run.execAsync(lookup, repo.path, { silent: true, timeout: 10_000 });
    else if (/^[\w.+-]+$/.test(program)) await run.execAsync(`where $PATH:${program}`, repo.path, { silent: true, timeout: 10_000 });
  } catch {
    // An alias, or a PATH set in the person's shell files, is there only in their own shell.
    const shell = environment === 'windows' || run.wslContext ? undefined : process.env.SHELL;
    const found = shell !== undefined && await run.execFile(shell, ['-ilc', lookup], repo.path, { silent: true, timeout: 10_000 }).then(() => true, () => false);
    if (!found) throw refuse(`${program} was not found`);
  }
}

const pullRequestsSchema = boundary.array(boundary.object({
  number: boundary.number, url: boundary.string, isCrossRepository: boundary.boolean, author: boundary.object({ login: boundary.string }),
}));

/** Refuses a branch with an open PR by someone else. When GitHub can't be asked, the start goes on and the warning says so. */
async function refuseOthersBranch(repo: Project, branch: string, run: CommandRunner): Promise<string[]> {
  const gh = async (args: string[]) => (await run.execFile('gh', args, repo.path, { silent: true, timeout: GITHUB_TIMEOUT_MS })).stdout.trim();
  let other: { number: number; url: string; author: { login: string } } | undefined;
  try {
    const listed = await gh(['pr', 'list', '--head', branch, '--state', 'open', '--limit', '50', '--json', 'number,url,isCrossRepository,author']);
    // A fork's branch of the same name is another branch.
    const open = decodeBoundary(JSON.parse(listed || '[]'), pullRequestsSchema).filter(pr => !pr.isCrossRepository);
    if (open.length === 0) return [];
    const me = await gh(['api', 'user', '--jq', '.login']);
    other = open.find(pr => pr.author.login !== me);
  } catch (error) {
    const reason = reasonOf(error);
    return /no git remotes|none of the git remotes/i.test(reason) ? [] : [`Pane could not check whether someone else's PR uses ${branch}: ${reason.split('\n').at(-1)}.`];
  }
  if (other) {
    throw new PaneError('ERR_WORKER_BRANCH_NOT_YOURS', `Branch ${branch} is used by PR #${other.number}, opened by ${other.author.login} (${other.url}). Nothing was started.`, 'Start the worker on another --branch.');
  }
  return [];
}

async function tipOf(repo: Project, branch: string, run: CommandRunner): Promise<string> {
  return (await run.execFile('git', ['rev-parse', '--verify', `refs/heads/${branch}`], repo.path, { silent: true })).stdout.trim();
}

async function isOnOrigin(repo: Project, branch: string, run: CommandRunner): Promise<boolean> {
  try {
    await run.execFile('git', ['ls-remote', '--exit-code', '--heads', 'origin', `refs/heads/${branch}`], repo.path, { silent: true, timeout: GITHUB_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

/**
 * Takes back what a start made for an agent that ended at once: its tab, or its Pane with the worktree
 * and branch, and the Pane's place in the Session. Never what was there before, nor any work: the archive's
 * own check decides, and a Pane another tab is in stays. Returns what was kept, and why.
 */
async function undoStart(host: WorkerCommandHost, repo: Project, branch: string, run: CommandRunner, created: Created, reused: WorkerStartResult['reused'], made: Made): Promise<{ message: string; inUse?: boolean } | undefined> {
  const { services, commands } = host;
  const { paneId = '', panelId } = created;
  const sessions = services.orchestrationSessionManager;
  try {
    if (panelId) {
      // First, as an archive takes an agent that has only just ended for one at work.
      await commands.invoke('runpane:panels:close', [{ panelId, force: true }]);
      if (made.sessionId) await sessions?.dropWorkerName({ sessionId: made.sessionId }, panelId);
    }
    if (reused !== 'pane') {
      const archive = async (force: boolean) => decodeBoundary(await commands.invoke('runpane:panes:archive', [{ paneId, force, unlessInUse: true, source: 'agent' }]), archivedSchema);
      let archived = await archive(false);
      // Commits the branch had before the start stay on the branch.
      if (archived.blocked?.code === 'unpushed-commits' && made.tip && await tipOf(repo, branch, run) === made.tip) archived = await archive(true);
      if (!archived.ok) return { message: `Its Pane was kept: ${archived.blocked?.message ?? 'its worktree could not be removed.'}` };
      // An archived Pane would hold on to the worktree, which stays.
      if (reused === 'worktree') services.databaseService.deleteArchivedSessionPermanently(paneId);
      else if (!made.tip && created.base?.commit) {
        // Deletes the branch only while it is still at the commit it was made on.
        await run.execFile('git', ['update-ref', '-d', `refs/heads/${branch}`, created.base.commit], repo.path, { silent: true });
      }
    }
    // A worker that joined the Pane since is in the Session through it.
    if (made.joined && host.tabsIn(paneId).every(tab => !made.tabs || made.tabs.includes(tab))) await sessions?.detach({ sessionId: made.sessionId }, paneId);
    return undefined;
  } catch (error) {
    if (error instanceof PaneError && error.code === 'ERR_RUNPANE_PANE_IN_USE') return { message: error.message, inUse: true };
    return { message: `Not everything this call made could be removed: ${reasonOf(error)}.` };
  }
}

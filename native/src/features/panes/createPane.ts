import type { AgentLaunchPresetId } from '@shared/constants/agentLaunchPresets';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';
import type { RunpanePaneCreateRequest, RunpanePaneCreateResult, RunpanePanelCreateRequest } from '@shared/types/runpaneOrchestration';
import type { CreateSessionRequest } from '@shared/types/session';
import { generatePaneName, sanitizePaneName, type PaneNameBranchInfo } from '@shared/utils/paneName';

import type { MachineCommand } from '@/daemon/machines';

import { newId, type Attempt } from '../newSession/attempt';
import type { ProjectWithPanes } from './paneList';

/** One entry of `projects:list-branches`. */
export type BranchInfo = PaneNameBranchInfo;

/** The repository New shows on a computer: the one picked or first shown there, else the default. */
export function shownProject(projects: readonly ProjectWithPanes[], pickedId: number | undefined): ProjectWithPanes | undefined {
  return projects.find(project => project.id === pickedId) ?? defaultProject(projects);
}

/**
 * Keeps the repository shown on a computer as if it were picked, since the default follows what is
 * open there. Each computer keeps its own, so looking at another one changes nothing.
 */
export function keepShown(shown: Readonly<Record<string, number>>, machineKey: string, id: number): Readonly<Record<string, number>> {
  return shown[machineKey] === id ? shown : { ...shown, [machineKey]: id };
}

/** What a create is aimed at: an unconfirmed one is repeated only for the same repository and branch there. */
export const paneTarget = (machineKey: string, projectId: number | undefined, baseBranch: string | undefined): string => JSON.stringify([machineKey, projectId, baseBranch]);

/** What a Pane without a worktree does to the repository's folder: the host checks its base branch out there. */
export function folderNote(project: string, baseBranch: string, branches: readonly BranchInfo[]): string {
  const branch = branches.find(candidate => candidate.name === baseBranch)?.isRemote ? baseBranch.slice(baseBranch.indexOf('/') + 1) : baseBranch;
  const current = branches.find(candidate => candidate.isCurrent && !candidate.isRemote)?.name;
  if (current === branch) return `No worktree: runs in ${project}’s own folder, on ${branch}.`;
  return `No worktree: runs in ${project}’s own folder and switches it${current ? ` from ${current}` : ''} to ${branch}.`;
}

/** Same default as the PWA: the remote main branch, else the checked-out one. */
export function defaultBaseBranch(branches: BranchInfo[]): string | undefined {
  const remoteMain = branches.find(branch => branch.isRemote && (branch.name === 'origin/main' || branch.name === 'origin/master'));
  return (remoteMain ?? branches.find(branch => branch.isCurrent) ?? branches[0])?.name;
}

/** Desktop's rule for a new pane without a repository: the one open on the desktop, else the first. */
export function defaultProject(projects: readonly ProjectWithPanes[]): ProjectWithPanes | undefined {
  return projects.find(project => project.active) ?? projects[0];
}

export function filterBranches(branches: BranchInfo[], query: string): BranchInfo[] {
  const needle = query.trim().toLowerCase();
  const matches = needle ? branches.filter(branch => branch.name.toLowerCase().includes(needle)) : branches;
  return [...matches.filter(branch => branch.isRemote), ...matches.filter(branch => !branch.isRemote)];
}

export function suggestPaneName(baseBranch: string, existingNames: string[], branches: BranchInfo[]): string {
  return generatePaneName(baseBranch, new Set(existingNames), branches);
}

export interface CreatePaneDraft {
  projectId: number | undefined;
  name: string;
  baseBranch: string | undefined;
  agent: AgentLaunchPresetId;
  /** Starts the pane in the Pinned section (runpane calls favorites "pinned"). */
  pinned: boolean;
  /** How many Panes to make; several get numbered names. Without a worktree there is always one. */
  count?: number;
  /** Off: the Pane works in the repository's own folder. */
  worktree?: boolean;
  /** The Session the new Panes join. They are listed under it, so they don't start pinned. */
  sessionId?: string;
  /** The repository's Pane names, so numbered ones skip those taken. */
  existingNames?: readonly string[];
}

/** The request that makes the draft: `panes` with worktrees and their agent, or `folder`, one Pane in the repository's own folder. */
export type CreatePaneRequest =
  | { kind: 'panes'; request: RunpanePaneCreateRequest }
  | { kind: 'folder'; request: CreateSessionRequest; agent: AgentLaunchPresetId };

/** Builds the create request. `runpane:panes:create` makes the worktree and starts the agent in one call. */
export function buildCreatePaneRequest(draft: CreatePaneDraft): CreatePaneRequest | { error: string } {
  const name = sanitizePaneName(draft.name);
  if (draft.projectId === undefined) return { error: 'Choose a repository.' };
  if (!name) return { error: 'Give the pane a name.' };
  if (!draft.baseBranch) return { error: 'Choose a base branch.' };
  const { projectId, baseBranch, agent, sessionId } = draft;
  const pinned = draft.pinned && !sessionId;
  if (draft.worktree === false) {
    return {
      kind: 'folder',
      agent,
      request: {
        prompt: '', worktreeTemplate: name, count: 1, toolType: 'none', permissionMode: 'ignore', projectId, isMainRepo: true, baseBranch, startPinned: pinned,
        ...(sessionId ? { associateSessionId: sessionId } : null),
      },
    };
  }
  return {
    kind: 'panes',
    request: {
      repo: { id: projectId },
      panes: paneNames(name, draft.count ?? 1, draft.existingNames ?? []).map(each => ({ name: each, baseBranch, pinned, tool: { agent } })),
      ...(sessionId ? { associateSession: sessionId } : null),
    },
  };
}

/** One Pane keeps its name; several are numbered from 1, past any number taken. */
function paneNames(name: string, count: number, existing: readonly string[]): string[] {
  if (count <= 1) return [name];
  const taken = new Set(existing);
  const names: string[] = [];
  for (let number = 1; names.length < count; number++) {
    const numbered = `${name}-${number}`;
    if (!taken.has(numbered)) names.push(numbered);
  }
  return names;
}

const FOLDER_PANE_POLL_MS = 500;
/** How long New waits for the Pane to show, whatever the reads take. */
const FOLDER_PANE_WAIT_MS = 30_000;
/** How long the read before a create may take. */
const LIST_WAIT_MS = 15_000;

const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/** The work's result, or undefined once `ms` have passed. */
function within<T>(ms: number, work: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Whether a Pane has the name asked for, or that name as the host numbers it when it is taken ("fix 1"). */
function hasName(pane: { name: string }, name: string): boolean {
  return pane.name === name || (pane.name.startsWith(`${name} `) && /^\d+$/.test(pane.name.slice(name.length + 1)));
}

/**
 * Creates a Pane in the repository's own folder and starts its agent. The host queues that create and
 * answers before the Pane exists, so this reads its list until the new Pane shows, then opens the tab.
 * A repeat of an `attempt` first looks for the Pane an earlier try may have made, and creates only
 * when it isn't there. `onTaken` runs once the computer has the create and only the wait is left.
 */
export async function createFolderPane({ request: asked, agent, attempt, listPanes, create, startAgent, onTaken }: {
  request: CreateSessionRequest;
  agent: AgentLaunchPresetId;
  attempt: Attempt;
  listPanes: () => Promise<{ id: string; name: string }[]>;
  create: (request: CreateSessionRequest) => Promise<unknown>;
  startAgent: (request: RunpanePanelCreateRequest) => Promise<unknown>;
  onTaken?: () => void;
}): Promise<{ paneId: string; agentProblem?: string }> {
  const again = attempt.folder !== undefined;
  if (!attempt.folder) {
    const there = await within(LIST_WAIT_MS, listPanes());
    if (!there) throw new Error('The computer’s list of Panes didn’t come in time, so nothing was sent. Try again once it answers.');
    attempt.folder = { request: asked, panesBefore: new Set(there.map(pane => pane.id)) };
  }
  const folder = attempt.folder;
  const { request, panesBefore } = folder;
  const findMade = (panes: { id: string; name: string }[]) => panes.find(pane => !panesBefore.has(pane.id) && hasName(pane, request.worktreeTemplate ?? ''));
  let made: { id: string } | undefined;
  if (again) {
    const panes = await within(LIST_WAIT_MS, listPanes()).catch(() => undefined);
    if (!panes) throw new RemoteUnconfirmedResultError('The computer’s list can’t be read to see whether the first Pane has turned up, so nothing new was sent. Try again once it answers.');
    made = findMade(panes);
    if (!made && folder.gaveUp) {
      folder.gaveUp = false;
      attempt.id = newId();
    }
  }
  if (!made) await create(request);
  onTaken?.();
  const until = Date.now() + FOLDER_PANE_WAIT_MS;
  // Whether the last read that ended could be read. One that fails is read again: the Pane is on its way.
  let listed = false;
  while (!made && Date.now() < until) {
    try {
      const panes = await within(until - Date.now(), listPanes());
      if (panes) {
        listed = true;
        made = findMade(panes);
      }
    } catch {
      listed = false;
    }
    if (!made) await pause(FOLDER_PANE_POLL_MS);
  }
  if (made) {
    try {
      await startAgent({ paneId: made.id, tool: { agent } });
      return { paneId: made.id };
    } catch (cause) {
      return {
        paneId: made.id,
        agentProblem: cause instanceof RemoteUnconfirmedResultError
          ? 'The Pane was created, but the computer didn’t confirm that its agent started. Look in the Pane before starting one from its +.'
          : `The Pane was created, but its agent didn’t start: ${cause instanceof Error ? cause.message : 'The computer gave no reason.'} Start it from the Pane’s +.`,
      };
    }
  }
  if (!listed) throw new RemoteUnconfirmedResultError('The computer took the Pane, but its list can’t be read to see whether it was made. Check there before trying again: the Pane may already exist.');
  // The host tells only its own window why a queued create failed.
  folder.gaveUp = true;
  throw new RemoteUnconfirmedResultError(`The Pane wasn’t there after 30 seconds, so it has probably failed: the project folder may have changes that stop it switching to ${request.baseBranch ?? 'that branch'}. Check the folder on the computer and commit or stash them, then try again. A slow computer may still add it.`);
}

/** Sends a built request to a computer, and says what to tell the person when only part of it worked. */
export async function createPane({ made, command, profile, name, attempt, timeoutMs, onTaken }: {
  made: CreatePaneRequest;
  command: MachineCommand;
  profile: RemotePaneConnectionProfile;
  name: string;
  attempt: Attempt;
  timeoutMs: number;
  /** The computer has the create, and only the wait for the Pane to show is left. */
  onTaken?: () => void;
}): Promise<{ paneId: string; problem?: { title: string; message: string } }> {
  const unconfirmed = `The connection dropped before ${name} answered. Check its list before trying again: the Pane may already exist, and trying again can make a second one.`;
  if (made.kind === 'panes') {
    const { paneId, missed } = paneFromCreateResult(await command<RunpanePaneCreateResult>(profile, 'runpane:panes:create', [made.request], unconfirmed, timeoutMs, `${attempt.id}-create`));
    return { paneId, problem: missed ? { title: 'Some Panes weren’t created', message: missed } : undefined };
  }
  const { paneId, agentProblem } = await createFolderPane({
    request: made.request,
    agent: made.agent,
    attempt,
    onTaken,
    listPanes: async () => {
      const list = await command<ProjectWithPanes[]>(profile, 'sessions:get-all-with-projects', [], unconfirmed);
      return list.find(candidate => candidate.id === made.request.projectId)?.sessions ?? [];
    },
    create: request => command(profile, 'sessions:create', [request], unconfirmed, timeoutMs, `${attempt.id}-create`),
    startAgent: request => command(profile, 'runpane:panels:create', [request], unconfirmed, timeoutMs, `${attempt.id}-agent`),
  });
  return { paneId, problem: agentProblem ? { title: 'Check the agent', message: agentProblem } : undefined };
}

/** The first Pane made, and how many weren't when only some were. Throws the host's reason when none was. */
export function paneFromCreateResult(result: RunpanePaneCreateResult): { paneId: string; missed?: string } {
  const reason = (item: RunpanePaneCreateResult['items'][number]) => ('error' in item && item.error ? item.error.message : 'The host could not create the pane.');
  const [first] = result.items;
  if (!first) throw new Error('The host did not create a pane.');
  const made = result.items.find(item => item.ok);
  if (!made?.ok) throw new Error(reason(first));
  const paneId = made.paneId ?? made.sessionId;
  if (!paneId) throw new Error('The host did not return the new pane.');
  const failed = result.items.filter(item => !item.ok);
  return {
    paneId,
    ...(failed[0] ? { missed: `${result.items.length - failed.length} of ${result.items.length} Panes were created. The rest failed: ${reason(failed[0])}` } : null),
  };
}

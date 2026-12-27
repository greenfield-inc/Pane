import { ruleOf, type CloudArrival, type Organization, type PaneCloudMark } from '../../../../shared/types/paneCloud';
import type { SessionGroup } from '../../../../shared/types/sessionGroups';
import { boundary, type BoundarySchema } from '../../../../shared/validation/boundaryDecoder';

/**
 * Which Sessions Pane Cloud saves, and what it tells Agent Farm about each: pure, from what Pane
 * knows now and what it remembers (`pane-cloud.json`). A mistake here publishes private work, so
 * anything unsure is left out and the Session's mark says so.
 */

/** An agent's tab as it is now. */
export interface CloudTab {
  panelId: string;
  paneId: string;
  kind: 'orchestrator' | 'worker';
  name: string;
  /** Pane or Agent Farm can find its conversation: not for an agent whose files neither knows, or one on another host. */
  readable: boolean;
  /** Agent Farm's launch in the tab. */
  launch?: string;
  /** The agent's own id of the conversation it is on. */
  conversation?: string;
  /** When the tab was opened. */
  openedAt?: string;
}

export interface CloudPane {
  paneId: string;
  /** Only these tabs are the Session's; empty is the whole Pane. */
  panelIds: readonly string[];
  /** Its project here; absent for the Session's own Pane. */
  project?: { id: number; path: string; name: string };
  /** The computer it is on, when that isn't this one. */
  computer?: string;
  /** When it joined the Session; absent for the Session's own Pane. */
  joinedAt?: string;
}

export interface CloudSession {
  id: string;
  name: string;
  groupId?: string;
  directory: string;
  startedAt: string;
  archived: boolean;
  /** It runs on another computer now, or is still arriving from one. */
  moved: boolean;
  /** Set once it moved here. */
  arrival?: CloudArrival;
  /** Made from a conversation that was there before it. */
  promoted?: boolean;
  wsl: boolean;
  panes: CloudPane[];
  /** Projects of Panes it had before, as far as its activity still says. */
  past?: RememberedProject[];
}

interface RememberedAgent {
  panelId: string;
  paneId: string;
  kind: 'orchestrator' | 'worker';
  name: string;
  readable: boolean;
  launches: string[];
  conversations: string[];
  /** Its tab was open before its Pane joined the Session, so what was said in it may not be the Session's. */
  before?: boolean;
}
const rememberedAgent: BoundarySchema<RememberedAgent> = boundary.object({
  panelId: boundary.string,
  paneId: boundary.string,
  kind: boundary.enumeration('orchestrator', 'worker'),
  name: boundary.string,
  readable: boundary.boolean,
  launches: boundary.array(boundary.string),
  conversations: boundary.array(boundary.string),
  before: boundary.optional(boundary.boolean),
});

interface RememberedProject { id: number; path: string; name: string }
const rememberedProject: BoundarySchema<RememberedProject> = boundary.object({ id: boundary.number, path: boundary.string, name: boundary.string });

/** What Pane keeps of a Session, since closed tabs and conversations before a /clear are nowhere else. */
export interface RememberedSession {
  agents: RememberedAgent[];
  /** Every project one of its Panes was in, so taking the Pane out doesn't start saving what it was about. */
  projects: RememberedProject[];
  /** Panes on other computers: whether their project there is never saved. */
  remote: Record<string, boolean>;
  endedAt?: string;
  /** Conversations and launches of Panes that left. While this Session isn't saved, no other one sends them. */
  left?: string[];
  /** Pane Cloud didn't watch it from its start, so tabs closed before are unknown. */
  earlier?: true;
  /** What the person said about saving it to `organization` from this computer. Nothing is sent without a yes. */
  answer?: { organization: string; yes: boolean };
  /** Saved there until a Pane in a never-saved project joined: Pane offers to delete it. */
  offer?: string;
}
const rememberedSession: BoundarySchema<RememberedSession> = boundary.object({
  agents: boundary.array(rememberedAgent),
  projects: boundary.array(rememberedProject),
  remote: boundary.record(boundary.boolean),
  endedAt: boundary.optional(boundary.string),
  left: boundary.optional(boundary.array(boundary.string)),
  earlier: boundary.optional(boundary.literal(true)),
  answer: boundary.optional(boundary.object({ organization: boundary.string, yes: boundary.boolean })),
  offer: boundary.optional(boundary.string),
});

export interface CloudMemory {
  version: 1;
  neverProjects: RememberedProject[];
  sessions: Record<string, RememberedSession>;
  /** `organization/session` deleted at the service from here, which Agent Farm must be asked to save again. */
  deleted: string[];
  /** Rules the person said yes to in the dialog that sets one, on this computer and for that group: they count for Sessions started there later. */
  agreed?: Array<{ group: string; to: string; at: number }>;
  /** When each group's rule was set, as last seen. A rule set again since ends every yes in that group. */
  rules?: Record<string, number>;
  /** Which sign-in every yes and `account` are for, as a hash. */
  signIn?: string;
  /** Who that is and the keys of their organizations, as the service last said. */
  account?: { id: string; login: string; organizations: string[] };
  /** Names heard so far, to show while signed out too. */
  names?: Organization[];
  /** Conversations and launches of a Session that also ran in a tab of no Session. */
  outside?: string[];
}
export const memorySchema: BoundarySchema<CloudMemory> = boundary.object({
  version: boundary.literal(1),
  neverProjects: boundary.array(rememberedProject),
  sessions: boundary.record(rememberedSession),
  deleted: boundary.array(boundary.string),
  agreed: boundary.optional(boundary.array(boundary.object({ group: boundary.string, to: boundary.string, at: boundary.number }))),
  rules: boundary.optional(boundary.record(boundary.number)),
  signIn: boundary.optional(boundary.string),
  account: boundary.optional(boundary.object({ id: boundary.string, login: boundary.string, organizations: boundary.array(boundary.string) })),
  names: boundary.optional(boundary.array(boundary.object({ key: boundary.string, name: boundary.string }))),
  outside: boundary.optional(boundary.array(boundary.string)),
});

export const emptyMemory = (): CloudMemory => ({ version: 1, neverProjects: [], sessions: {}, deleted: [] });
const emptySession = (): RememberedSession => ({ agents: [], projects: [], remote: {} });

/** A project is known by its folder too, so taking it out of Pane and adding it again keeps its mark. */
export function isNever(memory: Pick<CloudMemory, 'neverProjects'>, project: { id: number; path: string }): boolean {
  return memory.neverProjects.some(marked => marked.id === project.id || marked.path === project.path);
}

const add = <Value>(values: readonly Value[], value: Value | undefined): Value[] => value === undefined || values.includes(value) ? [...values] : [...values, value];

export const idsOf = (agent: Pick<RememberedAgent, 'launches' | 'conversations'>): string[] => [...agent.launches, ...agent.conversations];

export function belongs(session: CloudSession, tab: { paneId: string; panelId: string }): boolean {
  return session.panes.some(pane => pane.paneId === tab.paneId && !pane.computer && (pane.panelIds.length === 0 || pane.panelIds.includes(tab.panelId)));
}

/** What is remembered of `session` once `tabs`, every agent tab on this computer, were looked at. */
export function remember(before: RememberedSession | undefined, session: CloudSession, tabs: readonly CloudTab[]): RememberedSession {
  const known = before ?? emptySession();
  const open = new Set(tabs.map(tab => tab.panelId));
  // A closed tab stays while its Pane does. One that left with its Pane is no longer this Session's.
  const stays = (agent: RememberedAgent) => session.panes.some(pane => pane.paneId === agent.paneId) && (!open.has(agent.panelId) || belongs(session, agent));
  const agents = known.agents.filter(stays);
  const left = known.agents.filter(agent => !stays(agent)).flatMap(idsOf);
  for (const tab of tabs) {
    if (!belongs(session, tab)) continue;
    const index = agents.findIndex(agent => agent.panelId === tab.panelId);
    const old = index >= 0 ? agents[index] : undefined;
    const { conversation, launch, openedAt, ...rest } = tab;
    const joinedAt = session.panes.find(pane => pane.paneId === tab.paneId)?.joinedAt;
    // Never in the Session's own Pane: a chat moved into it was maybe last seen in the Pane it came from.
    const before = joinedAt !== undefined && (old ? old.before : openedAt !== undefined && Date.parse(openedAt) < Date.parse(joinedAt));
    const next: RememberedAgent = { ...rest, ...(before && { before }), launches: add(old?.launches ?? [], launch), conversations: add(old?.conversations ?? [], conversation) };
    if (old) agents[index] = next; else agents.push(next);
  }
  const projects = [...known.projects];
  for (const project of [...session.panes.flatMap(pane => pane.project ?? []), ...session.past ?? []]) if (!projects.some(item => item.id === project.id && item.path === project.path)) projects.push(project);
  return { ...known, agents, projects, ...(left.length > 0 && { left: [...new Set([...known.left ?? [], ...left])] }) };
}

/** Agent Farm sends nothing for an id outside this, so Pane says so instead. */
const SENDABLE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type Decision =
  | { save: string; missing: string[] }
  /** Its group saves to `organization`, but it is left out. `held`: only until Pane knows more, with `member` that the person is in that organization. */
  | { save: null; organization: string; reason: string; held?: true | 'member'; /** Only the person's yes is missing. */ ask?: 'unanswered' | 'no' }
  | { save: null; organization?: undefined };

/** A Session's id at the service. Pane's own ids start and end with underscores, which Agent Farm doesn't take. */
export const cloudId = (sessionId: string): string => sessionId.replace(/^_+|_+$/g, '');

/** Why a Session is never saved, whatever its group says. */
export function neverReason(session: CloudSession, memory: CloudMemory): string | undefined {
  const known = memory.sessions[session.id] ?? emptySession();
  const find = (projects: readonly RememberedProject[]) => projects.find(project => isNever(memory, project));
  const now = find(session.panes.flatMap(pane => pane.project ?? []));
  const never = now ?? find([...known.projects, ...session.past ?? []]);
  if (never) return `it ${now ? 'has' : 'had'} a Pane in ${never.name}, which is never saved to Pane Cloud`;
  if (Object.values(known.remote).includes(true)) return 'it has a Pane on another computer in a project that is never saved to Pane Cloud';
  return session.arrival?.may === 'never' ? 'on the computer it came from it had a Pane in a project that is never saved to Pane Cloud' : undefined;
}

/** Whether a Session is saved, and where. */
export function decide(session: CloudSession, groups: ReadonlyArray<Pick<SessionGroup, 'id' | 'deleted' | 'save'>>, memory: CloudMemory): Decision {
  const organization = ruleOf(groups, session.groupId);
  if (!organization || session.moved) return { save: null };
  const known = memory.sessions[session.id] ?? emptySession();
  const out = (reason: string): Decision => ({ save: null, organization, reason });
  const never = neverReason(session, memory);
  if (never) return out(never);
  if (session.arrival?.may === 'unknown') return out('it came from a computer whose Pane couldn’t say whether it may be saved');
  if (session.wsl) return out('Sessions that run in WSL can’t be saved yet');
  if (!SENDABLE_ID.test(cloudId(session.id))) return out('this Session can’t be saved');
  const answered = known.answer?.organization === organization;
  // Nobody is asked about an organization the service hasn't said is theirs.
  if (!(answered && known.answer?.yes) && !memory.account?.organizations.includes(organization)) {
    return { save: null, organization, held: 'member', reason: memory.account ? 'the account this computer is signed in with isn’t in that organization' : 'Pane Cloud hasn’t said yet which organizations you are in' };
  }
  if (!answered) return { save: null, organization, held: true, ask: 'unanswered', reason: 'you haven’t said yes to saving it from this computer. Review it on its group’s page' };
  if (!known.answer?.yes) return { save: null, organization, ask: 'no', reason: 'you said no on this computer. Change it on its group’s page' };
  const unread = session.panes.find(pane => pane.computer && known.remote[pane.paneId] === undefined);
  if (unread) return { save: null, organization, held: true, reason: `Pane has to reach ${unread.computer} first, to check whether its project there may be saved` };
  const missing = [
    ...known.agents.filter(agent => !agent.readable).map(agent => agent.name),
    ...session.panes.flatMap(pane => pane.computer ? [`what runs on ${pane.computer}`] : []),
    ...known.earlier ? [session.arrival ? 'tabs closed before it moved here' : 'tabs closed before Pane Cloud was on'] : [],
  ];
  return { save: organization, missing: [...new Set(missing)] };
}

export interface HistoryEntry {
  id: string;
  organization: string;
  name: string;
  computer: string;
  directory: string;
  started_at: string;
  ended_at: string | null;
  agents: Array<{ kind: 'orchestrator' | 'worker'; name: string; launch?: string; transcripts?: string[] }>;
}

/**
 * A saved Session as `session-history.json` lists it. `elsewhere`: conversations and launches on
 * screen in a tab outside this Session, or remembered for a Session that isn't saved there: their words aren't this Session's to send.
 */
export function historyEntry(session: CloudSession, organization: string, known: RememberedSession | undefined, options: {
  computer: string;
  elsewhere: ReadonlySet<string>;
  transcriptOf: (conversation: string) => string | undefined;
}): HistoryEntry {
  const agents = (known?.agents ?? []).flatMap(({ kind, name, readable, launches, conversations }) => {
    if (!readable) return [];
    // A launch can lead Agent Farm to any conversation of its tab, so one held back holds them all.
    const own = conversations.some(id => options.elsewhere.has(id)) ? [] : launches.filter(launch => !options.elsewhere.has(launch));
    const transcripts = conversations.filter(id => !options.elsewhere.has(id)).flatMap(id => options.transcriptOf(id) ?? []);
    const base = { kind, name: name.trim() || 'Agent' };
    const listed: HistoryEntry['agents'] = own.map(launch => ({ ...base, launch }));
    if (transcripts.length === 0) return listed;
    // With a launch, the conversations go with the newest one.
    const last = listed.pop() ?? base;
    return [...listed, { ...last, transcripts }];
  });
  // The first conversation listed gives the Session its agent and model.
  agents.sort((first, second) => Number(first.kind === 'worker') - Number(second.kind === 'worker'));
  return {
    id: cloudId(session.id), organization, name: session.name.trim() || 'Session', computer: options.computer, directory: session.directory,
    started_at: session.startedAt, ended_at: known?.endedAt ?? null, agents,
  };
}

/** What Agent Farm last printed about a Session. */
export interface Sent {
  session: string;
  organization: string;
  state: 'sending' | 'saved' | 'waiting';
  reason?: string;
  /** Launches it could not read. */
  left_out?: string[];
}
export const sentSchema: BoundarySchema<Sent> = boundary.object({
  session: boundary.string,
  organization: boundary.string,
  state: boundary.enumeration('sending', 'saved', 'waiting'),
  reason: boundary.optional(boundary.string),
  left_out: boundary.optional(boundary.array(boundary.string)),
});

/** The Session's mark; undefined when its group doesn't save. */
export function markOf(decision: Decision, known: RememberedSession | undefined, sent: Sent | undefined, problem: string | undefined, unfound: readonly string[] = []): PaneCloudMark | undefined {
  if (decision.save === null) return decision.organization ? { organization: decision.organization, state: decision.held ? 'waiting' : 'off', reason: decision.held && problem ? problem : decision.reason } : undefined;
  const organization = decision.save;
  const leftOut = (sent?.left_out ?? []).map(launch => known?.agents.find(agent => agent.launches.includes(launch))?.name ?? 'an agent');
  const missing = [...new Set([...decision.missing, ...leftOut, ...unfound])];
  const rest = missing.length > 0 ? { missing } : {};
  if (problem) return { organization, state: 'waiting', reason: problem, ...rest };
  if (sent?.organization !== organization) return { organization, state: 'sending', ...rest };
  return { organization, state: sent.state, ...(sent.reason && { reason: sent.reason }), ...rest };
}

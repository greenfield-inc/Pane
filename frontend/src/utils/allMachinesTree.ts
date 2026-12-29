import { paneRowState, type PaneRowState } from './paneRowState';
import { moveWithinOwnPlaces } from '../../../shared/utils/sessionOrder';
import { LOCAL_MACHINE_ID } from '../../../shared/types/machineConnections';
import type { PanelAgentStatusEvent } from '../../../shared/types/agentStatus';
import type { NotifySharedState } from '../../../shared/types/notify';
import type { OrchestrationAssociation, OrchestrationSessionSummary, SessionActivity } from '../../../shared/types/orchestrationSession';
import type { PanePermissionRequest } from '../../../shared/types/permissions';
import type { Project } from '../types/project';
import type { Session } from '../types/session';
import type { MachineOs } from './machineList';

/** Who a row belongs to: a machine's id (`local` or a saved profile id), name, OS, colour slot and letters. */
export interface MachineRef {
  id: string;
  installId?: string;
  name: string;
  os: MachineOs | null;
  slot: number;
  letters: string;
  /** This computer only watches it, so its rows have no actions. */
  readOnly?: boolean;
}

/** One machine's lists, as its `machines:read` answers gave them. */
export interface MachineSnapshot {
  /** `sessions:get-all-with-projects`: every project with its Panes. */
  projects: Array<Project & { sessions: Session[] }>;
  /** `orchestration-sessions:list`. */
  sessions: OrchestrationSessionSummary[];
  /** `panels:agent-statuses`. */
  statuses: PanelAgentStatusEvent[];
  /** `orchestration-sessions:activity-list`: empty from a host too old to have it. */
  activity: SessionActivity[];
  /** `notify:remote-snapshot`. */
  notify: Pick<NotifySharedState, 'items'> | null;
  /** `permission:getPending`. */
  permissions: PanePermissionRequest[];
}

/**
 * How long a machine has been unreachable, counted from when it was last heard from. `reconnecting`
 * for the first 5 minutes: its rows look as they did and its mark pulses. Then `offline`: its
 * rows turn gray and a banner says since when. `away` from 15 minutes: its Sessions fold into one line, and
 * so do its Panes under each project.
 */
export type OutagePhase = 'reconnecting' | 'offline' | 'away';
const OUTAGE_OFFLINE_AFTER_MS = 5 * 60_000;
const OUTAGE_AWAY_AFTER_MS = 15 * 60_000;
/** How long after `since` each later phase starts, for the clock that redraws the rows then. */
export const OUTAGE_PHASE_STARTS_MS = [OUTAGE_OFFLINE_AFTER_MS, OUTAGE_AWAY_AFTER_MS];

export interface MachineOutage {
  phase: OutagePhase;
  /** When the machine was last heard from (ISO 8601); null when that is not known. */
  since: string | null;
}

/** The phase of an outage that began at `since`. One whose start is unknown is `offline`: it never folds. */
export function outagePhase(since: string | null, now: number): OutagePhase {
  const lasted = now - Date.parse(since ?? '');
  if (!Number.isFinite(lasted)) return 'offline';
  return lasted >= OUTAGE_AWAY_AFTER_MS ? 'away' : lasted >= OUTAGE_OFFLINE_AFTER_MS ? 'offline' : 'reconnecting';
}

export interface MachineView {
  machine: MachineRef;
  /** Null until the machine's first read answers. */
  snapshot: MachineSnapshot | null;
  /** Its rows are from when it stopped answering. */
  offline: boolean;
  /** How long it has been unreachable, while `offline`. */
  outage?: MachineOutage;
}

export interface AllMachinesPane {
  /** `<machine id>:<Pane id>`: Pane ids are unique per machine only. */
  key: string;
  machine: MachineRef;
  offline: boolean;
  /** How long its machine has been unreachable; null while it answers. */
  outage: OutagePhase | null;
  pane: Session;
  state: PaneRowState;
  /** A Notify question or a permission request from this Pane is waiting on you. */
  waiting: boolean;
  /** The oldest permission request waiting on this Pane. */
  permission: PanePermissionRequest | null;
}

export interface AllMachinesSession {
  key: string;
  machine: MachineRef;
  offline: boolean;
  outage: OutagePhase | null;
  session: OrchestrationSessionSummary;
  /** A question from the Session or one of its Panes is waiting on you. */
  waiting: boolean;
  /** Its own chat has stopped at a question. */
  asks: boolean;
  /** The Session's activity as its own machine decides it; idle while the machine is offline. */
  activity: SessionActivity['state'];
  /** Panes with a tab working, by the same machine's rule. */
  workingPanes: number;
  /** A remote member can be known only to its Session host, with no row on this computer. */
  members: Array<{ association: OrchestrationAssociation; row?: AllMachinesPane }>;
}

interface AllMachinesProject {
  /** The repository the project is matched by across machines (`repo:<identity>` or `name:<name>`). */
  key: string;
  name: string;
  /** The project row on each machine that has it, so its actions reach the right one. */
  entries: Array<{ machine: MachineRef; project: Project; offline: boolean; outage: OutagePhase | null }>;
  panes: AllMachinesPane[];
}

export interface AllMachinesTree {
  sessions: AllMachinesSession[];
  projects: AllMachinesProject[];
  /** Every Pane row, for search. */
  panes: AllMachinesPane[];
}

const time = (iso: string | undefined) => {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? ms : 0;
};

/**
 * The key that merges one repository's project rows across machines: its repository identity
 * (the origin remote each host reads). A project without one, from a machine on an older Pane
 * or with no origin, joins a row with its name, else stands on its own.
 */
function projectKeys(views: readonly MachineView[]): (project: Pick<Project, 'name' | 'repository'>) => string {
  const nameOf = (project: Pick<Project, 'name'>) => project.name.trim().toLowerCase();
  const identityByName = new Map<string, string>();
  for (const { snapshot } of views) {
    for (const project of snapshot?.projects ?? []) {
      if (project.repository && !identityByName.has(nameOf(project))) identityByName.set(nameOf(project), `repo:${project.repository}`);
    }
  }
  return (project) => (project.repository ? `repo:${project.repository}` : identityByName.get(nameOf(project)) ?? `name:${nameOf(project)}`);
}

/**
 * How this computer arranged All Machines: Session keys across machines, and each project's
 * Pane keys. Null or absent until the first move; rows are then in their machines' own order.
 */
export interface AllMachinesArrangement {
  sessions: string[] | null;
  /** By project key. */
  panes: Record<string, string[]>;
}

const EMPTY_ARRANGEMENT: AllMachinesArrangement = { sessions: null, panes: {} };
/**
 * Rows in the saved order, pinned first. With no saved order they keep the order given (each
 * machine's own). A row the saved order does not name is new: it goes first, newest first.
 * Agent status and activity never move a row.
 */
function arrange<Row>(rows: readonly Row[], saved: readonly string[] | null | undefined, keyOf: (row: Row) => string, createdOf: (row: Row) => string | undefined, pinnedOf: (row: Row) => boolean): Row[] {
  let ordered = [...rows];
  if (saved) {
    const place = new Map(saved.map((key, index) => [key, index]));
    const unnamed = ordered.filter(row => !place.has(keyOf(row))).sort((a, b) => time(createdOf(b)) - time(createdOf(a)));
    const named = ordered.filter(row => place.has(keyOf(row))).sort((a, b) => place.get(keyOf(a))! - place.get(keyOf(b))!);
    ordered = [...unnamed, ...named];
  }
  return [...ordered.filter(pinnedOf), ...ordered.filter(row => !pinnedOf(row))];
}

function statusesByPane(statuses: PanelAgentStatusEvent[]): Map<string, PanelAgentStatusEvent[]> {
  const byPane = new Map<string, PanelAgentStatusEvent[]>();
  for (const status of statuses) {
    const tabs = byPane.get(status.sessionId);
    if (tabs) tabs.push(status);
    else byPane.set(status.sessionId, [status]);
  }
  return byPane;
}

/**
 * Today's Sessions and Projects tree, filled from every machine, in the order this computer
 * arranged it. Rows are keyed by machine and id; a repository open on several machines is one
 * project with each machine's Panes. A Session an older computer still marks with a to-do's number
 * (`todoNumber`) is listed like any other, and so are its Panes.
 */
export function buildAllMachinesTree(views: readonly MachineView[], arrangement: AllMachinesArrangement = EMPTY_ARRANGEMENT): AllMachinesTree {
  const sessions: AllMachinesSession[] = [];
  const projects = new Map<string, AllMachinesProject>();
  const paneByKey = new Map<string, AllMachinesPane>();
  const byInstall = new Map<string, string>();
  const repositoryKey = projectKeys(views);

  for (const { machine, snapshot, offline, outage: lasting } of views) {
    if (!snapshot) continue;
    if (machine.installId) byInstall.set(machine.installId, machine.id);
    const outage = offline ? lasting?.phase ?? 'offline' : null;
    const statuses = statusesByPane(snapshot.statuses);
    const stateOf = (paneId: string) => paneRowState(statuses.get(paneId) ?? []);
    const waitingPanes = new Set<string>();
    const waitingSessions = new Set<string>();
    for (const item of snapshot.notify?.items ?? []) {
      if (item.state !== 'waiting') continue;
      if (item.source.paneId) waitingPanes.add(item.source.paneId);
      if (item.source.session) waitingSessions.add(item.source.session.id);
    }
    const permissions = [...snapshot.permissions].sort((a, b) => a.timestamp - b.timestamp);

    for (const project of snapshot.projects) {
      const key = repositoryKey(project);
      let merged = projects.get(key);
      if (!merged) {
        merged = { key, name: project.name, entries: [], panes: [] };
        projects.set(key, merged);
      }
      const { sessions: projectPanes, ...projectRow } = project;
      merged.entries.push({ machine, project: projectRow, offline, outage });
      // In the host's saved Pane order (newest first until arranged).
      for (const pane of projectPanes) {
        if (pane.archived || pane.isHidden) continue;
        const permission = permissions.find(request => request.sessionId === pane.id) ?? null;
        const row: AllMachinesPane = {
          key: `${machine.id}:${pane.id}`,
          machine,
          offline,
          outage,
          pane,
          state: stateOf(pane.id),
          waiting: waitingPanes.has(pane.id) || permission !== null,
          permission,
        };
        paneByKey.set(row.key, row);
        merged.panes.push(row);
      }
    }

    const activity = new Map(snapshot.activity.map(item => [item.sessionId, item]));
    for (const session of snapshot.sessions) {
      if (session.archived) continue;
      const live = offline ? undefined : activity.get(session.id);
      sessions.push({
        key: `${machine.id}:${session.id}`,
        machine,
        offline,
        outage,
        session,
        waiting: waitingSessions.has(session.id),
        asks: stateOf(session.internalSessionId).activity === 'question',
        activity: live?.state ?? 'idle',
        workingPanes: live?.workingPanes ?? 0,
        members: [],
      });
    }
  }

  // A saved profile id only identifies a computer on the Session host.
  for (const row of sessions) {
    for (const association of row.session.associations) {
      const { machine, paneId } = association;
      const host = machine && row.machine.id !== LOCAL_MACHINE_ID
        ? machine.installId && byInstall.get(machine.installId)
        : machine?.id ?? row.machine.id;
      const member = host ? paneByKey.get(`${host}:${paneId}`) : undefined;
      if (member || machine) row.members.push({ association, row: member });
      if (member?.waiting) row.waiting = true;
    }
  }

  for (const project of projects.values()) {
    project.panes = arrange(project.panes, arrangement.panes[project.key], row => row.key, row => row.pane.createdAt, row => Boolean(row.pane.isFavorite));
  }
  return {
    sessions: arrange(sessions, arrangement.sessions, row => row.key, row => row.session.createdAt, row => Boolean(row.session.isPinned)),
    projects: [...projects.values()],
    panes: [...paneByKey.values()],
  };
}

/** A machine away for 15 minutes or more, and its rows folded out of a list. */
interface AwayMachine<Row> {
  machine: MachineRef;
  /** When it was last heard from. */
  since: string | null;
  rows: Row[];
}

/** One list's rows as the sidebar draws them: those in the list, and those under each away machine's line. */
export interface FoldedRows<Row> {
  listed: Row[];
  away: Array<AwayMachine<Row>>;
}

/**
 * Splits one list's rows (the Sessions, or a project's Panes) into those listed and those folded
 * under their machine's line: every row of a machine that is `away`, except one with a question
 * waiting on you and the one `isOpen` names (the row on screen). Machines come in the machine menu's
 * order, each with its rows in the order the list had them, so a machine that answers again gets
 * its rows back in place.
 */
export function foldAwayRows<Row extends Pick<AllMachinesPane, 'machine' | 'outage' | 'waiting'>>(
  rows: readonly Row[],
  views: readonly MachineView[],
  isOpen: (row: Row) => boolean,
): FoldedRows<Row> {
  const folds = (row: Row) => row.outage === 'away' && !row.waiting && !isOpen(row);
  const away = views.flatMap(({ machine, outage }) => {
    const folded = rows.filter(row => row.machine.id === machine.id && folds(row));
    return folded.length > 0 ? [{ machine, since: outage?.since ?? null, rows: folded }] : [];
  });
  return { listed: rows.filter(row => !folds(row)), away };
}

/**
 * The saved order after a move: the rows shown (`shown`, already in their new order) fill the
 * places shown rows hold, and rows the list no longer shows (archived, or on a removed machine)
 * keep theirs, so a restored row comes back where it was. New rows go first.
 */
export function savedOrderAfterMove(saved: readonly string[] | null, shown: readonly string[]): string[] {
  const kept = saved ?? [];
  const known = new Set(kept);
  return moveWithinOwnPlaces([...shown.filter(key => !known.has(key)), ...kept], shown, key => key);
}

/** An arrangement plus the first looks it has taken: `sessions:<machine id>` and `projects:<machine id>`. */
export interface SeededArrangement extends AllMachinesArrangement {
  seeded: string[];
}

/**
 * Takes each machine's first look into the arrangement: the first time a machine's Session list
 * (or project list) answers on this computer, its rows join the saved order in that machine's own
 * order, placed by the machine menu: after the rows of machines listed before it, however late it
 * answers. Rows that appear after a machine's first look are then
 * arrivals, which the tree puts first. Returns null when nothing changes.
 */
export function seedArrangement(
  arrangement: SeededArrangement,
  views: readonly MachineView[],
  answered: (machineId: string, list: 'sessions' | 'projects') => boolean,
): SeededArrangement | null {
  const seeded = new Set(arrangement.seeded);
  let sessions = arrangement.sessions;
  const panes = { ...arrangement.panes };
  let changed = false;
  // Views come in machine-menu order. A machine's first look goes after the last row of any machine
  // before it in that order, or first when there is none, so the order never depends on which
  // machine answered first, and rows you moved keep their places.
  const menuPlace = new Map(views.map(({ machine }, index) => [machine.id, index]));
  const machineOf = (key: string) => views.find(({ machine }) => key.startsWith(`${machine.id}:`))?.machine.id;
  const insert = (saved: readonly string[] | null | undefined, machineId: string, keys: readonly string[]) => {
    const list = saved ?? [];
    const known = new Set(list);
    const place = menuPlace.get(machineId) ?? views.length;
    let at = 0;
    list.forEach((key, index) => {
      const owner = machineOf(key);
      if (owner !== undefined && (menuPlace.get(owner) ?? views.length) < place) at = index + 1;
    });
    return [...list.slice(0, at), ...keys.filter(key => !known.has(key)), ...list.slice(at)];
  };
  const repositoryKey = projectKeys(views);

  for (const { machine, snapshot } of views) {
    if (!snapshot) continue;
    const sessionsLook = `sessions:${machine.id}`;
    if (!seeded.has(sessionsLook) && answered(machine.id, 'sessions')) {
      sessions = insert(sessions, machine.id, snapshot.sessions.filter(session => !session.archived).map(session => `${machine.id}:${session.id}`));
      seeded.add(sessionsLook);
      changed = true;
    }
    const projectsLook = `projects:${machine.id}`;
    if (!seeded.has(projectsLook) && answered(machine.id, 'projects')) {
      for (const project of snapshot.projects) {
        const key = repositoryKey(project);
        panes[key] = insert(panes[key], machine.id, project.sessions.filter(pane => !pane.archived && !pane.isHidden).map(pane => `${machine.id}:${pane.id}`));
      }
      seeded.add(projectsLook);
      changed = true;
    }
  }
  return changed ? { sessions, panes, seeded: [...seeded] } : null;
}

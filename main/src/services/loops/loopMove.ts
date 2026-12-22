import type { Database } from 'better-sqlite3-multiple-ciphers';
import type { OrchestrationSessionRecord } from '../../../../shared/types/orchestrationSession';
import type { SessionTriggerInput } from '../../../../shared/types/sessionTrigger';
import { TRIGGER_NAME_MAX_LENGTH } from '../../../../shared/types/sessionTrigger';
import { NOTIFY_LINKS_MAX, tabLink, type NotifyQuestion } from '../../../../shared/types/notify';
import { agentConfig, DEFAULT_AGENT_ID, isConfiguredAgent } from '../../../../shared/agents';
import { PaneError, reasonOf } from '../../../../shared/paneError';

/**
 * Loops became Session triggers (docs/SESSIONS.md, "Triggers"). On start, each loop not yet moved
 * becomes a repeating trigger: a Session loop's on its own Session, a project loop's on a new Session
 * named after it, whose agent starts a worker in the repo each run. The loop's row stays, marked with
 * its Session, so nothing is lost and no loop moves twice. A loop that fails to move is tried again
 * at the next start.
 */

type Session = Pick<OrchestrationSessionRecord, 'id' | 'name' | 'agent' | 'archived' | 'context' | 'triggers' | 'internalSessionId' | 'panelIds'>;

export interface LoopMoveHost {
  db: Database;
  sessions(): Promise<Session[]>;
  /** A new Session; its name is free. */
  createSession(input: { name: string; agent?: Session['agent']; context: string }): Promise<Session>;
  saveTrigger(sessionId: string, input: SessionTriggerInput): Promise<void>;
  project(id: number): { name: string; path: string } | undefined;
  /** Posts the card that says where the loops went. */
  tell(question: NotifyQuestion): Promise<void>;
}

interface LoopRow {
  id: string;
  name: string;
  project_id: number | null;
  orchestration_session_id: string | null;
  cron: string;
  agent: string | null;
  tool_command: string | null;
  initial_input: string | null;
  worktree_template: string | null;
  enabled: number;
}

interface MovedLoop {
  loop: string;
  session: Session;
  enabled: boolean;
}

export interface LoopMoveResult {
  moved: MovedLoop[];
  failed: Array<{ loop: string; reason: string }>;
}

export async function moveLoopsToTriggers(host: LoopMoveHost): Promise<LoopMoveResult> {
  const { db } = host;
  // SAFETY: PRAGMA table_info returns one row per column, each with its name.
  const columns = db.prepare('PRAGMA table_info(loops)').all().map(column => (column as { name: string }).name);
  if (!columns.includes('moved_to_session')) db.prepare('ALTER TABLE loops ADD COLUMN moved_to_session TEXT').run();
  // SAFETY: This SELECT reads rows of the loops table, represented by LoopRow.
  const loops = db.prepare('SELECT * FROM loops WHERE moved_to_session IS NULL ORDER BY created_at_ms ASC').all() as LoopRow[];
  const result: LoopMoveResult = { moved: [], failed: [] };
  for (const loop of loops) {
    try {
      const session = await moveLoop(host, loop);
      db.prepare('UPDATE loops SET moved_to_session = ? WHERE id = ?').run(session.id, loop.id);
      result.moved.push({ loop: loop.name, session, enabled: loop.enabled === 1 });
    } catch (error) {
      result.failed.push({ loop: loop.name, reason: reasonOf(error) });
    }
  }
  if (result.moved.length + result.failed.length > 0) await host.tell(movedCard(result));
  return result;
}

async function moveLoop(host: LoopMoveHost, loop: LoopRow): Promise<Session> {
  const sessions = await host.sessions();
  const own = loop.orchestration_session_id ? sessions.find(session => session.id === loop.orchestration_session_id && session.archived !== true) : undefined;
  // A Session that is gone or archived is made again, as a run of its loop did.
  const marker = `(loop ${loop.id})`;
  const { agent } = loop;
  const session = own ?? sessions.find(session => session.context.includes(marker)) ?? await host.createSession({
    // A name only an archived Session holds is free: creating the Session renames the archived one.
    name: freeName(loop.name, sessions.filter(other => other.archived !== true).map(other => other.name)),
    ...(isConfiguredAgent(agent) && { agent }),
    context: `Made from the loop “${loop.name}” when Loops became Session triggers ${marker}. Its trigger sends what each run of the loop did.`,
  });
  const prompt = own ? loop.initial_input ?? '' : runMessage(host, loop);
  // Moved before, up to the point a quit cut it short: its trigger is already there.
  if (session.triggers?.some(trigger => trigger.cron === loop.cron && trigger.prompt === prompt)) return session;
  const taken = (session.triggers ?? []).filter(trigger => trigger.cron !== undefined).map(trigger => trigger.name);
  await host.saveTrigger(session.id, { name: freeName(loop.name, taken, TRIGGER_NAME_MAX_LENGTH), prompt, cron: loop.cron, compact: false, enabled: loop.enabled === 1 });
  return session;
}

/** What a project loop's run did, as a message to the Session's agent. */
function runMessage(host: LoopMoveHost, loop: LoopRow): string {
  if (loop.project_id === null) {
    // A Session loop whose Session is gone: its prompt goes to the new one.
    return loop.initial_input ?? '';
  }
  const project = host.project(loop.project_id);
  if (!project) throw new PaneError('ERR_LOOP_PROJECT_GONE', `Its project (id ${loop.project_id}) is gone.`, 'Add a trigger to a Session yourself if you still want it.');
  const repo = `the repo ${project.name} (${project.path})`;
  if (loop.tool_command) {
    const input = loop.initial_input ? `\n\nOnce it starts, type this into it:\n\n${loop.initial_input}` : '';
    return `Run this command in ${repo} and tell me what it printed: \`${loop.tool_command}\`${input}`;
  }
  const agent = loop.agent ?? DEFAULT_AGENT_ID;
  const branch = loop.worktree_template ? `, on a new branch named ${loop.worktree_template}-<today's date>` : '';
  const work = loop.initial_input ? ` to do this:\n\n${loop.initial_input}` : '.';
  return `Start a new ${agentConfig(agent)?.label ?? agent} worker Pane in ${repo}${branch} (runpane panes create --repo "${project.name}" --agent ${agent})${work}\n\nDon't do the work here. When the worker reports, tell me what it did.`;
}

/** `name`, or `name 2`, `name 3` … when it is taken. */
function freeName(name: string, taken: string[], max = Infinity): string {
  const used = new Set(taken.map(other => other.trim().toLocaleLowerCase()));
  for (let number = 1; ; number += 1) {
    const suffix = number === 1 ? '' : ` ${number}`;
    const candidate = `${name.slice(0, max - suffix.length).trim()}${suffix}`;
    if (!used.has(candidate.toLocaleLowerCase())) return candidate;
  }
}

function movedCard({ moved, failed }: LoopMoveResult): NotifyQuestion {
  const count = moved.length;
  const title = count === 1 ? 'Your Loop is now a Session with a trigger' : `Your ${count} Loops are now Sessions with triggers`;
  const lines = moved.map(({ loop, session, enabled }) => `• ${loop} → ${session.name}${enabled ? '' : ' (paused)'}`);
  const notMoved = failed.map(({ loop, reason }) => `• ${loop} wasn't moved: ${reason}. Pane tries again when it next starts.`);
  const context = [
    'Loops are gone; Session triggers do their job. Each runs on the same schedule and sends its message to the Session\'s agent, which starts a worker for a project loop.',
    [...lines, ...notMoved].join('\n'),
    'Change or pause a trigger from its Session.',
  ].join('\n\n');
  const links = moved.slice(0, NOTIFY_LINKS_MAX).map(({ session }) => tabLink(session.name, session.internalSessionId, session.panelIds[session.agent]));
  return {
    // A card that waits: an info card is gone in seconds, likely before anyone looks after an update.
    ui: 'options',
    title: count === 0 ? `${failed.length === 1 ? 'Your Loop' : `${failed.length} Loops`} could not move to Session triggers` : title,
    context,
    choices: [{ label: 'Got it', recommended: true }],
    ...(links.length > 0 && { links }),
  };
}

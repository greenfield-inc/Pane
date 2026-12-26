import type { Database } from 'better-sqlite3-multiple-ciphers';
import type { OrchestrationSessionRecord } from '../../../../shared/types/orchestrationSession';
import type { SessionTriggerInput } from '../../../../shared/types/sessionTrigger';
import { TRIGGER_NAME_MAX_LENGTH } from '../../../../shared/types/sessionTrigger';
import { NOTIFY_LINKS_MAX, tabLink, type NotifyQuestion, type NotifyResult } from '../../../../shared/types/notify';
import type { MovedLoopsNotice } from '../../../../shared/types/loop';
import { agentConfig, DEFAULT_AGENT_ID, isConfiguredAgent } from '../../../../shared/agents';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { describeCron } from '../../../../shared/utils/loopSchedule';

/**
 * Loops became Session triggers (docs/LOOPS.md). On start, each loop not yet moved becomes a
 * repeating trigger: a Session loop's on its own Session, a project loop's on a new Session named
 * after it, whose agent starts that run's Pane in a fresh worktree. The loop's row stays, marked with
 * its Session and trigger and turned off, so nothing is lost, no loop moves twice and an older Pane
 * doesn't run it too. A loop that fails to move is tried again at the next start. A dialog and an
 * Approvals card say where they went, at each start until the person closes either one.
 */

type Session = Pick<OrchestrationSessionRecord, 'id' | 'name' | 'agent' | 'archived' | 'context' | 'triggers' | 'internalSessionId' | 'panelIds'>;

/** The one card about moved loops: each start replaces it, so there are never two. */
export const MOVED_LOOPS_CARD_ID = 'pane-moved-loops';
/** Where a moved loop's command and prompt are kept, inside its Session's folder. */
const LOOP_FILES = 'loop-files';

export interface LoopMoveHost {
  db: Database;
  sessions(): Promise<Session[]>;
  /** A new Session; its name is free. It doesn't become the selected Session. */
  createSession(input: { name: string; agent?: Session['agent']; context: string }): Promise<Session>;
  saveTrigger(sessionId: string, input: SessionTriggerInput & { id?: string }): Promise<{ id: string }>;
  /** Writes a file at `relativePath` inside the Session's folder. */
  writeSessionFile(sessionId: string, relativePath: string, content: string): Promise<void>;
  project(id: number): { name: string; path: string } | undefined;
  /** Posts the card that says where the loops went; true once the person clicks Got it. `seen` aborts when they closed the dialog. */
  tell(question: NotifyQuestion, seen: AbortSignal): Promise<boolean>;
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
  moved_to_session: string | null;
  moved_trigger: string | null;
  moved_told_at_ms: number | null;
}

export interface LoopMoveResult {
  moved: Array<{ loop: string; session: string }>;
  failed: Array<{ loop: string; reason: string }>;
  /** What the dialog shows; null with nothing to tell, or once the person was told. */
  notice(): MovedLoopsNotice | null;
  /** The person closed the dialog: they are told, and the card goes. */
  seen(): void;
  /** Settles when the card does: true if the person clicked Got it on it. */
  told: Promise<boolean>;
}

export async function moveLoopsToTriggers(host: LoopMoveHost): Promise<LoopMoveResult> {
  const { db } = host;
  // SAFETY: PRAGMA table_info returns one row per column, each with its name.
  const columns = db.prepare('PRAGMA table_info(loops)').all().map(column => (column as { name: string }).name);
  for (const column of ['moved_to_session TEXT', 'moved_trigger TEXT', 'moved_told_at_ms INTEGER']) {
    if (!columns.includes(column.split(' ')[0])) db.prepare(`ALTER TABLE loops ADD COLUMN ${column}`).run();
  }
  // SAFETY: This SELECT reads rows of the loops table, represented by LoopRow.
  const loops = db.prepare('SELECT * FROM loops WHERE moved_to_session IS NULL ORDER BY created_at_ms ASC').all() as LoopRow[];
  const moved: LoopMoveResult['moved'] = [];
  const failed: LoopMoveResult['failed'] = [];
  // Loops that could not move, and that the person hasn't been told about.
  const newlyFailed: LoopMoveResult['failed'] = [];
  const untoldIds: string[] = [];
  for (const loop of loops) {
    try {
      const { session, trigger } = await moveLoop(host, loop);
      // Turned off too, so going back to an older Pane doesn't run the loop beside its trigger.
      // Told that it could not move is not told where it went.
      db.prepare('UPDATE loops SET moved_to_session = ?, moved_trigger = ?, moved_told_at_ms = NULL, enabled = 0 WHERE id = ?').run(session.id, trigger, loop.id);
      moved.push({ loop: loop.name, session: session.name });
    } catch (error) {
      const failure = { loop: loop.name, reason: reasonOf(error) };
      failed.push(failure);
      if (loop.moved_told_at_ms === null) {
        newlyFailed.push(failure);
        untoldIds.push(loop.id);
      }
    }
  }
  // Every moved loop the person hasn't been told about yet, including those moved at an earlier start.
  // SAFETY: This SELECT reads rows of the loops table, represented by LoopRow.
  const untold = db.prepare('SELECT * FROM loops WHERE moved_to_session IS NOT NULL AND moved_told_at_ms IS NULL ORDER BY created_at_ms ASC').all() as LoopRow[];
  untoldIds.push(...untold.map(loop => loop.id));
  if (untoldIds.length === 0) return { moved, failed, notice: () => null, seen: () => undefined, told: Promise.resolve(false) };

  const sessions = await host.sessions();
  let notice: MovedLoopsNotice | null = movedNotice(untold, newlyFailed, sessions);
  const markTold = (): void => {
    const mark = db.prepare('UPDATE loops SET moved_told_at_ms = ? WHERE id = ?');
    for (const id of untoldIds) mark.run(Date.now(), id);
    notice = null;
  };
  const closed = new AbortController();
  const told = host.tell(movedCard(untold, newlyFailed, sessions), closed.signal).then(gotIt => {
    if (gotIt) markTold();
    return gotIt;
  });
  return { moved, failed, notice: () => notice, seen: () => { markTold(); closed.abort(); }, told };
}

async function moveLoop(host: LoopMoveHost, loop: LoopRow): Promise<{ session: Session; trigger: string }> {
  const sessions = await host.sessions();
  const own = loop.orchestration_session_id ? sessions.find(session => session.id === loop.orchestration_session_id && session.archived !== true) : undefined;
  // Before a Session is made for it: a loop that can't move leaves none behind.
  const project = own || loop.project_id === null ? undefined : host.project(loop.project_id);
  if (!own && loop.project_id !== null && !project) throw new PaneError('ERR_LOOP_PROJECT_GONE', 'Its project is no longer in Pane.', 'Add a trigger to a Session yourself if you still want it.');
  // A Session that is gone or archived is made again, as a run of its loop did.
  const marker = loopMarker(loop);
  const { agent } = loop;
  const session = own ?? sessions.find(session => session.context.includes(marker)) ?? await host.createSession({
    // A name only an archived Session holds is free: creating the Session renames the archived one.
    name: freeName(loop.name, sessions.filter(other => other.archived !== true).map(other => other.name)),
    ...(isConfiguredAgent(agent) && { agent }),
    context: `Made from the loop “${loop.name}” when Loops became Session triggers ${marker}. Its trigger sends what each run of the loop did.`,
  });
  const prompt = own ? loop.initial_input ?? '' : await runMessage(host, session.id, loop, project);
  const enabled = loop.enabled === 1;
  // The same trigger is already there: moved before, up to where a quit cut it short, or another
  // loop on this Session with the same schedule and prompt. If either loop was on, so is the trigger.
  const same = session.triggers?.find(trigger => trigger.cron === loop.cron && trigger.prompt === prompt);
  if (same) {
    if (enabled && !same.enabled) {
      const { name, cron, compact, compactMessage } = same;
      await host.saveTrigger(session.id, { id: same.id, name, prompt, cron, compact: compact === true, ...(compactMessage !== undefined && { compactMessage }), enabled: true });
    }
    return { session, trigger: same.id };
  }
  const taken = (session.triggers ?? []).filter(trigger => trigger.cron !== undefined).map(trigger => trigger.name);
  const trigger = await host.saveTrigger(session.id, { name: freeName(loop.name, taken, TRIGGER_NAME_MAX_LENGTH), prompt, cron: loop.cron, compact: false, enabled });
  return { session, trigger: trigger.id };
}

/**
 * A project loop's run, as a message to the Session's agent: start that run's Pane in a fresh
 * worktree, as the loop did. The command and the prompt go in files in the Session's folder and
 * reach `runpane panes create` from there, so quotes, backticks and new lines arrive exactly.
 */
async function runMessage(host: LoopMoveHost, sessionId: string, loop: LoopRow, project: ReturnType<LoopMoveHost['project']>): Promise<string> {
  if (!project) {
    // A Session loop whose Session is gone: its prompt goes to the new one.
    return loop.initial_input ?? '';
  }
  const files = `${LOOP_FILES}/${loop.id}`;
  const promptFile = `${files}.prompt`;
  if (loop.initial_input) await host.writeSessionFile(sessionId, promptFile, loop.initial_input);
  const prompt = loop.initial_input ? ` --prompt-file ${shellQuote(promptFile)}` : '';
  const base = loop.worktree_template ?? `loop-${slug(loop.name)}`;
  // A name two repos share is refused as --repo, so those are named by their path.
  // SAFETY: COUNT(*) returns one row with its count.
  const { count } = host.db.prepare('SELECT COUNT(*) AS count FROM projects WHERE name = ? COLLATE NOCASE').get(project.name) as { count: number };
  const create = `runpane panes create --repo ${shellQuote(count > 1 ? project.path : project.name)} --name ${shellQuote(`${base}-<YYYYMMDD-HHMM>`)}`;
  // Loops archived their runs' Panes past the last 10; nothing else does, so the agent does.
  const tidy = ` Then archive this loop's own older Panes, the ones named ${base}-<date and time> (runpane panes list), keeping the 10 newest: only those whose run has finished, each with runpane panes archive --pane <id> --yes, never --force.`;
  const start = `Start this run of the loop “${loop.name}” as a new Pane in the repo ${project.name}, in a worktree of its own. From this Session's folder, run`;
  const date = 'with the date and time now (24-hour) in place of <YYYYMMDD-HHMM>.';
  if (loop.tool_command) {
    const commandFile = `${files}.command`;
    await host.writeSessionFile(sessionId, commandFile, loop.tool_command);
    return `${start}:\n\n${create} --tool-command "$(cat ${shellQuote(commandFile)})"${prompt} --yes\n\n${date} The file holds the command exactly: pass it as it is, and don't run the command here or anywhere else. When it has finished, tell me what it printed (runpane panels output).${tidy}`;
  }
  const id = loop.agent ?? DEFAULT_AGENT_ID;
  return `${start} it with a ${agentConfig(id)?.label ?? id} worker:\n\n${create} --agent ${id}${prompt} --yes\n\n${date}${loop.initial_input ? ' The file holds the worker\'s instructions exactly.' : ''} Don't do the work here. When the worker reports, tell me what it did.${tidy}`;
}

/** In the context of a Session made for this loop. */
function loopMarker(loop: LoopRow): string {
  return `(loop ${loop.id})`;
}

/** `text` as one single-quoted shell word. */
function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** The loop's name as a worktree name, as loops named their runs' worktrees. */
function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'loop';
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

/** The Session a moved loop went to, while it exists, and whether its trigger is paused. */
function destination(loop: LoopRow, sessions: Session[]) {
  const session = sessions.find(one => one.id === loop.moved_to_session);
  return { session, paused: session?.triggers?.find(trigger => trigger.id === loop.moved_trigger)?.enabled === false };
}

function movedNotice(untold: LoopRow[], failed: LoopMoveResult['failed'], sessions: Session[]): MovedLoopsNotice {
  return {
    moved: untold.map(loop => {
      const { session, paused } = destination(loop, sessions);
      return {
        loop: loop.name,
        // Left off so the line fits the dialog.
        schedule: describeCron(loop.cron).replace(' (Monday to Friday)', ''),
        paused,
        ...(session && { session: { id: session.id, name: session.name, isNew: session.context.includes(loopMarker(loop)), archived: session.archived === true } }),
      };
    }),
    failed,
  };
}

function movedCard(untold: LoopRow[], failed: LoopMoveResult['failed'], sessions: Session[]): NotifyQuestion {
  const moved = untold.map(loop => ({ loop: loop.name, ...destination(loop, sessions) }));
  const count = moved.length;
  const title = count === 1 ? 'Your Loop is now a Session with a trigger' : `Your ${count} Loops are now Sessions with triggers`;
  const lines = moved.map(({ loop, session, paused }) => `• ${loop} → ${session ? session.name : 'a Session since deleted'}${paused ? ' (paused)' : ''}`);
  const notMoved = failed.map(({ loop, reason }) => `• ${loop} wasn't moved: ${reason}. Pane tries again when it next starts.`);
  const context = [
    'Loops are gone; Session triggers do their job. Each runs on the same schedule and sends its message to the Session\'s agent, which starts a new Pane for a project loop\'s run.',
    [...lines, ...notMoved].join('\n'),
    'Change or pause a trigger from its Session.',
  ].join('\n\n');
  const links = moved.flatMap(({ session }) => session ? [tabLink(session.name, session.internalSessionId, session.panelIds[session.agent])] : []).slice(0, NOTIFY_LINKS_MAX);
  return {
    // A card that waits: an info card is gone in seconds, likely before anyone looks after an update.
    ui: 'options',
    title: count === 0 ? `${failed.length === 1 ? 'Your Loop' : `${failed.length} Loops`} could not move to Session triggers` : title,
    context,
    choices: [{ label: 'Got it', recommended: true }],
    ...(links.length > 0 && { links }),
  };
}

/**
 * Asks until the card has an answer, true for Got it. While Approvals is off nothing can be asked,
 * so it asks again when Approvals is turned on, unless the person closed the dialog (`seen`) by then.
 */
export function askUntilAnswered(ask: () => Promise<NotifyResult>, approvalsOn: () => boolean, onSettingsChanged: (listener: () => void) => () => void, seen: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    const post = (): void => {
      ask().then(result => {
        if ('unavailable' in result && !approvalsOn() && !seen.aborted) {
          const stop = onSettingsChanged(() => {
            if (!approvalsOn()) return;
            stop();
            post();
          });
          seen.addEventListener('abort', () => { stop(); resolve(false); }, { once: true });
          return;
        }
        resolve('answer' in result);
      }, () => resolve(false));
    };
    post();
  });
}

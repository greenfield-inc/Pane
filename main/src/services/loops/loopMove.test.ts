import { describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3-multiple-ciphers';
import type { NotifyQuestion } from '../../../../shared/types/notify';
import { savedTrigger } from '../sessionTriggers';
import { createLoopTestDb } from './loopTestDb';
import { moveLoopsToTriggers, type LoopMoveHost } from './loopMove';

type Session = Awaited<ReturnType<LoopMoveHost['sessions']>>[number];

function session(id: string, name: string, extra: Partial<Session> = {}): Session {
  return {
    id, name, agent: 'claude', archived: false, context: '', triggers: [], internalSessionId: `${id}-pane`,
    // SAFETY: the move reads only the panel id of the Session's own agent; these three cover every agent a test uses.
    panelIds: { claude: `${id}-claude`, codex: `${id}-codex`, cursor: `${id}-cursor` } as Session['panelIds'], ...extra,
  };
}

function fixture(sessions: Session[] = []) {
  const db = createLoopTestDb();
  const cards: NotifyQuestion[] = [];
  let made = 0;
  const host: LoopMoveHost = {
    db,
    sessions: async () => structuredClone(sessions),
    createSession: async ({ name, agent, context }) => {
      // As the real store does: an active Session's name is refused, an archived one gives its name up.
      const holder = sessions.find(other => other.name.toLowerCase() === name.toLowerCase());
      if (holder && !holder.archived) throw new Error(`A Session named ${name} already exists`);
      if (holder) holder.name = `${holder.name} (archived Dec 21)`;
      // SAFETY: the move passes only a configured agent, which is a Session agent.
      const created = session(`new-${++made}`, name, { context, agent: (agent ?? 'claude') as Session['agent'] });
      sessions.push(created);
      return structuredClone(created);
    },
    saveTrigger: async (sessionId, input) => {
      const target = sessions.find(item => item.id === sessionId)!;
      target.triggers = [...target.triggers ?? [], savedTrigger(`t-${target.triggers?.length ?? 0}`, input, undefined, target, Date.now())];
    },
    project: id => (id === 1 ? { name: 'Pane', path: '/repos/pane' } : undefined),
    tell: async question => { cards.push(question); },
  };
  return { db, host, sessions, cards };
}

let created = 0;
function addLoop(db: Database.Database, loop: { name: string; project?: number; session?: string; agent?: string; command?: string; prompt?: string; template?: string; enabled?: boolean; cron?: string }): string {
  const id = `loop-${++created}`;
  db.prepare(`INSERT INTO loops (id, name, project_id, orchestration_session_id, cron, agent, tool_command, initial_input, worktree_template, enabled, schedule_from_ms, created_at_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`).run(id, loop.name, loop.project ?? null, loop.session ?? null, loop.cron ?? '0 9 * * 1-5',
    loop.command ? null : loop.agent ?? 'claude', loop.command ?? null, loop.prompt ?? null, loop.template ?? null, loop.enabled === false ? 0 : 1, created);
  return id;
}

describe('moveLoopsToTriggers', () => {
  it('puts a Session loop on its own Session as a repeating trigger with the same schedule and prompt', async () => {
    const { db, host, sessions, cards } = fixture([session('s1', 'Triage')]);
    const id = addLoop(db, { name: 'Morning triage', session: 's1', prompt: 'Triage the new issues', cron: '0 9 * * 1-5' });

    const result = await moveLoopsToTriggers(host);

    expect(result.failed).toEqual([]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].triggers).toEqual([expect.objectContaining({ name: 'Morning triage', prompt: 'Triage the new issues', cron: '0 9 * * 1-5', enabled: true })]);
    expect(db.prepare('SELECT moved_to_session FROM loops WHERE id = ?').get(id)).toEqual({ moved_to_session: 's1' });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ ui: 'options', choices: [{ label: 'Got it' }], title: 'Your Loop is now a Session with a trigger', links: [{ label: 'Triage', pane: 's1-pane', panel: 's1-claude' }] });
  });

  it('gives a project loop a new Session named after it, whose trigger tells the agent to start a worker in the repo', async () => {
    const { db, host, sessions } = fixture();
    addLoop(db, { name: 'Nightly sweep', project: 1, agent: 'codex', prompt: 'Fix flaky tests', template: 'sweep', cron: '0 3 * * *' });

    await moveLoopsToTriggers(host);

    expect(sessions).toHaveLength(1);
    const [made] = sessions;
    expect(made).toMatchObject({ name: 'Nightly sweep', agent: 'codex' });
    expect(made.context).toContain('Made from the loop “Nightly sweep”');
    const [trigger] = made.triggers!;
    expect(trigger).toMatchObject({ name: 'Nightly sweep', cron: '0 3 * * *', enabled: true });
    expect(trigger.prompt).toContain('Start a new Codex worker Pane in the repo Pane (/repos/pane), on a new branch named sweep-');
    expect(trigger.prompt).toContain('runpane panes create --repo "Pane" --agent codex');
    expect(trigger.prompt).toContain('Fix flaky tests');
  });

  it('tells a custom-command loop\'s Session to run the command in the repo and report', async () => {
    const { db, host, sessions } = fixture();
    addLoop(db, { name: 'Deps report', project: 1, command: './scripts/deps.sh' });

    await moveLoopsToTriggers(host);

    expect(sessions[0].triggers![0].prompt).toBe('Run this command in the repo Pane (/repos/pane) and tell me what it printed: `./scripts/deps.sh`');
  });

  it('makes a disabled loop a paused trigger', async () => {
    const { db, host, sessions, cards } = fixture([session('s1', 'Triage')]);
    addLoop(db, { name: 'Weekly', session: 's1', prompt: 'Sum up the week', enabled: false });
    addLoop(db, { name: 'Nightly', project: 1, prompt: 'Sweep', enabled: false });

    await moveLoopsToTriggers(host);

    expect(sessions.flatMap(item => item.triggers ?? []).map(trigger => trigger.enabled)).toEqual([false, false]);
    expect(cards[0].title).toBe('Your 2 Loops are now Sessions with triggers');
    expect(cards[0].context).toContain('• Weekly → Triage (paused)');
    expect(cards[0].context).toContain('• Nightly → Nightly (paused)');
  });

  it('numbers a new Session whose name an active Session has, takes one only an archived Session has, and numbers a taken trigger name', async () => {
    const { db, host, sessions } = fixture([
      session('s1', 'Nightly', { archived: true }),
      session('s3', 'Support'),
      session('s2', 'Triage', { triggers: [savedTrigger('old', { name: 'Standup', prompt: 'Hi', cron: '0 9 * * *', compact: false, enabled: true }, undefined, session('s2', 'Triage'), Date.now())] }),
    ]);
    addLoop(db, { name: 'Nightly', project: 1, prompt: 'Sweep' });
    addLoop(db, { name: 'Support', project: 1, prompt: 'Sort the inbox' });
    addLoop(db, { name: 'standup', session: 's2', prompt: 'Post the standup' });

    await moveLoopsToTriggers(host);

    expect(sessions.map(item => item.name)).toEqual(['Nightly (archived Dec 21)', 'Support', 'Triage', 'Nightly', 'Support 2']);
    expect(sessions[2].triggers!.map(trigger => trigger.name)).toEqual(['Standup', 'standup 2']);
  });

  it('makes a new Session for a Session loop whose Session was archived, sending the prompt as it was', async () => {
    const { db, host, sessions } = fixture([session('s1', 'Old triage', { archived: true })]);
    addLoop(db, { name: 'Triage', session: 's1', prompt: 'Triage the new issues' });

    await moveLoopsToTriggers(host);

    expect(sessions[1]).toMatchObject({ name: 'Triage', triggers: [expect.objectContaining({ prompt: 'Triage the new issues' })] });
  });

  it('does nothing the second time, and posts no card when there are no loops', async () => {
    const { db, host, sessions, cards } = fixture([session('s1', 'Triage')]);
    await moveLoopsToTriggers(host);
    expect(cards).toEqual([]);

    addLoop(db, { name: 'Nightly', project: 1, prompt: 'Sweep' });
    addLoop(db, { name: 'Triage loop', session: 's1', prompt: 'Triage' });
    await moveLoopsToTriggers(host);
    const after = structuredClone(sessions);

    expect(await moveLoopsToTriggers(host)).toEqual({ moved: [], failed: [] });
    expect(sessions).toEqual(after);
    expect(cards).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS count FROM loops').get()).toEqual({ count: 2 });
  });

  it('finishes a move a quit cut short without a second Session or trigger', async () => {
    const { db, host, sessions } = fixture();
    const id = addLoop(db, { name: 'Nightly', project: 1, prompt: 'Sweep' });
    await moveLoopsToTriggers(host);
    db.prepare('UPDATE loops SET moved_to_session = NULL WHERE id = ?').run(id);

    await moveLoopsToTriggers(host);

    expect(sessions).toHaveLength(1);
    expect(sessions[0].triggers).toHaveLength(1);
  });

  it('leaves a loop that could not move for the next start, and says so', async () => {
    const { db, host, cards } = fixture();
    const id = addLoop(db, { name: 'Nightly', project: 1, prompt: 'Sweep' });
    host.createSession = async () => { throw new Error('The disk is full.'); };

    const result = await moveLoopsToTriggers(host);

    expect(result.failed).toEqual([{ loop: 'Nightly', reason: 'The disk is full' }]);
    expect(db.prepare('SELECT moved_to_session FROM loops WHERE id = ?').get(id)).toEqual({ moved_to_session: null });
    expect(cards[0].title).toBe('Your Loop could not move to Session triggers');
  });
});

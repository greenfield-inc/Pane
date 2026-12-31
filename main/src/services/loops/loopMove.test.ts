import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3-multiple-ciphers';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyQuestion, type NotifyResult } from '../../../../shared/types/notify';
import { ApprovalStore } from '../approvals/approvalStore';
import { NotifyQueue } from '../notify/notifyQueue';
import { savedTrigger } from '../sessionTriggers';
import { createLoopTestDb } from './loopTestDb';
import { askUntilAnswered, MOVED_LOOPS_CARD_ID, moveLoopsToTriggers, type LoopMoveHost } from './loopMove';

type Session = Awaited<ReturnType<LoopMoveHost['sessions']>>[number];

function session(id: string, name: string, extra: Partial<Session> = {}): Session {
  return {
    id, name, agent: 'claude', archived: false, context: '', triggers: [], internalSessionId: `${id}-pane`,
    // SAFETY: the move reads only the panel id of the Session's own agent; these three cover every agent a test uses.
    panelIds: { claude: `${id}-claude`, codex: `${id}-codex`, cursor: `${id}-cursor` } as Session['panelIds'], ...extra,
  };
}

const PROJECTS = [{ id: 1, name: 'Pane', path: '/repos/pane' }, { id: 2, name: 'Bob\'s app', path: '/repos/bob' }];

function fixture(sessions: Session[] = [], gotIt = false) {
  const db = createLoopTestDb();
  db.prepare("INSERT INTO projects (id, name, path) VALUES (2, 'Bob''s app', '/repos/bob')").run();
  const cards: NotifyQuestion[] = [];
  const files = new Map<string, string>();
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
      const triggers = target.triggers ?? [];
      const id = input.id ?? `t-${sessionId}-${triggers.length}`;
      const trigger = savedTrigger(id, input, triggers.find(other => other.id === id), target, Date.now());
      target.triggers = input.id ? triggers.map(other => other.id === id ? trigger : other) : [...triggers, trigger];
      return { id };
    },
    writeSessionFile: async (sessionId, relativePath, content) => { files.set(`${sessionId}/${relativePath}`, content); },
    project: id => PROJECTS.find(project => project.id === id),
    tell: async question => { cards.push(question); return gotIt; },
  };
  return { db, host, sessions, cards, files };
}

let created = 0;
function addLoop(db: Database.Database, loop: { name: string; project?: number; session?: string; agent?: string; command?: string; prompt?: string; template?: string; enabled?: boolean; cron?: string }): string {
  const id = `loop-${++created}`;
  db.prepare(`INSERT INTO loops (id, name, project_id, orchestration_session_id, cron, agent, tool_command, initial_input, worktree_template, enabled, schedule_from_ms, created_at_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`).run(id, loop.name, loop.project ?? null, loop.session ?? null, loop.cron ?? '0 9 * * 1-5',
    loop.command ? null : loop.agent ?? 'claude', loop.command ?? null, loop.prompt ?? null, loop.template ?? null, loop.enabled === false ? 0 : 1, created);
  return id;
}

/** The `runpane panes create` line of a trigger's message. */
const createLine = (prompt: string): string => prompt.split('\n').find(line => line.startsWith('runpane panes create'))!;

/** Runs a trigger's `runpane panes create` line in a real shell, as the agent would, and returns the words runpane gets. */
function runInShell(line: string, files: Map<string, string>, sessionId: string): string[] {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-move-'));
  for (const [key, content] of files) {
    if (!key.startsWith(`${sessionId}/`)) continue;
    const file = path.join(folder, key.slice(sessionId.length + 1));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  fs.mkdirSync(path.join(folder, 'bin'));
  fs.writeFileSync(path.join(folder, 'bin', 'runpane'), '#!/bin/sh\nfor word in "$@"; do printf \'%s\\0\' "$word"; done\n', { mode: 0o755 });
  const out = execFileSync('/bin/sh', ['-c', line.replace('<YYYYMMDD-HHMM>', '20261222-0300')], { cwd: folder, env: { PATH: `${path.join(folder, 'bin')}:/usr/bin:/bin` } });
  fs.rmSync(folder, { recursive: true, force: true });
  return out.toString('utf8').split('\0').slice(0, -1);
}

describe('moveLoopsToTriggers', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('puts a Session loop on its own Session as a repeating trigger with the same schedule and prompt', async () => {
    const { db, host, sessions, cards } = fixture([session('s1', 'Triage')]);
    const id = addLoop(db, { name: 'Morning triage', session: 's1', prompt: 'Triage the new issues', cron: '0 9 * * 1-5' });

    const result = await moveLoopsToTriggers(host);

    expect(result.failed).toEqual([]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].triggers).toEqual([expect.objectContaining({ name: 'Morning triage', prompt: 'Triage the new issues', cron: '0 9 * * 1-5', enabled: true })]);
    expect(db.prepare('SELECT moved_to_session, moved_trigger, enabled FROM loops WHERE id = ?').get(id)).toEqual({ moved_to_session: 's1', moved_trigger: sessions[0].triggers![0].id, enabled: 0 });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ ui: 'options', choices: [{ label: 'Got it' }], title: 'Your Loop is now a Session with a trigger', links: [{ label: 'Triage', pane: 's1-pane', panel: 's1-claude' }] });
  });

  it('gives a project loop a new Session whose trigger starts a named worker Pane with the loop\'s exact prompt, never in the checkout', async () => {
    const { db, host, sessions, files } = fixture();
    const prompt = 'Fix the flaky tests in `src/` that say "it\'s slow"\nthen open one PR.';
    const id = addLoop(db, { name: 'Nightly sweep', project: 1, agent: 'codex', prompt, template: 'sweep', cron: '0 3 * * *' });

    await moveLoopsToTriggers(host);

    const [made] = sessions;
    expect(made).toMatchObject({ name: 'Nightly sweep', agent: 'codex' });
    expect(made.context).toContain('Made from the loop “Nightly sweep”');
    const [trigger] = made.triggers!;
    expect(trigger).toMatchObject({ name: 'Nightly sweep', cron: '0 3 * * *', enabled: true });
    expect(trigger.prompt).not.toContain('/repos/pane');
    expect(createLine(trigger.prompt)).toBe(`runpane panes create --repo 'Pane' --name 'sweep-<YYYYMMDD-HHMM>' --agent codex --prompt-file 'loop-files/${id}.prompt' --yes`);
    expect(files.get(`${made.id}/loop-files/${id}.prompt`)).toBe(prompt);
  });

  it('gives a command loop a trigger that starts the command in a new Pane of its own, and the command reaches runpane exactly', async () => {
    const { db, host, sessions, files } = fixture();
    const command = 'git reset --hard origin/main && echo "built `date`" \\\n  && printf \'%s\' "$HOME" $(whoami)';
    const id = addLoop(db, { name: 'Nightly build!', project: 2, command, prompt: 'y' });

    await moveLoopsToTriggers(host);

    const { prompt } = sessions[0].triggers![0];
    expect(prompt).not.toContain('/repos/bob');
    expect(prompt).not.toContain('git reset');
    expect(prompt).toContain('don\'t run the command here or anywhere else');
    expect(createLine(prompt)).toBe(`runpane panes create --repo 'Bob'\\''s app' --name 'loop-nightly-build-<YYYYMMDD-HHMM>' --tool-command "$(cat 'loop-files/${id}.command')" --prompt-file 'loop-files/${id}.prompt' --yes`);
    expect(files.get(`${sessions[0].id}/loop-files/${id}.command`)).toBe(command);
  });

  // The agent's shell is a POSIX one (Git Bash on Windows); the test machine's Windows has no /bin/sh.
  it.skipIf(process.platform === 'win32')('passes the command and prompt to runpane exactly when a real shell runs the message\'s line', async () => {
    const { db, host, sessions, files } = fixture();
    const command = 'git reset --hard origin/main && echo "built `date`" \\\n  && printf \'%s\' "$HOME" $(whoami)';
    const commandLoop = addLoop(db, { name: 'Nightly build!', project: 2, command, prompt: 'y' });
    const agentLoop = addLoop(db, { name: 'Nightly sweep', project: 1, agent: 'codex', prompt: 'Fix `it`\n"now"', template: 'sweep' });

    await moveLoopsToTriggers(host);

    expect(runInShell(createLine(sessions[0].triggers![0].prompt), files, sessions[0].id)).toEqual(['panes', 'create', '--repo', 'Bob\'s app', '--name', 'loop-nightly-build-20261222-0300', '--tool-command', command, '--prompt-file', `loop-files/${commandLoop}.prompt`, '--yes']);
    expect(runInShell(createLine(sessions[1].triggers![0].prompt), files, sessions[1].id)).toEqual(['panes', 'create', '--repo', 'Pane', '--name', 'sweep-20261222-0300', '--agent', 'codex', '--prompt-file', `loop-files/${agentLoop}.prompt`, '--yes']);
  });

  it('names the repo by its path when another repo has the same name, so runpane panes create isn\'t refused', async () => {
    const { db, host, sessions } = fixture();
    db.prepare("INSERT INTO projects (id, name, path) VALUES (3, 'pane', '/work/pane')").run();
    addLoop(db, { name: 'Nightly sweep', project: 1, prompt: 'Sweep', template: 'sweep' });
    addLoop(db, { name: 'Bob nightly', project: 2, command: 'make' });

    await moveLoopsToTriggers(host);

    expect(createLine(sessions[0].triggers![0].prompt)).toContain("runpane panes create --repo '/repos/pane' --name 'sweep-<YYYYMMDD-HHMM>'");
    expect(createLine(sessions[1].triggers![0].prompt)).toContain("runpane panes create --repo 'Bob'\\''s app' ");
  });

  it('has the agent archive the loop\'s own finished Panes past the 10 newest, as loops did, never with --force', async () => {
    const { db, host, sessions } = fixture();
    addLoop(db, { name: 'Nightly sweep', project: 1, prompt: 'Sweep', template: 'sweep' });
    addLoop(db, { name: 'Nightly build', project: 1, command: 'make' });

    await moveLoopsToTriggers(host);

    const [agentRun, commandRun] = sessions.map(made => made.triggers![0].prompt);
    expect(agentRun).toMatch(/When the worker reports, tell me what it did\. Then archive this loop's own older Panes, the ones named sweep-<date and time> \(runpane panes list\), keeping the 10 newest: only those whose run has finished, each with runpane panes archive --pane <id> --yes, never --force\.$/);
    expect(commandRun).toContain('tell me what it printed (runpane panels output). Then archive this loop\'s own older Panes, the ones named loop-nightly-build-<date and time>');
  });

  it('makes a disabled loop a paused trigger, and turns every moved loop off so an older Pane doesn\'t run it too', async () => {
    const { db, host, sessions, cards } = fixture([session('s1', 'Triage')]);
    addLoop(db, { name: 'Weekly', session: 's1', prompt: 'Sum up the week', enabled: false });
    addLoop(db, { name: 'Nightly', project: 1, prompt: 'Sweep', enabled: false });
    addLoop(db, { name: 'Daily', project: 1, prompt: 'Check' });

    await moveLoopsToTriggers(host);

    expect(sessions.flatMap(item => item.triggers ?? []).map(trigger => trigger.enabled)).toEqual([false, false, true]);
    expect(db.prepare('SELECT DISTINCT enabled FROM loops').all()).toEqual([{ enabled: 0 }]);
    expect(cards[0].title).toBe('Your 3 Loops are now Sessions with triggers');
    expect(cards[0].context).toContain('• Weekly → Triage (paused)');
    expect(cards[0].context).toContain('• Nightly → Nightly (paused)');
    expect(cards[0].context).toContain('• Daily → Daily\n');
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

  it.each([
    { order: 'the paused one first', enabled: [false, true] },
    { order: 'the active one first', enabled: [true, false] },
  ])('makes two loops on one Session with the same schedule and prompt one active trigger ($order)', async ({ enabled }) => {
    const { db, host, sessions, cards } = fixture([session('s1', 'Triage')]);
    addLoop(db, { name: 'a', session: 's1', prompt: 'Triage', enabled: enabled[0] });
    addLoop(db, { name: 'b', session: 's1', prompt: 'Triage', enabled: enabled[1] });

    await moveLoopsToTriggers(host);

    expect(sessions[0].triggers).toEqual([expect.objectContaining({ name: 'a', enabled: true })]);
    expect(cards[0].context).toContain('• a → Triage\n• b → Triage\n');
  });

  it('does nothing the second time, and posts no card when there are no loops', async () => {
    const { db, host, sessions, cards } = fixture([session('s1', 'Triage')], true);
    await (await moveLoopsToTriggers(host)).told;
    expect(cards).toEqual([]);

    addLoop(db, { name: 'Nightly', project: 1, prompt: 'Sweep' });
    addLoop(db, { name: 'Triage loop', session: 's1', prompt: 'Triage' });
    await (await moveLoopsToTriggers(host)).told;
    const after = structuredClone(sessions);

    const again = await moveLoopsToTriggers(host);
    expect(again).toMatchObject({ moved: [], failed: [] });
    expect(sessions).toEqual(after);
    expect(cards).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS count FROM loops').get()).toEqual({ count: 2 });
  });

  it('posts the card again at each start, listing every moved loop, until the person clicks Got it', async () => {
    const { db, host, cards } = fixture();
    addLoop(db, { name: 'One', project: 1, prompt: 'a' });
    addLoop(db, { name: 'Two', project: 1, prompt: 'b' });
    addLoop(db, { name: 'Three', project: 1, prompt: 'c' });
    // The first start is cut short after two loops.
    const make = host.createSession;
    let count = 0;
    host.createSession = async input => { if (++count === 3) throw new Error('Pane quit.'); return make(input); };
    await (await moveLoopsToTriggers(host)).told;
    host.createSession = make;
    expect(cards[0].context).toContain('• Three wasn\'t moved');

    // The next start isn't answered either: the card names all three.
    await (await moveLoopsToTriggers(host)).told;
    expect(cards[1].title).toBe('Your 3 Loops are now Sessions with triggers');

    host.tell = async question => { cards.push(question); return true; };
    await (await moveLoopsToTriggers(host)).told;
    expect(cards).toHaveLength(3);
    expect(db.prepare('SELECT COUNT(*) AS count FROM loops WHERE moved_told_at_ms IS NOT NULL').get()).toEqual({ count: 3 });

    await (await moveLoopsToTriggers(host)).told;
    expect(cards).toHaveLength(3);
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
    expect(db.prepare('SELECT moved_to_session, enabled FROM loops WHERE id = ?').get(id)).toEqual({ moved_to_session: null, enabled: 1 });
    expect(cards[0].title).toBe('Your Loop could not move to Session triggers');
  });

  it('shows the card again after a restart before Got it, one at a time, in the real Approvals queue', async () => {
    vi.useFakeTimers();
    const { db, host } = fixture();
    addLoop(db, { name: 'Nightly', project: 1, prompt: 'Sweep' });
    const queueOn = () => new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [], machine: 'mini', store: new ApprovalStore(db, 'mini'), inUse: () => true });
    const wired = (queue: NotifyQueue): LoopMoveHost => ({ ...host, tell: (question, seen) => {
      seen.addEventListener('abort', () => queue.settle(MOVED_LOOPS_CARD_ID, 'Got it'));
      return askUntilAnswered(() => queue.ask({ question, source: { name: 'Pane', agent: 'Pane' }, id: MOVED_LOOPS_CARD_ID }), () => true, () => () => undefined, seen);
    } });
    const waiting = (queue: NotifyQueue) => queue.snapshot().items.filter(item => item.state === 'waiting').map(item => item.title);

    let queue = queueOn();
    await moveLoopsToTriggers(wired(queue));
    expect(waiting(queue)).toEqual(['Your Loop is now a Session with a trigger']);
    queue.prepareForQuit();
    queue.dispose();

    queue = queueOn();
    expect(waiting(queue)).toEqual([]);
    const { told, notice } = await moveLoopsToTriggers(wired(queue));
    expect(notice()).not.toBeNull();
    expect(waiting(queue)).toEqual(['Your Loop is now a Session with a trigger']);

    queue.run({ type: 'answer', id: MOVED_LOOPS_CARD_ID, answer: { picks: ['Got it'], text: '' } });
    await vi.advanceTimersByTimeAsync(10_000);
    await told;
    // The dialog has nothing left to say.
    expect(notice()).toBeNull();
    queue.dispose();

    queue = queueOn();
    expect((await moveLoopsToTriggers(wired(queue))).notice()).toBeNull();
    expect(waiting(queue)).toEqual([]);
    queue.dispose();
  });

  it('closing the dialog clears the Approvals card, and neither comes back at the next start', async () => {
    const { db, host } = fixture();
    addLoop(db, { name: 'Nightly', project: 1, prompt: 'Sweep' });
    const queue = new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [], machine: 'mini', store: new ApprovalStore(db, 'mini'), inUse: () => true });
    host.tell = (question, seen) => {
      seen.addEventListener('abort', () => queue.settle(MOVED_LOOPS_CARD_ID, 'Got it'));
      return askUntilAnswered(() => queue.ask({ question, source: { name: 'Pane', agent: 'Pane' }, id: MOVED_LOOPS_CARD_ID }), () => true, () => () => undefined, seen);
    };
    const card = () => queue.snapshot().items.find(item => item.id === MOVED_LOOPS_CARD_ID);
    const first = await moveLoopsToTriggers(host);
    expect(card()?.state).toBe('waiting');

    first.seen();
    await first.told;

    expect(first.notice()).toBeNull();
    expect(card()).toMatchObject({ state: 'answered', answerSummary: 'Got it' });
    expect((await moveLoopsToTriggers(host)).notice()).toBeNull();
    expect(card()?.state).toBe('answered');
    queue.dispose();
  });

  it('tells the dialog each loop\'s schedule, Session and pause, and tells someone without loops nothing', async () => {
    const { db, host } = fixture([session('s1', 'Support replies'), session('s2', 'Release notes')]);
    expect((await moveLoopsToTriggers(host)).notice()).toBeNull();
    addLoop(db, { name: 'Morning triage', session: 's1', prompt: 'Triage', cron: '30 8 * * 1-5' });
    addLoop(db, { name: 'Release notes', project: 1, prompt: 'Draft', cron: '0 16 * * 5' });
    addLoop(db, { name: 'Flaky test hunt', project: 1, prompt: 'Hunt', cron: '0 23 * * *', enabled: false });

    expect((await moveLoopsToTriggers(host)).notice()).toEqual({
      moved: [
        { loop: 'Morning triage', schedule: 'Every weekday at 8:30 AM', paused: false, session: { id: 's1', name: 'Support replies', isNew: false, archived: false } },
        { loop: 'Release notes', schedule: 'Weekly on Friday at 4:00 PM', paused: false, session: { id: 'new-1', name: 'Release notes 2', isNew: true, archived: false } },
        { loop: 'Flaky test hunt', schedule: 'Daily at 11:00 PM', paused: true, session: { id: 'new-2', name: 'Flaky test hunt', isNew: true, archived: false } },
      ],
      failed: [],
    });
  });

  it('tells the person once about a loop whose project is gone, and makes no Session for it', async () => {
    const { db, host, sessions, cards } = fixture();
    db.pragma('foreign_keys = OFF');
    addLoop(db, { name: 'Old blog backup', project: 9, prompt: 'Back up' });

    const first = await moveLoopsToTriggers(host);
    expect(first.notice()).toEqual({ moved: [], failed: [{ loop: 'Old blog backup', reason: 'Its project is no longer in Pane' }] });
    first.seen();
    const second = await moveLoopsToTriggers(host);

    expect(second.failed).toHaveLength(1);
    expect(second.notice()).toBeNull();
    expect(cards).toHaveLength(1);
    expect(sessions).toEqual([]);
  });

  it('tells the person where a loop went when it moves after they were told it could not', async () => {
    const { db, host, cards } = fixture([], true);
    addLoop(db, { name: 'Nightly', project: 1, prompt: 'Sweep' });
    const make = host.createSession;
    host.createSession = async () => { throw new Error('The disk is full.'); };
    await (await moveLoopsToTriggers(host)).told;
    host.createSession = make;

    await (await moveLoopsToTriggers(host)).told;

    expect(cards.map(card => card.title)).toEqual(['Your Loop could not move to Session triggers', 'Your Loop is now a Session with a trigger']);
  });
});

describe('askUntilAnswered', () => {
  it('waits while Approvals is off and asks again once it is turned on; true only for Got it', async () => {
    let on = false;
    const listeners = new Set<() => void>();
    const results: NotifyResult[] = [{ unavailable: 'Approvals are off in Pane.', next: '' }, { answer: 'Got it' }];
    const ask = vi.fn(async () => results.shift()!);
    const answered = askUntilAnswered(ask, () => on, listener => { listeners.add(listener); return () => listeners.delete(listener); }, new AbortController().signal);
    await Promise.resolve();
    await Promise.resolve();

    for (const listener of [...listeners]) listener();
    expect(ask).toHaveBeenCalledTimes(1);
    on = true;
    for (const listener of [...listeners]) listener();

    expect(await answered).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(listeners.size).toBe(0);
    expect(await askUntilAnswered(async () => ({ unavailable: 'Closed: the asker stopped waiting.', next: '' }), () => true, () => () => undefined, new AbortController().signal)).toBe(false);
  });

  it('never asks once the person closed the dialog while Approvals was off', async () => {
    let on = false;
    const listeners = new Set<() => void>();
    const ask = vi.fn(async (): Promise<NotifyResult> => ({ unavailable: 'Approvals are off in Pane.', next: '' }));
    const dialog = new AbortController();
    const answered = askUntilAnswered(ask, () => on, listener => { listeners.add(listener); return () => listeners.delete(listener); }, dialog.signal);
    await vi.waitFor(() => expect(listeners.size).toBe(1));

    dialog.abort();
    on = true;
    for (const listener of [...listeners]) listener();

    expect(await answered).toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

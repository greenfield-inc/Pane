import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceJournal } from './workspaceJournal';

describe('durable PR event delivery', () => {
  it('keeps the old baseline and cursor on a failed write, then publishes a readable journal before waking', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pane-journal-'));
    try {
      const filePath = path.join(directory, 'journal.json');
      const journal = new WorkspaceJournal({ filePath });
      journal.commitGithubState({ head: 'old' }, []);
      const wake = journal.waitAfter(0, { kinds: ['pr.head'] }, 1000).then(result => {
        const disk = new WorkspaceJournal({ filePath });
        expect(disk.githubState).toEqual({ head: 'new' });
        expect(disk.readAfter(0, { kinds: ['pr.head'] }).entries).toEqual(result.entries);
        return result;
      });
      const write = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => { throw new Error('disk failure'); });
      expect(() => journal.commitGithubState({ head: 'new' }, [{ paneId: 'worker', kind: 'pr.head', source: 'github' }])).toThrow('disk failure');
      write.mockRestore();
      expect(journal.generation).toBe(0);
      expect(journal.githubState).toEqual({ head: 'old' });
      expect(new WorkspaceJournal({ filePath }).githubState).toEqual({ head: 'old' });
      journal.commitGithubState({ head: 'new' }, [{ paneId: 'worker', kind: 'pr.head', source: 'github' }]);
      expect((await wake).entries).toHaveLength(1);
      journal.dispose();
    } finally { vi.restoreAllMocks(); rmSync(directory, { recursive: true, force: true }); }
  });

  it('retries agent and exit transitions after a failed durable write', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pane-journal-'));
    const filePath = path.join(directory, 'journal.json');
    try {
      const journal = new WorkspaceJournal({ filePath,
        resolvePane: () => ({ paneId: 'worker', paneName: 'Worker' }),
        resolvePanel: () => ({ panelId: 'panel', paneId: 'worker', isCliPanel: true }),
      });
      const status = { panelId: 'panel', sessionId: 'worker', state: 'working' };
      journal.send('panel:agentStatus', status);
      rmSync(filePath); mkdirSync(filePath);
      expect(() => journal.send('panel:agentStatus', { ...status, state: 'idle' })).toThrow();
      expect(journal.readySince('panel')).toBeUndefined();
      rmSync(filePath, { recursive: true });
      journal.send('panel:agentStatus', { ...status, state: 'idle' });
      expect(journal.readAfter(0, { kinds: ['agent.ready'] }).entries).toHaveLength(1);
      const exit = { type: 'terminal:exit', source: { panelId: 'panel', sessionId: 'worker' }, data: { exitCode: 0 } };
      rmSync(filePath); mkdirSync(filePath);
      expect(() => journal.send('panel:event', exit)).toThrow();
      rmSync(filePath, { recursive: true });
      journal.send('panel:event', exit);
      expect(journal.readAfter(0, { kinds: ['panel.exited'] }).entries).toHaveLength(1);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('reloads missing reports and blocked prompts with their output and screen lines', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pane-journal-'));
    try {
      const filePath = path.join(directory, 'journal.json');
      const journal = new WorkspaceJournal({ filePath });
      journal.appendPaneEntry('worker', { kind: 'agent.blocked', panelId: 'panel', source: 'agent', screenLines: ['Red or blue?', '❯ 1. Red'] });
      journal.appendPaneEntry('worker', {
        kind: 'agent.report.missing', panelId: 'panel', source: 'agent', reason: 'ready',
        expectedSince: '2026-10-15T10:00:00.000Z', lastOutput: 'Opened PR #12.', lastOutputSource: 'transcript',
      });
      journal.dispose();

      const reloaded = new WorkspaceJournal({ filePath });
      expect(reloaded.readAfter(0, { kinds: ['agent.blocked', 'agent.report.missing'] }).entries).toEqual([
        expect.objectContaining({ kind: 'agent.blocked', screenLines: ['Red or blue?', '❯ 1. Red'] }),
        expect.objectContaining({ kind: 'agent.report.missing', lastOutput: 'Opened PR #12.', lastOutputSource: 'transcript', expectedSince: '2026-10-15T10:00:00.000Z' }),
      ]);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('restores the baseline and unread events together without changing cursor identity', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pane-journal-'));
    try {
      const filePath = path.join(directory, 'journal.json');
      const first = new WorkspaceJournal({ filePath });
      first.commitGithubState({ tracked: 'new-head' }, [{ paneId: 'worker', kind: 'pr.head', source: 'github' }]);
      const second = new WorkspaceJournal({ filePath });
      expect(second.epoch).toBe(first.epoch);
      expect(second.githubState).toEqual({ tracked: 'new-head' });
      expect(second.readAfter(0, { kinds: ['pr.head'] }).entries).toMatchObject([{ gen: 1, kind: 'pr.head' }]);
      expect(second.readAfter(1, { kinds: ['pr.head'] }).entries).toEqual([]);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('loads a journal an older build wrote with panel.resumed entries, skipping them', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pane-journal-'));
    try {
      const filePath = path.join(directory, 'journal.json');
      const first = new WorkspaceJournal({ filePath });
      first.commitGithubState({ tracked: 'head' }, [{ paneId: 'worker', kind: 'pr.head', source: 'github' }]);
      const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      saved.entries.push({
        gen: 2, at: '2026-10-18T09:00:00.000Z', paneId: 'worker', paneName: 'worker', kind: 'panel.resumed',
        panelId: 'panel-1', source: 'session', reason: 'pane-start', nudged: true, interruptedAt: '2026-10-18T08:59:00.000Z',
      });
      saved.generation = 2;
      fs.writeFileSync(filePath, JSON.stringify(saved));

      const second = new WorkspaceJournal({ filePath });
      expect(second.epoch).toBe(first.epoch);
      expect(second.readAfter(0, { kinds: ['pr.head'] }).entries).toMatchObject([{ gen: 1, kind: 'pr.head' }]);
      second.appendPaneEntry('worker', { kind: 'panel.stopped', panelId: 'panel-1', source: 'session' });
      expect(second.readAfter(0, { kinds: ['panel.stopped'] }).entries).toMatchObject([{ gen: 3, kind: 'panel.stopped' }]);

      saved.entries.push({ ...saved.entries[0], gen: 3, kind: 'pane.unheard-of' });
      fs.writeFileSync(filePath, JSON.stringify(saved));
      expect(() => new WorkspaceJournal({ filePath })).toThrow(/watch journal could not be read/);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});

describe('the log beside the snapshot', () => {
  let directory: string;
  let filePath: string;
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'pane-journal-'));
    filePath = path.join(directory, 'journal.json');
  });
  afterEach(() => { vi.restoreAllMocks(); rmSync(directory, { recursive: true, force: true }); });

  const open = (capacity?: number) => new WorkspaceJournal({ filePath, capacity });
  const append = (journal: WorkspaceJournal, reason: string) => journal.append({ paneId: 'worker', paneName: 'Worker', kind: 'agent.busy', source: 'agent', reason });
  const contents = (journal: WorkspaceJournal) => ({ generation: journal.generation, entries: journal.readAfter(0).entries.map(entry => [entry.gen, entry.reason]) });
  /** What a restart after a crash reads: every generation with the reason it was appended with. */
  const reopened = () => contents(open());
  const snapshot = () => JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const logs = () => fs.readdirSync(path.dirname(filePath)).filter(name => name.endsWith('.log')).map(name => path.join(path.dirname(filePath), name));
  /** Runs `action` once, just before (or after) the first `method` call on a file whose name contains `name`. */
  const during = (method: 'readFileSync' | 'writeFileSync' | 'openSync', name: string, when: 'before' | 'after', action: () => void) => {
    const original: (...args: unknown[]) => ReturnType<typeof fs.readFileSync | typeof fs.writeFileSync | typeof fs.openSync> = fs[method];
    const spy = vi.spyOn(fs, method).mockImplementation((...args: unknown[]) => {
      if (!path.basename(String(args[0])).includes(name)) return original(...args);
      spy.mockRestore();
      if (when === 'before') action();
      const result = original(...args);
      if (when === 'after') action();
      return result;
    });
  };

  it('delivers an event as a snapshot when its log line lands only in part', () => {
    const journal = open();
    append(journal, 'a');
    append(journal, 'b');
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(file => {
      fs.appendFileSync(file, '{"generation":3,"entr');
      throw new Error('log locked');
    });
    append(journal, 'c');
    append(journal, 'd');
    expect(reopened()).toEqual({ generation: 4, entries: [[1, 'a'], [2, 'b'], [3, 'c'], [4, 'd']] });
  });

  it('ignores and deletes a log left behind when an older build rewrote the snapshot', () => {
    const journal = open();
    append(journal, 'a');
    append(journal, 'logged only');
    // An older build reads the snapshot alone, then replaces it without naming a log.
    const { epoch, githubState, entries } = snapshot();
    const older = [2, 3].map(gen => ({ ...entries[0], gen, reason: `older ${gen}` }));
    fs.writeFileSync(filePath, JSON.stringify({ epoch, generation: 3, githubState, entries: [...entries, ...older] }));
    const backup = `${filePath}.backup.log`;
    fs.writeFileSync(backup, 'a copy the person made');
    expect(reopened()).toEqual({ generation: 3, entries: [[1, 'a'], [2, 'older 2'], [3, 'older 3']] });
    expect(logs()).toEqual([backup]);
  });

  it('folds a log into the snapshot at 4 MB, keeping the newest entries up to capacity', () => {
    const journal = open(3);
    const large = 'x'.repeat(1024 * 1024);
    for (let index = 1; index <= 12; index++) append(journal, `${index}${large}`);
    expect(logs()).toHaveLength(1);
    expect(fs.statSync(logs()[0]).size).toBeLessThan(6 * 1024 * 1024);
    const saved = open(3);
    expect(saved.generation).toBe(12);
    expect(saved.readAfter(9).entries.map(entry => [entry.gen, entry.reason?.replace(large, '')])).toEqual([[10, '10'], [11, '11'], [12, '12']]);
  });

  it('leaves an older build, which reads only the snapshot, at most 500 events behind after a crash, and none after a close', () => {
    const journal = open();
    for (let index = 1; index <= 900; index++) append(journal, 'event');
    expect(snapshot().generation).toBeGreaterThanOrEqual(400);
    journal.dispose();
    expect(snapshot().generation).toBe(900);
    // Other services can still raise events while Pane shuts down.
    append(journal, 'late');
    append(journal, 'later');
    expect(snapshot().generation).toBe(902);
  });

  it.each(['before', 'after'] as const)('keeps an event whose snapshot another Pane replaces just %s its log line lands', when => {
    const journal = open();
    append(journal, 'a');
    append(journal, 'b');
    const other = open();
    during('writeFileSync', '', when, () => append(other, 'other'));
    append(journal, 'c');
    expect(reopened()).toEqual({ generation: 3, entries: [[1, 'a'], [2, 'b'], [3, 'c']] });
  });

  it('keeps earlier events when the log is moved away just before a line lands', () => {
    const journal = open();
    append(journal, 'a');
    append(journal, 'b');
    during('openSync', '.log', 'before', () => fs.renameSync(logs()[0], `${filePath}.old`));
    append(journal, 'c');
    expect(reopened()).toEqual({ generation: 3, entries: [[1, 'a'], [2, 'b'], [3, 'c']] });
  });

  it('does not close over an event another Pane wrote meanwhile', () => {
    const journal = open();
    append(journal, 'a');
    append(journal, 'b');
    const other = open();
    during('writeFileSync', '.tmp-', 'after', () => append(other, 'c'));
    journal.dispose();
    expect(reopened()).toEqual({ generation: 3, entries: [[1, 'a'], [2, 'b'], [3, 'c']] });
  });

  it('reads the new snapshot when another Pane folds and deletes the log during a load', () => {
    const journal = open();
    append(journal, 'a');
    append(journal, 'b');
    during('readFileSync', '.log', 'before', () => journal.dispose());
    expect(reopened()).toEqual({ generation: 2, entries: [[1, 'a'], [2, 'b']] });
  });

  it('never writes held input text to the log or the snapshot', () => {
    const journal = open();
    append(journal, 'a');
    const heldInput = 'secret draft';
    journal.append({ paneId: 'worker', paneName: 'Worker', kind: 'agent.ready', source: 'agent', heldInput });
    expect(journal.readAfter(1, { includeHeldInput: true }).entries[0].heldInput).toEqual(heldInput);
    const written = () => fs.readdirSync(directory).map(name => fs.readFileSync(path.join(directory, name), 'utf8')).join('');
    expect(written()).toContain('"heldInputPresent":true');
    expect(written()).not.toContain('secret draft');
    journal.dispose();
    expect(written()).not.toContain('secret draft');
  });

  /**
   * The model is the journal before it had a log: every event replaces the whole file with the writer's
   * memory, opening copies the file, and closing or crashing writes nothing. Before every file operation of
   * an action, other Panes may act (and be interrupted themselves), the operation may fail, or the Pane may crash.
   */
  it('reads back what whole-file writes would have left, over random histories of several Panes', () => {
    interface Saved { epoch: string; generation: number; head: number; entries: Array<Array<string | number | null | undefined>> }
    interface Pane { name: string; journal: WorkspaceJournal; memory: Saved }
    interface Action { pane?: Pane; closing?: boolean; next?: Saved; fault?: 'error' | 'crash' | 'disk full' | 'snapshot locked'; faultAt: number; interruptions: number; crashed?: boolean; failed?: boolean }
    const capacity = 12;
    const read = (journal: WorkspaceJournal): Saved => ({ epoch: journal.epoch, head: Number(journal.githubState.head ?? 0), ...contents(journal) });
    const operations = ['statSync', 'mkdirSync', 'readdirSync', 'readFileSync', 'writeFileSync', 'openSync', 'readSync', 'closeSync', 'existsSync', 'renameSync', 'unlinkSync', 'rmSync', 'ftruncateSync'] as const;
    const real = Object.fromEntries(operations.map(name => [name, fs[name]]));
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const history = (seed: number) => {
      let state = seed * 7_919;
      /** A repeatable number from 0 up to, not including, `below`. */
      const random = (below: number) => {
        state = (state * 48_271) % 2_147_483_647;
        return state % below;
      };
      filePath = path.join(directory, String(seed), 'journal.json');
      const panes = new Set<Pane>();
      const steps = [`seed ${seed}`];
      const actions: Action[] = [];
      /** Every state the file has had; the last is the current one. */
      const versions: Saved[] = [];
      let count = 1000;
      let quiet = true;
      const log = (text: string) => steps.push(`${'  '.repeat(actions.length)}${text}`);
      const quietly = <T>(call: () => T): T => {
        const before = quiet;
        quiet = true;
        try { return call(); } finally { quiet = before; }
      };

      const interrupt = (current: Action, name: string) => {
        // Windows lets nobody replace a file while it is open. A close has one known gap: its last check, then the rename.
        const open = name === 'readSync' || name === 'closeSync';
        if (open && process.platform === 'win32') return;
        if (current.closing && (open || name === 'renameSync')) return;
        while (current.interruptions > 0 && actions.length < 4 && random(4) === 0) {
          current.interruptions--;
          log(`before ${name}:`);
          act([...panes].filter(pane => !actions.some(action => action.pane === pane)));
        }
      };
      const operation = <T>(name: typeof operations[number], call: (...args: unknown[]) => T, args: unknown[]): T => {
        const current = actions.at(-1);
        if (quiet || !current) return call(...args);
        if (!current.crashed) interrupt(current, name);
        const lasting = { 'disk full': ['writeFileSync'], 'snapshot locked': ['openSync', 'renameSync'] };
        const due = current.fault === 'disk full' || current.fault === 'snapshot locked'
          ? lasting[current.fault].includes(name) && !String(args[0]).endsWith('.log')
          : current.faultAt-- === 0 && name !== 'existsSync';
        const fault = due && !current.crashed && current.fault;
        if (fault) {
          log(`${fault} at ${name}`);
          current.failed = true;
          current.crashed = fault === 'crash';
          const text = String(args[1]);
          if (name === 'writeFileSync') quietly(() => call(args[0], text.slice(0, random(text.length)), args[2]));
        }
        if (name === 'closeSync' || !(fault || current.crashed)) {
          const result = quietly(() => call(...args));
          // As on a disk with coarse times: a snapshot's time never tells it from another.
          if (name === 'writeFileSync' && String(args[0]).includes('.tmp-')) fs.utimesSync(String(args[0]), 1, 1);
          if (!fault && !current.crashed) return result;
        }
        throw new Error('injected');
      };

      /** Checks the file holds one of `allowed`, or an event another Pane is in the middle of writing. */
      const settle = (allowed: Saved[]) => {
        // Half the time without deleting dead logs, which would hide what one of them can do to a load.
        const { rmSync } = fs;
        if (random(2)) fs.rmSync = () => {};
        const actual = quietly(() => read(open(capacity)));
        fs.rmSync = rmSync;
        expect(allowed, steps.join('\n')).toContainEqual(actual);
        versions.push(actual);
      };
      const unfinished = () => actions.flatMap(action => action.next ?? []);
      const perform = (action: Partial<Action>, call: () => void): Action => {
        const fault = quiet ? undefined : (['error', 'crash'] as const)[random(4)];
        const current: Action = { fault, faultAt: random(8), interruptions: quiet ? 0 : actions.length ? 1 : 3, ...action };
        actions.push(current);
        try {
          call();
        } catch (error) {
          if (!current.failed) throw new Error(steps.join('\n'), { cause: error });
          current.next = undefined;
        } finally {
          actions.pop();
        }
        return current;
      };
      const write = (pane: Pane, fault?: Action['fault']) => {
        const before = pane.memory;
        const reasons = Array.from({ length: random(3) }, () => `event ${++count}`);
        const head = reasons.length === 1 ? before.head : ++count;
        const entries = [...before.entries, ...reasons.map((reason, index) => [before.generation + index + 1, reason])].slice(-capacity);
        const next = { epoch: before.epoch, generation: before.generation + reasons.length, head, entries };
        log(`${pane.name} writes ${reasons.join(' and ') || 'state'}`);
        const started = versions.length;
        const done = perform(fault ? { pane, next, fault, interruptions: 0 } : { pane, next }, () => {
          if (reasons.length === 1) append(pane.journal, reasons[0]);
          else pane.journal.commitGithubState({ head }, reasons.map(reason => ({ paneId: 'worker', kind: 'agent.busy', source: 'agent', reason })));
        });
        if (done.crashed) panes.delete(pane);
        else if (done.next) pane.memory = next;
        const file = versions.slice(-1);
        if (done.crashed) settle([next, ...file, ...unfinished()]);
        else if (!done.next) settle([...file, ...unfinished()]);
        else settle(versions.length === started ? [next] : [next, ...file]);
      };
      const close = (pane: Pane) => {
        log(`${pane.name} closes`);
        perform({ pane, closing: true }, () => pane.journal.dispose());
        panes.delete(pane);
        settle([...versions.slice(-1), ...unfinished()]);
      };
      const start = () => {
        const name = `Pane ${++count}`;
        log(`${name} opens`);
        const started = versions.length - 1;
        let journal: WorkspaceJournal | undefined;
        const done = perform({}, () => { journal = open(capacity); });
        settle([...versions.slice(-1), ...unfinished()]);
        if (!journal || done.crashed) return;
        const memory = read(journal);
        expect([...versions.slice(started), ...unfinished()], steps.join('\n')).toContainEqual(memory);
        panes.add({ name, journal, memory });
      };
      const act = (free: Pane[]) => {
        const action = random(8);
        const pane = free[random(Math.max(1, free.length))];
        if (!pane || (action < 2 && panes.size < 4)) start();
        else if (action === 2) close(pane);
        else write(pane);
      };

      Object.assign(fs, Object.fromEntries(operations.map(name => [name, (...args: unknown[]) => operation(name, real[name], args)])));
      const first = open(capacity);
      const founder = { name: 'Pane 1', journal: first, memory: read(first) };
      panes.add(founder);
      write(founder);
      quiet = false;
      for (let step = 0; step < 40; step++) {
        const action = random(12);
        const pane = [...panes][random(Math.max(1, panes.size))];
        if (pane && action === 0) {
          write(pane, random(2) ? 'disk full' : 'snapshot locked');
        } else if (pane && action === 1) {
          // Its next event brings back everything the Pane knows.
          const name = random(2) ? `${filePath}.${snapshot().log}.log` : filePath;
          log(`${path.basename(name)} is moved aside`);
          quietly(() => { fs.rmSync(name, { force: true }); write(pane); });
        } else if (pane && action === 2) {
          // The snapshot and its log are restored in place, times included, from a copy made before the Pane wrote.
          const saved = versions[versions.length - 1];
          const files = [filePath, `${filePath}.${snapshot().log}.log`].filter(name => fs.existsSync(name)).map(name => ({ name, text: fs.readFileSync(name) }));
          quietly(() => {
            write(pane);
            for (const name of logs()) fs.rmSync(name);
            for (const { name, text } of files) fs.writeFileSync(name, text);
            fs.utimesSync(filePath, 1, 1);
          });
          log('the copy is restored');
          settle([saved]);
          quietly(() => write(pane));
        } else {
          act([...panes]);
        }
      }
      open(capacity);
      expect(logs().length, steps.join('\n')).toBeLessThanOrEqual(1);
    };

    try {
      // Together these catch each check in the journal going missing.
      for (const seed of [1, 20, 208]) history(seed);
    } finally {
      Object.assign(fs, real);
    }
  }, 60_000);
});

it('counts meaningful activity even when output filters hide it', () => {
  const journal = new WorkspaceJournal();
  journal.appendPaneEntry('worker', { kind: 'agent.busy', source: 'agent' });
  expect(journal.activityGeneration({ paneIds: ['worker'], kinds: ['agent.report'] })).toBe(1);
  journal.appendPaneEntry('other', { kind: 'agent.report', source: 'agent' });
  journal.appendPaneEntry('worker', { kind: 'agent.idle', source: 'agent' });
  expect(journal.activityGeneration({ paneIds: ['worker'], kinds: ['agent.report'] })).toBe(1);
});

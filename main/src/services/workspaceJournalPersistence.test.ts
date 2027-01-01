import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceJournal } from './workspaceJournal';

/** What a journal must hold after each step, kept in memory by the random test. */
interface JournalModel {
  entries: Array<[gen: number, reason: string]>;
  generation: number;
  github: { head?: number };
}

describe('durable PR event delivery', () => {
  it('keeps the old baseline and cursor on rename failure, then publishes a readable snapshot before waking', async () => {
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
      const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('disk failure'); });
      expect(() => journal.commitGithubState({ head: 'new' }, [{ paneId: 'worker', kind: 'pr.head', source: 'github' }])).toThrow('disk failure');
      rename.mockRestore();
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
    const logPath = `${filePath}.log`;
    try {
      const journal = new WorkspaceJournal({ filePath,
        resolvePane: () => ({ paneId: 'worker', paneName: 'Worker' }),
        resolvePanel: () => ({ panelId: 'panel', paneId: 'worker', isCliPanel: true }),
      });
      const status = { panelId: 'panel', sessionId: 'worker', state: 'working' };
      journal.send('panel:agentStatus', status);
      mkdirSync(logPath);
      expect(() => journal.send('panel:agentStatus', { ...status, state: 'idle' })).toThrow();
      expect(journal.readySince('panel')).toBeUndefined();
      rmSync(logPath, { recursive: true });
      journal.send('panel:agentStatus', { ...status, state: 'idle' });
      expect(journal.readAfter(0, { kinds: ['agent.ready'] }).entries).toHaveLength(1);
      const exit = { type: 'terminal:exit', source: { panelId: 'panel', sessionId: 'worker' }, data: { exitCode: 0 } };
      mkdirSync(logPath);
      expect(() => journal.send('panel:event', exit)).toThrow();
      rmSync(logPath, { recursive: true });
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

describe('append log', () => {
  let directory: string;
  let filePath: string;
  let logPath: string;
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'pane-journal-'));
    filePath = path.join(directory, 'journal.json');
    logPath = `${filePath}.log`;
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(directory, { recursive: true, force: true }); });

  const append = (journal: WorkspaceJournal, ...reasons: string[]) => {
    for (const reason of reasons) journal.appendPaneEntry('worker', { kind: 'agent.busy', source: 'agent', reason });
  };
  const saved = (options: { capacity?: number } = {}) => new WorkspaceJournal({ filePath, ...options })
    .readAfter(0, {}, 9999).entries.map(entry => [entry.gen, entry.reason]);

  it('reloads every entry after a crash, within capacity', () => {
    append(new WorkspaceJournal({ filePath }), 'a', 'b', 'c', 'd');
    expect(saved()).toEqual([[1, 'a'], [2, 'b'], [3, 'c'], [4, 'd']]);
    expect(saved({ capacity: 2 })).toEqual([[3, 'c'], [4, 'd']]);
  });

  it('replaces a full log with a snapshot and loses nothing', () => {
    const journal = new WorkspaceJournal({ filePath });
    append(journal, ...Array.from({ length: 513 }, (_, index) => `r${index + 1}`));
    expect(fs.readFileSync(logPath, 'utf8').trimEnd().split('\n')).toHaveLength(512);
    append(journal, 'r514');
    expect(fs.existsSync(logPath)).toBe(false);
    append(journal, 'r515');
    const entries = saved();
    expect(entries).toHaveLength(515);
    expect(entries.slice(-3)).toEqual([[513, 'r513'], [514, 'r514'], [515, 'r515']]);
  });

  it('ignores a torn last line, and the next append survives another crash', () => {
    append(new WorkspaceJournal({ filePath }), 'a', 'b', 'torn');
    fs.truncateSync(logPath, fs.statSync(logPath).size - 10);
    const recovered = new WorkspaceJournal({ filePath });
    expect(recovered.generation).toBe(2);
    append(recovered, 'c', 'd');
    expect(saved()).toEqual([[1, 'a'], [2, 'b'], [3, 'c'], [4, 'd']]);
  });

  it.each<[string, (lines: string[]) => string[]]>([
    ['is not JSON', ([b, c, d]) => [b, c.slice(1), d]],
    ['has no entry', ([b, c, d]) => [b, c.replace('"entry"', '"entrx"'), d]],
    ['has a broken entry', ([b, c, d]) => [b, c.replace('"at"', '"xt"'), d]],
    ['has a changed number', ([b, c, d]) => [b, c.replace('"gen":3', '"gen":7'), d]],
    ['lost its line break', ([b, c, d]) => [b, c + d]],
    ['is missing', ([b, , d]) => [b, d]],
  ])('fails the load and keeps both files when a complete log line %s', (_, damage) => {
    append(new WorkspaceJournal({ filePath }), 'a', 'b', 'c', 'd');
    const [b, c, d] = fs.readFileSync(logPath, 'utf8').split('\n');
    const damaged = `${damage([b, c, d]).join('\n')}\n`;
    fs.writeFileSync(logPath, damaged);
    const snapshot = fs.readFileSync(filePath, 'utf8');
    for (const setting of ['1', '0']) {
      vi.stubEnv('PANE_JOURNAL_APPEND_LOG', setting);
      expect(() => new WorkspaceJournal({ filePath })).toThrow(expect.objectContaining({
        code: 'ERR_WATCH_JOURNAL_READ',
        next: expect.stringMatching(/workspace-journal\.json and workspace-journal\.json\.log/),
      }));
      expect(fs.readFileSync(logPath, 'utf8')).toBe(damaged);
      expect(fs.readFileSync(filePath, 'utf8')).toBe(snapshot);
    }
  });

  it('does not repeat entries when a crash leaves the log beside a newer snapshot', () => {
    const journal = new WorkspaceJournal({ filePath });
    append(journal, 'a', 'b', 'c');
    const log = fs.readFileSync(logPath);
    journal.commitGithubState({ head: 'new' }, []);
    fs.writeFileSync(logPath, log);
    expect(saved()).toEqual([[1, 'a'], [2, 'b'], [3, 'c']]);
    expect(new WorkspaceJournal({ filePath }).githubState).toEqual({ head: 'new' });
  });

  it('ignores a log an older build left behind while it wrote newer snapshots', () => {
    append(new WorkspaceJournal({ filePath }), 'a', 'b', 'c', 'd');
    const snapshot = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    snapshot.entries.push({ ...snapshot.entries[0], gen: 2, reason: 'older build' });
    snapshot.generation = 2;
    fs.writeFileSync(filePath, JSON.stringify(snapshot));
    expect(saved()).toEqual([[1, 'a'], [2, 'older build']]);
  });

  it('ignores a log left by a journal that was reset', () => {
    append(new WorkspaceJournal({ filePath }), 'old-a', 'old-b');
    const log = fs.readFileSync(logPath);
    rmSync(filePath);
    append(new WorkspaceJournal({ filePath }), 'a');
    fs.writeFileSync(logPath, log);
    expect(saved()).toEqual([[1, 'a']]);
  });

  it('reports a failed append, wakes nobody, and keeps later entries readable past the half-written line', async () => {
    const journal = new WorkspaceJournal({ filePath });
    append(journal, 'a', 'b');
    const woken = vi.fn();
    const wake = journal.waitAfter(2, {}, 5000).then(result => { woken(); return result; });
    vi.spyOn(fs, 'appendFileSync').mockImplementationOnce((file, data) => {
      fs.writeFileSync(file, String(data).slice(0, 20), { flag: 'a' });
      throw new Error('disk full');
    });
    expect(() => append(journal, 'c')).toThrow('disk full');
    await Promise.resolve();
    expect(woken).not.toHaveBeenCalled();
    expect(journal.generation).toBe(2);
    expect(saved()).toEqual([[1, 'a'], [2, 'b']]);

    append(journal, 'c', 'd');
    expect((await wake).entries).toMatchObject([{ gen: 3, reason: 'c' }]);
    expect(saved()).toEqual([[1, 'a'], [2, 'b'], [3, 'c'], [4, 'd']]);
  });

  it('keeps typed text out of the snapshot and the log, and only its presence after a reload', () => {
    const journal = new WorkspaceJournal({ filePath });
    const held = { kind: 'agent.ready', source: 'agent', heldInput: 'my secret draft' } as const;
    journal.appendPaneEntry('worker', held);
    expect(fs.readFileSync(filePath, 'utf8')).not.toContain('my secret draft');
    journal.appendPaneEntry('worker', held);
    expect(fs.readFileSync(logPath, 'utf8')).not.toContain('my secret draft');
    expect(new WorkspaceJournal({ filePath }).readAfter(0, { includeHeldInputPresence: true }).entries)
      .toMatchObject([{ gen: 1, heldInputPresent: true }, { gen: 2, heldInputPresent: true }]);
  });

  it('folds the log into the snapshot on dispose, for a build that reads only the snapshot', () => {
    const journal = new WorkspaceJournal({ filePath });
    append(journal, 'a', 'b', 'c');
    journal.dispose();
    rmSync(logPath, { force: true });
    expect(saved()).toEqual([[1, 'a'], [2, 'b'], [3, 'c']]);
  });

  it('still ends its watches when the last snapshot fails', async () => {
    const journal = new WorkspaceJournal({ filePath });
    append(journal, 'a', 'b');
    const wait = journal.waitAfter(2, {}, 5000);
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('disk failure'); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    journal.dispose();
    expect(await wait).toMatchObject({ entries: [], timedOut: true });
    expect(saved()).toEqual([[1, 'a'], [2, 'b']]);
  });

  it('reads kinds in the log as it reads them in the snapshot: retired ones are skipped, unknown ones fail the load', () => {
    append(new WorkspaceJournal({ filePath }), 'a', 'b', 'c');
    const log = fs.readFileSync(logPath, 'utf8');
    fs.writeFileSync(logPath, log.replace('agent.busy', 'panel.resumed'));
    expect(saved()).toEqual([[1, 'a'], [3, 'c']]);
    fs.writeFileSync(logPath, log.replace('agent.busy', 'pane.unheard-of'));
    expect(() => new WorkspaceJournal({ filePath })).toThrow(/watch journal could not be read/);
  });

  describe('with PANE_JOURNAL_APPEND_LOG=0', () => {
    /** What a build that reads only the snapshot sees. */
    const snapshotReasons = () => JSON.parse(fs.readFileSync(filePath, 'utf8')).entries.map((entry: { reason: string }) => entry.reason);

    it('writes a full snapshot for every entry and never creates a log', () => {
      vi.stubEnv('PANE_JOURNAL_APPEND_LOG', '0');
      const journal = new WorkspaceJournal({ filePath });
      for (const [index, reason] of ['a', 'b', 'c'].entries()) {
        append(journal, reason);
        expect(snapshotReasons()).toEqual(['a', 'b', 'c'].slice(0, index + 1));
        expect(fs.existsSync(logPath)).toBe(false);
      }
    });

    it('folds a log left by a crash into the snapshot at startup', () => {
      append(new WorkspaceJournal({ filePath }), 'a', 'b', 'c');
      expect(snapshotReasons()).toEqual(['a']);
      vi.stubEnv('PANE_JOURNAL_APPEND_LOG', '0');
      const journal = new WorkspaceJournal({ filePath });
      expect(snapshotReasons()).toEqual(['a', 'b', 'c']);
      expect(fs.existsSync(logPath)).toBe(false);
      append(journal, 'd');
      expect(snapshotReasons()).toEqual(['a', 'b', 'c', 'd']);
      expect(fs.existsSync(logPath)).toBe(false);
    });

    it('still starts with every entry when the startup snapshot fails, and folds the log on the next entry', () => {
      append(new WorkspaceJournal({ filePath }), 'a', 'b');
      vi.stubEnv('PANE_JOURNAL_APPEND_LOG', '0');
      vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('disk failure'); });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const journal = new WorkspaceJournal({ filePath });
      expect(journal.generation).toBe(2);
      expect(fs.existsSync(logPath)).toBe(true);
      append(journal, 'c');
      expect(snapshotReasons()).toEqual(['a', 'b', 'c']);
      expect(fs.existsSync(logPath)).toBe(false);
    });
  });

  it.each([1, 2])('matches an in-memory model through 250 random saves, failures, crashes and restarts (seed %i)', seed => {
    let state = seed;
    // mulberry32: the same seed replays the same steps.
    const random = () => {
      state = (state + 0x6D2B79F5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const below = (limit: number) => Math.floor(random() * limit);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const capacity = 40;
    const model: JournalModel = { entries: [], generation: 0, github: {} };
    const accept = (...reasons: string[]) => {
      for (const reason of reasons) model.entries.push([++model.generation, reason]);
      model.entries.splice(0, model.entries.length - capacity);
    };
    const entriesOf = (journal: WorkspaceJournal) => journal.readAfter(0, {}, 9999).entries.map(entry => [entry.gen, entry.reason]);
    /** Every write fails; an append leaves part of its line behind. */
    const withFailingDisk = (run: () => void) => {
      const cut = random();
      const appendFile = vi.spyOn(fs, 'appendFileSync').mockImplementation((file, data) => {
        const line = String(data);
        fs.writeFileSync(file, line.slice(0, Math.floor(cut * line.length)), { flag: 'a' });
        throw new Error('disk full');
      });
      const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('disk full'); });
      try { run(); } finally { appendFile.mockRestore(); rename.mockRestore(); }
    };

    let appendLog = true;
    let delivered: Array<[number, string | undefined]> = [];
    const open = () => {
      vi.stubEnv('PANE_JOURNAL_APPEND_LOG', appendLog ? undefined : '0');
      const opened = new WorkspaceJournal({ filePath, capacity });
      delivered = [];
      opened.subscribe(entry => delivered.push([entry.gen, entry.reason]));
      return opened;
    };
    let journal = open();
    const ran = new Map<string, number>();

    for (let step = 0; step < 250; step += 1) {
      const reason = `s${step}`;
      const from = model.generation;
      delivered.length = 0;
      const steps: Array<[weight: number, name: string, run: () => void]> = [
        [55, 'append', () => { append(journal, reason); accept(reason); }],
        [8, 'failed append', () => withFailingDisk(() => expect(() => append(journal, reason)).toThrow('disk full'))],
        [6, 'commit', () => {
          const reasons = Array.from({ length: below(3) }, (_, index) => `${reason}-${index}`);
          journal.commitGithubState({ head: step }, reasons.map(value => ({ paneId: 'worker', kind: 'agent.busy', source: 'agent', reason: value })));
          accept(...reasons);
          model.github = { head: step };
        }],
        [4, 'failed commit', () => withFailingDisk(() => {
          expect(() => journal.commitGithubState({ head: step }, [{ paneId: 'worker', kind: 'agent.busy', source: 'agent', reason }])).toThrow('disk full');
        })],
        [4, 'log removal fails', () => {
          const remove = vi.spyOn(fs, 'rmSync').mockImplementation(() => { throw new Error('locked'); });
          try { append(journal, reason); } finally { remove.mockRestore(); }
          accept(reason);
        }],
        [7, 'crash', () => { journal = open(); }],
        [6, 'crash during an append', () => {
          const line = JSON.stringify({ epoch: journal.epoch, entry: { gen: model.generation + 1, at: '2026-01-01T00:00:00.000Z', paneId: 'worker', paneName: 'worker', kind: 'agent.busy', source: 'agent', reason } });
          fs.appendFileSync(logPath, line.slice(0, 1 + below(line.length)));
          journal = open();
        }],
        [4, 'quit', () => { journal.dispose(); journal = open(); }],
        [3, 'quit on a failing disk', () => { withFailingDisk(() => journal.dispose()); journal = open(); }],
        [3, 'crash, then switch the setting', () => { appendLog = !appendLog; journal = open(); }],
      ];
      let pick = below(steps.reduce((sum, [weight]) => sum + weight, 0));
      const [, name, run] = steps.find(([weight]) => (pick -= weight) < 0)!;
      run();
      ran.set(name, (ran.get(name) ?? 0) + 1);

      const at = `seed ${seed}, step ${step}: ${name}`;
      expect(entriesOf(journal), at).toEqual(model.entries);
      // Watchers hear each saved entry once and never one that failed.
      expect(delivered, at).toEqual(model.entries.filter(([gen]) => gen > from));
      if (!appendLog) expect(fs.existsSync(logPath), at).toBe(false);
      // A crash right now loses nothing. Opened with the log on, a journal only reads.
      vi.stubEnv('PANE_JOURNAL_APPEND_LOG', undefined);
      const reloaded = new WorkspaceJournal({ filePath, capacity });
      expect([entriesOf(reloaded), reloaded.generation, reloaded.githubState], at).toEqual([model.entries, model.generation, model.github]);
    }
    expect(ran.size).toBe(10);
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

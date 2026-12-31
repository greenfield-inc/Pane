import { mkdtempSync, rmSync } from 'node:fs';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceJournal } from './workspaceJournal';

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
    try {
      const journal = new WorkspaceJournal({ filePath,
        resolvePane: () => ({ paneId: 'worker', paneName: 'Worker' }),
        resolvePanel: () => ({ panelId: 'panel', paneId: 'worker', isCliPanel: true }),
      });
      const status = { panelId: 'panel', sessionId: 'worker', state: 'working' };
      journal.send('panel:agentStatus', status);
      vi.spyOn(fs, 'writeSync').mockImplementationOnce(() => { throw new Error('disk failure'); });
      expect(() => journal.send('panel:agentStatus', { ...status, state: 'idle' })).toThrow();
      expect(journal.readySince('panel')).toBeUndefined();
      journal.send('panel:agentStatus', { ...status, state: 'idle' });
      expect(journal.readAfter(0, { kinds: ['agent.ready'] }).entries).toHaveLength(1);
      const exit = { type: 'terminal:exit', source: { panelId: 'panel', sessionId: 'worker' }, data: { exitCode: 0 } };
      vi.spyOn(fs, 'writeSync').mockImplementationOnce(() => { throw new Error('disk failure'); });
      expect(() => journal.send('panel:event', exit)).toThrow();
      journal.send('panel:event', exit);
      expect(journal.readAfter(0, { kinds: ['panel.exited'] }).entries).toHaveLength(1);
    } finally { vi.restoreAllMocks(); rmSync(directory, { recursive: true, force: true }); }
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

it('counts meaningful activity even when output filters hide it', () => {
  const journal = new WorkspaceJournal();
  journal.appendPaneEntry('worker', { kind: 'agent.busy', source: 'agent' });
  expect(journal.activityGeneration({ paneIds: ['worker'], kinds: ['agent.report'] })).toBe(1);
  journal.appendPaneEntry('other', { kind: 'agent.report', source: 'agent' });
  journal.appendPaneEntry('worker', { kind: 'agent.idle', source: 'agent' });
  expect(journal.activityGeneration({ paneIds: ['worker'], kinds: ['agent.report'] })).toBe(1);
});

describe('append log', () => {
  let directory: string;
  let filePath: string;
  let logPath: string;
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'pane-journal-log-'));
    filePath = path.join(directory, 'journal.json');
    logPath = `${filePath}.log`;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  const save = (journal: WorkspaceJournal, reason: string) => journal.appendPaneEntry('worker', { kind: 'agent.busy', source: 'agent', reason });
  const saved = (journal: WorkspaceJournal) => journal.readAfter(0).entries.map(entry => `${entry.gen}:${entry.reason}`);
  const reopened = () => saved(new WorkspaceJournal({ filePath }));
  const snapshot = () => JSON.parse(fs.readFileSync(filePath, 'utf8'));
  /** A journal whose snapshot holds `1:a` and whose log holds the other reasons. */
  const journalWith = (...reasons: string[]) => {
    const journal = new WorkspaceJournal({ filePath });
    for (const reason of ['a', ...reasons]) save(journal, reason);
    return journal;
  };
  /** The next log write puts `keep` bytes (default: all) on disk, then fails. */
  const failNextWrite = (keep?: number) => {
    const write = fs.writeSync;
    // SAFETY: the journal only calls the buffer form of writeSync, whose parameters these are.
    vi.spyOn(fs, 'writeSync').mockImplementationOnce(((fd: number, data: Buffer, offset: number, length: number) => {
      write(fd, data, offset, keep ?? length);
      throw new Error('disk full');
    }) as typeof fs.writeSync);
  };
  const failNextUndo = () => vi.spyOn(fs, 'truncateSync').mockImplementationOnce(() => { throw new Error('disk gone'); });
  const failNextSnapshot = () => vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('disk failure'); });

  it('has an entry on disk before a listener or a waiter sees it, without rewriting the snapshot', async () => {
    const journal = journalWith();
    const before = fs.readFileSync(filePath, 'utf8');
    const seen: string[][] = [];
    journal.subscribe(() => seen.push(reopened()));
    const wake = journal.waitAfter(1, {}, 1000).then(() => reopened());
    save(journal, 'b');
    expect(seen).toEqual([['1:a', '2:b']]);
    expect(await wake).toEqual(['1:a', '2:b']);
    expect(fs.readFileSync(filePath, 'utf8')).toBe(before);
  });

  it.each([
    ['part of a line', 20, false], ['a whole line', undefined, false],
    ['part of a line that could not be undone', 20, true], ['a whole line that could not be undone', undefined, true],
  ])('does not bring back an entry that failed after writing %s, and a retry succeeds', (_name, keep, undoFails) => {
    for (const reasons of [[], ['b']]) {
      rmSync(logPath, { force: true });
      rmSync(filePath, { force: true });
      const journal = journalWith(...reasons);
      const before = saved(journal);
      const heard = vi.fn();
      journal.subscribe(heard);
      failNextWrite(keep);
      if (undoFails) failNextUndo();
      expect(() => save(journal, 'lost')).toThrow('disk full');
      expect(heard).not.toHaveBeenCalled();
      expect(journal.generation).toBe(before.length);
      expect(reopened()).toEqual(before);
      save(journal, 'retry');
      expect(reopened()).toEqual([...before, `${before.length + 1}:retry`]);
    }
  });

  it.each([
    ['a GitHub commit without entries', (journal: WorkspaceJournal) => journal.commitGithubState({ head: 'new' }, [])],
    ['dispose', (journal: WorkspaceJournal) => journal.dispose()],
  ])('removes a failed entry that nothing could undo with %s', (_name, finish) => {
    const journal = journalWith('b');
    failNextWrite();
    failNextUndo();
    failNextSnapshot();
    expect(() => save(journal, 'lost')).toThrow('disk full');
    finish(journal);
    expect(reopened()).toEqual(['1:a', '2:b']);
  });

  it.each([['only a snapshot', []], ['a snapshot and a log', ['b']]])('loses nothing when a second journal that loaded %s quits while the first keeps saving', (_name, reasons) => {
    const journal = journalWith(...reasons);
    const reader = new WorkspaceJournal({ filePath });
    save(journal, 'x');
    reader.dispose();
    expect(reopened()).toEqual(saved(journal));
    save(journal, 'y');
    expect(reopened()).toEqual(saved(journal));
  });

  it('changes nothing when a journal that only read quits', () => {
    journalWith('b');
    fs.appendFileSync(logPath, '{"gen":3');
    const files = () => [filePath, logPath].map(file => fs.readFileSync(file, 'utf8'));
    const before = files();
    new WorkspaceJournal({ filePath }).dispose();
    expect(files()).toEqual(before);
  });

  it('keeps an entry another journal saves while this one is quitting', () => {
    const quitting = journalWith('b');
    const other = new WorkspaceJournal({ filePath });
    const write = fs.writeFileSync;
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((...args) => {
      write(...args);
      save(other, 'c');
    });
    quitting.dispose();
    expect(other.generation).toBe(3);
    expect(reopened()).toEqual(['1:a', '2:b', '3:c']);
  });

  it('keeps an entry when another journal saves a new snapshot while its line is written', () => {
    const journal = journalWith('b');
    const other = new WorkspaceJournal({ filePath });
    const write = fs.writeSync;
    // SAFETY: the journal only calls the buffer form of writeSync, whose parameters these are.
    vi.spyOn(fs, 'writeSync').mockImplementationOnce(((fd: number, data: Buffer, offset: number, length: number) => {
      other.commitGithubState({ head: 'new' }, []);
      return write(fd, data, offset, length);
    }) as typeof fs.writeSync);
    save(journal, 'c');
    expect(other.githubState).toEqual({ head: 'new' });
    expect(reopened()).toEqual(['1:a', '2:b', '3:c']);
  });

  it('keeps the entries of another journal when a save that would replace them fails', () => {
    const stale = journalWith();
    const other = new WorkspaceJournal({ filePath });
    save(other, 'b');
    failNextSnapshot();
    expect(() => save(stale, 'lost')).toThrow('disk failure');
    other.dispose();
    stale.dispose();
    expect(reopened()).toEqual(['1:a', '2:b']);
  });

  it('changes nothing when the log cannot be opened, then or on quit', () => {
    const journal = journalWith();
    const other = new WorkspaceJournal({ filePath });
    const before = fs.readFileSync(filePath, 'utf8');
    vi.spyOn(fs, 'openSync').mockImplementationOnce(() => { throw new Error('open denied'); });
    expect(() => save(journal, 'lost')).toThrow('open denied');
    expect(fs.readFileSync(filePath, 'utf8')).toBe(before);
    save(other, 'b');
    journal.dispose();
    expect(reopened()).toEqual(['1:a', '2:b']);
  });

  it('keeps every saved entry of the journal that saved last when two save to the same files', () => {
    const first = journalWith('b');
    const second = new WorkspaceJournal({ filePath });
    for (const [journal, reason] of [[first, 'c'], [second, 'd'], [second, 'e'], [first, 'f'], [first, 'g'], [second, 'h']] as const) {
      save(journal, reason);
      expect(reopened()).toEqual(saved(journal));
    }
    first.dispose();
    expect(reopened()).toEqual(['1:a', '2:b', '3:d', '4:e', '5:h']);
  });

  it('saves everything again when the snapshot was moved aside while running', () => {
    const journal = journalWith('b');
    fs.renameSync(filePath, `${filePath}.aside`);
    save(journal, 'c');
    expect(reopened()).toEqual(['1:a', '2:b', '3:c']);
  });

  it('neither repeats nor loses entries when a crash leaves the old log beside a new snapshot', () => {
    const journal = journalWith('b', 'c');
    const oldLog = fs.readFileSync(logPath);
    journal.commitGithubState({ head: 'new' }, []);
    fs.writeFileSync(logPath, oldLog);
    const next = new WorkspaceJournal({ filePath });
    expect(saved(next)).toEqual(['1:a', '2:b', '3:c']);
    expect(next.githubState).toEqual({ head: 'new' });
    save(next, 'd');
    expect(reopened()).toEqual(['1:a', '2:b', '3:c', '4:d']);
  });

  it('saves a new snapshot instead of extending one an older Pane wrote', () => {
    journalWith('b').dispose();
    const { snapshotId: _id, ...older } = snapshot();
    fs.writeFileSync(filePath, JSON.stringify(older));
    save(new WorkspaceJournal({ filePath }), 'c');
    expect(snapshot().generation).toBe(3);
    expect(reopened()).toEqual(['1:a', '2:b', '3:c']);
  });

  it('ignores a log whose snapshot is gone or was reset', () => {
    journalWith('b');
    const oldLog = fs.readFileSync(logPath);
    rmSync(filePath);
    const fresh = new WorkspaceJournal({ filePath });
    expect(fresh.generation).toBe(0);
    save(fresh, 'x');
    fs.writeFileSync(logPath, oldLog); // It extends the snapshot that is gone.
    expect(reopened()).toEqual(['1:x']);
  });

  it('ignores an unfinished last line and replaces it with the next entry', () => {
    journalWith('b');
    const [header, line] = fs.readFileSync(logPath, 'utf8').split('\n');
    const unfinished = `${header}\n${line}\n${'x'.repeat(2000)}`;
    fs.writeFileSync(logPath, unfinished);
    const next = new WorkspaceJournal({ filePath });
    expect(saved(next)).toEqual(['1:a', '2:b']);
    expect(fs.readFileSync(logPath, 'utf8')).toBe(unfinished); // Loading writes nothing.
    save(next, 'c');
    expect(reopened()).toEqual(['1:a', '2:b', '3:c']);
  });

  it.each([
    ['entry', () => fs.appendFileSync(logPath, '{"gen":3,"kind"\n')],
    ['header without entries', () => fs.writeFileSync(logPath, '{invalid}\n')],
  ])('refuses a complete %s it cannot read', (_name, corrupt) => {
    journalWith('b');
    corrupt();
    expect(() => new WorkspaceJournal({ filePath })).toThrow(expect.objectContaining({ code: 'ERR_WATCH_JOURNAL_READ' }));
  });

  it('skips a retired kind in the log but counts its generation', () => {
    journalWith('b');
    fs.appendFileSync(logPath, `${JSON.stringify({ gen: 3, at: '2026-10-18T09:00:00.000Z', paneId: 'worker', paneName: 'worker', kind: 'panel.resumed', source: 'session' })}\n`);
    const next = new WorkspaceJournal({ filePath });
    expect(next.generation).toBe(3);
    save(next, 'd');
    expect(reopened()).toEqual(['1:a', '2:b', '4:d']);
  });

  it('keeps composer text out of the log, and the log private to its user', () => {
    const journal = journalWith();
    journal.appendPaneEntry('worker', { kind: 'agent.ready', source: 'agent', heldInput: 'my secret draft' });
    expect(fs.readFileSync(logPath, 'utf8')).not.toContain('my secret draft');
    expect(new WorkspaceJournal({ filePath }).readAfter(1, { includeHeldInputPresence: true }).entries).toMatchObject([{ heldInputPresent: true }]);
    if (process.platform !== 'win32') expect(fs.statSync(logPath).mode & 0o777).toBe(0o600);
  });

  it('leaves everything in the snapshot after dispose, for an older Pane', () => {
    const journal = journalWith('b', 'c');
    journal.dispose();
    expect(fs.existsSync(logPath)).toBe(false);
    expect(snapshot()).toMatchObject({ epoch: journal.epoch, generation: 3, entries: [{ gen: 1 }, { gen: 2 }, { gen: 3 }] });
    save(journal, 'late');
    expect(snapshot().generation).toBe(4);
  });

  it('finishes dispose and keeps the log when the last snapshot fails', async () => {
    const journal = journalWith('b');
    const wake = journal.waitAfter(2, {}, 60_000);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    failNextSnapshot();
    journal.dispose();
    expect((await wake).timedOut).toBe(true);
    expect(reopened()).toEqual(['1:a', '2:b']);
  });

  it('keeps capacity, dropped counts and the epoch across a restart, with a bounded log', () => {
    const journal = new WorkspaceJournal({ filePath, capacity: 3 });
    let longest = 0;
    for (let i = 1; i <= 1200; i++) {
      save(journal, 'x');
      if (fs.existsSync(logPath)) longest = Math.max(longest, fs.statSync(logPath).size);
    }
    expect(longest).toBeLessThan(513 * 200); // 512 entries and the header, under 200 bytes each.
    const next = new WorkspaceJournal({ filePath, capacity: 3 });
    expect(next.epoch).toBe(journal.epoch);
    expect(next.readAfter(0)).toEqual(journal.readAfter(0));
    expect(next.readAfter(0)).toMatchObject({ generation: 1200, dropped: 1197, entries: [{ gen: 1198 }, { gen: 1199 }, { gen: 1200 }] });
  });
});

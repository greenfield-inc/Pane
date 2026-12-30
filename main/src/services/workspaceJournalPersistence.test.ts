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
      const write = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => { throw new Error('disk failure'); });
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
  let logPath: string;
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'pane-journal-'));
    filePath = path.join(directory, 'journal.json');
    logPath = `${filePath}.log`;
  });
  afterEach(() => { vi.restoreAllMocks(); rmSync(directory, { recursive: true, force: true }); });

  /** The journal of the Pane that holds the daemon socket. */
  const owner = (capacity?: number) => {
    const journal = new WorkspaceJournal({ filePath, capacity });
    journal.startAppending();
    return journal;
  };
  const append = (journal: WorkspaceJournal, reason: string) => journal.append({ paneId: 'worker', paneName: 'Worker', kind: 'agent.busy', source: 'agent', reason });
  /** What a restart after a crash reads: every generation with the reason it was appended with. */
  const reopened = () => {
    const journal = new WorkspaceJournal({ filePath });
    return { generation: journal.generation, entries: journal.readAfter(0).entries.map(entry => [entry.gen, entry.reason]) };
  };

  it('drops a torn last line and keeps every later append', () => {
    const first = owner();
    for (const reason of ['a', 'b', 'c']) append(first, reason);
    fs.writeFileSync(logPath, fs.readFileSync(logPath).subarray(0, -20));
    expect(reopened()).toEqual({ generation: 2, entries: [[1, 'a'], [2, 'b']] });

    const second = owner();
    append(second, 'd');
    append(second, 'e');
    expect(reopened()).toEqual({ generation: 4, entries: [[1, 'a'], [2, 'b'], [3, 'd'], [4, 'e']] });
  });

  it('retries after a partial append without repeating or losing a generation', () => {
    const journal = owner();
    append(journal, 'a');
    append(journal, 'b');
    const seen: number[] = [];
    journal.subscribe(entry => seen.push(entry.gen));
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(file => {
      fs.appendFileSync(String(file), '{"generation":3,"entr');
      throw new Error('disk full');
    });
    expect(() => append(journal, 'c')).toThrow('disk full');
    expect(seen).toEqual([]);
    expect(reopened()).toEqual({ generation: 2, entries: [[1, 'a'], [2, 'b']] });

    append(journal, 'c');
    append(journal, 'd');
    expect(seen).toEqual([3, 4]);
    expect(reopened()).toEqual({ generation: 4, entries: [[1, 'a'], [2, 'b'], [3, 'c'], [4, 'd']] });
  });

  it('ignores the old log after a crash between writing the snapshot and starting the next log', () => {
    const journal = owner();
    journal.commitGithubState({ head: 'old' }, []);
    journal.commitGithubState({ head: 'logged' }, []);
    append(journal, 'a');
    const oldLog = fs.readFileSync(logPath);
    journal.dispose();
    fs.writeFileSync(logPath, oldLog);
    expect(reopened()).toEqual({ generation: 1, entries: [[1, 'a']] });

    const next = owner();
    expect(next.githubState).toEqual({ head: 'logged' });
    append(next, 'b');
    expect(reopened()).toEqual({ generation: 2, entries: [[1, 'a'], [2, 'b']] });
  });

  it('ignores a log left behind when an older build rewrote the snapshot', () => {
    const journal = owner();
    append(journal, 'a');
    append(journal, 'logged only');
    // An older build reads the snapshot alone, then replaces it without naming a log.
    const { epoch, githubState, entries } = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const older = [2, 3].map(gen => ({ ...entries[0], gen, reason: `older ${gen}` }));
    fs.writeFileSync(filePath, JSON.stringify({ epoch, generation: 3, githubState, entries: [...entries, ...older] }));
    expect(reopened()).toEqual({ generation: 3, entries: [[1, 'a'], [2, 'older 2'], [3, 'older 3']] });

    append(owner(), 'b');
    expect(reopened()).toEqual({ generation: 4, entries: [[1, 'a'], [2, 'older 2'], [3, 'older 3'], [4, 'b']] });
  });

  it('folds a full log into the snapshot, keeping the newest entries up to capacity', () => {
    const journal = owner(3);
    const large = 'x'.repeat(1024 * 1024);
    for (let index = 1; index <= 12; index++) append(journal, `${index}${large}`);
    expect(fs.statSync(logPath).size).toBeLessThan(6 * 1024 * 1024);
    const saved = new WorkspaceJournal({ filePath, capacity: 3 });
    expect(saved.generation).toBe(12);
    expect(saved.readAfter(9).entries.map(entry => [entry.gen, entry.reason?.replace(large, '')])).toEqual([[10, '10'], [11, '11'], [12, '12']]);
  });

  it('keeps delivered events when a second instance opens, polls and closes', () => {
    const journal = owner();
    append(journal, 'a');
    append(journal, 'b');
    const second = new WorkspaceJournal({ filePath });
    second.commitGithubState({}, []);
    append(journal, 'c');
    second.dispose();
    expect(reopened()).toEqual({ generation: 3, entries: [[1, 'a'], [2, 'b'], [3, 'c']] });
    append(journal, 'd');
    expect(reopened()).toEqual({ generation: 4, entries: [[1, 'a'], [2, 'b'], [3, 'c'], [4, 'd']] });
  });

  it('writes whole snapshots, no log and nothing on close in a Pane without the socket', () => {
    const journal = owner();
    append(journal, 'a');
    append(journal, 'b');
    const files = () => [filePath, logPath].map(file => fs.readFileSync(file, 'utf8'));
    const before = files();
    const other = new WorkspaceJournal({ filePath });
    other.dispose();
    expect(files()).toEqual(before);

    const writer = new WorkspaceJournal({ filePath });
    fs.rmSync(logPath);
    for (const reason of ['c', 'd']) {
      append(writer, reason);
      expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).entries.at(-1).reason).toBe(reason);
    }
    const written = fs.readFileSync(filePath, 'utf8');
    writer.dispose();
    expect(fs.readFileSync(filePath, 'utf8')).toBe(written);
    expect(fs.existsSync(logPath)).toBe(false);
  });

  it.each(['journal.json', 'journal.json.log'])('has the next event on disk before a watcher wakes after %s is moved aside', name => {
    const journal = owner();
    append(journal, 'a');
    append(journal, 'b');
    fs.renameSync(path.join(directory, name), path.join(directory, `${name}.aside`));
    const seen: Array<ReturnType<typeof reopened>> = [];
    journal.subscribe(() => seen.push(reopened()));
    append(journal, 'c');
    expect(seen).toEqual([{ generation: 3, entries: [[1, 'a'], [2, 'b'], [3, 'c']] }]);
  });

  it('never writes held input text to the log or the snapshot', () => {
    const journal = owner();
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
});

it('counts meaningful activity even when output filters hide it', () => {
  const journal = new WorkspaceJournal();
  journal.appendPaneEntry('worker', { kind: 'agent.busy', source: 'agent' });
  expect(journal.activityGeneration({ paneIds: ['worker'], kinds: ['agent.report'] })).toBe(1);
  journal.appendPaneEntry('other', { kind: 'agent.report', source: 'agent' });
  journal.appendPaneEntry('worker', { kind: 'agent.idle', source: 'agent' });
  expect(journal.activityGeneration({ paneIds: ['worker'], kinds: ['agent.report'] })).toBe(1);
});

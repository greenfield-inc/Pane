import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
  afterEach(() => { vi.restoreAllMocks(); rmSync(directory, { recursive: true, force: true }); });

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

  it('stops at a gap in the log', () => {
    append(new WorkspaceJournal({ filePath }), 'a', 'b', 'c', 'd');
    const lines = fs.readFileSync(logPath, 'utf8').split('\n');
    fs.writeFileSync(logPath, [lines[0], ...lines.slice(2)].join('\n'));
    expect(saved()).toEqual([[1, 'a'], [2, 'b']]);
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
});

it('counts meaningful activity even when output filters hide it', () => {
  const journal = new WorkspaceJournal();
  journal.appendPaneEntry('worker', { kind: 'agent.busy', source: 'agent' });
  expect(journal.activityGeneration({ paneIds: ['worker'], kinds: ['agent.report'] })).toBe(1);
  journal.appendPaneEntry('other', { kind: 'agent.report', source: 'agent' });
  journal.appendPaneEntry('worker', { kind: 'agent.idle', source: 'agent' });
  expect(journal.activityGeneration({ paneIds: ['worker'], kinds: ['agent.report'] })).toBe(1);
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerStatus } from '../../../../shared/types/orchestrationSession';
import type { TerminalAgentReport } from '../../../../shared/types/panels';
import type { RunpaneWorkspaceEntry } from '../../../../shared/types/runpaneOrchestration';
import { WorkspaceJournal } from '../workspaceJournal';
import { SessionEventRecorder, SETTLE_MS, STRANDED_MS, type SessionEventRecorderHost } from './sessionEventRecorder';
import type { NewSessionEvent } from './sessionEvents';

describe('SessionEventRecorder', () => {
  let directory: string;
  let journal: WorkspaceJournal;
  let recorder: SessionEventRecorder;
  let recorded: NewSessionEvent[];
  let status: WorkerStatus | undefined;
  let full: TerminalAgentReport | undefined;
  let needsLook: boolean;
  let stranded: Awaited<ReturnType<SessionEventRecorderHost['strandedWorkers']>>;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-10T12:00:00Z') });
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-session-events-'));
    journal = new WorkspaceJournal({ filePath: path.join(directory, 'journal.json'), resolvePane: paneId => ({ paneId, paneName: paneId }), resolveSessionMembership: () => undefined });
    recorded = [];
    status = undefined;
    full = undefined;
    needsLook = true;
    stranded = [];
    recorder = new SessionEventRecorder(journal, {
      record: (event: NewSessionEvent) => { recorded.push(event); },
      repeatsReply: (_session: string, _panel: string, text: string) => text === 'already replied',
    }, {
      sessionsOf: paneId => paneId === 'search' ? ['shop'] : [],
      fullReport: () => full,
      workerStatus: async () => status,
      needsLook: () => needsLook,
      strandedWorkers: async () => stranded,
      inboxItem: () => 'item-1',
      log: () => { /* quiet */ },
    });
  });
  afterEach(() => {
    recorder.dispose();
    journal.dispose();
    vi.useRealTimers();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const happens = (kind: RunpaneWorkspaceEntry['kind'], extra: Partial<RunpaneWorkspaceEntry> = {}, paneId = 'search') =>
    journal.appendPaneEntry(paneId, { kind, source: 'agent', panelId: `${paneId}-tab`, ...extra });
  const wait = (ms = SETTLE_MS) => vi.advanceTimersByTimeAsync(ms);
  const bodies = () => recorded.map(({ kind, body }) => [kind, body]);

  it('records a report with its full text, and one of no Session not at all', () => {
    full = { state: 'done', reportedAt: 'now', summary: 'the whole summary', pr: 12, head: 'abc1234' };
    happens('agent.report', { report: { ...full, summary: 'the who', summaryTruncated: true } });
    happens('agent.report', { report: full }, 'elsewhere');
    expect(bodies()).toEqual([['report', 'report done, PR #12, head abc1234\nthe whole summary']]);
  });

  it('names the item a blocked worker\'s card is relayed by', () => {
    happens('agent.report', { report: { state: 'blocked', reportedAt: 'now', question: 'Which color?', choices: [{ label: 'Red' }, { label: 'Blue' }] } });
    expect(recorded[0].body).toBe('report blocked\nQuestion: Which color?\nChoices: Red / Blue\nAsk the person with runpane ask --relays item-1, or answer it with runpane send.');
  });

  it('names the command that reads the rest of a report cut on another computer', () => {
    happens('agent.report', { report: { state: 'done', reportedAt: 'now', summary: 'the who', summaryTruncated: true }, machine: { id: 'm', label: 'Travel Laptop', epoch: 'e', gen: 1 } });
    expect(recorded[0].body).toContain('(cut; the rest: runpane workspace "Travel Laptop" agents status --panel search-tab --json)');
  });

  it('leaves out a report the worker already sent as a reply', () => {
    happens('agent.report', { report: { state: 'ready', reportedAt: 'now', summary: 'already replied' } });
    expect(recorded).toEqual([]);
  });

  it('records a turn that ended without its report, with what it last showed', async () => {
    happens('agent.report.missing', { lastOutput: 'All tests pass.' });
    await wait(0);
    expect(bodies()).toEqual([['no-report', 'ended its turn without a report. It last showed:\nAll tests pass.']]);
  });

  it('records a prompt that stays, a usage limit once, and an exit; not one that cleared', async () => {
    status = { state: 'waiting' };
    happens('agent.blocked', { screenLines: ['Allow edit?'] });
    happens('agent.busy');
    await wait();
    expect(recorded).toEqual([]);
    happens('agent.blocked', { screenLines: ['Allow edit?'] });
    await wait();
    status = { state: 'usage-limit', detail: 'resets 5pm' };
    happens('agent.ready');
    await wait();
    happens('agent.ready');
    await wait();
    status = { state: 'exited' };
    happens('panel.exited');
    await wait();
    needsLook = false;
    happens('panel.exited');
    await wait();
    expect(bodies()).toEqual([
      ['blocked', 'waits at a prompt on its screen\nAllow edit?'],
      ['blocked', 'is at its usage limit: resets 5pm'],
      ['exited', 'its agent ended; runpane send starts it again'],
    ]);
  });

  it('records no progress line, and still records the prompt a worker waits at when one comes', async () => {
    status = { state: 'waiting' };
    happens('agent.blocked', { screenLines: ['Allow edit?'] });
    happens('agent.progress', { progress: 'Testing 9 of 21' });
    await wait();
    expect(bodies()).toEqual([['blocked', 'waits at a prompt on its screen\nAllow edit?']]);
  });

  it('records one event for an exit that brings a missing report', async () => {
    status = { state: 'exited' };
    happens('panel.exited');
    happens('agent.report.missing', { reason: 'exited' });
    await wait();
    expect(bodies()).toEqual([['no-report', 'its agent ended without a report']]);
  });

  it('records a merged and a closed pull request, and no other PR news', () => {
    const pr = { number: 12, url: 'https://example.com/12', headOid: 'abc' };
    for (const kind of ['pr.checks', 'pr.review', 'pr.merged', 'pr.closed'] as const) journal.appendPaneEntry('search', { kind, source: 'github', pr });
    expect(bodies()).toEqual([['pr', 'PR #12 was merged: https://example.com/12'], ['pr', 'PR #12 was closed without merging: https://example.com/12']]);
  });

  it('records a worker that owed a report and did not come back after a restart', async () => {
    stranded = [{ since: 'then', entry: { paneId: 'search', panelId: 'search-tab' } }];
    await wait(STRANDED_MS);
    expect(bodies()).toEqual([['exited', 'stopped when Pane restarted, before it reported; runpane send starts it again']]);
  });
});

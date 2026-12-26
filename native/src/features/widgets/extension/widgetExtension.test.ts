import { describe, expect, it } from 'vitest';

import { machineFileName } from '@/daemon/machineFiles';
import { machineSnapshotFrom } from '@/features/allMachines/machineSnapshotRead';

import type { WidgetSnapshot } from '../widgetSnapshot';

import { readAnswer, refreshFromAnswers, widgetReads, type ExtensionAnswer, type ExtensionComputer, type ExtensionInput } from './widgetExtension';

const NOW = Date.parse('2026-12-01T10:24:00Z');
const devbox: ExtensionComputer = { id: 'devbox', name: 'Studio', color: { light: '#7c3aed', dark: '#c4b5fd' }, readOnly: false };
const laptop: ExtensionComputer = { id: 'laptop', name: 'Laptop', color: { light: '#0e7490', dark: '#67e8f9' }, readOnly: false };

const ok = (result: unknown): ExtensionAnswer => ({ status: 200, body: JSON.stringify({ ok: true, result }) });
const unknownChannel: ExtensionAnswer = { status: 404, body: JSON.stringify({ ok: false, error: { message: 'No Pane daemon command registered for that channel' } }) };

/** A computer with one pinned Pane whose agent is working, and a Session at work. */
function answers(paneName: string): Record<string, ExtensionAnswer> {
  return {
    'sessions:get-all-with-projects': ok({ success: true, data: [{ id: 1, name: 'Billing', sessions: [{ id: 'p1', name: paneName, createdAt: new Date(NOW - 60_000).toISOString(), isFavorite: true }] }] }),
    'runpane:workspace:state': ok({ entries: [{ paneId: 'p1', source: 'agent', panelId: 'tab-1', to: 'working', agentType: 'claude' }] }),
    'permission:getPending': ok({ success: true, data: [] }),
    'notify:remote-snapshot': unknownChannel,
    'orchestration-sessions:list': ok({ sessions: [{ id: 's1', name: 'Billing run', createdAt: new Date(NOW - 120_000).toISOString(), updatedAt: new Date(NOW - 60_000).toISOString(), associations: [], internalSessionId: 'chat-1' }] }),
    'orchestration-sessions:activity-list': ok([{ sessionId: 's1', state: 'working', workingPanes: 1 }]),
    'mobile:status-history': unknownChannel,
  };
}

const input = (over: Partial<ExtensionInput> = {}): ExtensionInput => ({ computers: [devbox], answers: { devbox: answers('invoice-export') }, files: {}, now: NOW, ...over });
const snapshotOf = (text: string) => JSON.parse(text) as WidgetSnapshot;

describe('the widget extension\'s refresh', () => {
  it('asks a computer for exactly the reads the lists are built from, plus its history', async () => {
    const asked: string[] = [];
    await machineSnapshotFrom(async <T,>(channel: string, args: unknown[] = []) => {
      asked.push(`${channel} ${JSON.stringify(args)}`);
      return readAnswer<T>(answers('x')[channel], channel);
    }, false, undefined);
    const sent = widgetReads(false).map(read => `${read.channel} ${JSON.stringify(read.args)}`);
    expect(sent).toEqual([...asked, 'mobile:status-history []']);
    // The extension drops a reply over 2 MB, which the Session list with every activity log in it can be.
    expect(sent).toContain('orchestration-sessions:list [{"summary":true}]');
  });

  it('does not send a Read only computer the reads it refuses', () => {
    expect(widgetReads(true).map(read => read.channel)).toEqual(['sessions:get-all-with-projects', 'runpane:workspace:state', 'orchestration-sessions:list', 'orchestration-sessions:activity-list', 'mobile:status-history']);
  });

  it('builds the snapshot the app would from a computer\'s replies, and saves the computer\'s answer', async () => {
    const output = await refreshFromAnswers(input());
    const snapshot = snapshotOf(output.snapshot);
    expect(snapshot).toMatchObject({ version: 1, state: 'ready', updatedAt: NOW, counts: { all: 1, working: 1, needs: 0 } });
    expect(snapshot.pinned.map(row => [row.name, row.status, row.machineName])).toEqual([['invoice-export', 'working', 'Studio']]);
    expect(snapshot.machines.map(machine => [machine.name, machine.reachable])).toEqual([['Studio', true]]);
    expect(Object.keys(output.files)).toEqual([machineFileName('devbox')]);
  });

  it('lists in Recent the Panes the phone opened, newest first, as the app does', async () => {
    const twoPanes = {
      ...answers('x'),
      'sessions:get-all-with-projects': ok({ success: true, data: [{ id: 1, name: 'Billing', sessions: [
        { id: 'p1', name: 'invoice-export', createdAt: new Date(NOW - 60_000).toISOString() },
        { id: 'p2', name: 'search-index', createdAt: new Date(NOW - 3_600_000).toISOString() },
      ] }] }),
    };
    const recent = async (onPhone?: ExtensionInput['onPhone']) => snapshotOf((await refreshFromAnswers(input({ answers: { devbox: twoPanes }, onPhone }))).snapshot).recent.map(row => row.name);
    expect(await recent()).toEqual([]);
    expect(await recent({ devbox: { p1: NOW - 60_000, p2: NOW - 1_000 } })).toEqual(['search-index', 'invoice-export']);
  });

  it('keeps a computer that did not answer as it last was, drawn as offline, and leaves its saved answer alone', async () => {
    const first = await refreshFromAnswers(input({ computers: [devbox, laptop], answers: { devbox: answers('invoice-export'), laptop: answers('search-index') } }));
    const saved = Object.fromEntries(Object.entries(first.files).flatMap(([name, text]) => (text === null ? [] : [[name, text]])));

    const later = await refreshFromAnswers(input({ computers: [devbox, laptop], answers: { devbox: answers('invoice-export') }, files: saved, now: NOW + 20 * 60_000 }));
    const snapshot = snapshotOf(later.snapshot);
    expect(snapshot.state).toBe('ready');
    expect(snapshot.machines.map(machine => [machine.name, machine.reachable])).toEqual([['Studio', true], ['Laptop', false]]);
    expect(snapshot.pinned.map(row => row.name).sort()).toEqual(['invoice-export', 'search-index']);
    expect(Object.keys(later.files)).toEqual([machineFileName('devbox')]);
  });

  it('builds a snapshot, not an error, when no computer answers at all', async () => {
    const first = await refreshFromAnswers(input());
    const later = await refreshFromAnswers(input({ answers: {}, files: { [machineFileName('devbox')]: first.files[machineFileName('devbox')] ?? '' }, now: NOW + 60_000 }));
    expect(snapshotOf(later.snapshot).pinned.map(row => row.name)).toEqual(['invoice-export']);
    expect(later.files).toEqual({});
  });

  it('marks a computer that answered without its statuses as not up to date', async () => {
    const partial = { ...answers('invoice-export'), 'runpane:workspace:state': { status: 504, body: 'Gateway Timeout' } };
    const snapshot = snapshotOf((await refreshFromAnswers(input({ answers: { devbox: partial } }))).snapshot);
    expect(snapshot.machines[0]?.label).toBe('Not up to date');
  });

  // What Swift hands over when a reply did not fit its computer's share of a run (RunBudget.swift):
  // that one read has no answer, the computer's other reads do, and every other computer is whole.
  it('says what is missing when one of a computer\'s replies was left out for size, and leaves the other computers alone', async () => {
    const asking = ok({ machine: 'studio', epoch: 'e1', revision: 1, enabled: true, queue: [], hidden: [], items: [{ id: 'q-1', ui: 'approve', title: 'Merge?', state: 'waiting', createdAt: NOW - 60_000, source: { name: 'invoice-export', agent: 'Claude', paneId: 'p1' } }] });
    const whole = { ...answers('invoice-export'), 'notify:remote-snapshot': asking };
    const first = await refreshFromAnswers(input({ computers: [devbox, laptop], answers: { devbox: whole, laptop: answers('search-index') } }));
    expect(snapshotOf(first.snapshot).waiting.map(question => question.question)).toEqual(['Merge?']);
    const saved = Object.fromEntries(Object.entries(first.files).flatMap(([name, text]) => (text === null ? [] : [[name, text]])));

    // The next run: the Studio's approvals reply is too large and is left out; its other replies fit.
    const { 'notify:remote-snapshot': _tooLarge, ...fits } = whole;
    const later = snapshotOf((await refreshFromAnswers(input({ computers: [devbox, laptop], answers: { devbox: fits, laptop: answers('search-index') }, files: saved, now: NOW + 60_000 }))).snapshot);
    // Not offline, and not shown an approval that may be long settled: its line says it is behind.
    expect(later.machines.map(machine => [machine.name, machine.reachable, machine.label])).toEqual([['Studio', true, 'Not up to date'], ['Laptop', true, '1 working']]);
    expect(later.waiting).toEqual([]);
    expect(later.pinned.map(row => row.name).sort()).toEqual(['invoice-export', 'search-index']);
  });

  it('draws a computer whose list of Panes was left out for size from its last answer, as one that did not answer', async () => {
    const first = await refreshFromAnswers(input());
    const saved = { [machineFileName('devbox')]: first.files[machineFileName('devbox')] ?? '' };
    const { 'sessions:get-all-with-projects': _tooLarge, ...rest } = answers('invoice-export');
    const later = snapshotOf((await refreshFromAnswers(input({ answers: { devbox: rest }, files: saved, now: NOW + 60_000 }))).snapshot);
    expect(later.machines.map(machine => machine.reachable)).toEqual([false]);
    expect(later.pinned.map(row => [row.name, row.faded])).toEqual([['invoice-export', true]]);
  });

  it('deletes the saved answer of a computer that is no longer saved', async () => {
    const output = await refreshFromAnswers(input({ files: { [machineFileName('gone')]: '{}' } }));
    expect(output.files[machineFileName('gone')]).toBeNull();
  });
});

describe('readAnswer', () => {
  it('gives the result, out of the desktop\'s own envelope when it has one', () => {
    expect(readAnswer(ok({ success: true, data: [1] }), 'x')).toEqual([1]);
    expect(readAnswer(ok({ entries: [] }), 'x')).toEqual({ entries: [] });
  });

  it('throws the computer\'s message, so a read it does not have is told from one that failed', () => {
    expect(() => readAnswer(unknownChannel, 'x')).toThrow('No Pane daemon command registered');
    expect(() => readAnswer(ok({ success: false, error: 'locked' }), 'x')).toThrow('locked');
    expect(() => readAnswer({ status: 502, body: '<html>' }, 'x')).toThrow('Remote request failed with 502');
    expect(() => readAnswer({ status: 401, body: '{"ok":true,"result":1}' }, 'x')).toThrow('refused');
    expect(() => readAnswer(undefined, 'x')).toThrow('did not answer');
  });
});

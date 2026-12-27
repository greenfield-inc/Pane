import Database from 'better-sqlite3-multiple-ciphers';
import { ipcMain } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { PaneError } from '../../../shared/paneError';
import { PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import { ApprovalStore } from '../services/approvals/approvalStore';
import { ConfigManager } from '../services/configManager';
import { followSavedMachines, registerNotifyHandlers } from './notify';

afterEach(() => { vi.useRealTimers(); });

const workerQuestion = () => ({ id: 'in-1', question: 'Q-1: which region?', source: { name: 'far', agent: 'Claude', paneId: 'far', panelId: 'far-tab' }, at: Date.now() });

async function remoteWorkerHost() {
  const configManager = new ConfigManager();
  await configManager.initialize();
  const approvalStore = new ApprovalStore(new Database(':memory:'), 'mini');
  /** Pane as it starts: Notify runs before the machine connections do. */
  return () => registerNotifyHandlers(ipcMain, {
    configManager, approvalStore, sessionManager: { getSession: () => undefined }, getMainWindow: () => null,
    orchestrationSessionManager: {
      approvalSession: () => undefined, approvalSessionRecord: () => undefined, triggers: () => [], on: () => undefined, off: () => undefined,
      remoteMember: (paneId: string) => paneId === 'far' ? { machine: { id: 'studio', label: 'mac-studio' } } : undefined,
    },
  }, new PaneCommandRegistry()).queue;
}

it('lines owed to a worker on another machine wait through a restart until the machine connections are up', async () => {
  const start = await remoteWorkerHost();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const before = start();
  before.addWorkerQuestion(workerQuestion());
  before.run({ type: 'answer', id: 'in-1', answer: { text: 'us-east' } });
  await vi.advanceTimersByTimeAsync(3_000);
  before.run({ type: 'override', id: 'in-1', answer: { text: 'eu-west' } });
  await vi.advanceTimersByTimeAsync(3_000);
  before.dispose();

  const after = start();
  await vi.advanceTimersByTimeAsync(1);
  const typed = connectWorker();
  after.sweep();
  await vi.advanceTimersByTimeAsync(1);
  expect(typed).toEqual(['answer: Q-1 → us-east (by you)', 'correction: Q-1 → eu-west (by you)']
    .map(text => ['studio', 'notify:type-into-tab', { panelId: 'far-tab', text }]));
  after.dispose();
});

function connectWorker(outcome: 'delivered' | 'gone' | 'offline' | 'unconfirmed' = 'delivered') {
  const typed: PaneCommandValue[] = [];
  followSavedMachines({
    list: () => [{ id: 'studio', label: 'mac-studio', kind: 'remote', status: outcome === 'offline' ? 'offline' : 'online', offlineSince: null }],
    subscribe: () => () => undefined,
    read: machineId => Promise.resolve({ machineId, data: null }),
    run: machineId => Promise.resolve({ machineId, data: null }),
    invokeOn: async (machineId, channel, args) => {
      typed.push([machineId, channel, ...args]);
      if (outcome === 'unconfirmed') throw new PaneError('ERR_REMOTE_DELIVERY_UNKNOWN', 'Lost confirmation.', 'Check the worker tab.');
      return outcome;
    },
  });
  return typed;
}

it('delivers the reply and picks to the linked worker and returns its answer to the relay', async () => {
  const start = await remoteWorkerHost();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const queue = start();
  const typed = connectWorker();
  queue.addWorkerQuestion(workerQuestion());
  const relay = queue.ask({ relays: 'in-1', source: { name: 'host', agent: 'Claude', panelId: 'host-tab' }, question: { ui: 'options', title: 'Q-1: which region?', choices: [{ label: 'EU' }, { label: 'US' }] } });
  queue.run({ type: 'answer', id: 'in-1', answer: { picks: ['EU'], text: 'Check latency' } });
  await vi.advanceTimersByTimeAsync(1);
  expect(typed).toEqual([['studio', 'notify:type-into-tab', { panelId: 'far-tab', text: 'reply: Q-1 → "Check latency" (picked: EU) (by you)' }]]);
  expect(queue.sharedState().items).toMatchObject([{ state: 'answered', reply: { state: 'answer' }, delivered: { via: 'tab' } }]);
  await expect(relay).resolves.toMatchObject({ answer: 'EU', note: 'Check latency' });
  queue.dispose();
});

it('retries an unread reply when the linked worker comes back online', async () => {
  const start = await remoteWorkerHost();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const queue = start();
  const offline = connectWorker('offline');
  queue.addWorkerQuestion(workerQuestion());
  queue.run({ type: 'answer', id: 'in-1', answer: { picks: [], text: 'Check latency' } });
  await vi.advanceTimersByTimeAsync(1);
  expect(offline).toEqual([]);
  expect(queue.sharedState().items).toMatchObject([{ state: 'waiting', reply: { state: 'unread' } }]);

  const online = connectWorker();
  queue.sweep();
  await vi.advanceTimersByTimeAsync(1);
  expect(online).toEqual([['studio', 'notify:type-into-tab', { panelId: 'far-tab', text: 'reply: Q-1 → "Check latency" (by you)' }]]);
  expect(queue.sharedState().items).toMatchObject([{ state: 'answered', delivered: { via: 'tab' } }]);
  queue.dispose();
});

it('never resends a reply when the linked worker may already have received it', async () => {
  const start = await remoteWorkerHost();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const queue = start();
  const typed = connectWorker('unconfirmed');
  queue.addWorkerQuestion(workerQuestion());
  queue.run({ type: 'answer', id: 'in-1', answer: { picks: [], text: 'Check latency' } });
  await vi.advanceTimersByTimeAsync(1);
  queue.sweep();
  await vi.advanceTimersByTimeAsync(1);
  expect(typed).toHaveLength(1);
  expect(queue.sharedState().items).toMatchObject([{ state: 'answered', undelivered: { reason: expect.stringContaining('lost confirmation') } }]);
  queue.dispose();
});

it('keeps a reply unread when an unrelayed linked worker has lost its tab', async () => {
  const start = await remoteWorkerHost();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const queue = start();
  const typed = connectWorker('gone');
  queue.addWorkerQuestion(workerQuestion());
  queue.run({ type: 'answer', id: 'in-1', answer: { picks: [], text: 'Check latency' } });
  await vi.advanceTimersByTimeAsync(1);
  expect(typed).toHaveLength(1);
  expect(queue.sharedState().items).toMatchObject([{ state: 'waiting', reply: { state: 'unread' } }]);
  queue.dispose();
});

it.each([['a comment', undefined, 'comment: '], ['a submission', ['EU'], 'reply: ']])('types %s into the linked worker once it is back, once', async (_what, picks, line) => {
  const start = await remoteWorkerHost();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const queue = start();
  connectWorker('offline');
  queue.addWorkerQuestion({ ...workerQuestion(), choices: [{ label: 'EU' }, { label: 'US' }] });
  queue.run({ type: 'comment', id: 'in-1', text: 'Check latency', version: 1, ...(picks && { picks, submit: true }) });
  await vi.advanceTimersByTimeAsync(1);
  expect(queue.sharedState().items).toMatchObject([{ state: 'waiting', talk: [{ state: 'unread' }] }]);

  const online = connectWorker();
  for (let sweeps = 0; sweeps < 2; sweeps += 1) {
    queue.sweep();
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(online).toEqual([['studio', 'notify:type-into-tab', { panelId: 'far-tab', text: expect.stringContaining(`${line}Q-1 → "Check latency"`) }]]);
  expect(queue.sharedState().items).toMatchObject([{ state: 'waiting', talk: [{ state: 'delivered' }] }]);
  queue.dispose();
});

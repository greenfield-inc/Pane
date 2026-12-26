import Database from 'better-sqlite3-multiple-ciphers';
import { ipcMain } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import { ApprovalStore } from '../services/approvals/approvalStore';
import { ConfigManager } from '../services/configManager';
import { followSavedMachines, registerNotifyHandlers } from './notify';

afterEach(() => { vi.useRealTimers(); });

it('lines owed to a worker on another machine wait through a restart until the machine connections are up', async () => {
  const configManager = new ConfigManager();
  await configManager.initialize();
  const approvalStore = new ApprovalStore(new Database(':memory:'), 'mini');
  /** Pane as it starts: Notify runs before the machine connections do. */
  const start = () => registerNotifyHandlers(ipcMain, {
    configManager, approvalStore, sessionManager: { getSession: () => undefined }, getMainWindow: () => null,
    orchestrationSessionManager: {
      approvalSession: () => undefined, approvalSessionRecord: () => undefined, triggers: () => [], on: () => undefined, off: () => undefined,
      remoteMember: (paneId: string) => paneId === 'far' ? { machine: { id: 'studio', label: 'mac-studio' } } : undefined,
    },
  }, new PaneCommandRegistry()).queue;

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const before = start();
  before.addWorkerQuestion({ id: 'in-1', question: 'Q-1: which region?', source: { name: 'far', agent: 'Claude', paneId: 'far', panelId: 'far-tab' }, at: Date.now() });
  before.run({ type: 'answer', id: 'in-1', answer: { text: 'us-east' } });
  await vi.advanceTimersByTimeAsync(3_000);
  before.run({ type: 'override', id: 'in-1', answer: { text: 'eu-west' } });
  await vi.advanceTimersByTimeAsync(3_000);
  before.dispose();

  const after = start();
  await vi.advanceTimersByTimeAsync(1);
  const typed: PaneCommandValue[] = [];
  followSavedMachines({
    list: () => [{ id: 'studio', label: 'mac-studio', kind: 'remote', status: 'online', offlineSince: null }],
    subscribe: () => () => undefined,
    read: machineId => Promise.resolve({ machineId, data: null }),
    run: machineId => Promise.resolve({ machineId, data: null }),
    invokeOn: async (machineId, channel, args) => { typed.push([machineId, channel, ...args]); return 'delivered'; },
  });
  after.sweep();
  await vi.advanceTimersByTimeAsync(1);
  expect(typed).toEqual(['answer: Q-1 → us-east (by you)', 'correction: Q-1 → eu-west (by you)']
    .map(text => ['studio', 'notify:type-into-tab', { panelId: 'far-tab', text }]));
  after.dispose();
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../../../shared/types/config';
import type { TodoListRow, TodoRecord, TodosSnapshot } from '../../../shared/types/todos';
import { createDefaultRemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import { useConfigStore } from './configStore';
import { resetTodos, sessionTodoScope, useTodosStore } from './todosStore';

/** T-51: a Session's approval scope reads the rows of the machine its Session is on, and none once To-dos is off. */

function record(number: number, opts: { sessionId?: string; requestedBy?: string; parent?: number }): TodoRecord {
  return {
    number, ref: `T-${number}`, sessionId: opts.sessionId ?? null, parentNumber: opts.parent ?? null, title: `To-do ${number}`, summary: '', doneWhen: [],
    state: 'in_progress', requester: opts.requestedBy ? { kind: 'orchestrator', name: 'o', sessionId: opts.requestedBy, panelId: 'p' } : { kind: 'person', name: 'you' },
    projectId: null, agent: null, assignee: null, createdBy: 'you', createdAt: 0, startedAt: null, updatedAt: 0, acceptedAt: null, closedAt: null, lastProgressAt: null,
    stuckSince: null, episodeReminders: 0, episodeRestarts: 0, stallsToday: 0, stallsDay: null, attachRemindedAt: null, workMs: 0, loadHold: null, loadHoldSince: null,
    loadOverride: null, stuckCardId: null,
  };
}
const row = (todo: TodoRecord): TodoListRow => ({ todo, status: { status: 'working', reason: '' }, machine: 'm' });
const snapshotOf = (machine: string, rows: TodoListRow[]): TodosSnapshot => ({ rows, gate: { state: 'normal', enabled: true, since: 0 }, machine, ownSessionIds: [] });

/** The desktop's Firecracker Grain owns T-27 (hidden Session) → T-28; the MacBook's Workspaces owns its own T-28. */
const macbookTodos = snapshotOf('Tylers-MacBook-Pro', [row(record(28, { sessionId: 'hidden-28', requestedBy: 'workspaces' }))]);

/** The window shows `hostId` (null: this computer), with To-dos on or off. */
function configure(hostId: string | null, todosEnabled = true): void {
  const remoteDaemon: AppConfig['remoteDaemon'] = {
    ...createDefaultRemoteDaemonConfig(),
    client: {
      computers: [{ id: 'macbook', label: 'tylers-macbook-pro', routes: [{ id: 'public:https://mbp.example', kind: 'public', source: 'manual', baseUrl: 'https://mbp.example', token: 't' }] }],
      profiles: [], activeProfileId: hostId, mode: hostId ? 'remote' : 'local',
    },
  };
  // SAFETY: the to-do store reads only these two settings off the config.
  useConfigStore.setState({ config: { remoteDaemon, todosEnabled } as AppConfig });
}

beforeEach(() => {
  resetTodos();
  useTodosStore.setState({ desktop: null, remote: {}, machines: [] });
});

afterEach(() => {
  useConfigStore.setState({ config: null });
});

describe('To-dos turned off while the store still holds a machine\'s rows (review F-4)', () => {
  it('with the store still holding a machine\'s rows, the scope is empty while To-dos is off', () => {
    configure(null, false);
    useTodosStore.setState({ remote: { macbook: { machineId: 'macbook', label: 'tylers-macbook-pro', snapshot: macbookTodos, offline: false } } });
    expect(sessionTodoScope('workspaces', 'macbook').sessionIds.size).toBe(0);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotifyItem, NotifySnapshot } from '../../../shared/types/notify';
import type { TodosSnapshot } from '../../../shared/types/todos';
import { notifyFixture } from '../../../tests/fixtures/notifySnapshot';
import { SETTINGS_CATEGORIES, matchSettingsCategories } from '../components/settings/catalog';
import { isTodosEnabled, useConfigStore } from './configStore';
import { useNavigationStore } from './navigationStore';
import { selectNotifyItems, subscribeNotify, useNotifyStore } from './notifyStore';
import { installTodosApi, resetTodos, sessionTodoScope, switchTodosHost, todosEnabledNow, useTodosStore, type TodosAnswer } from './todosStore';
import { sessionApprovals } from '../components/approvals/approvalCard';

/** To-dos is removed: off whatever the saved setting says. */

const SNAPSHOT: TodosSnapshot = { rows: [], gate: { state: 'normal', enabled: true, since: 0 }, machine: 'devbox', ownSessionIds: ['session-t12'] };

const linked: NotifyItem = {
  id: 'review-12', ui: 'approve', title: 'Review T-12', state: 'waiting', createdAt: 1,
  source: { name: 'orchestrator', agent: 'Claude' }, todo: { number: 12, title: 'Invoice PDFs', kind: 'review' },
};

function turnTodos(on: boolean): void {
  useConfigStore.setState({ config: { todosEnabled: on } });
}

function stubDesktop(snapshot: () => Promise<TodosAnswer<TodosSnapshot>>, items: NotifyItem[] = [linked]) {
  const notifySnapshot: NotifySnapshot = { ...notifyFixture(), items };
  vi.stubGlobal('window', {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    electronAPI: {
      todos: { snapshot, detail: vi.fn(), create: vi.fn(), act: vi.fn() },
      events: { onTodosChanged: () => () => undefined },
      notify: { run: vi.fn(), onSnapshot: () => () => undefined, getSnapshot: async () => notifySnapshot },
    },
  });
}

beforeEach(() => {
  resetTodos();
  useConfigStore.setState({ config: null });
  useNavigationStore.setState({ activeView: 'sessions', todosReturn: null, selectedTodo: null });
});

afterEach(() => {
  installTodosApi(null);
  vi.unstubAllGlobals();
});

describe('the To-dos switch', () => {
  it('is off whatever the settings say', () => {
    expect(isTodosEnabled(null)).toBe(false);
    expect(isTodosEnabled({})).toBe(false);
    expect(isTodosEnabled({ todosEnabled: false })).toBe(false);
    expect(isTodosEnabled({ todosEnabled: true })).toBe(false);
  });

  it('is in no Settings page, and searching Settings for it finds nothing', () => {
    expect(SETTINGS_CATEGORIES.flatMap(category => [...category.settingIds]).filter(id => /todo/.test(id))).toEqual([]);
    expect(matchSettingsCategories(SETTINGS_CATEGORIES, 'to-dos')).toEqual([]);
  });
});

describe('the desktop, with the saved setting still on', () => {
  it('reads no to-dos', async () => {
    const snapshot = vi.fn(async () => ({ success: true, data: SNAPSHOT }));
    stubDesktop(snapshot);
    turnTodos(true);
    await useTodosStore.getState().refresh();
    expect(snapshot).not.toHaveBeenCalled();
    expect(useTodosStore.getState().snapshot).toBeNull();
    expect(todosEnabledNow()).toBe(false);
  });

  it('opens no To-dos view', () => {
    turnTodos(true);
    useNavigationStore.getState().navigateToTodos({ number: 12 });
    expect(useNavigationStore.getState().activeView).toBe('sessions');
  });

  it('shows approvals without their to-do', async () => {
    stubDesktop(async () => ({ success: true, data: SNAPSHOT }));
    turnTodos(true);
    subscribeNotify();
    await vi.waitFor(() => expect(useNotifyStore.getState().snapshot?.items).toHaveLength(1));
    expect(useNotifyStore.getState().snapshot?.items[0].todo).toBeUndefined();
  });

  it('T-51: a Session docks as before, its own cards and no to-do link, and reads no to-dos for its scope', async () => {
    const own: NotifyItem = { ...linked, id: 'own', todo: undefined, source: { name: 'orchestrator', agent: 'Claude', session: { id: 'firecracker', name: 'Firecracker Grain', paneId: 'fc' } } };
    const remote: NotifyItem = { ...linked, id: 'macbook:q-84', machineId: 'macbook', todo: { number: 28, title: 'Phone-number sign-up' } };
    const snapshot = vi.fn(async () => ({ success: true, data: SNAPSHOT }));
    stubDesktop(snapshot, [own, remote]);
    turnTodos(true);
    subscribeNotify();
    await vi.waitFor(() => expect(useNotifyStore.getState().snapshot?.items).toHaveLength(2));
    const items = selectNotifyItems(useNotifyStore.getState());
    expect(items.some(item => item.todo)).toBe(false);
    const scope = sessionTodoScope('firecracker');
    expect(scope.todoKeys.size).toBe(0);
    expect(sessionApprovals(items, 'firecracker', scope).map(item => item.id)).toEqual(['own']);
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('T-51: opens no to-do page and reads no to-do\'s page, and a computer switch reads nothing either', async () => {
    const snapshot = vi.fn(async () => ({ success: true, data: SNAPSHOT }));
    stubDesktop(snapshot);
    turnTodos(true);
    useNavigationStore.getState().navigateToTodos({ number: 5 });
    expect(useNavigationStore.getState().selectedTodo).toBeNull();
    const stop = useTodosStore.getState().watch(5);
    expect(await useTodosStore.getState().loadDetail(5)).toBeNull();
    await switchTodosHost();
    stop();
    expect(window.electronAPI.todos.detail).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();
    expect(useTodosStore.getState().details.size).toBe(0);
    expect(useNavigationStore.getState().activeView).toBe('sessions');
  });
});

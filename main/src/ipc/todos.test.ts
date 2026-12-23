import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PaneCommandRegistry, type IpcMainHandleLike } from '../daemon/commandRegistry';
import { TodoService } from '../services/todos/todoService';
import { TodoStore } from '../services/todos/todoStore';
import { FakeHost } from '../services/todos/todoTestHost';
import { RUNPANE_TODO_VERBS } from '../../../shared/types/todos';
import { TODO_APP_CHANNELS, registerTodoHandlers, type TodoHandlerServices } from './todos';

describe('to-do channels, with To-dos removed', () => {
  let db: Database.Database;
  let registry: PaneCommandRegistry;
  let bound: string[];

  beforeEach(async () => {
    db = new Database(':memory:');
    const todoService = new TodoService(new TodoStore(db), new FakeHost(), () => 1_000);
    await todoService.create({ title: 'Saved earlier' }, { kind: 'person' });
    registry = new PaneCommandRegistry();
    bound = [];
    const ipcMain: IpcMainHandleLike = { handle: (channel: string) => { bound.push(channel); } };
    // SAFETY: projectIdOf reads only a project's id and name.
    const projects = [{ id: 4, name: 'Pane' }] as ReturnType<TodoHandlerServices['databaseService']['getAllProjects']>;
    // The config as a Pane that had To-dos on left it.
    registerTodoHandlers(ipcMain, { todoService, configManager: { getConfig: () => ({ todosEnabled: true }) }, databaseService: { getAllProjects: () => projects } }, registry);
  });
  afterEach(() => db.close());

  const saved = () => ['todos', 'todo_attachments', 'todo_activity'].map(table => db.prepare(`SELECT * FROM ${table}`).all());

  it('still answers every app channel and runpane verb, so an older caller hears why', () => {
    expect(bound.sort()).toEqual([...TODO_APP_CHANNELS].sort());
    for (const verb of RUNPANE_TODO_VERBS) expect(registry.listChannels()).toContain(`runpane:todos:${verb}`);
  });

  it('refuses every runpane verb though the saved setting is still on, and changes no saved row', async () => {
    const before = saved();
    for (const verb of RUNPANE_TODO_VERBS) {
      await expect(registry.invoke(`runpane:todos:${verb}`, [{ todo: 'T-1', title: 'New' }]), verb).rejects.toMatchObject({
        code: 'TODOS_DISABLED',
        message: "To-dos is turned off: this version of Pane no longer has it, so nothing was read or changed. Saved to-dos are kept in Pane's database.",
        next: 'Start work in its own Session with `runpane sessions create`, and ask the person with `runpane notify`.',
      });
    }
    expect(saved()).toEqual(before);
  });

  it('refuses the app channels in the words released desktops and web apps look for', async () => {
    const before = saved();
    for (const [channel, args] of [['todos:snapshot', []], ['todos:detail', [1]], ['todos:create', [{ title: 'New' }]], ['todos:act', [{ kind: 'done', number: 1 }]]] as const) {
      expect(await registry.invoke(channel, [...args]), channel).toMatchObject({ success: false, error: expect.stringContaining('To-dos is turned off') });
    }
    expect(saved()).toEqual(before);
  });
});

import { PaneError } from '../../../../shared/paneError';
import type { AppConfig } from '../../types/config';
import type { TodoService } from './todoService';

/**
 * To-dos is removed: it is off for everyone, whatever `todosEnabled` a config still says. The saved
 * value and the saved to-dos are left alone, so an older Pane opening the same data shows To-dos
 * again. This is the one place main answers the question: the IPC handlers, agent-start hooks,
 * approvals, and every instruction and skill Pane writes for agents ask it.
 */
export function todosEnabled(_config?: Pick<AppConfig, 'todosEnabled'>): boolean {
  return false;
}

/** The same, for code without a config of its own at hand: Session instructions and Pane's skills. */
export function todosOn(): boolean {
  return todosEnabled();
}

const TODOS_DISABLED_CODE = 'TODOS_DISABLED';

/**
 * The refusal `runpane todos …`, the todos_* MCP tools and the app's To-dos channels give. Released
 * desktops and web apps look for the words "To-dos is turned off", so those stay.
 */
function todosDisabledError(): PaneError {
  return new PaneError(
    TODOS_DISABLED_CODE,
    "To-dos is turned off: this version of Pane no longer has it, so nothing was read or changed. Saved to-dos are kept in Pane's database.",
    'Start work in its own Session with `runpane sessions create`, and ask the person with `runpane notify`.',
  );
}

export function requireTodosOn(config: Pick<AppConfig, 'todosEnabled'> | undefined): void {
  if (!todosEnabled(config)) throw todosDisabledError();
}

/** The to-do service while To-dos is on, so never: callers skip their to-do work. */
export function activeTodoService(services: { todoService?: TodoService; configManager: { getConfig(): Pick<AppConfig, 'todosEnabled'> } }): TodoService | undefined {
  return todosEnabled(services.configManager.getConfig()) ? services.todoService : undefined;
}

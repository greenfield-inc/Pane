import { useQueryClient } from '@tanstack/react-query';

import type { TodoApprovalScope } from '@shared/sessionTodos';
import type { TodosSnapshot } from '@shared/types/todos';

import { useDaemon, useDaemonEvent, useInvokeQuery } from '@/daemon';

import { sessionTodoScope } from './sessionApprovals';

export const TODOS_SNAPSHOT = 'todos:snapshot';

/**
 * The to-dos a Session requested on the computer the phone is on, kept current (`todos:changed`),
 * so its pill and pager count their approvals as the desktop's Session header does. A computer
 * with To-dos off, or one too old to have them, refuses the read: the scope is then empty, and
 * the last list read is not used in its place.
 */
export function useSessionTodoScope(sessionId: string): TodoApprovalScope {
  return sessionTodoScope(useTodosRead(), sessionId);
}

/** The to-dos `useSessionTodoScope` reads a Session's from; undefined where the computer refuses them. */
export function useTodosRead(): TodosSnapshot | undefined {
  const queryClient = useQueryClient();
  const { profile } = useDaemon();
  const todos = useInvokeQuery<TodosSnapshot>(TODOS_SNAPSHOT, [], { retry: false });
  useDaemonEvent('todos:changed', () => void queryClient.invalidateQueries({ queryKey: [profile.id, TODOS_SNAPSHOT] }));
  return todos.isError ? undefined : todos.data;
}

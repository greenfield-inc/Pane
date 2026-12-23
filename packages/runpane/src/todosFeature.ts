import { RunpaneError } from './errors';

/**
 * To-dos is removed: it is off for everyone, whatever `todosEnabled` a Pane's config still says.
 * `runpane todos …` and the todos_* MCP tools refuse, and help, agent-context, docs and the MCP tool
 * list carry no to-do text. `--todo` on notify, report and agents start is still accepted (an agent
 * with an older prompt keeps its question) and dropped. `workspace <machine>` still reaches another
 * computer's own Pane, which decides for itself. packages/runpane-py/src/runpane/todos_feature.py
 * mirrors this.
 */
export function todosOn(): boolean {
  return false;
}

const TODOS_DISABLED_CODE = 'TODOS_DISABLED';

export function todosDisabledError(): RunpaneError {
  return new RunpaneError(
    TODOS_DISABLED_CODE,
    "To-dos is turned off: this version of Pane no longer has it, so nothing was read or changed. Saved to-dos are kept in Pane's database.",
    'Start work in its own Session with `runpane sessions create`, and ask the person with `runpane notify`.',
  );
}

/** `todos` and every `todos <verb>`. */
export function isTodoCommand(name: string): boolean {
  return name === 'todos' || name.startsWith('todos ');
}

/** Text that is about to-dos: the commands, the `--todo` flag, or the word itself. */
const TODO_TEXT = /to-do|todos|--todo/i;
/** `[--todo <T-n>]` inside a usage line, with the space before it. */
const TODO_FLAG_USAGE = / \[--todo <T-n>\]/g;

export function mentionsTodos(text: string): boolean {
  return TODO_TEXT.test(text);
}

/** The lines with `[--todo <T-n>]` taken out of usage lines, and every line still about to-dos dropped. */
export function withoutTodoLines(lines: readonly string[]): string[] {
  return lines.map((line) => line.replace(TODO_FLAG_USAGE, '')).filter((line) => !mentionsTodos(line));
}

interface ContextArgument {
  name: string;
  description?: string;
}

/** An agent-context command without its `--todo` argument and its to-do examples and notes. */
export function withoutTodoArguments<A extends ContextArgument, C extends { arguments: readonly A[]; examples: readonly string[]; notes?: readonly string[] }>(command: C):
  Omit<C, 'arguments' | 'examples' | 'notes'> & { arguments: A[]; examples: string[]; notes?: string[] } {
  const { arguments: args, examples, notes, ...rest } = command;
  const result: Omit<C, 'arguments' | 'examples' | 'notes'> & { arguments: A[]; examples: string[]; notes?: string[] } = {
    ...rest,
    arguments: args.filter((argument) => !mentionsTodos(argument.name) && !mentionsTodos(argument.description ?? '')),
    examples: withoutTodoLines(examples),
  };
  if (notes) result.notes = withoutTodoLines(notes);
  return result;
}

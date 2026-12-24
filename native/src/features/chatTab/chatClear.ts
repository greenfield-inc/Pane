import type { ChatTabView } from '@shared/types/chatTab';

type Running = Pick<ChatTabView, 'status' | 'tasks'>;

/** Whether a turn runs, or waits for an answer. */
export function isWorking(view: Running | undefined): boolean {
  return view?.status === 'working' || view?.status === 'blocked';
}

/**
 * What a clear would stop, as the question to ask before it; undefined when nothing runs. The desktop
 * lists background tasks in its status bar; the phone shows them nowhere, so it asks about them too.
 */
export function clearQuestion(view: Running | undefined, agent: string): string | undefined {
  const count = view?.tasks?.length ?? 0;
  const tasks = count === 1 ? '1 background task' : `${count} background tasks`;
  if (isWorking(view)) return `${agent} is working. Clearing stops this turn${count ? ` and ${tasks},` : ''} and starts a fresh conversation.`;
  return count ? `${tasks} will stop. Clearing starts a fresh conversation.` : undefined;
}

interface ClearSteps {
  /** Resolves once the computer is connected, or rejects with why nothing was sent. */
  whenConnected(): Promise<void>;
  /** Reads the chat again: the question to ask first, if anything runs there now. */
  question(): Promise<string | undefined>;
  /** Whether the person wants it cleared all the same. */
  ask(question: string): Promise<boolean>;
  clear(): Promise<unknown>;
}

/**
 * /clear waits for a connection on its way back, as a send does, and only then looks whether anything runs.
 * A clear held until the computer is back could stop a turn that began meanwhile, without asking.
 */
export async function clearChat({ whenConnected, question, ask, clear }: ClearSteps): Promise<void> {
  await whenConnected();
  const first = await question();
  if (first) {
    if (!await ask(first)) return;
    // The connection may have dropped while the question was open.
    await whenConnected();
  }
  await clear();
}

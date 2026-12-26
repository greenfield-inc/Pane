import { boundary } from './boundaryDecoder';
import type { ParsedArgs } from './commands';
import { invokeDaemon } from './daemonClient';
import { RunpaneError } from './errors';
import { buildNotifyRequest, checkNotifyCard } from './notify';

/** `runpane next` and `runpane ask` with a card: a Session's events, for its orchestrator. */

const nextResultSchema = boundary.object({
  ok: boundary.literal(true),
  events: boundary.array(boundary.object({
    id: boundary.string, kind: boundary.string, at: boundary.string, from: boundary.optional(boundary.string), replyTo: boundary.optional(boundary.string), text: boundary.string,
  })),
  waiting: boundary.optional(boundary.number),
});
const confirmedSchema = boundary.object({ ok: boundary.literal(true) });
const askCardResultSchema = boundary.object({
  ok: boundary.literal(true), id: boundary.optional(boundary.string), ref: boundary.optional(boundary.string), warnings: boundary.optional(boundary.array(boundary.string)),
});

const TIMEOUT_EXIT = 124;
/** As in the typed form: every later line is marked, so a worker's text can't pass for another event. */
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/u;

export async function runNext(parsed: ParsedArgs): Promise<number> {
  const request = { wait: parsed.waitForResult === true, timeoutMs: parsed.waitTimeoutMs };
  const result = await invokeDaemon('runpane:next', [request], nextResultSchema, { paneDir: parsed.paneDir, timeoutMs: Infinity });
  const { events, waiting = 0 } = result;
  const lines = events.map(event => `[${event.id}] ${event.from ? `${event.from}${event.replyTo ? ` replied to ${event.replyTo}` : ''}: ` : ''}${event.text.split(LINE_BREAK).join('\n  | ')}`);
  if (waiting > 0) lines.push(`${waiting} more ${waiting === 1 ? 'waits' : 'wait'}. Run runpane next again.`);
  const shown = parsed.json ? JSON.stringify(result, null, 2) : lines.join('\n') || 'Nothing new.';
  await printed(`${shown}\n`);
  // Read only once printed: a command killed before this leaves them unread.
  if (events.length > 0) await invokeDaemon('runpane:next:confirm', [{ events: events.map(event => event.id) }], confirmedSchema, { paneDir: parsed.paneDir });
  return events.length === 0 && parsed.waitForResult ? TIMEOUT_EXIT : 0;
}

function printed(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(text, error => error ? reject(error) : resolve());
  });
}

/** Whether this `ask` is a card for the person; `--agent` asks an agent. */
export function asksPerson(parsed: ParsedArgs): boolean {
  return !parsed.agent && [parsed.title, parsed.notifyRelays, parsed.notifyUpdate].some(field => field !== undefined);
}

export async function runAskPerson(parsed: ParsedArgs): Promise<number> {
  if (parsed.initialInput !== undefined || parsed.initialInputFile !== undefined) {
    throw new RunpaneError('ERR_RUNPANE_INVALID_ARGUMENT', '--prompt asks an agent and --title asks the person. Nothing was asked.', 'Pass --agent with --prompt, or a card with --title and --context.');
  }
  const ui = parsed.notifyUi ?? (parsed.notifyUpdate !== undefined ? undefined : parsed.notifyChoices || parsed.notifyQuestions ? 'options' : 'ask');
  const request = buildNotifyRequest({ ...parsed, notifyUi: ui }, process.env, process.cwd());
  if (parsed.todo !== undefined) request.todo = parsed.todo;
  const checked = await checkNotifyCard(request, parsed.paneDir);
  const posted = await invokeDaemon('runpane:ask', [request], askCardResultSchema, { paneDir: parsed.paneDir });
  const warnings = [...new Set([...checked?.warnings ?? [], ...posted.warnings ?? []])];
  const result = warnings.length > 0 ? { ...posted, warnings } : posted;
  if (parsed.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(result.id ? `Asked ${result.ref ? `${result.ref} (${result.id})` : result.id}. The answer comes as an event.` : 'Shown to the person.');
    for (const warning of warnings) console.error(`Warning: ${warning}`);
  }
  return 0;
}

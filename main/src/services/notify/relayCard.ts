import type { NotifyChoice, NotifySubQuestion } from '../../../../shared/types/notify';

/**
 * What a relay (`runpane notify --relays <item>`) leaves of the worker's card. The orchestrator's
 * fields improve the card and never blank it: an option it repeats by label keeps the worker's
 * consequence and button word unless the relay gives its own, and the worker's recommendation
 * stays unless the relay recommends one. notifyQueue.ts applies these to the card, and the card
 * check (ipc/notify.ts) reads the card as they leave it.
 */

/** The relay's options, each with what the worker said about the option of the same label. */
export function relayedChoices(worker: NotifyChoice[] | undefined, relay: NotifyChoice[]): NotifyChoice[] {
  if (!worker?.length) return relay;
  const picks = relay.some(choice => choice.recommended);
  return relay.map((choice) => {
    const own = worker.find(candidate => candidate.label.trim() === choice.label.trim());
    if (!own) return choice;
    const kept: NotifyChoice = { ...choice };
    if (!kept.detail?.trim() && own.detail?.trim()) kept.detail = own.detail;
    if (kept.short === undefined && own.short !== undefined) kept.short = own.short;
    if (!picks && own.recommended) kept.recommended = true;
    return kept;
  });
}

/** The relay's questions, each with the worker's question of the same title (or place, when the count is the same). */
export function relayedQuestions(worker: NotifySubQuestion[] | undefined, relay: NotifySubQuestion[]): NotifySubQuestion[] {
  if (!worker?.length) return relay;
  return relay.map((question, index) => {
    const own = worker.find(candidate => candidate.title.trim() === question.title.trim()) ?? (worker.length === relay.length ? worker[index] : undefined);
    if (!own) return question;
    const kept: NotifySubQuestion = { ...question, choices: relayedChoices(own.choices, question.choices) };
    if (!kept.why?.trim() && own.why?.trim()) kept.why = own.why;
    return kept;
  });
}

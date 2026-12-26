import type { PaneCloudAsk } from '../../../shared/types/paneCloud';

/** A computer refused a change that would start saving Sessions to Pane Cloud: the person has to be asked first. */
export class AskToSave extends Error {
  constructor(message: string, readonly ask: PaneCloudAsk) { super(message); }
}

/** A computer's refusal as an error; `AskToSave` when that is why it refused. */
export function refusalError({ error, ask }: { error?: string; ask?: PaneCloudAsk }, fallback: string): Error {
  return ask ? new AskToSave(error ?? fallback, ask) : new Error(error ?? fallback);
}

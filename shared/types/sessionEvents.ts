/** What an event in a Session is about (`runpane next`). */
export type SessionEventKind = 'report' | 'no-report' | 'reply' | 'answer' | 'blocked' | 'exited' | 'pr';

export interface SessionEvent {
  /** The message it is, "M-41": the same however often it arrives. */
  id: string;
  kind: SessionEventKind;
  at: string;
  /** The worker's name, or who else sent it. Absent for what the person answered. */
  from?: string;
  /** The message a reply answers. */
  replyTo?: string;
  text: string;
}

/** `runpane next`: unread until `runpane:next:confirm` names them. */
export interface SessionNextResult {
  ok: true;
  events: SessionEvent[];
  /** How many more are unread and did not fit; the next call has them. */
  waiting?: number;
}

/** `runpane ask` with a card. An update for the person (ui info) has no id: nothing answers it. */
export interface AskCardResult {
  ok: true;
  id?: string;
  /** The Q-n its title starts with. */
  ref?: string;
  warnings?: string[];
}

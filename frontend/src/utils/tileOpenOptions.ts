import type { SessionViewOpenOptions } from '../stores/sessionViewCache';

/**
 * How a tile opens the Session it shows: a quiet one (selected by a rest of the cursor, here or on
 * another machine) opens with `resume: false`, so main keeps a paused chat paused; Enter or a click
 * resumes it (#1781 review F-2).
 */
export function tileOpenOptions(sessionId: string, quietSessionId: string | undefined): SessionViewOpenOptions {
  return { resume: sessionId !== quietSessionId };
}

import { createHash } from 'crypto';

/** Names older daemons accept; the daemon itself allows up to 128 characters. */
const PORTABLE_WATCH_CURSOR_PATTERN = /^[A-Za-z0-9._-]{1,64}$/u;

/**
 * Returns a derived watch cursor name (one runpane builds from an ID, not one the user typed)
 * that every daemon accepts. A name that is too long or has other characters becomes
 * `<prefix>-<first 12 hex chars of its sha256>`, which is stable across runs.
 */
export function derivedWatchCursorName(prefix: string, name: string): string {
  if (PORTABLE_WATCH_CURSOR_PATTERN.test(name)) return name;
  return `${prefix}-${createHash('sha256').update(name).digest('hex').slice(0, 12)}`;
}

/**
 * Default cursor for `watch --session`: `session-<uuid>` for a Session id
 * (`__orchestration_session_<uuid>__`), `session-<name>` for a name, shortened like any
 * derived name when it is longer than 64 characters or has other characters.
 */
export function sessionWatchCursorName(session: string): string {
  const uuid = /^__orchestration_session_(.+)__$/u.exec(session)?.[1];
  return derivedWatchCursorName('session', `session-${uuid ?? session}`);
}

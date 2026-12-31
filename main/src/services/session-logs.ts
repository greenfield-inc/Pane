import { getPaneDaemonEventSink, getPaneEventSink } from '../core/runtime';
import { SessionLogBuffer, type LogEntry } from '../../../shared/utils/session-log-buffer';

/** A script can print hundreds of lines a second: this computer's window gets them together, this often. */
const SEND_LINES_MS = 50;

// Only active sessions are registered. Retiring removes the entry, so late output
// cannot recreate history and no ever-growing set of deleted IDs is needed.
const sessionLogs = new Map<string, SessionLogBuffer>();

/** Lines not yet sent to the window, and how many were added. It keeps no more than a buffer holds, so neither does this. */
const unsent = new Map<string, { lines: SessionLogBuffer; added: number }>();
let sendTimer: ReturnType<typeof setTimeout> | undefined;

function sendLines(sessionId: string): void {
  const waiting = unsent.get(sessionId);
  unsent.delete(sessionId);
  if (!waiting) return;
  const entries = waiting.lines.snapshot();
  // A line dropped before it was sent also pushed every earlier line out of the history, so the window must drop those too.
  const replace = waiting.added > entries.length;
  try {
    getPaneEventSink().send('session-log-batch', { sessionId, entries, ...(replace && { replace }) });
  } catch (error) {
    // Usually on a timer, where nothing else would catch it.
    console.error('[Logs] Failed to send log lines:', error);
  }
}

export function startSessionLogs(sessionId: string): void {
  if (!sessionLogs.has(sessionId)) sessionLogs.set(sessionId, new SessionLogBuffer());
}

export function getSessionLogs(sessionId: string): LogEntry[] {
  // The reader replaces its lines with these, so ones still unsent must not reach it afterwards.
  sendLines(sessionId);
  return sessionLogs.get(sessionId)?.snapshot() ?? [];
}

export function addSessionLog(sessionId: string, level: LogEntry['level'], message: string, source?: string): void {
  const buffer = sessionLogs.get(sessionId) ?? new SessionLogBuffer();
  const entry = buffer.append({ timestamp: new Date().toISOString(), level, message, source });
  const waiting = unsent.get(sessionId) ?? { lines: new SessionLogBuffer(), added: 0 };
  waiting.lines.append(entry);
  waiting.added += 1;
  unsent.set(sessionId, waiting);
  sendTimer ??= setTimeout(() => {
    sendTimer = undefined;
    for (const id of [...unsent.keys()]) sendLines(id);
  }, SEND_LINES_MS);
  // Connected computers, older ones too, take one line at a time.
  getPaneDaemonEventSink().send('session-log', { sessionId, entry });
}

export function clearSessionLogs(sessionId: string): void {
  unsent.delete(sessionId);
  sessionLogs.get(sessionId)?.clear();
  getPaneEventSink().send('session-logs-cleared', { sessionId });
}

export function cleanupSessionLogs(sessionId: string): void {
  unsent.delete(sessionId);
  sessionLogs.delete(sessionId);
  getPaneEventSink().send('session-logs-cleared', { sessionId });
}

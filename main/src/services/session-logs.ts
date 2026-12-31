import { getPaneDaemonEventSink, getPaneEventSink } from '../core/runtime';
import { SessionLogBuffer, type LogEntry } from '../../../shared/utils/session-log-buffer';

/** A script can print hundreds of lines a second: this computer's window gets them together, this often. */
const SEND_LINES_MS = 50;

// Only active sessions are registered. Retiring removes the entry, so late output
// cannot recreate history and no ever-growing set of deleted IDs is needed.
const sessionLogs = new Map<string, SessionLogBuffer>();

/** Lines not yet sent to the window. It keeps no more than a buffer holds, so neither does this. */
const unsent = new Map<string, SessionLogBuffer>();
let sendTimer: ReturnType<typeof setTimeout> | undefined;

function sendLines(sessionId: string): void {
  const entries = unsent.get(sessionId)?.snapshot();
  unsent.delete(sessionId);
  if (!entries) return;
  try {
    getPaneEventSink().send('session-log-batch', { sessionId, entries });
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
  const waiting = unsent.get(sessionId) ?? new SessionLogBuffer();
  waiting.append(entry);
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

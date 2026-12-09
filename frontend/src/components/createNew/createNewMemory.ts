/** What Create New remembers on this computer between opens (T-63). */
const MODE_KEY = 'pane.new.mode';
const TO_KEY = 'pane.new.to';

export type CreateNewMode = 'session' | 'pane';

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Without storage, Create New opens as a Session on Claude next time.
  }
}

/** Session or Pane, as Create was last switched to; a Session the first time. */
export function rememberedMode(): CreateNewMode {
  return read(MODE_KEY) === 'pane' ? 'pane' : 'session';
}

export function rememberMode(mode: CreateNewMode): void {
  write(MODE_KEY, mode);
}

/** The To choice of the last Session created here (`agent:claude`, `profile:greenfield/orchestrator`). */
export function rememberedTo(): string | null {
  return read(TO_KEY);
}

export function rememberTo(key: string): void {
  write(TO_KEY, key);
}

/** A file picked, pasted or dropped for a Session's first message; its chat attaches it (T-200). */
export interface FileAttachment {
  id: string;
  name: string;
  size: number;
  file: File;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

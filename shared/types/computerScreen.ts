import type { RemoteScreenClientMessage, RemoteScreenLine, RemoteScreenPermissions } from './remoteScreen';

/**
 * Another computer's screen as a tab on this one (docs/REMOTE_SCREEN.md). Main holds the connection,
 * one per computer; the window draws the pictures and sends the pointer and keys.
 */

/** A `computer` tab's saved state. The install id names the computer on every device; saved profile ids differ. */
export interface ComputerPanelState {
  installId: string;
  name: string;
}

/** What opening a computer's screen came to. `used`: another device has it, and it was left there. */
export type ComputerScreenAnswer =
  | { state: 'open'; permissions: RemoteScreenPermissions }
  | { state: 'used'; by: string }
  | { state: 'refused'; code: string; message: string };

/** Main to the window, for the computer with this saved id. `closed` comes last. */
export type ComputerScreenEvent = { machineId: string } & (
  | { t: 'picture'; data: ArrayBuffer }
  | { t: 'line'; line: RemoteScreenLine }
  | { t: 'closed' }
);

/** What the window may send. The keyboard and the clipboard go through `keys` and `paste`, so main keeps the text. */
export type ComputerScreenInput = Exclude<RemoteScreenClientMessage, { t: 'keys' | 'clipboard' }>;

export interface ComputerScreensApi {
  /** Whether the computer's screen is ready to open, without opening it. */
  check(machineId: string): Promise<ComputerScreenAnswer>;
  /** Opens it; `takeOver` also when another device has it. */
  open(machineId: string, takeOver: boolean): Promise<ComputerScreenAnswer>;
  close(machineId: string): void;
  send(machineId: string, input: ComputerScreenInput): void;
  /** Whether this window's keyboard goes to the computer now. Clipboard text moves only while it does. */
  keys(machineId: string, on: boolean): void;
  /** Puts this computer's clipboard text on the other one, just before the ⌘V that pastes it. */
  paste(machineId: string): void;
  onEvent(callback: (event: ComputerScreenEvent) => void): () => void;
}

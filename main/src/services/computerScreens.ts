import type WebSocket from 'ws';
import { PaneError } from '../../../shared/paneError';
import type { ComputerScreenAnswer, ComputerScreenEvent } from '../../../shared/types/computerScreen';
import {
  FROM_COMPUTER,
  REMOTE_SCREEN_COMMANDS,
  remoteScreenCheckSchema,
  remoteScreenLineSchema,
  remoteScreenOpenSchema,
  type RemoteScreenClientMessage,
} from '../../../shared/types/remoteScreen';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import type { MachineConnections } from './machineConnections';
import type { ScreenSocket } from './remoteScreen/remoteScreenHost';

const OPEN_TIMEOUT_MS = 15_000;
const clipboardLineSchema = boundary.object({ t: boundary.literal('clipboard'), text: boundary.string });

type ClientSocket = ScreenSocket & Pick<WebSocket, 'binaryType'>;

export interface ComputerScreensDeps {
  machines: Pick<MachineConnections, 'invokeOn'> & { openScreenStream(machineId: string, ticket: string): ClientSocket };
  clipboard: { readText(): string; writeText(text: string): void };
  emit(event: ComputerScreenEvent): void;
  /** The window's keyboard went to a computer, or came back. */
  keysChanged(on: boolean): void;
}

interface ScreenStream {
  socket: ClientSocket;
  keys: boolean;
}

/**
 * The screens of other computers this window shows, one stream per computer, over the connection Pane
 * already has to each (docs/REMOTE_SCREEN.md). The ticket and clipboard text stay in main and are never logged.
 */
export class ComputerScreens {
  private readonly streams = new Map<string, ScreenStream>();
  /** The latest `open` for each computer: an older one that answers late is dropped. */
  private readonly opening = new Map<string, symbol>();

  constructor(private readonly deps: ComputerScreensDeps) {}

  async check(machineId: string): Promise<ComputerScreenAnswer> {
    return this.ask(async () => {
      const answer = decodeBoundary(await this.deps.machines.invokeOn(machineId, REMOTE_SCREEN_COMMANDS.check, [FROM_COMPUTER], OPEN_TIMEOUT_MS), remoteScreenCheckSchema);
      return answer.ok ? { state: 'open', permissions: answer.permissions } : { state: 'refused', code: answer.reason, message: answer.message };
    });
  }

  async open(machineId: string, takeOver: boolean): Promise<ComputerScreenAnswer> {
    this.close(machineId);
    const mine = Symbol(machineId);
    this.opening.set(machineId, mine);
    return this.ask(async () => {
      const answer = decodeBoundary(await this.deps.machines.invokeOn(machineId, REMOTE_SCREEN_COMMANDS.open, [FROM_COMPUTER], OPEN_TIMEOUT_MS), remoteScreenOpenSchema);
      if (!answer.ok) return { state: 'refused', code: answer.reason, message: answer.message };
      if (this.opening.get(machineId) !== mine) return { state: 'refused', code: 'closed', message: 'It was closed before it opened.' };
      if (answer.usedBy !== undefined && !takeOver) return { state: 'used', by: answer.usedBy };
      this.attach(machineId, this.deps.machines.openScreenStream(machineId, answer.ticket));
      return { state: 'open', permissions: answer.permissions };
    });
  }

  /** Ends the stream. The window asked for it, so it hears nothing back. */
  close(machineId: string): void {
    this.opening.delete(machineId);
    const stream = this.streams.get(machineId);
    if (!stream) return;
    this.forget(machineId, stream);
    stream.socket.close();
  }

  /** The window reloaded or closed. */
  closeAll(): void {
    for (const machineId of [...new Set([...this.streams.keys(), ...this.opening.keys()])]) this.close(machineId);
  }

  send(machineId: string, message: RemoteScreenClientMessage): void {
    const socket = this.streams.get(machineId)?.socket;
    if (socket?.readyState === socket?.OPEN) socket?.send(JSON.stringify(message));
  }

  keys(machineId: string, on: boolean): void {
    const stream = this.streams.get(machineId);
    if (!stream || stream.keys === on) return;
    stream.keys = on;
    this.send(machineId, { t: 'keys', on });
    this.deps.keysChanged(on);
  }

  paste(machineId: string): void {
    if (!this.streams.get(machineId)?.keys) return;
    const text = this.deps.clipboard.readText();
    if (text) this.send(machineId, { t: 'clipboard', text });
  }

  private async ask(run: () => Promise<ComputerScreenAnswer>): Promise<ComputerScreenAnswer> {
    try {
      return await run();
    } catch (error) {
      return { state: 'refused', code: error instanceof PaneError ? error.code : 'failed', message: error instanceof Error ? error.message : String(error) };
    }
  }

  private attach(machineId: string, socket: ClientSocket): void {
    const stream: ScreenStream = { socket, keys: false };
    this.streams.set(machineId, stream);
    socket.binaryType = 'arraybuffer';
    // The sharpness line also asks for the first whole picture.
    socket.on('open', () => this.send(machineId, { t: 'set', sharpness: 'full' }));
    socket.on('message', (data, isBinary) => {
      if (this.streams.get(machineId) !== stream) return;
      if (!isBinary) this.heard(machineId, stream, String(data));
      else if (data instanceof ArrayBuffer) this.deps.emit({ machineId, t: 'picture', data });
    });
    // `close` follows an error and says what the window needs.
    socket.on('error', () => undefined);
    socket.on('close', () => {
      if (this.streams.get(machineId) !== stream) return;
      this.forget(machineId, stream);
      this.deps.emit({ machineId, t: 'closed' });
    });
  }

  private forget(machineId: string, stream: ScreenStream): void {
    this.streams.delete(machineId);
    if (stream.keys) this.deps.keysChanged(false);
  }

  private heard(machineId: string, stream: ScreenStream, text: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    const copied = decodeOptionalBoundary(parsed, clipboardLineSchema);
    if (copied) {
      if (stream.keys) this.deps.clipboard.writeText(copied.text);
      return;
    }
    const line = decodeOptionalBoundary(parsed, remoteScreenLineSchema);
    if (line) this.deps.emit({ machineId, t: 'line', line });
  }
}

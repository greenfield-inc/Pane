/**
 * The desktop window's live dictation stream, in the shape of the WebSocket the web client uses,
 * so useVoiceDictation drives both the same way. The audio goes to the main process over IPC
 * (main/src/ipc/dictationStream.ts), which holds the connection to Deepgram and the key, or
 * passes the audio to the computer the window shows when that one holds the key.
 */
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';

/** What useVoiceDictation needs of a live voice connection: a WebSocket, or this window's IPC stream. */
export type VoiceStreamSocket = Pick<WebSocket, 'readyState' | 'send' | 'close' | 'addEventListener'>;

/** The preload's `electronAPI.dictationStream`. */
export interface DictationStreamApi {
  /** Resolves with the stream's id once the far end (Deepgram, or the computer the window shows) has taken it; rejects with the reason it did not. */
  open(): Promise<string>;
  send(streamId: string, data: string | Uint8Array): void;
  close(streamId: string): void;
  onMessage(callback: (streamId: string, text: string) => void): () => void;
  onClosed(callback: (streamId: string) => void): () => void;
}

const OPEN: VoiceStreamSocket['readyState'] = 1;
const CLOSED: VoiceStreamSocket['readyState'] = 3;

type Frame = Parameters<WebSocket['send']>[0];

class DictationStreamSocket extends EventTarget implements VoiceStreamSocket {
  readyState = OPEN;
  /** Frames leave in the order they were sent, though reading a recorder's chunk takes a moment. */
  private sending: Promise<void> = Promise.resolve();
  private readonly unsubscribe: Array<() => void>;

  constructor(private readonly api: DictationStreamApi, private readonly streamId: string) {
    super();
    this.unsubscribe = [
      api.onMessage((id, text) => {
        if (id === streamId && this.readyState === OPEN) this.dispatchEvent(new MessageEvent('message', { data: text }));
      }),
      api.onClosed((id) => {
        if (id === streamId) this.end();
      }),
    ];
  }

  send(data: Frame): void {
    if (this.readyState !== OPEN) return;
    this.sending = this.sending.then(async () => {
      this.api.send(this.streamId, await frameOf(data));
    }).catch(reason => console.warn('[dictation] a frame was not sent', reason));
  }

  close(): void {
    if (this.readyState === CLOSED) return;
    void this.sending.then(() => this.api.close(this.streamId));
    this.end();
  }

  private end(): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    for (const stop of this.unsubscribe) stop();
    // After the caller's own code has run, as a WebSocket reports its close.
    queueMicrotask(() => this.dispatchEvent(new Event('close')));
  }
}

/** A control frame's text as it is; audio as bytes. */
async function frameOf(data: Frame): Promise<string | Uint8Array> {
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return decodeOptionalBoundary(data, boundary.string) ?? new Uint8Array(0);
}

/** Opens a live dictation stream through the main process; rejects with main's reason when it does not open. */
export async function openDictationStream(api: DictationStreamApi): Promise<VoiceStreamSocket> {
  return new DictationStreamSocket(api, await api.open());
}

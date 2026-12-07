/**
 * Live dictation for the desktop window, through the main process. The window sends its
 * microphone audio here over IPC and gets Deepgram's frames back; main opens the connection with
 * the saved key, as the HTTP API's voice stream does for a phone. No token is created and the key
 * never reaches the window. When the window shows another computer, the audio goes to that
 * computer's voice stream instead, since it holds the key.
 *
 * `dictation-stream:open` resolves with a stream id once the far end has taken the stream, and
 * rejects with a coded PaneError when it refuses. The window then sends `dictation-stream:send`
 * (id, audio bytes or a control frame's text) and `dictation-stream:close` (id), and receives
 * `dictation-stream:message` (id, text) and `dictation-stream:closed` (id). A window has one
 * stream at a time: opening another ends the one before, and so does the window closing,
 * reloading or losing its renderer.
 */
import { EventEmitter } from 'events';
import type WebSocket from 'ws';
import type { RawData } from 'ws';
import { PaneError } from '../../../shared/paneError';
import { parseDeepgramLiveMessage } from '../../../shared/voice/deepgramLive';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import { rejectWithPaneErrorText } from '../daemon/commandRegistry';
import { remotePaneClientController } from '../daemon/client/remotePaneClient';
import type { ConfigManager } from '../services/configManager';
import { dictationLanguageOf } from '../../../shared/voice/deepgramLive';
import type { VoiceDictationLanguage } from '../../../shared/types/voiceTranscription';
import { relayDeepgramLive, relayHostVoiceStream, savedDeepgramKey, type VoiceRelayClient } from '../services/voiceStreamRelay';

const OPEN = 1;
const CLOSED = 3;
/** How long the far end has to take the stream; the window shows "starting" meanwhile. */
const OPEN_TIMEOUT_MS = 8_000;

/** The window that opened a stream: Electron's WebContents, narrowed to what a stream needs. */
interface StreamWindow {
  send(channel: string, ...args: Array<string | number>): void;
  isDestroyed(): boolean;
  /** `destroyed`: the window closed. `did-navigate`: it reloaded. `render-process-gone`: its renderer crashed. */
  on(event: 'destroyed' | 'did-navigate' | 'render-process-gone', listener: () => void): void;
}

interface StreamEvent { readonly sender: StreamWindow }

type AudioOrText = string | Uint8Array | ArrayBuffer;

interface IpcMainLike {
  handle(channel: string, listener: (event: StreamEvent) => Promise<string>): void;
  on(channel: string, listener: (event: StreamEvent, streamId: string, data: AudioOrText) => void): void;
}

/** Where a stream's audio goes. */
export interface DictationStreamHost {
  /** The Deepgram key saved on this computer, if any. */
  deepgramApiKey(): string | undefined;
  /** The dictation language saved on this computer. */
  dictationLanguage(): VoiceDictationLanguage;
  /** The computer the window shows when it is not this one; throws when that computer is not connected. */
  remoteHost(): { label: string; openVoiceStream(): WebSocket } | null;
  /** Deepgram's streaming API unless a test says otherwise. */
  deepgramListenEndpoint?: string;
  openTimeoutMs?: number;
}

/** One window's end of a stream, in the shape the relay reads a WebSocket client in. */
class WindowVoiceClient extends EventEmitter implements VoiceRelayClient {
  readyState = OPEN;
  private opened = false;
  /** Why the far end refused, read from its Error frame, when it refused before the stream opened. */
  private refusal: PaneError | null = null;

  constructor(
    private readonly window: StreamWindow,
    private readonly streamId: string,
    private readonly settle: { opened: () => void; refused: (error: PaneError) => void; ended: () => void },
  ) {
    super();
  }

  markOpen(): void {
    if (this.readyState !== OPEN) return;
    this.opened = true;
    this.settle.opened();
  }

  /** A frame from the far end, on its way to the window. */
  send(data: RawData | string): void {
    const text = Buffer.isBuffer(data) || Array.isArray(data) || data instanceof ArrayBuffer ? rawDataBuffer(data).toString('utf8') : data;
    if (!this.opened) {
      const frame = parseDeepgramLiveMessage(text);
      // A failed connection carries the socket's own reason, which ends without a period and says nothing to do next.
      if (frame.type === 'error') {
        this.refusal = new PaneError(
          frame.code ?? 'ERR_VOICE_UPSTREAM',
          `${frame.message.replace(/\.?$/, '.')} Nothing was recorded.`,
          frame.code === 'ERR_VOICE_UPSTREAM' ? 'Check the network, then try again.' : undefined,
        );
      }
      return;
    }
    if (!this.window.isDestroyed()) this.window.send('dictation-stream:message', this.streamId, text);
  }

  /** The far end is done with the stream. */
  close(): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.settle.ended();
    if (!this.opened) {
      this.settle.refused(this.refusal ?? new PaneError('ERR_VOICE_UPSTREAM', 'The voice stream closed before it opened. Nothing was recorded.', 'Try again.'));
      return;
    }
    if (!this.window.isDestroyed()) this.window.send('dictation-stream:closed', this.streamId);
  }

  /** Audio or a control frame from the window. */
  fromWindow(data: AudioOrText): void {
    if (this.readyState !== OPEN) return;
    if (data instanceof ArrayBuffer) {
      this.emit('message', Buffer.from(data), true);
      return;
    }
    if (ArrayBuffer.isView(data)) {
      this.emit('message', Buffer.from(data.buffer, data.byteOffset, data.byteLength), true);
      return;
    }
    // Anything else a window sends is dropped.
    const text = decodeOptionalBoundary(data, boundary.string);
    if (text !== undefined) this.emit('message', Buffer.from(text, 'utf8'), false);
  }

  /** The window stopped, went away, or waited too long: the far end's connection closes with it. */
  endFromWindow(): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.settle.ended();
    this.emit('close', 1000, Buffer.alloc(0));
  }
}

function rawDataBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  return Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
}

/** This computer's key and, while the window shows another computer, that computer's voice stream. */
export function desktopDictationStreamHost(configManager: Pick<ConfigManager, 'getConfig'>): DictationStreamHost {
  return {
    deepgramApiKey: () => savedDeepgramKey(configManager.getConfig()),
    dictationLanguage: () => dictationLanguageOf(configManager.getConfig()),
    remoteHost: () => {
      if (!remotePaneClientController.isRemoteModeActive()) return null;
      const client = remotePaneClientController.getActiveRemoteClient();
      if (!client) {
        throw new PaneError('ERR_REMOTE_OFFLINE', 'Live dictation did not start: the computer this window shows is not connected, and it holds the voice key. Nothing was recorded.', 'Use Retry now in the connection banner, or switch to This computer.');
      }
      return { label: client.profile.label, openVoiceStream: () => client.openVoiceStream() };
    },
  };
}

export function registerDictationStreamHandlers(ipcMain: IpcMainLike, host: DictationStreamHost): void {
  const streams = new Map<string, { window: StreamWindow; client: WindowVoiceClient }>();
  const watched = new WeakSet<StreamWindow>();
  let nextId = 1;
  const streamOf = (event: StreamEvent, streamId: string) => {
    const stream = streams.get(streamId);
    // Only the window that opened a stream may write to it or end it.
    return stream?.window === event.sender ? stream.client : undefined;
  };

  const endStreamsOf = (window: StreamWindow) => {
    for (const stream of [...streams.values()]) if (stream.window === window) stream.client.endFromWindow();
  };

  const open = (window: StreamWindow): Promise<string> => new Promise((resolve, reject) => {
    const remote = host.remoteHost();
    const key = remote ? undefined : host.deepgramApiKey();
    if (!remote && !key) {
      throw new PaneError('ERR_VOICE_KEY_MISSING', 'Live dictation needs a Deepgram key, and none is saved on this computer. Nothing was recorded.', 'Add one in Settings › Integrations, or switch dictation to Recorded.');
    }
    // One stream a window: a start that was abandoned (or a bug that opens in a loop) does not pile up connections.
    endStreamsOf(window);
    const streamId = `dictation-${nextId++}`;
    const timer = setTimeout(() => {
      reject(new PaneError('ERR_VOICE_UPSTREAM', `${remote ? remote.label : 'Deepgram'} did not answer within ${Math.round((host.openTimeoutMs ?? OPEN_TIMEOUT_MS) / 1000)} seconds, so live dictation did not start. Nothing was recorded.`, 'Check the network, then try again.'));
      client.endFromWindow();
    }, host.openTimeoutMs ?? OPEN_TIMEOUT_MS);
    const client = new WindowVoiceClient(window, streamId, {
      opened: () => { clearTimeout(timer); resolve(streamId); },
      refused: reject,
      ended: () => { clearTimeout(timer); streams.delete(streamId); },
    });
    streams.set(streamId, { window, client });
    if (!watched.has(window)) {
      watched.add(window);
      for (const gone of ['destroyed', 'did-navigate', 'render-process-gone'] as const) window.on(gone, () => endStreamsOf(window));
    }
    const onOpen = () => client.markOpen();
    if (remote) relayHostVoiceStream(client, remote.openVoiceStream(), remote.label, onOpen);
    else if (key) relayDeepgramLive(client, key, { endpoint: host.deepgramListenEndpoint, language: host.dictationLanguage(), onOpen });
  });

  ipcMain.handle('dictation-stream:open', event => rejectWithPaneErrorText(open(event.sender)));
  ipcMain.on('dictation-stream:send', (event, streamId, data) => streamOf(event, streamId)?.fromWindow(data));
  ipcMain.on('dictation-stream:close', (event, streamId) => streamOf(event, streamId)?.endFromWindow());
}

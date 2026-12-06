/**
 * Live dictation through this computer: audio comes in from a client (a phone, the web client and
 * glasses over the HTTP API's voice stream; the desktop window over IPC), goes to Deepgram with
 * the key saved here, and Deepgram's frames go back. The key never reaches the client, and no
 * short-lived token is created, so a key below Deepgram's Member role works.
 */
import WebSocket, { type RawData } from 'ws';
import { buildDeepgramListenUrl, DEEPGRAM_LISTEN_ENDPOINT, type VoiceStreamErrorCode } from '../../../shared/voice/deepgramLive';
import { voiceKeyProblem } from '../../../shared/voice/voiceKeys';
import type { VoiceDictationLanguage } from '../../../shared/types/voiceTranscription';

const OPEN = 1;
const CONNECTING = 0;
const KEY_FIX = 'Fix it in Pane on this computer: Settings › Integrations › Voice transcription.';

/** The Deepgram key saved in Pane's config, or the one in the environment; undefined when neither is set. */
export function savedDeepgramKey(config: { deepgramApiKey?: string }): string | undefined {
  return [config.deepgramApiKey, process.env.DEEPGRAM_API_KEY].map(value => value?.trim()).find(Boolean);
}

/** The end that sends audio and reads transcripts: a `ws` socket, or the desktop window's IPC stream. */
export interface VoiceRelayClient {
  readonly readyState: number;
  send(data: RawData | string): void;
  send(data: RawData | string, options: { binary?: boolean }): void;
  close(code?: number, reason?: Buffer): void;
  on(event: 'message', listener: (data: RawData, isBinary: boolean) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  on(event: 'close', listener: (code: number, reason: Buffer) => void): void;
}

interface Refusal { code: VoiceStreamErrorCode; message: string }

interface RelayOptions {
  /** Why the far end answered the upgrade with an HTTP status instead of a stream. */
  refusalOf: (status: number) => Refusal;
  /** Names the far end in "… connection failed: <reason>". */
  farEnd: string;
  /** The far end took the stream: audio sent from now on reaches it. */
  onOpen?: () => void;
}

/** Tells the client why its stream ended, in an Error frame with a code, then closes it. */
function refuse(client: VoiceRelayClient, { code, message }: Refusal): void {
  if (client.readyState === OPEN) client.send(JSON.stringify({ type: 'Error', code, message }));
  client.close(1011);
}

/**
 * Relays `client` to Deepgram's streaming API with `deepgramApiKey`. A key that can't be one, or
 * that Deepgram refuses, ends the stream with a coded Error frame saying where to fix it.
 */
export function relayDeepgramLive(
  client: VoiceRelayClient,
  deepgramApiKey: string,
  { endpoint = DEEPGRAM_LISTEN_ENDPOINT, language, onOpen }: {
    endpoint?: string;
    /** The dictation language saved on this computer. */
    language: VoiceDictationLanguage;
    onOpen?: () => void;
  },
): void {
  const keyProblem = voiceKeyProblem('deepgramApiKey', deepgramApiKey);
  if (keyProblem) {
    refuse(client, { code: 'ERR_VOICE_KEY_INVALID', message: `The Deepgram key saved on this computer can't be used. ${keyProblem.message} ${KEY_FIX}` });
    return;
  }
  const upstream = new WebSocket(buildDeepgramListenUrl({ endpoint, language }), {
    headers: {
      Authorization: `Token ${deepgramApiKey}`,
    },
  });
  relayVoiceStream(client, upstream, {
    farEnd: 'Deepgram streaming',
    onOpen,
    // Deepgram answers a refused key with an HTTP status instead of upgrading.
    refusalOf: status => (status === 401 || status === 403
      ? { code: 'ERR_VOICE_KEY_REJECTED', message: `Deepgram rejected the key saved on this computer (HTTP ${status}). ${KEY_FIX}` }
      : { code: 'ERR_VOICE_UPSTREAM', message: `Deepgram refused the stream (HTTP ${status}).` }),
  });
}

/**
 * Relays `client` to another computer's voice stream (`upstream`, already signed in), for a desktop
 * window that shows that computer: it holds the key, and its own Error frames pass through as they are.
 */
export function relayHostVoiceStream(client: VoiceRelayClient, upstream: WebSocket, hostLabel: string, onOpen?: () => void): void {
  relayVoiceStream(client, upstream, {
    farEnd: `The voice stream of ${hostLabel}`,
    onOpen,
    refusalOf: status => (status === 503
      ? { code: 'ERR_VOICE_KEY_INVALID', message: `${hostLabel} has no Deepgram key saved, so it could not start live dictation. Add one in Pane on that computer: Settings › Integrations › Voice transcription.` }
      : { code: 'ERR_VOICE_UPSTREAM', message: `${hostLabel} refused the voice stream (HTTP ${status}).` }),
  });
}

/** Copies frames both ways until either end closes, holding the client's first frames until `upstream` opens. */
function relayVoiceStream(client: VoiceRelayClient, upstream: WebSocket, { refusalOf, farEnd, onOpen }: RelayOptions): void {
  const pendingMessages: Array<{ data: RawData; isBinary: boolean }> = [];
  let closing = false;

  const closeBoth = (received?: number, receivedReason?: Buffer) => {
    if (closing) {
      return;
    }
    closing = true;
    // 1005, 1006 and 1015 only report a close that sent no code (a terminated socket); they can't be sent on.
    const forwardable = received !== undefined && received !== 1005 && received !== 1006 && received !== 1015;
    const code = forwardable ? received : undefined;
    const reason = forwardable ? receivedReason : undefined;
    if (client.readyState === OPEN || client.readyState === CONNECTING) {
      client.close(code, reason);
    }
    if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) {
      upstream.close(code, reason);
    }
  };

  upstream.on('open', () => {
    onOpen?.();
    while (pendingMessages.length > 0 && upstream.readyState === WebSocket.OPEN) {
      const message = pendingMessages.shift();
      if (message) {
        upstream.send(message.data, { binary: message.isBinary });
      }
    }
  });
  upstream.on('message', (data, isBinary) => {
    if (client.readyState === OPEN) {
      client.send(data, { binary: isBinary });
    }
  });
  upstream.on('unexpected-response', (request, response) => {
    request.destroy();
    if (closing) return;
    closing = true;
    refuse(client, refusalOf(response.statusCode ?? 0));
  });
  upstream.on('error', (error) => {
    if (closing) return;
    if (client.readyState === OPEN) {
      client.send(JSON.stringify({
        type: 'Error',
        code: 'ERR_VOICE_UPSTREAM' satisfies VoiceStreamErrorCode,
        message: `${farEnd} connection failed: ${error.message}`,
      }));
    }
    closeBoth(1011);
  });
  upstream.on('close', (code, reason) => {
    closeBoth(code, reason);
  });

  client.on('message', (data, isBinary) => {
    if (upstream.readyState === WebSocket.OPEN) {
      upstream.send(data, { binary: isBinary });
      return;
    }
    if (upstream.readyState === WebSocket.CONNECTING) {
      pendingMessages.push({ data, isBinary });
    }
  });
  client.on('error', () => {
    closeBoth(1011);
  });
  client.on('close', (code, reason) => {
    closeBoth(code, reason);
  });
}

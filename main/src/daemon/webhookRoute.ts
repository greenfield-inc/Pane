import type { IncomingMessage, ServerResponse } from 'http';
import { WEBHOOK_BODY_MAX_BYTES, WEBHOOK_PATH } from '../../../shared/types/sessionWebhook';
import { WEBHOOK_NOT_FOUND, type SessionWebhooks, type WebhookAnswer } from '../services/webhooks/sessionWebhooks';

/** 32 random bytes in base64url. */
const ADDRESS = /^[A-Za-z0-9_-]{43}$/;
/** How long a caller may take to send its body. */
const BODY_TIMEOUT_MS = 10_000;
/** Bodies read at once for one address, so a flood on it holds at most this many megabytes and leaves other addresses alone. */
const READING_AT_ONCE = 8;
/** A megabyte over a network comes in a few hundred pieces. Far more is someone making Pane work. */
const BODY_MAX_PIECES = 10_000;
/** What a body gets to start with; most of GitHub's fit in it. */
const BODY_START_BYTES = 64 * 1024;

/** A whole body's exact bytes, or why there is none. */
type ReadBody = { bytes: Buffer } | { problem: string };

export type WebhookReceiver = Pick<SessionWebhooks, 'has' | 'receive' | 'refuse'>;

/**
 * The one thing the internet may do here without a token: hand a signed call to a webhook trigger that is on. A
 * caller who can't sign learns nothing: a wrong address, a wrong signature and a trigger that is off get the same answer.
 */
export class WebhookRoute {
  /** What ends each body still being read, by address, oldest first. */
  private readonly reading = new Map<string, Set<(why: string) => void>>();

  constructor(
    private readonly receiver: WebhookReceiver,
    private readonly log: (message: string, error?: Error) => void = () => undefined,
    private readonly bodyTimeoutMs = BODY_TIMEOUT_MS,
  ) {}

  static matches(pathname: string): boolean {
    return pathname.startsWith(WEBHOOK_PATH);
  }

  async handle(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<void> {
    try {
      await this.take(request, response, pathname);
    } catch (error) {
      // What went wrong is for this computer's log, not for the caller.
      this.log('[Webhooks] Pane could not take a call:', error instanceof Error ? error : undefined);
      answer(request, response, { status: 500, body: { ok: false, result: 'Pane could not take this call' } });
    }
  }

  private async take(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<void> {
    const address = pathname.slice(WEBHOOK_PATH.length);
    const real = request.method === 'POST' && ADDRESS.test(address) && await this.receiver.has(address);
    // For a wrong address too, with the same limits, so nothing about the answer or its timing tells the two apart.
    const body = await this.readBody(request, address, real);
    let result = WEBHOOK_NOT_FOUND;
    if (real && 'problem' in body) this.receiver.refuse(address, body.problem);
    else if (real && 'bytes' in body) result = await this.receiver.receive(address, request.headers, body.bytes);
    answer(request, response, result);
  }

  /** `keep` false throws the bytes away. */
  private readBody(request: IncomingMessage, address: string, keep: boolean): Promise<ReadBody> {
    return new Promise(resolve => {
      const reading = this.reading.get(address) ?? new Set();
      // The oldest makes room, so callers that never finish can't keep a real call out.
      if (reading.size >= READING_AT_ONCE) [...reading][0]('Too many calls at once');
      // One buffer, so many small pieces take no more memory than one large one.
      let body = Buffer.allocUnsafe(keep ? BODY_START_BYTES : 0);
      let bytes = 0;
      let pieces = 0;
      const done = (result: ReadBody) => {
        // Once: a body that ended also closes, by when others may be read for this address.
        if (!reading.delete(cutOff)) return;
        clearTimeout(timer);
        request.off('data', onData);
        if (reading.size === 0) this.reading.delete(address);
        // Nothing else is read from a caller that was cut off.
        if ('problem' in result) request.pause();
        resolve(result);
      };
      const cutOff = (problem: string) => done({ problem });
      const timer = setTimeout(() => cutOff('It took too long to arrive'), this.bodyTimeoutMs);
      const onData = (chunk: Buffer) => {
        const start = bytes;
        bytes += chunk.length;
        pieces += 1;
        if (bytes > WEBHOOK_BODY_MAX_BYTES) return cutOff('Larger than 1 MB');
        if (pieces > BODY_MAX_PIECES) return cutOff('In too many pieces');
        if (!keep) return;
        if (bytes > body.length) body = Buffer.concat([body], Math.min(WEBHOOK_BODY_MAX_BYTES, Math.max(bytes, 2 * body.length)));
        chunk.copy(body, start);
      };
      reading.add(cutOff);
      this.reading.set(address, reading);
      request.on('data', onData);
      request.once('end', () => done({ bytes: body.subarray(0, bytes) }));
      request.once('error', () => cutOff('It was cut off'));
      request.once('close', () => cutOff('It was cut off'));
    });
  }
}

/** No CORS headers: no page has a reason to call this. A connection whose body wasn't read to the end is closed. */
function answer(request: IncomingMessage, response: ServerResponse, { status, body }: WebhookAnswer): void {
  if (response.destroyed) return;
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(!request.complete && { Connection: 'close' }),
  });
  response.end(JSON.stringify(body), () => { if (!request.complete) request.destroy(); });
}

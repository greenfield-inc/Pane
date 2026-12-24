import type { IncomingMessage, ServerResponse } from 'http';
import { WEBHOOK_BODY_MAX_BYTES, WEBHOOK_PATH } from '../../../shared/types/sessionWebhook';
import { WEBHOOK_NOT_FOUND, type SessionWebhooks, type WebhookAnswer } from '../services/webhooks/sessionWebhooks';

/** 32 random bytes in base64url. */
const ADDRESS = /^[A-Za-z0-9_-]{43}$/;
/** How long a caller may take to send its body. */
const BODY_TIMEOUT_MS = 10_000;
/** Bodies read at once for one address, so a flood on it holds at most this many megabytes and leaves other addresses alone. */
const READING_AT_ONCE = 8;

export type WebhookReceiver = Pick<SessionWebhooks, 'has' | 'receive' | 'refuse'>;

/**
 * The one thing the internet may do here without a token: hand a signed call to a webhook trigger that is on. A
 * caller who can't sign learns nothing: a wrong address, a wrong signature and a trigger that is off get the same answer.
 */
export class WebhookRoute {
  private readonly reading = new Map<string, number>();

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
    if (!real) {
      // Read to its end and thrown away, as long as a real address would take.
      await this.readBody(request, false);
      answer(request, response, WEBHOOK_NOT_FOUND);
      return;
    }
    const reading = this.reading.get(address) ?? 0;
    if (reading >= READING_AT_ONCE) {
      this.receiver.refuse(address, 'Too many calls at once');
      answer(request, response, WEBHOOK_NOT_FOUND);
      return;
    }
    this.reading.set(address, reading + 1);
    let result: WebhookAnswer;
    try {
      const body = await this.readBody(request, true);
      if (typeof body === 'string') this.receiver.refuse(address, body);
      result = typeof body === 'string' ? WEBHOOK_NOT_FOUND : await this.receiver.receive(address, request.headers, body);
    } finally {
      const left = (this.reading.get(address) ?? 1) - 1;
      if (left > 0) this.reading.set(address, left);
      else this.reading.delete(address);
    }
    answer(request, response, result);
  }

  /** The body's exact bytes, or why there is none. `keep` false only waits for its end. */
  private readBody(request: IncomingMessage, keep: boolean): Promise<Buffer | string> {
    return new Promise(resolve => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      const done = (result: Buffer | string) => {
        clearTimeout(timer);
        request.off('data', onData);
        // Nothing else is read from a caller that was cut off.
        if (typeof result === 'string') request.pause();
        resolve(result);
      };
      const timer = setTimeout(() => done('It took too long to arrive'), this.bodyTimeoutMs);
      const onData = (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > WEBHOOK_BODY_MAX_BYTES) done('Larger than 1 MB');
        else if (keep) chunks.push(chunk);
      };
      request.on('data', onData);
      request.once('end', () => done(Buffer.concat(chunks)));
      request.once('error', () => done('It was cut off'));
      request.once('close', () => done('It was cut off'));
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

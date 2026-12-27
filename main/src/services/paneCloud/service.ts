import { DOCUMENT_BYTES_LIMIT } from '../../../../shared/utils/documentFile';

/** The most Pane takes in one answer: a file it can show, or more than the service puts in one answer. */
const ANSWER_BYTES_LIMIT = DOCUMENT_BYTES_LIMIT;
const TRIES = 3;
/** Asked to wait longer than this, Pane says so instead of leaving the person waiting. */
const LONGEST_WAIT_MS = 10_000;

export interface ServiceAnswer {
  status: number;
  /** Undefined once there was more than Pane takes. */
  bytes: Buffer | undefined;
  /** The service can't say now, only that it can in this many ms. It is no answer about the sign-in, a membership or a Session. */
  later?: number;
}

/** Asks Pane Cloud's service with this computer's sign-in. Told to come back later, it waits and asks again, unless `wait` is false. */
export async function askService(signIn: { registry: string; token: string }, route: string, { method = 'GET', body, limitMs, wait = true }: { method?: string; body?: object; limitMs: number; wait?: boolean }): Promise<ServiceAnswer> {
  for (let tries = 1; ; tries += 1) {
    const response = await fetch(`${signIn.registry}/v1/${route}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(limitMs),
      headers: { authorization: `Bearer ${signIn.token}`, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const bytes = await answerBytes(response);
    const seconds = Number(response.headers.get('retry-after'));
    if (response.status !== 503 || !(seconds > 0)) return { status: response.status, bytes };
    const later = seconds * 1_000;
    if (!wait || tries === TRIES || later > LONGEST_WAIT_MS) return { status: 503, bytes, later };
    await new Promise(resolve => { setTimeout(resolve, later); });
  }
}

/** The answer's bytes, or undefined once there are more than the limit: the rest isn't read. */
async function answerBytes(response: Response): Promise<Buffer | undefined> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let part = await reader?.read(); part?.value; part = await reader?.read()) {
    size += part.value.length;
    if (size > ANSWER_BYTES_LIMIT) {
      await reader?.cancel();
      return undefined;
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks);
}

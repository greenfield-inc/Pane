import { SESSION_LIST_SUMMARY } from '@shared/types/orchestrationSession';
import { boundary, decodeOptionalBoundary } from '@shared/validation/boundaryDecoder';

/**
 * What a read sends when its caller names no arguments. The Session list asks for summaries: in a
 * full one, every Session's whole activity log is nearly all of the bytes, and no screen here shows
 * it. Query keys stay the channel alone, so lists saved on the phone before this still paint and a
 * change made to the cached list still lands.
 */
const USUAL_ARGS: ReadonlyMap<string, unknown[]> = new Map([['orchestration-sessions:list', [SESSION_LIST_SUMMARY]]]);

const argsFor = (channel: string, args: unknown[]) => (args.length > 0 ? args : USUAL_ARGS.get(channel) ?? args);

interface InvokeClient {
  invoke(channel: string, args?: unknown[], options?: { signal?: AbortSignal }): Promise<unknown>;
}

interface IpcLikeResponse {
  success?: boolean;
  data?: unknown;
  error?: string;
  code?: string;
}

/**
 * @public
 * Calls a daemon channel and unwraps the desktop IPC envelope
 * (`{ success, data, error }`) that most channels return, so callers get
 * the payload or an Error. The generic comes from the channel's contract.
 */
export async function invokeChannel<T>(client: InvokeClient, channel: string, args: unknown[] = [], options?: { signal?: AbortSignal }): Promise<T> {
  return unwrap<T>(await client.invoke(channel, argsFor(channel, args), ...(options ? [options] : [])), channel);
}

/** How long one read from a machine the phone isn't connected to may take before it counts as unreachable. */
const MACHINE_READ_TIMEOUT_MS = 8_000;

/**
 * One read sent once, connected or not, unwrapped like `invokeChannel`. It fails after `timeoutMs`
 * without retrying, so a slow machine never holds up another's reads.
 */
export async function readChannel<T>(
  client: { read(channel: string, args: unknown[], options: { timeoutMs: number }): Promise<unknown> },
  channel: string,
  args: unknown[] = [],
  timeoutMs = MACHINE_READ_TIMEOUT_MS,
): Promise<T> {
  return unwrap<T>(await client.read(channel, argsFor(channel, args), { timeoutMs }), channel);
}

/** The payload of a desktop IPC envelope, or the response itself when it has none. */
export function unwrap<T>(response: unknown, channel: string): T {
  if (isIpcResponse(response)) {
    if (response.success === false) {
      throw Object.assign(new Error(response.error ?? `${channel} failed`), { code: response.code });
    }
    return response.data as T;
  }
  return response as T;
}

function isIpcResponse(value: unknown): value is IpcLikeResponse {
  return decodeOptionalBoundary(value, boundary.object({ success: boundary.boolean })) !== undefined;
}

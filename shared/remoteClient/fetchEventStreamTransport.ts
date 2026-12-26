import { PaneSseParser } from '../sseParser';
import {
  RemoteAuthError,
  getRemoteAuthFailureMessage,
  isAuthFailureResponse,
  type RemoteDaemonTransport,
  type RemoteEventStreamContext,
  type RemoteFetch,
  type RemoteFetchResponse,
  type RemoteRequestContext,
} from './remoteDaemonClient';

/**
 * Sends the token only in the Authorization header and reads `/events` from
 * a streaming fetch body. React Native's XHR-based fetch resolves only after
 * the whole body arrives, so pass `fetch` from `expo/fetch` in the app (Expo
 * SDK 57 also installs it as the global fetch). It also relies on the
 * WHATWG `URL` and streaming `TextDecoder` that Expo's runtime provides on
 * Hermes; plain React Native lacks both.
 *
 * The client never sets Accept-Encoding. The platform HTTP stack adds it and
 * then inflates the gzip stream itself (browsers, NSURLSession, OkHttp);
 * setting it by hand turns off OkHttp's transparent decompression.
 *
 * `eventHeaders` go with `/events` only. A web view must not pass one: a host from before that
 * header would refuse its CORS preflight.
 */
export function createFetchEventStreamTransport(streamingFetch: RemoteFetch, eventHeaders: Readonly<Record<string, string>> = {}): RemoteDaemonTransport {
  return {
    invokeRequest(context, channel, args) {
      return {
        headers: { ...authHeaders(context), 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel, args, runtimeId: context.runtimeId, clientLabel: context.clientLabel, requestId: context.requestId }),
      };
    },

    async openEventStream(context) {
      const response = await streamingFetch(`${context.baseUrl}/events`, {
        headers: { ...eventHeaders, ...authHeaders(context), Accept: 'text/event-stream' },
        signal: context.signal,
      });
      await readEventStreamResponse(response, context);
    },
  };
}

/** Checks the response status, then feeds every SSE event to the context. */
export async function readEventStreamResponse(
  response: RemoteFetchResponse,
  context: Pick<RemoteEventStreamContext, 'signal' | 'onOpen' | 'onEvent'>,
): Promise<void> {
  if (isAuthFailureResponse(response.status)) {
    throw new RemoteAuthError(getRemoteAuthFailureMessage());
  }
  if (!response.ok || !response.body) {
    throw new Error(`Remote event stream failed with ${response.status}`);
  }

  context.onOpen();
  const reader = response.body.getReader();
  const parser = new PaneSseParser();
  try {
    while (!context.signal.aborted) {
      const { value, done } = await reader.read();
      if (done) {
        return;
      }
      for (const event of value ? parser.pushBytes(value) : []) {
        context.onEvent(event);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function authHeaders(context: RemoteRequestContext) {
  const client = {
    'X-Pane-Remote-Runtime-Id': context.runtimeId,
    'X-Pane-Client-Label': context.clientLabel,
  };
  // Percent-encoded: a phone's name ("Parsa’s iPhone") is not a valid raw header value.
  const identity = context.deviceLabel ? { ...client, 'X-Pane-Client-Device-Label': encodeURIComponent(context.deviceLabel) } : client;
  // A codeless host without a password trusts the Tailscale login alone; send no empty bearer.
  return context.token ? { ...identity, Authorization: `Bearer ${context.token}` } : identity;
}

import net from 'net';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import { encodePaneDaemonFrame, PaneDaemonFrameDecoder } from './socketFraming';
import { getPaneDaemonEndpoint } from './socketPath';

/** What a running Pane answers with the port it serves other devices on, or null when it serves none. */
export const LIVE_HOST_PORT_COMMAND = 'relay:host-port';

const liveHostPortAnswer = boundary.object({ port: boundary.nullable(boundary.number) });

/** The port, `unsaid` when a Pane runs there but gives no usable answer (busy, or an older version), else undefined. */
export type LiveHostPort = number | 'unsaid' | undefined;

/**
 * The port on which the Pane of this data directory serves other devices now, asked over its own
 * socket. Undefined when it isn't running or doesn't serve them.
 */
export function readLiveHostPort(paneDir: string, timeoutMs = 3_000): Promise<LiveHostPort> {
  return new Promise((resolve) => {
    const socket = net.createConnection(getPaneDaemonEndpoint(paneDir).path);
    const decoder = new PaneDaemonFrameDecoder();
    let connected = false;
    const done = (port: LiveHostPort) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(port);
    };
    const noAnswer = () => done(connected ? 'unsaid' : undefined);
    const timer = setTimeout(noAnswer, timeoutMs);
    socket.once('error', noAnswer);
    socket.once('close', noAnswer);
    socket.once('connect', () => {
      connected = true;
      socket.write(encodePaneDaemonFrame({ type: 'request', id: 1, channel: LIVE_HOST_PORT_COMMAND, args: [] }));
    });
    socket.on('data', (chunk) => {
      for (const frame of decoder.push(chunk)) {
        if (frame.type !== 'response' || frame.id !== 1) continue;
        const answer = frame.ok ? decodeOptionalBoundary(frame.result, liveHostPortAnswer) : undefined;
        return answer ? done(answer.port ?? undefined) : noAnswer();
      }
    });
  });
}

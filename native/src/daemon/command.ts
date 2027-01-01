import { RemoteUnconfirmedResultError } from '@shared/remoteClient';

import { invokeChannel } from './invoke';

/**
 * Sends a command through the live connection. A lost reply throws with `unconfirmed` as its message,
 * which says what to check and where; the connection's own words name neither.
 */
export async function commandChannel<T>(client: Parameters<typeof invokeChannel>[0], channel: string, args: unknown[], unconfirmed: string): Promise<T> {
  try {
    return await invokeChannel<T>(client, channel, args);
  } catch (error) {
    throw error instanceof RemoteUnconfirmedResultError ? new RemoteUnconfirmedResultError(unconfirmed) : error;
  }
}

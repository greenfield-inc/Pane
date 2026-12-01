import { PaneError } from '@shared/paneError';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';

/**
 * Whether a failed tab switch is worth telling the person about. The phone shows the tab either
 * way; only the computer's own refusal is news. `status` is the connection's when the error
 * arrives, not when the tab was tapped: during a drop, in its quiet first seconds too, the app
 * stays silent and the connection bar speaks. An answer lost on the way, or a request the app
 * cancelled, says nothing about the computer.
 */
export function tabSwitchRefused(error: unknown, status: string): boolean {
  if (status !== 'connected') return false;
  if (error instanceof RemoteUnconfirmedResultError) return false;
  if (error instanceof PaneError && error.code === 'ERR_REMOTE_DELIVERY_UNKNOWN') return false;
  return !(error instanceof Error && error.name === 'AbortError');
}

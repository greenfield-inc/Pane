import { isDaemonOwnedChannel as isSharedDaemonOwnedChannel } from '../../../shared/types/daemon';

/**
 * Commands this host answers for paired devices while its own window asks for them over plain IPC.
 * The shared list would send the window's call to whichever computer it is switched to, and the
 * Profiles tab always shows this one.
 */
const REMOTE_ONLY_CHANNELS: ReadonlySet<string> = new Set(['profiles:photos']);

export function isDaemonOwnedChannel(channel: string): boolean {
  return REMOTE_ONLY_CHANNELS.has(channel) || isSharedDaemonOwnedChannel(channel);
}

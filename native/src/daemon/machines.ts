import { useQuery, type UseQueryOptions } from '@tanstack/react-query';

import { RemoteUnconfirmedResultError, type RemoteDaemonClient } from '@shared/remoteClient';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { demoConnection, isDemoProfile } from '@/features/demo/demoHost';
import { sendDirect } from '@/features/notify/notifyActions';

import { commandChannel } from './command';
import { CLIENT_LABEL, createDaemonClient, DEVICE_LABEL, getRuntimeId } from './createClient';
import { machineFetch } from './direct/checkedAddress';
import { useDaemon } from './DaemonProvider';
import { invokeChannel, readChannel, unwrap } from './invoke';
import { readUnlessRefused } from './readOnlyReads';

/**
 * Runs `use` with a client for a saved machine that never connects: no event stream, so no
 * terminal output, only the reads `use` makes. Each read is sent once with its own deadline.
 */
export async function withMachineClient<T>(profile: RemotePaneConnectionProfile, use: (client: RemoteDaemonClient) => Promise<T>): Promise<T> {
  const client = createDaemonClient(profile);
  try {
    return await use(client);
  } finally {
    client.disconnect();
  }
}

/**
 * Reads a channel on any saved machine: through the live connection when it is the machine the
 * phone is on, otherwise as one timed read. Keys start with the machine's profile id, as the live
 * hooks' do, so both share one cache entry per machine.
 */
export function useMachineQuery<T>(
  machine: RemotePaneConnectionProfile | null,
  channel: string,
  args: unknown[] = [],
  { timeoutMs, ...options }: Omit<UseQueryOptions<T>, 'queryKey' | 'queryFn'> & {
    /** How long another machine may take to answer, when 8 seconds is too short (a whole document). */
    timeoutMs?: number;
  } = {},
) {
  const { profile: current, client } = useDaemon();
  const live = machine?.id === current.id;
  return useQuery<T>({
    ...options,
    queryKey: [machine?.id ?? null, channel, ...args],
    enabled: machine !== null && (options.enabled ?? true),
    // A timed read already failed for a reason; the person retries by picking the machine again.
    retry: live ? options.retry : false,
    queryFn: () => readUnlessRefused<T>(machine ?? current, channel, () => {
      if (live || !machine) return invokeChannel<T>(client, channel, args);
      return withMachineClient(machine, other => readChannel<T>(other, channel, args, timeoutMs));
    }),
  });
}

/** New's create commands, so the sheet can hold its machine and kind while one is in flight. */
export const CREATE_ON_MACHINE = ['create-on-machine'];

/**
 * How long a create on another machine waits for its reply: the host allows `runpane:panes:create`
 * 120 seconds for the worktree and its setup, plus 10 for the network.
 */
export const CREATE_TIMEOUT_MS = 130_000;

/**
 * Sends a command to any saved machine: through the live connection on the machine the phone is
 * on, otherwise straight to that machine's `/invoke`, the way alert buttons answer. Never retried.
 * A lost reply throws `RemoteUnconfirmedResultError` with `unconfirmed` as its message. On another
 * machine the reply is awaited for `timeoutMs`, 15 seconds by default, and a `requestId` makes the
 * command safe to send again (`sendDirect`); the live connection gives each command its own.
 */
export function useMachineCommand() {
  const { profile: current, client } = useDaemon();
  return async <T>(machine: RemotePaneConnectionProfile, channel: string, args: unknown[], unconfirmed: string, timeoutMs?: number, requestId?: string): Promise<T> => {
    if (machine.id === current.id) return commandChannel<T>(client, channel, args, unconfirmed);
    return sendToMachine<T>(machine, channel, args, unconfirmed, timeoutMs, requestId);
  };
}

/**
 * For a create that has to be found again when its answer is lost (`createSurely`): `send` always
 * carries the caller's own request id, on the machine the phone is on too, where the live
 * connection would use one nobody else knows. `whenConnected` waits for that live connection.
 */
export function useRepeatableCommand(machine: RemotePaneConnectionProfile): { send: MachineCommand; whenConnected?: (timeoutMs: number) => Promise<void> } {
  const { profile: current, client } = useDaemon();
  return { send: sendToMachine, whenConnected: machine.id === current.id ? timeoutMs => client.whenConnected(timeoutMs) : undefined };
}

/** How `useMachineCommand` and `sendToMachine` are called. */
export type MachineCommand = typeof sendToMachine;

/** Sends a command straight to a saved machine's `/invoke`, whichever one the phone is on: see `useMachineCommand`. */
export async function sendToMachine<T>(machine: RemotePaneConnectionProfile, channel: string, args: unknown[], unconfirmed: string, timeoutMs?: number, requestId?: string): Promise<T> {
  const sender = {
    // The demo's sample machines answer in the app.
    fetch: isDemoProfile(machine) ? demoConnection().fetch : machineFetch(machine),
    runtimeId: await getRuntimeId(),
    clientLabel: CLIENT_LABEL,
    deviceLabel: DEVICE_LABEL,
  };
  const sent = await sendDirect(sender, machine, channel, args, {
    unconfirmed,
    timeoutMs,
    requestId,
    refused: `${machine.label} refused it without saying why. Nothing changed. Open Pane on ${machine.label} to do it there.`,
  });
  if (sent.status === 'sent') return unwrap<T>(sent.result, channel);
  if (sent.status === 'unconfirmed') throw new RemoteUnconfirmedResultError(sent.message);
  throw new Error(sent.message);
}

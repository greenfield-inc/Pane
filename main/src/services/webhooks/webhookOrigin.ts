import type { RelayStatus } from '../../../../shared/types/relay';
import type { RemoteDaemonHostRuntimeStatus } from '../../../../shared/types/remoteDaemon';
import type { WebhookAddress } from '../../../../shared/types/sessionWebhook';

/**
 * How something on the internet reaches this computer, up to the path: its own name under the relay, which passes
 * the encrypted call through without reading it. Tailscale addresses don't count: only the person's own devices reach those.
 * `listener` is Pane's own end of it, which can be down while the relay is up: another Pane may hold its port.
 */
export function webhookOrigin(
  relay: Pick<RelayStatus, 'enabled' | 'phase' | 'address' | 'lastError'> | null,
  listener: { status: RemoteDaemonHostRuntimeStatus; lastError: string | null },
): WebhookAddress {
  if (!relay?.enabled || !relay.address) {
    return { address: null, unreachable: 'Nothing outside can call this computer yet. Turn on phone access in Settings › Remote Access; the address shows here after that.' };
  }
  if (relay.phase === 'ready' && listener.status === 'live') return { address: relay.address };
  // The address is this computer's for good, so it can be copied before a call can come through.
  const why = relay.phase !== 'ready' ? relay.lastError : listener.lastError;
  return { address: relay.address, unreachable: `Calls can’t come through right now${why ? `: ${why}` : ', because this computer is still connecting'}` };
}

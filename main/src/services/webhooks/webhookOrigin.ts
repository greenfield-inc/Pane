import type { RelayStatus } from '../../../../shared/types/relay';
import type { WebhookAddress } from '../../../../shared/types/sessionWebhook';

/**
 * How something on the internet reaches this computer, up to the path: its own name under the relay, which passes
 * the encrypted call through without reading it. Tailscale addresses don't count: only the person's own devices reach those.
 */
export function webhookOrigin(relay: Pick<RelayStatus, 'enabled' | 'phase' | 'address' | 'lastError'> | null): WebhookAddress {
  if (!relay?.enabled || !relay.address) {
    return { address: null, unreachable: 'Nothing outside can call this computer yet. Turn on phone access in Settings › Remote Access; the address shows here after that.' };
  }
  if (relay.phase === 'ready') return { address: relay.address };
  // The address is this computer's for good, so it can be copied before a call can come through.
  return { address: relay.address, unreachable: `Calls can’t come through right now${relay.lastError ? `: ${relay.lastError}` : ', because this computer is still connecting'}` };
}

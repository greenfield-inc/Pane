import { describe, expect, it } from 'vitest';
import { webhookOrigin } from './webhookOrigin';

const relay = { enabled: true, phase: 'ready' as const, address: 'https://example-computer.pane.example', lastError: null };
const live = { status: 'live' as const, lastError: null };

describe('the address a webhook gets', () => {
  it('is this computer’s own name under the relay, with nothing to warn about, only while calls can really arrive', () => {
    expect(webhookOrigin(relay, live)).toEqual({ address: relay.address });
    expect(webhookOrigin(relay, { status: 'error', lastError: 'port 42137 is in use' })).toEqual({ address: relay.address, unreachable: 'Calls can’t come through right now: port 42137 is in use' });
    expect(webhookOrigin({ ...relay, phase: 'error', lastError: 'The relay is down' }, live)).toEqual({ address: relay.address, unreachable: 'Calls can’t come through right now: The relay is down' });
    expect(webhookOrigin(relay, { status: 'inactive', lastError: null })).toMatchObject({ address: relay.address, unreachable: expect.stringContaining('still connecting') });
  });

  it('is none without phone access, and says where to turn that on', () => {
    for (const off of [null, { ...relay, enabled: false }, { ...relay, address: null }]) {
      expect(webhookOrigin(off, live)).toEqual({ address: null, unreachable: expect.stringContaining('Settings › Remote Access') });
    }
  });
});

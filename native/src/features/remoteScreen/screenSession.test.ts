import { describe, expect, it } from 'vitest';

import { RemoteRequestError } from '@shared/remoteClient';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { autoSharpness, cardText, decodeLine, decodeOpen, endedOutcome, refusedCard, screenRoute, screenUrl, unreachableCard } from './screenSession';

const relay = {
  id: 'studio', label: 'studio-mac', baseUrl: 'https://abcdefghijklmnop.relay.example', token: 't',
  relay: { computerId: 'abcdefghijklmnop', domain: 'relay.example', fingerprint: 'f' },
} as unknown as RemotePaneConnectionProfile;

describe('screenRoute', () => {
  const none = { sameNetwork: () => null, direct: () => null };
  it('takes the same Wi-Fi first, then the direct connection, then the relay', () => {
    expect(screenRoute(relay, { sameNetwork: () => 'https://l192-168-1-20.abcdefghijklmnop.relay.example', direct: () => 'http://127.0.0.1:5000' }))
      .toEqual({ base: 'https://l192-168-1-20.abcdefghijklmnop.relay.example', route: 'same Wi-Fi' });
    expect(screenRoute(relay, { ...none, direct: () => 'http://127.0.0.1:5000' })).toEqual({ base: 'http://127.0.0.1:5000', route: 'direct' });
    expect(screenRoute(relay, none)).toEqual({ base: 'https://abcdefghijklmnop.relay.example', route: 'relay' });
  });

  it('builds the WebSocket address with the ticket, never the token', () => {
    expect(screenUrl('https://abcdefghijklmnop.relay.example', 'ab12')).toBe('wss://abcdefghijklmnop.relay.example/screen?ticket=ab12');
    expect(screenUrl('http://127.0.0.1:5000', 'ab12')).toBe('ws://127.0.0.1:5000/screen?ticket=ab12');
  });

  it('lowers sharpness by itself away from home', () => {
    expect(autoSharpness('same Wi-Fi')).toBe('full');
    expect(autoSharpness('relay')).toBe('half');
    expect(autoSharpness('direct')).toBe('half');
  });
});

describe('what the computer says', () => {
  it('reads tickets and lines, and drops anything else', () => {
    expect(decodeOpen({ ok: true, ticket: 'ab', permissions: { screenRecording: true, accessibility: false } })).toMatchObject({ ok: true });
    expect(decodeOpen({ ok: true })).toBeNull();
    expect(decodeLine({ t: 'ended', reason: 'lid' })).toEqual({ t: 'ended', reason: 'lid' });
    expect(decodeLine({ t: 'ended', reason: 'exploded' })).toBeNull();
  });
});

describe('cards', () => {
  it('says asleep, lid closed or offline from the relay and how the last screen ended', () => {
    expect(unreachableCard({ state: 'asleep', since: '2026-12-20T09:12:00Z' }, null)).toEqual({ kind: 'asleep', since: '2026-12-20T09:12:00Z' });
    expect(unreachableCard({ state: 'asleep', since: null }, 'lid')).toEqual({ kind: 'lid' });
    expect(unreachableCard({ state: 'offline', since: '2026-12-20T09:12:00Z' }, 'lid')).toEqual({ kind: 'offline', since: '2026-12-20T09:12:00Z' });
    expect(unreachableCard(null, null)).toEqual({ kind: 'offline', since: null });
  });

  it('says Read only for a phone paired Read only, and asks for an update on an older Pane', () => {
    expect(refusedCard(new RemoteRequestError('paired Read only', 409, 'ERR_READ_ONLY_ACCESS'), 'studio-mac')).toEqual({ kind: 'readOnly' });
    expect(refusedCard(new RemoteRequestError('off', 409, 'ERR_REMOTE_SCREEN_OFF'), 'studio-mac')).toMatchObject({ kind: 'problem', title: 'studio-mac’s screen is turned off' });
    expect(refusedCard(new RemoteRequestError('nope', 404, 'ERR_UNKNOWN_CHANNEL'), 'studio-mac')).toMatchObject({ kind: 'problem', message: 'Update Pane on studio-mac, then try again.' });
    expect(cardText({ kind: 'readOnly' }, 'studio-mac').action).toBe('OK');
  });

  it('closes with a line when stopped on the Mac, and with a card when the lid closes', () => {
    const now = new Date('2026-12-20T09:41:00Z');
    expect(endedOutcome({ t: 'ended', reason: 'stopped' }, 'studio-mac', now)).toEqual({ toast: 'Stopped on studio-mac.' });
    expect(endedOutcome({ t: 'ended', reason: 'lid' }, 'studio-mac', now)).toEqual({ card: { kind: 'lid' } });
    expect(endedOutcome({ t: 'ended', reason: 'sleep' }, 'studio-mac', now)).toEqual({ card: { kind: 'asleep', since: '2026-12-20T09:41:00.000Z' } });
  });
});

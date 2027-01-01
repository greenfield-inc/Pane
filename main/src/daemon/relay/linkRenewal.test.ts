import { describe, expect, it } from 'vitest';
import { keyOf, network, relayIdentity, trio } from './__fixtures__/linkNetwork';
import { networkOf, RenewalChallenges, readChallenge, readToken, signRenewal, verifyRenewal, type RenewalRequest } from './linkRenewal';

const signer = (seed: string) => ({ id: relayIdentity(seed).id, ...keyOf(seed) });
const to = relayIdentity('receiver').id;

describe('a signed request for a computer\'s own token', () => {
  const good = signRenewal(signer('asker'), to, 'challenge-1');

  it('names the computer whose key signed it, for the computer it was meant for', () => {
    expect(verifyRenewal(good, to)).toBe(signer('asker').id);
  });

  it.each<[string, (request: RenewalRequest) => RenewalRequest]>([
    ['meant for another computer', (request) => ({ ...request, to: relayIdentity('other').id })],
    ['naming a computer whose id its key does not match', (request) => ({ ...request, from: relayIdentity('other').id })],
    ['signed by another key than the one it shows', (request) => ({ ...request, key: keyOf('other').spki.toString('base64') })],
    ['over another challenge', (request) => ({ ...request, challenge: 'challenge-2' })],
    ['with a changed signature', (request) => ({ ...request, signature: Buffer.from(request.signature, 'base64').reverse().toString('base64') })],
    ['with a key that is no key', (request) => ({ ...request, key: Buffer.from('not a key').toString('base64') })],
    ['too long to be one', (request) => ({ ...request, signature: 'A'.repeat(401) })],
  ])('is refused when %s', (_case, change) => {
    expect(verifyRenewal(change(good), to)).toBeNull();
  });
});

describe('the network an address counts under', () => {
  it.each([
    ['192.168.1.20', '192.168.1.20'],
    ['::ffff:192.168.1.20', '192.168.1.20'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:db8:1:2::9', '2001:db8:1:2::/64'],
    ['2001:DB8::', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['unknown', 'unknown'],
  ])('%s is %s', (source, network) => {
    expect(networkOf(source)).toBe(network);
  });
});

describe('a renewal challenge', () => {
  it('works once', () => {
    const challenges = new RenewalChallenges();
    const challenge = challenges.issue('10.0.0.1');
    expect([challenges.take(challenge), challenges.take(challenge)]).toEqual([true, false]);
    expect(challenges.take('made-up')).toBe(false);
  });

  it('works for a minute', () => {
    let now = 0;
    const challenges = new RenewalChallenges(() => now);
    const [late, inTime] = [challenges.issue('10.0.0.1'), challenges.issue('10.0.0.1')];
    now = 60_000;
    expect(challenges.take(inTime)).toBe(true);
    now = 60_001;
    expect(challenges.take(late)).toBe(false);
  });

  it('keeps the newest 64', () => {
    const challenges = new RenewalChallenges();
    const first = challenges.issue('10.0.0.1');
    const rest = Array.from({ length: 64 }, (_, n) => challenges.issue(`10.1.0.${n}`));
    expect(challenges.take(first)).toBe(false);
    expect(rest.every((challenge) => challenges.take(challenge))).toBe(true);
  });

  it('counts IPv6 addresses in one /64 as one network', () => {
    const challenges = new RenewalChallenges();
    const theirs = challenges.issue('192.168.1.20');
    const flood = Array.from({ length: 200 }, (_, n) => challenges.issue(`2001:db8:0:1::${n.toString(16)}`));
    expect(challenges.take(theirs)).toBe(true);
    expect(flood.filter((challenge) => challenges.take(challenge))).toHaveLength(8);
  });

  it('when all 64 are waiting, pushes out one from the network holding the most', () => {
    const challenges = new RenewalChallenges();
    const theirs = challenges.issue('192.168.1.20');
    for (let net = 0; net < 9; net += 1) for (let n = 0; n < 8; n += 1) challenges.issue(`2001:db8:${net}::${n}`);
    expect(challenges.take(theirs)).toBe(true);
  });

  it('keeps the newest 8 for one network, so one network can\'t push out another\'s', () => {
    const challenges = new RenewalChallenges();
    const theirs = challenges.issue('192.168.1.20');
    const flood = Array.from({ length: 200 }, () => challenges.issue('203.0.113.9'));
    expect(challenges.take(theirs)).toBe(true);
    expect(flood.filter((challenge) => challenges.take(challenge))).toHaveLength(8);
  });
});

describe('the renewal route', () => {
  const source = '192.168.1.20';
  async function challengeOf(route: Awaited<ReturnType<typeof trio>>['host']['route']) {
    const answer = await route.renew({ body: {}, source });
    if (!answer.ok || !('challenge' in answer)) throw new Error('no challenge');
    return answer.challenge;
  }

  it('gives a linked computer its own token, which replaces the one before', async () => {
    const { host, x } = await trio();
    const request = signRenewal({ id: x.info.id, ...keyOf('x') }, host.info.id, await challengeOf(host.route));
    const answer = await host.route.renew({ body: { ...request }, source });
    expect(answer).toMatchObject({ ok: true, token: expect.any(String) });
    expect(host.config().host.clients.find((client) => client.computerId === x.info.id)?.proof).toBe('key');
  });

  it('refuses a request used once already, and one over a challenge it never gave, without counting either', async () => {
    const { host, x } = await trio();
    const request = signRenewal({ id: x.info.id, ...keyOf('x') }, host.info.id, await challengeOf(host.route));
    await host.route.renew({ body: { ...request }, source });
    const before = host.config().host.clients.find((client) => client.computerId === x.info.id)?.tokenHash;
    for (let n = 0; n < 6; n += 1) {
      expect(await host.route.renew({ body: { ...request }, source })).toMatchObject({ ok: false, status: 409, code: 'ERR_RELAY_RENEW_CHALLENGE_GONE' });
    }
    const made = signRenewal({ id: x.info.id, ...keyOf('x') }, host.info.id, 'made-up');
    expect(await host.route.renew({ body: { ...made }, source })).toMatchObject({ ok: false, status: 409, code: 'ERR_RELAY_RENEW_CHALLENGE_GONE' });
    // Nothing handed out, and this network is not locked out.
    expect(host.config().host.clients.find((client) => client.computerId === x.info.id)?.tokenHash).toBe(before);
    expect(await host.route.renew({ body: {}, source })).toMatchObject({ ok: true });
  });

  it('counts a wrong signature even over a challenge it never gave', async () => {
    const { host, x } = await trio();
    for (let n = 0; n < 5; n += 1) {
      const wrong = signRenewal({ id: x.info.id, ...keyOf('y') }, host.info.id, `made-up-${n}`);
      expect(await host.route.renew({ body: { ...wrong }, source })).toMatchObject({ status: 403, code: 'ERR_RELAY_RENEW_REFUSED' });
    }
    expect(await host.route.renew({ body: {}, source })).toMatchObject({ ok: false, status: 429, code: 'ERR_PAIRING_LOCKED' });
  });

  it('is not blocked by a stranger asking for many challenges between a computer\'s two steps', async () => {
    const { host, x } = await trio();
    const codes: string[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const challenge = await challengeOf(host.route);
      for (let n = 0; n < 64; n += 1) await host.route.renew({ body: {}, source: '203.0.113.9' });
      const answer = await host.route.renew({ body: { ...signRenewal({ id: x.info.id, ...keyOf('x') }, host.info.id, challenge) }, source });
      codes.push(answer.ok ? 'ok' : answer.code);
    }
    expect(codes).toEqual(Array(6).fill('ok'));
    expect(await host.route.renew({ body: {}, source })).toMatchObject({ ok: true });
  });

  it('is not blocked by strangers on many addresses asking between a computer\'s two steps', async () => {
    const { host, x } = await trio();
    const codes: string[] = [];
    for (let attempt = 0; attempt < 7; attempt += 1) {
      const challenge = await challengeOf(host.route);
      for (let net = 0; net < 9; net += 1) for (let n = 0; n < 8; n += 1) await host.route.renew({ body: {}, source: `2001:db8:${attempt}:${net}::${n}` });
      const answer = await host.route.renew({ body: { ...signRenewal({ id: x.info.id, ...keyOf('x') }, host.info.id, challenge) }, source });
      codes.push(answer.ok ? 'ok' : answer.code);
    }
    expect(codes).toEqual(Array(7).fill('ok'));
  });

  it('writes nothing for a stranger with its own key, and turns it away after a few tries', async () => {
    const { host } = await trio();
    const stranger = signer('stranger');
    const from = '198.51.100.50';
    const writes = host.configWrites();
    const codes: string[] = [];
    for (let n = 0; n < 20; n += 1) {
      const got = await host.route.renew({ body: {}, source: from });
      const challenge = got.ok && 'challenge' in got ? got.challenge : `made-up-${n}`;
      const answer = await host.route.renew({ body: { ...signRenewal(stranger, host.info.id, n % 2 ? `made-up-${n}` : challenge) }, source: from });
      codes.push(answer.ok ? 'ok' : answer.code);
    }
    expect(host.configWrites()).toBe(writes);
    expect(codes.slice(0, 4)).toEqual(['ERR_RELAY_NOT_LINKED', 'ERR_RELAY_RENEW_CHALLENGE_GONE', 'ERR_RELAY_NOT_LINKED', 'ERR_RELAY_RENEW_CHALLENGE_GONE']);
    expect(codes.slice(-5)).toEqual(Array(5).fill('ERR_RELAY_RENEW_BUSY'));
    // Pairing from that network is not locked, and other networks are not turned away.
    expect(await host.route.renew({ body: {}, source: from })).toMatchObject({ ok: true });
    expect((await host.route.renew({ body: { ...signRenewal(stranger, host.info.id, await challengeOf(host.route)) }, source })).ok ? 'ok' : 'refused').toBe('refused');
    expect(await host.route.renew({ body: { ...signRenewal(stranger, host.info.id, 'x') }, source })).toMatchObject({ code: 'ERR_RELAY_RENEW_CHALLENGE_GONE' });
  });

  it('lets a computer that was just unlinked ask a few times without being turned away', async () => {
    const { host, x } = await trio();
    await host.links.unlinkComputerEverywhere(x.info.id);
    for (let n = 0; n < 4; n += 1) {
      const answer = await host.route.renew({ body: { ...signRenewal({ id: x.info.id, ...keyOf('x') }, host.info.id, await challengeOf(host.route)) }, source });
      expect(answer).toMatchObject({ ok: false, code: 'ERR_RELAY_NOT_LINKED' });
    }
    expect(await host.route.renew({ body: {}, source })).toMatchObject({ ok: true });
  });

  it('when strangers on many networks push a computer\'s challenge out, it is told so, not counted, and asks again', async () => {
    const { host, x } = await trio();
    let signed = 0;
    let flooded = 0;
    host.beforeRenewal = async (isSigned) => {
      if (!isSigned) return;
      signed += 1;
      // Only each first try: the retry right after finds its challenge.
      if (signed % 2 === 0) return;
      flooded += 1;
      for (let n = 0; n < 64; n += 1) await host.route.renew({ body: {}, source: `203.0.${flooded}.${n}` });
    };
    // Each first try finds its challenge gone; the second, right after, works.
    for (let n = 0; n < 3; n += 1) {
      await expect(x.links.fetchOwn(host.info)).resolves.toMatchObject({ state: 'renewed' });
    }
    expect(flooded).toBe(3);
    expect(await host.route.renew({ body: {}, source })).toMatchObject({ ok: true });
  });

  it('says a computer that is not linked is not, and gives it nothing', async () => {
    const net = network();
    const host = net.add('Host', 'host');
    const z = net.add('Z', 'z');
    const request = signRenewal({ id: z.info.id, ...keyOf('z') }, host.info.id, await challengeOf(host.route));
    expect(await host.route.renew({ body: { ...request }, source })).toMatchObject({ ok: false, status: 403, code: 'ERR_RELAY_NOT_LINKED' });
    expect(host.config().host.clients).toEqual([]);
  });

  it('locks out a network after five wrong requests, as it does for wrong pairing codes', async () => {
    const { host, x } = await trio();
    for (let n = 0; n < 5; n += 1) {
      const wrong = signRenewal({ id: x.info.id, ...keyOf('y') }, host.info.id, await challengeOf(host.route));
      expect(await host.route.renew({ body: { ...wrong }, source })).toMatchObject({ code: 'ERR_RELAY_RENEW_REFUSED' });
    }
    expect(await host.route.renew({ body: {}, source })).toMatchObject({ ok: false, status: 429, code: 'ERR_PAIRING_LOCKED' });
    expect(await host.route.renew({ body: {}, source: '192.168.1.21' })).toMatchObject({ ok: true });
  });

  it('refuses anything else as a bad request', async () => {
    const { host } = await trio();
    expect(await host.route.renew({ body: { from: 'x' }, source })).toMatchObject({ ok: false, status: 400 });
    expect(await host.route.renew({ body: 'text', source })).toMatchObject({ ok: false, status: 400 });
  });
});

describe('reading a renewal answer', () => {
  it('takes a 404 for a Pane from before signed requests, and any other refusal by its code', () => {
    expect(readChallenge({ status: 404, json: { ok: false, error: { code: 'ERR_REMOTE_DAEMON_HTTP_NOT_FOUND' } } })).toBe('old');
    expect(readChallenge({ status: 429, json: { ok: false, error: { code: 'ERR_PAIRING_LOCKED' } } })).toEqual({ code: 'ERR_PAIRING_LOCKED' });
    expect(readChallenge({ status: 200, json: { ok: true, challenge: 'c' } })).toEqual({ challenge: 'c' });
    expect(readToken({ status: 403, json: { ok: false, error: { code: 'ERR_RELAY_NOT_LINKED' } } })).toEqual({ code: 'ERR_RELAY_NOT_LINKED' });
    expect(readToken({ status: 502, json: undefined })).toEqual({ code: 'HTTP_502' });
  });
});

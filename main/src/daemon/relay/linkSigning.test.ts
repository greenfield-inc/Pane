import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'fs';
import os from 'os';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { fetchNewRelayProfiles, linkRelayComputers, relayProfile } from '../../../../shared/remoteClient/relay';
import { authenticateRemoteDaemonBearerToken } from '../auth';
import type { PaneCommandValue } from '../commandRegistry';
import { accepts, network, tokenIn, type Computer } from './__fixtures__/linkNetwork';

type Net = ReturnType<typeof network>;

const GRANT = 'relay:client:grant-computer';
const FORGET = 'relay:client:forget-computer';
const PHONE = 'relay:client:grant-phone';

const unlink = (on: Computer, who: Computer, also?: string[]) => on.registry.invoke('relay:unlink-computer-everywhere', [also ? { computerId: who.info.id, also } : { computerId: who.info.id }]);
const asToken = (net: Net, on: Computer, token: string) => net.phone()(relayProfile({ computer: on.info, token }));
const quiet = async <T>(run: () => Promise<T>): Promise<T | null> => {
  try {
    return await run();
  } catch {
    return null;
  }
};
const grab = (run: () => Promise<PaneCommandValue>) => quiet(async () => tokenIn(await run()));

/** A computer's background check, as on start, waking, and every hour. Pane from before signed requests has none. */
const renewAll = (computer: Computer) => computer.links.renewAll();
const broughtBy = (on: Computer, who: Computer): string[] => on.links.broughtBy(who.info.id).map((computer) => computer.name).sort();

/** Those computers update and start, one after another; then each updated computer makes its hourly check. */
async function update(net: Net, ...which: Computer[]): Promise<void> {
  for (const computer of which) {
    computer.signs = true;
    await renewAll(computer);
    await net.settle();
  }
  for (const computer of net.computers.values()) if (computer.signs) await renewAll(computer);
  await net.settle();
}
const old = (...which: Computer[]) => which.forEach((computer) => { computer.signs = false; });

/** Every token on these computers' disks: what a computer that ran commands on them could read. */
const onDisk = (...all: Computer[]) => all.flatMap((computer) => computer.config().client.computers.flatMap((saved) => saved.routes.map((route) => route.token))).filter(Boolean);
/** Everything Y sent, got or read, as tokens to try. */
const tries = (net: Net, y: Computer, got: Array<string | null>, disk: string[]) => [...new Set([...net.seen.get(y.info.id) ?? [], ...got.filter((token): token is string => !!token), ...disk])];
/** Which of `tokens` still open one of `on`, as "computer: record". */
const opens = (tokens: string[], ...on: Computer[]) => on.flatMap((computer) => tokens.flatMap((token) => {
  const auth = authenticateRemoteDaemonBearerToken(`Bearer ${token}`, computer.config().host.clients);
  return auth.ok ? [`${computer.name}: ${auth.client.kind ?? 'phone'} ${auth.client.label}`] : [];
}));
const both = async (net: Net, one: Computer, other: Computer) => [await net.reaches(one, other), await net.reaches(other, one)];
/** Pairs that don't reach each other. */
const broken = async (net: Net, ...all: Computer[]) => {
  const bad: string[] = [];
  for (const one of all) for (const other of all) if (one !== other && !await net.reaches(one, other)) bad.push(`${one.name}->${other.name}`);
  return bad;
};

beforeEach(() => undefined);

/**
 * Each way Y collects access while it is linked with Host and X. Each step Pane refuses is skipped. `cuts`: Y
 * unlinked Host and X from each other on the way, so they must be linked again.
 */
const collects: Array<{ name: string; cuts: boolean; run: (net: Net, host: Computer, x: Computer, y: Computer) => Promise<Array<string | null>> }> = [
  { name: 'keeps the tokens it carried and saw', cuts: false, run: async () => [] },
  {
    name: 'takes a token in X\'s name, and hands a phone one with it',
    cuts: true,
    run: async (net, host, x, y) => {
      await quiet(() => net.callAs(y, host, FORGET, { computerId: x.info.id }));
      const token = await grab(() => net.callAs(y, host, GRANT, { peer: { ...x.info } }));
      await quiet(() => net.callAs(y, x, FORGET, { computerId: host.info.id }));
      const real = await grab(() => net.callAs(y, x, GRANT, { peer: { ...host.info } }));
      await quiet(() => net.callAs(y, host, 'relay:client:save-link', { peer: { ...x.info }, token: real ?? 'none' }));
      const phone = token && await grab(() => asToken(net, host, token).invoke(PHONE, [{ label: 'Phone', phoneId: 'in-x-name' }]));
      return [token, real, phone];
    },
  },
  {
    name: 'collects phone tokens on Host and X, going back and forth',
    cuts: false,
    run: async (net, host, x, y) => {
      const got: Array<string | null> = [];
      for (const start of [host, x]) {
        let at = start;
        let token = await grab(() => net.callAs(y, start, PHONE, { label: 'Phone', phoneId: 'planted' }));
        for (let hop = 0; hop < 4 && token; hop += 1) {
          got.push(token);
          const held = token;
          const here = at;
          const next = await quiet(() => fetchNewRelayProfiles(asToken(net, here, held), relayProfile({ computer: here.info, token: held }), []));
          for (const profile of next ?? []) got.push(profile.token);
          at = at === host ? x : host;
          token = next?.find((profile) => profile.relay.computerId === at.info.id)?.token ?? null;
        }
      }
      return got;
    },
  },
];

describe.each(collects)('after Y $name, the owner unlinks Y', ({ run, cuts }) => {
  /** Host, X and Y linked: by Y opening Host's and X's links, or by X and Y opening Host's. */
  async function linked(linkedByY: boolean, ...before: Array<(host: Computer, x: Computer, y: Computer) => void>) {
    const net = network();
    const [host, x, y] = [net.add('Host', 'host'), net.add('X', 'x'), net.add('Y', 'y')];
    for (const step of before) step(host, x, y);
    if (linkedByY) {
      await y.redeem(await host.link());
      await y.redeem(await x.link());
    } else {
      await x.redeem(await host.link());
      await y.redeem(await host.link());
    }
    await net.settle();
    return { net, host, x, y };
  }

  describe.each([true, false])('Y linked them: %s', (linkedByY) => {
    it('nothing Y sent, got or read opens Host or X', async () => {
      const { net, host, x, y } = await linked(linkedByY);
      const got = await run(net, host, x, y);
      const disk = onDisk(host, x);
      expect(opens(tries(net, y, got, disk), host, x).length).toBeGreaterThan(0);
      await unlink(host, y);
      await net.settle();
      expect(opens(tries(net, y, got, disk), host, x)).toEqual([]);
      expect(await both(net, host, x)).toEqual(cuts ? [false, false] : [true, true]);
      expect(host.listed()).toEqual(cuts ? [] : ['X']);
    });

    it('also when it collected before the update', async () => {
      const { net, host, x, y } = await linked(linkedByY, old);
      const got = await run(net, host, x, y);
      const disk = onDisk(host, x);
      await update(net, host, x, y);
      await unlink(host, y);
      await net.settle();
      expect(opens(tries(net, y, got, disk), host, x)).toEqual([]);
      expect(await both(net, host, x)).toEqual(cuts ? [false, false] : [true, true]);
    });

    it('also when X sleeps through the unlink: nothing on Host meanwhile, nothing on X once it wakes', async () => {
      const { net, host, x, y } = await linked(linkedByY);
      const got = await run(net, host, x, y);
      const disk = onDisk(host, x);
      x.asleep = true;
      const told = await unlink(host, y);
      await net.settle();
      expect(told).toMatchObject({ notReached: ['X'] });
      expect(opens(tries(net, y, got, disk), host)).toEqual([]);
      x.asleep = false;
      // Waking, X finds its token refused on Host and asks for a new one; Host then tells it about Y.
      await renewAll(x);
      await net.settle();
      expect(opens(tries(net, y, got, disk), host, x)).toEqual([]);
      expect(x.listed()).toEqual(cuts ? [] : ['Host']);
      expect(await both(net, host, x)).toEqual(cuts ? [false, false] : [true, true]);
    });

    it('also when X updates only after the unlink, and Host and X stay linked meanwhile', async () => {
      const { net, host, x, y } = await linked(linkedByY, old);
      const got = await run(net, host, x, y);
      const disk = onDisk(host, x);
      await update(net, host);
      await unlink(host, y);
      await net.settle();
      // An older X keeps its link, and with it the older Pane's gaps.
      expect(await both(net, host, x)).toEqual(cuts ? [false, false] : [true, true]);
      await update(net, x);
      expect(opens(tries(net, y, got, disk), host, x)).toEqual([]);
      expect(await both(net, host, x)).toEqual(cuts ? [false, false] : [true, true]);
    });
  });
});

describe('the computers a distrusted computer brought', () => {
  it('names them, and unlinks them with it when asked; a chain too', async () => {
    const net = network();
    const [host, x, y, z, v] = ['Host', 'X', 'Y', 'Z', 'V'].map((name) => net.add(name, name.toLowerCase()));
    await x.redeem(await host.link());
    await y.redeem(await host.link());
    await z.redeem(await y.link());
    await v.redeem(await z.link());
    await net.settle();
    expect(broughtBy(host, y)).toEqual(['V', 'Z']);
    expect(broughtBy(host, x)).toEqual([]);
    await unlink(host, y, [z.info.id, v.info.id]);
    await net.settle();
    expect(host.listed()).toEqual(['X']);
    expect(x.listed()).toEqual(['Host']);
    expect(await both(net, host, x)).toEqual([true, true]);
  });

  it('keeps one the owner unticks', async () => {
    const net = network();
    const [host, y, z] = ['Host', 'Y', 'Z'].map((name) => net.add(name, name.toLowerCase()));
    await y.redeem(await host.link());
    await z.redeem(await y.link());
    await net.settle();
    await unlink(host, y, []);
    await net.settle();
    expect(host.listed()).toEqual(['Z']);
    expect(await both(net, host, z)).toEqual([true, true]);
  });

  it('"Not you? Unlink" removes the joiner and what it brought, after the joiner removed itself', async () => {
    const net = network();
    const [host, y, z, w] = ['Host', 'Y', 'Z', 'W'].map((name) => net.add(name, name.toLowerCase()));
    await w.redeem(await host.link());
    await z.redeem(await y.link());
    await y.redeem(await host.link());
    await net.settle();
    await net.callAs(y, host, FORGET, { computerId: y.info.id });
    await host.registry.invoke('relay:undo-join', [{ computerId: y.info.id }]);
    await net.settle();
    expect(host.listed()).toEqual(['W']);
    expect(w.listed()).toEqual(['Host']);
    expect(await both(net, host, w)).toEqual([true, true]);
  });
});

describe('phones and records the unlinked computer touched', () => {
  it('a phone removed while its tokens are being collected leaves none on X', async () => {
    const net = network();
    const [host, x, y] = ['Host', 'X', 'Y'].map((name) => net.add(name, name.toLowerCase()));
    await x.redeem(await host.link());
    await y.redeem(await host.link());
    await net.settle();
    const planted = tokenIn(await net.callAs(y, host, PHONE, { label: 'Phone', phoneId: 'p' }));
    let release = () => {};
    let reached = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    const at = new Promise<void>((resolve) => { reached = resolve; });
    let once = false;
    x.beforeAnswer = async (channel) => {
      if (channel !== PHONE || once) return;
      once = true;
      reached();
      await held;
    };
    const asking = quiet(() => fetchNewRelayProfiles(asToken(net, host, planted), relayProfile({ computer: host.info, token: planted }), []));
    await at;
    await unlink(host, y);
    release();
    await asking;
    await net.settle();
    expect(x.config().host.clients.filter((client) => client.phoneId === 'p')).toEqual([]);
  });

  it('a record whose maker was already gone stops working once Host updates', async () => {
    const net = network();
    const [host, x, y] = ['Host', 'X', 'Y'].map((name) => net.add(name, name.toLowerCase()));
    old(host, x, y);
    await x.redeem(await host.link());
    await y.redeem(await host.link());
    await net.callAs(y, host, FORGET, { computerId: x.info.id });
    const token = tokenIn(await net.callAs(y, host, GRANT, { peer: { ...x.info } }));
    // As a record saved by an older Pane could be: its maker is no longer there.
    for (const client of host.config().host.clients) if (client.mintedBy) client.mintedBy = 'gone';
    await update(net, host, x);
    await unlink(host, y);
    await net.settle();
    expect(accepts(host, token)).toBe(false);
  });
});

describe('what keeps working', () => {
  /** Host, X and Y linked; W joins through X; the owner's phone pairs with Host and picks W up through X; a second phone pairs with Y. */
  async function group(before?: (...all: Computer[]) => void) {
    const net = network();
    const [host, x, w, y] = ['Host', 'X', 'W', 'Y'].map((name) => net.add(name, name.toLowerCase()));
    before?.(host, x, w, y);
    await x.redeem(await host.link());
    const answer = await host.pairPhone(await host.link(), 'owner');
    if (!answer.ok) throw new Error('The phone did not pair.');
    const held = new Map<string, string>([[host.info.id, answer.token], ...(answer.linked ?? []).map((grant): [string, string] => [grant.computer.id, grant.token])]);
    await y.redeem(await host.link());
    await w.redeem(await x.link());
    await net.settle();
    // The phone's "Your computers" refresh on X.
    const onX = held.get(x.info.id) ?? '';
    for (const profile of await fetchNewRelayProfiles(asToken(net, x, onX), relayProfile({ computer: x.info, token: onX }), [...held].map(([id, token]) => relayProfile({ computer: net.computers.get(id)?.info ?? host.info, token })))) held.set(profile.relay.computerId, profile.token);
    const phoneWorks = (...on: Computer[]) => on.map((computer) => accepts(computer, held.get(computer.info.id) ?? 'none'));
    return { net, host, x, w, y, phoneWorks };
  }

  it.each(['new', 'updated from an older Pane'])('the owner\'s phone, paired through another computer, keeps every computer through the update and an unlink (%s)', async (start) => {
    const { net, host, x, w, y, phoneWorks } = await group(start === 'new' ? undefined : old);
    expect(phoneWorks(host, x, w)).toEqual([true, true, true]);
    if (start !== 'new') await update(net, w, host, y, x);
    expect(phoneWorks(host, x, w)).toEqual([true, true, true]);
    expect(await broken(net, host, x, w, y)).toEqual([]);
    await unlink(host, y);
    await net.settle();
    expect(phoneWorks(host, x, w)).toEqual([true, true, true]);
    expect(await broken(net, host, x, w)).toEqual([]);
  });

  it('every order of three computers updating one at a time: no link breaks, and each token is one its computer asked for', async () => {
    const problems: string[] = [];
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      const net = network();
      const all = ['A', 'B', 'C'].map((name) => net.add(name, name.toLowerCase()));
      old(...all);
      await all[1].redeem(await all[0].link());
      await all[2].redeem(await all[0].link());
      for (const index of order) {
        await update(net, all[index]);
        const bad = await broken(net, ...all);
        if (bad.length) problems.push(`${order.join('')} at ${index}: ${bad.join(', ')}`);
      }
      const unsigned = all.flatMap((computer) => computer.config().host.clients.filter((client) => client.kind === 'computer' && client.proof !== 'key').map((client) => `${computer.name}: ${client.label}`));
      if (unsigned.length) problems.push(`${order.join('')} left ${unsigned.join(', ')}`);
    }
    expect(problems).toEqual([]);
    // Six whole networks, each updated three times: longer than one test's usual 5 seconds on a busy machine.
  }, 20_000);

  it('Pane stopped after the unlink replaced the tokens: the links come back when it starts', async () => {
    const net = network();
    const [host, x, w, y] = ['Host', 'X', 'W', 'Y'].map((name) => net.add(name, name.toLowerCase()));
    for (const computer of [x, w, y]) await computer.redeem(await host.link());
    await net.settle();
    // Each asks for no token after the unlink, as if Pane quit right then.
    for (const computer of [host, x, w]) computer.asleep = true;
    host.asleep = false;
    await unlink(host, y);
    await net.settle();
    for (const computer of [x, w]) computer.asleep = false;
    expect(await broken(net, host, x, w)).not.toEqual([]);
    for (const computer of [host, x, w]) await renewAll(computer);
    await net.settle();
    expect(await broken(net, host, x, w)).toEqual([]);
  });

  it('a phone links two computers linked one way', async () => {
    const net = network();
    const [host, x] = ['Host', 'X'].map((name) => net.add(name, name.toLowerCase()));
    await x.redeem(await host.link());
    await net.settle();
    const paired = async (computer: Computer) => {
      const answer = await computer.pairPhone(await computer.link(), 'phone');
      if (!answer.ok) throw new Error('The phone did not pair.');
      return { computer: computer.info, client: asToken(net, computer, answer.token) };
    };
    host.seed([]);
    const both2 = [await paired(host), await paired(x)];
    await linkRelayComputers(both2[0], [both2[1]]);
    await net.settle();
    expect(await both(net, host, x)).toEqual([true, true]);
  });

  it('computers yet to hear of an unlink are kept on disk, and told after Pane starts again', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'pane-waiting-'));
    const file = path.join(folder, 'waiting.json');
    const store = { read: () => (existsSync(file) ? readFileSync(file, 'utf8') : null), write: (text: string) => writeFileSync(file, text) };
    const net = network();
    const [host, x, y] = ['Host', 'X', 'Y'].map((name) => net.add(name, name.toLowerCase(), undefined, false, store));
    await x.redeem(await host.link());
    await y.redeem(await host.link());
    await net.settle();
    x.asleep = true;
    await unlink(host, y);
    await net.settle();
    expect(readFileSync(file, 'utf8')).not.toMatch(/token/u);
    host.restart();
    x.asleep = false;
    await renewAll(host);
    await net.settle();
    expect(x.listed()).toEqual(['Host']);
    expect(await both(net, host, x)).toEqual([true, true]);
  });
});

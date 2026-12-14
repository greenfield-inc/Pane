import { describe, expect, it, vi } from 'vitest';
import { PaneError } from '../../../../shared/paneError';
import { RemoteRequestError } from '../../../../shared/remoteClient/remoteDaemonClient';
import type { ComputerRoutesReport, RemoteComputer } from '../../../../shared/types/remoteComputers';
import { boundary, decodeBoundary, type JsonObject } from '../../../../shared/validation/boundaryDecoder';
import type { PaneCommandValue } from '../commandRegistry';
import { applyRoutesReport, isWatchedComputer } from '../../../../shared/types/remoteComputers';
import { exchangeRelayPairing, fetchNewRelayProfiles, linkRelayComputers, linkWithSavedRelayComputers, relayComputerOf, relayProfile, withNewProfiles, type RelayCommandClient, type RelayConnectionProfile } from '../../../../shared/remoteClient/relay';
import { authenticateRemoteDaemonBearerToken } from '../auth';
import type { PairingRoute } from '../httpApiServer';
import { revokeClients } from './relayLinks';

import { accepts, clientsFor, DOMAIN, entriesFor, exchangeAs, network, refused, tokenIn, trio, turnOff, unconfirmed, type Computer } from './__fixtures__/linkNetwork';

/** The connections cut that were a device's, not a linked computer's: those go whenever a computer asks for its own token. */
const devicesIn = (ids: readonly string[], on: Computer) => ids.filter((id) => !on.config().host.clients.some((client) => client.id === id && client.kind === 'computer'));

describe('linking computers with a one-time link', () => {
  it('asks before linking a computer with nothing linked, then links both ways, with the maker naming it', async () => {
    const net = network();
    const mac = net.add('Mac', 'macmacmacmacmac0');
    const windows = net.add('Windows', 'winwinwinwinwin0');
    const link = await mac.link('1h');

    expect(await windows.preview(link)).toMatchObject({ maker: 'Mac', makerGroup: ['Mac'], here: [], needsConfirm: true });
    expect(await windows.redeem(link)).toEqual({ linked: ['Mac'] });

    expect(mac.listed()).toEqual(['Windows']);
    expect(windows.listed()).toEqual(['Mac']);
    expect(await net.reaches(windows, mac)).toBe(true);
    expect(await net.reaches(mac, windows)).toBe(true);
    const saved = mac.config().client.computers[0];
    expect(mac.paired).toEqual([{ kind: 'computer', label: 'Windows', computerId: saved.id }]);
    // The redeemer told the maker its install id.
    expect(saved.machineId).toBe('winwinwinwinwin0-install');
    expect(mac.config().host.clients).toEqual([expect.objectContaining({ kind: 'computer', computerId: windows.info.id, label: 'Windows' })]);
  });

  it('previews without spending the link, and a second use is refused', async () => {
    const net = network();
    const mac = net.add('Mac', 'macmacmacmacmac0');
    const windows = net.add('Windows', 'winwinwinwinwin0');
    const linux = net.add('Linux', 'linlinlinlinlin0');
    const link = await mac.link();

    await windows.preview(link);
    await windows.preview(link);
    await linux.redeem(link);

    await expect(windows.redeem(link)).rejects.toMatchObject({ code: 'ERR_PAIRING_CODE_USED', message: expect.stringContaining('This code was already used') });
    await expect(windows.preview(link)).rejects.toMatchObject({ code: 'ERR_PAIRING_CODE_USED' });
    expect(windows.listed()).toEqual([]);
  });

  it('refuses a link past its expiry', async () => {
    const net = network();
    const mac = net.add('Mac', 'macmacmacmacmac0');
    const windows = net.add('Windows', 'winwinwinwinwin0');
    const link = await mac.link('10m');
    net.advance(11 * 60_000);
    await expect(windows.redeem(link)).rejects.toMatchObject({ code: 'ERR_PAIRING_CODE_EXPIRED', message: expect.stringContaining('This code expired') });
  });

  it('joins two groups: each computer in one is linked with each in the other, after asking', async () => {
    const net = network();
    const mac = net.add('Mac', 'macmacmacmacmac0');
    const linux = net.add('Linux', 'linlinlinlinlin0');
    const windows = net.add('Windows', 'winwinwinwinwin0');
    const nas = net.add('NAS', 'nasnasnasnasnas0');
    await linux.redeem(await mac.link());
    await nas.redeem(await windows.link());

    const link = await mac.link('24h');
    expect(await windows.preview(link)).toMatchObject({ maker: 'Mac', makerGroup: ['Mac', 'Linux'], here: ['NAS'], needsConfirm: true });
    expect(await windows.redeem(link)).toEqual({ linked: ['Mac', 'Linux'] });

    const all = [mac, linux, windows, nas];
    for (const from of all) {
      expect(from.listed()).toEqual(all.filter((other) => other !== from).map((other) => other.name).sort());
      for (const to of all) if (to !== from) expect(await net.reaches(from, to), `${from.name} reaches ${to.name}`).toBe(true);
    }
    // NAS reaches Linux now, so another link from Linux asks nothing.
    expect(await nas.preview(await linux.link())).toMatchObject({ needsConfirm: false });
  });

  it('adds a link to a computer saved already instead of listing it twice', async () => {
    const net = network();
    const mac = net.add('Mac', 'macmacmacmacmac0', { machineId: 'mac-install' });
    const windows = net.add('Windows', 'winwinwinwinwin0');
    windows.seed([{
      id: 'tailnet-mac',
      label: 'mac',
      machineId: 'mac-install',
      routes: [{ id: 'tailscale:https://mac.tail1234.ts.net:42137', kind: 'tailscale', source: 'found', baseUrl: 'https://mac.tail1234.ts.net:42137', token: '', tailnetMachine: 'mac', tailnetDomain: 'tail1234.ts.net' }],
    }]);
    net.tailnet.set('mac.tail1234.ts.net', mac.info);

    await windows.redeem(await mac.link());
    // The tokens the first link traded are replaced right after it: a person links again later than that.
    await net.settle();
    await windows.redeem(await mac.link());

    expect(windows.config().client.computers).toEqual([expect.objectContaining({ id: 'tailnet-mac', label: 'Mac' })]);
    expect(windows.config().client.computers[0].routes.map((route) => route.kind)).toEqual(['tailscale', 'relay']);
    expect(await net.reaches(windows, mac)).toBe(true);
  });

  it('"Unlink from all your computers" removes the computer everywhere; one also on the tailnet stays as a Tailscale row', async () => {
    const net = network();
    const mac = net.add('Mac', 'macmacmacmacmac0');
    const linux = net.add('Linux', 'linlinlinlinlin0');
    const windows = net.add('Windows', 'winwinwinwinwin0', { machineId: 'win-install', tailnet: { dnsName: 'windows.tail1234.ts.net', machine: 'windows', domain: 'tail1234.ts.net', port: 42137 } });
    await linux.redeem(await mac.link());
    await windows.redeem(await mac.link());
    const { computerId } = mac.paired[mac.paired.length - 1];

    const result = await mac.registry.invoke('relay:unlink-computer-everywhere', [{ computerId }]);

    expect(result).toEqual({ removed: expect.arrayContaining(['Mac', 'Linux']), notReached: [] });
    expect(await net.reaches(mac, windows)).toBe(false);
    expect(await net.reaches(linux, windows)).toBe(false);
    expect(await net.reaches(windows, mac)).toBe(false);
    expect(windows.listed()).toEqual([]);
    expect(linux.listed()).toEqual(['Mac']);
    expect(mac.config().client.computers.find((computer) => computer.label === 'Windows')?.routes).toEqual([
      expect.objectContaining({ kind: 'tailscale', token: '' }),
    ]);
  });

  it('"Unlink from all your computers" removes only that computer; the links it carried between the others stay', async () => {
    const net = network();
    const mac = net.add('Mac', 'macmacmacmacmac0');
    const linux = net.add('Linux', 'linlinlinlinlin0');
    const windows = net.add('Windows', 'winwinwinwinwin0');
    const nas = net.add('NAS', 'nasnasnasnasnas0');
    await linux.redeem(await mac.link());
    await nas.redeem(await windows.link());
    await windows.redeem(await mac.link());
    const macOnWindows = windows.config().client.computers.find((computer) => computer.label === 'Mac');

    await windows.registry.invoke('relay:unlink-computer-everywhere', [{ computerId: macOnWindows?.id ?? '' }]);

    const rest = [linux, windows, nas];
    for (const from of rest) {
      expect(from.listed(), `${from.name}'s list`).toEqual(rest.filter((other) => other !== from).map((other) => other.name).sort());
      expect(await net.reaches(from, mac), `${from.name} reaches Mac`).toBe(false);
      for (const to of rest) if (to !== from) expect(await net.reaches(from, to), `${from.name} reaches ${to.name}`).toBe(true);
    }
    expect(mac.listed()).toEqual([]);
  });

  it('"Not you? Unlink" after a group join leaves both groups as they were', async () => {
    const net = network();
    const mac = net.add('Mac', 'macmacmacmacmac0');
    const linux = net.add('Linux', 'linlinlinlinlin0');
    const windows = net.add('Windows', 'winwinwinwinwin0');
    const nas = net.add('NAS', 'nasnasnasnasnas0');
    await linux.redeem(await mac.link());
    await nas.redeem(await windows.link());
    await windows.redeem(await mac.link());
    const { computerId } = mac.paired[mac.paired.length - 1];

    const result = await mac.registry.invoke('relay:undo-join', [{ computerId }]);

    expect(result).toEqual({ removed: expect.arrayContaining(['Windows', 'NAS']), notReached: [] });
    for (const group of [[mac, linux], [windows, nas]]) {
      const others = [mac, linux, windows, nas].filter((computer) => !group.includes(computer));
      for (const from of group) {
        expect(from.listed(), `${from.name}'s list`).toEqual(group.filter((other) => other !== from).map((other) => other.name));
        for (const to of group) if (to !== from) expect(await net.reaches(from, to), `${from.name} reaches ${to.name}`).toBe(true);
        for (const to of others) expect(await net.reaches(from, to), `${from.name} reaches ${to.name}`).toBe(false);
      }
    }
  });

  it('"Not you? Unlink" on a lone computer that a group joined leaves the group linked', async () => {
    const net = network();
    const [mac, linux, windows, nas] = [['Mac', 'macmacmacmacmac0'], ['Linux', 'linlinlinlinlin0'], ['Windows', 'winwinwinwinwin0'], ['NAS', 'nasnasnasnasnas0']]
      .map(([name, seed]) => net.add(name, seed));
    await linux.redeem(await mac.link());
    await windows.redeem(await mac.link());
    await nas.redeem(await mac.link());
    const lone = net.add('Studio', 'stustustustustu0');
    await linux.redeem(await lone.link());
    const { computerId } = lone.paired[lone.paired.length - 1];

    await lone.registry.invoke('relay:undo-join', [{ computerId }]);

    const group = [mac, linux, windows, nas];
    expect(lone.listed()).toEqual([]);
    for (const from of group) {
      expect(from.listed(), `${from.name}'s list`).toEqual(group.filter((other) => other !== from).map((other) => other.name).sort());
      expect(await net.reaches(from, lone), `${from.name} reaches Studio`).toBe(false);
      expect(await net.reaches(lone, from), `Studio reaches ${from.name}`).toBe(false);
      for (const to of group) if (to !== from) expect(await net.reaches(from, to), `${from.name} reaches ${to.name}`).toBe(true);
    }
  });

  it.each([
    ['"Not you? Unlink"', 'relay:undo-join'],
    ['"Unlink from all your computers"', 'relay:unlink-computer-everywhere'],
  ])('%s also removes the links a stranger\'s computer minted for computers outside the group', async (_name, channel) => {
    const net = network();
    const mac = net.add('Mac', 'macmacmacmacmac0');
    const windows = net.add('Windows', 'winwinwinwinwin0');
    await windows.redeem(await mac.link());
    const stranger = net.add('Stranger', 'strstrstrstrstr0');
    await stranger.redeem(await mac.link());
    const madeUp = net.add('Made up', 'fakfakfakfakfak0');
    await net.callAs(stranger, windows, 'relay:client:mint-link', { peer: { ...madeUp.info } });
    const madeUpOnWindows = () => windows.config().host.clients.filter((client) => client.computerId === madeUp.info.id);
    expect(madeUpOnWindows()).toHaveLength(1);
    const strangerOnMac = mac.config().client.computers.find((computer) => computer.label === 'Stranger');

    await mac.registry.invoke(channel, [{ computerId: strangerOnMac?.id ?? '' }]);

    expect(madeUpOnWindows()).toEqual([]);
    expect(await net.reaches(windows, mac)).toBe(true);
    expect(await net.reaches(mac, windows)).toBe(true);
  });

  it('refuses a link from a computer claiming a linked computer\'s id with another key, and leaves the link unused', async () => {
    const net = network();
    const mac = net.add('Mac', 'macmacmacmacmac0');
    const windows = net.add('Windows', 'winwinwinwinwin0');
    await windows.redeem(await mac.link());
    const impostor = net.add('Windows', 'winwinwinwinwin0');
    impostor.info.fingerprint = 'another-key';
    const link = await mac.link();

    await expect(impostor.redeem(link)).rejects.toMatchObject({ code: 'ERR_RELAY_LINK_KEY_MISMATCH' });
    expect(await net.reaches(windows, mac)).toBe(true);
    const linux = net.add('Linux', 'linlinlinlinlin0');
    await expect(linux.redeem(link)).resolves.toMatchObject({ linked: expect.arrayContaining(['Mac']) });
  });

  it('tells the dialog when a phone used its code', async () => {
    const net = network();
    const mac = net.add('Mac', 'macmacmacmacmac0');
    const secret = new URLSearchParams(new URL(await mac.link()).hash.slice(1)).get('s') ?? '';
    await mac.route.exchange({ secret, label: 'Pixel 9', source: '192.168.1.30' });
    expect(mac.paired).toEqual([{ kind: 'phone', label: 'Pixel 9' }]);
  });
});

describe('a read-only link', () => {
  /** Tyler (with A2 and the older A3 linked) shares with Parsa (linked with B2). */
  async function shared() {
    const net = network();
    const tyler = net.add('Tyler', 'tylertylertyler0');
    const a2 = net.add('A2', 'a2a2a2a2a2a2a2a0');
    const a3 = net.add('A3', 'a3a3a3a3a3a3a3a0', undefined, true);
    const parsa = net.add('Parsa', 'parsaparsaparsa0');
    const b2 = net.add('B2', 'b2b2b2b2b2b2b2b0');
    await a2.redeem(await tyler.link());
    await a3.redeem(await tyler.link());
    await b2.redeem(await parsa.link());
    const before = { a2: a2.listed(), a3: a3.listed(), b2: b2.listed(), bClients: parsa.config().host.clients, b2Clients: b2.config().host.clients };
    return { net, tyler, a2, a3, parsa, b2, before };
  }

  it('reaches the sharer and its linked computers one way, and no groups join', async () => {
    const { net, tyler, a2, a3, parsa, b2, before } = await shared();
    const link = await tyler.link('24h', 'read');

    expect(await parsa.preview(link)).toMatchObject({ maker: 'Tyler', access: 'read', here: [], needsConfirm: true });
    expect(await parsa.redeem(link)).toEqual({ linked: ['Tyler', 'A2'], access: 'read' });

    expect(parsa.listed()).toEqual(['A2', 'B2', 'Tyler']);
    expect(await net.reaches(parsa, tyler)).toBe(true);
    expect(await net.reaches(parsa, a2)).toBe(true);
    expect(parsa.config().client.computers.filter(isWatchedComputer).map((computer) => computer.label).sort()).toEqual(['A2', 'Tyler']);

    // The sharer's side gained no route and no token to the reader's computers, and the older A3 handed out nothing.
    expect([tyler.listed(), a2.listed(), a3.listed(), b2.listed()]).toEqual([['A2', 'A3'], before.a2, before.a3, before.b2]);
    expect([parsa.config().host.clients, b2.config().host.clients]).toEqual([before.bClients, before.b2Clients]);
    expect(a3.config().host.clients.some((client) => client.label === 'Parsa')).toBe(false);
    for (const computer of [tyler, a2]) {
      expect(computer.config().host.clients.filter((client) => client.label === 'Parsa')).toEqual([expect.objectContaining({ kind: 'computer', access: 'read' })]);
    }
  });

  it('can mint, save or grant nothing on the computers it watches', async () => {
    const { net, tyler, parsa, b2 } = await shared();
    await parsa.redeem(await tyler.link('10m', 'read'));
    for (const channel of ['relay:client:mint-link', 'relay:client:save-link', 'relay:client:grant-phone', 'relay:client:grant-computer', 'relay:client:grant-read', 'relay:client:read-devices', 'relay:client:read-devices-changed', 'relay:client:forget-computer', 'relay:client:preview-address']) {
      await expect(net.callAs(parsa, tyler, channel, { peer: { ...b2.info }, token: 'x', label: 'Phone', computerId: b2.info.id }), channel).rejects.toMatchObject({ code: 'ERR_READ_ONLY_ACCESS' });
    }
    // A later full link with someone else doesn't bring the shared computer along.
    const other = net.add('Other', 'otherotherother0');
    expect(await other.preview(await parsa.link())).toMatchObject({ makerGroup: ['Parsa', 'B2'] });
    await other.redeem(await parsa.link());
    expect(other.listed()).toEqual(['B2', 'Parsa']);
  });

  it('loses every computer it watches when the owner removes it', async () => {
    const { net, tyler, a2, parsa } = await shared();
    await parsa.redeem(await tyler.link('10m', 'read'));
    const record = tyler.config().host.clients.find((client) => client.access === 'read');
    const onA2 = a2.config().host.clients.find((client) => client.access === 'read');

    const result = await tyler.registry.invoke('relay:remove-phone-everywhere', [{ clientId: record?.id }]);

    expect(result).toEqual({ removed: ['Tyler', 'A2'], notReached: [] });
    expect(await net.reaches(parsa, tyler)).toBe(false);
    expect(await net.reaches(parsa, a2)).toBe(false);
    // Beside the links' own renewals, which replace computers' tokens.
    expect([devicesIn(tyler.disconnected, tyler), devicesIn(a2.disconnected, a2)]).toEqual([[record?.id], [onA2?.id]]);

    // After Parsa's computer connected to each and saved the routes they report.
    parsa.seed(parsa.config().client.computers.map((computer) => {
      const via = computer.routes.find((route) => route.kind === 'relay');
      const relayId = via?.relay?.computerId;
      const from = [tyler, a2].find((candidate) => candidate.info.id === relayId);
      return via && from ? applyRoutesReport([computer], computer.id, via, { machineId: computer.machineId ?? `${from.name}-install`, name: from.name, relay: { id: from.info.id, address: from.info.address, fingerprint: from.info.fingerprint, local: [] } }).computers[0] : computer;
    }));
    // Shared again later, its saved computers work again, the linked one too.
    await parsa.redeem(await tyler.link('10m', 'read'));
    expect(await net.reaches(parsa, tyler)).toBe(true);
    expect(await net.reaches(parsa, a2)).toBe(true);
  });

  it('refuses a computer that already has full access, leaving the link for another', async () => {
    const { net, tyler, a2, b2 } = await shared();
    const link = await tyler.link('10m', 'read');
    await expect(a2.redeem(link)).rejects.toMatchObject({ code: 'ERR_LINK_ALREADY_FULL' });
    // Or full access to a computer the link shares with it, whose token its owner may have revoked.
    const other = net.add('Other', 'otherotherother0');
    await other.redeem(await a2.link());
    await expect(other.redeem(link)).rejects.toMatchObject({ code: 'ERR_LINK_ALREADY_FULL' });
    expect(await net.reaches(tyler, a2)).toBe(true);
    expect(await b2.redeem(link)).toMatchObject({ access: 'read' });
  });

  it('cannot remove a full-access device by claiming its id', async () => {
    const { net, tyler, a2 } = await shared();
    const own = await tyler.pairPhone(await tyler.link(), 'owner-phone');
    const claimed = await tyler.pairPhone(await tyler.link('10m', 'read'), 'owner-phone');
    expect([own, claimed]).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true, token: expect.stringMatching(/^pane_read_/u) })]);
    const phones = () => tyler.config().host.clients.filter((client) => client.phoneId === 'owner-phone').map((client) => client.access ?? 'full');
    expect(phones()).toEqual(['full', 'read']);

    const read = tyler.config().host.clients.find((client) => client.access === 'read');
    await tyler.registry.invoke('relay:remove-phone-everywhere', [{ clientId: read?.id }]);
    expect(phones()).toEqual(['full']);
    expect(a2.config().host.clients.filter((client) => client.phoneId === 'owner-phone').map((client) => client.access ?? 'full')).toEqual(['full']);
    expect(await net.reaches(tyler, a2)).toBe(true);
  });

  it('gives a read-only phone read-only tokens, also when it refreshes its computers', async () => {
    const { tyler, a2, a3 } = await shared();
    const paired = await tyler.pairPhone(await tyler.link('10m', 'read'), 'reader-phone');
    expect(paired).toMatchObject({ ok: true, token: expect.stringMatching(/^pane_read_/u) });
    const phones = (computer: Computer) => computer.config().host.clients.filter((client) => client.phoneId === 'reader-phone').map((client) => client.access);
    expect([phones(tyler), phones(a2), phones(a3)]).toEqual([['read'], ['read'], []]);

    const reader = tyler.config().host.clients.find((client) => client.phoneId === 'reader-phone');
    const refreshed = await tyler.registry.invokeRemote('relay:client:computers', [{ known: [] }, { clientId: reader?.id }]);
    expect(refreshed).toEqual([expect.objectContaining({ computer: expect.objectContaining({ name: 'A2' }) })]);
    expect([phones(a2), phones(a3)]).toEqual([['read'], []]);
  });

  it('takes nothing from an older computer that offers a token and its group', async () => {
    const { tyler, parsa } = await shared();
    const link = await tyler.link('10m', 'read');
    const result = await tyler.route.exchange({
      secret: new URLSearchParams(new URL(link).hash.slice(1)).get('s') ?? '',
      label: 'Parsa', source: '192.168.1.20', known: [],
      computer: { computer: { ...parsa.info }, token: 'a token for Tyler to call Parsa' },
    });
    expect(result).toMatchObject({ ok: true, token: expect.stringMatching(/^pane_read_/u) });
    expect(tyler.listed()).toEqual(['A2', 'A3']);
    expect(tyler.config().host.clients.filter((client) => client.label === 'Parsa')).toEqual([expect.objectContaining({ access: 'read' })]);
  });

  /** Parsa's phone, paired Read only with Tyler, holding what the app saves. */
  async function sharedPhone() {
    const net = await shared();
    const paired = await net.tyler.pairPhone(await net.tyler.link('10m', 'read'), 'reader-phone');
    if (!paired.ok) throw new Error(paired.message);
    const tyler = relayProfile({ computer: { ...net.tyler.info }, token: paired.token });
    const saved = [tyler, ...(paired.linked ?? []).map((grant) => relayProfile(grant, { name: 'Tyler', id: net.tyler.info.id }))];
    const client = net.net.phone();
    const works = async (profile: RelayConnectionProfile) => client(profile).invoke('relay:client:computer').then(() => true, () => false);
    return { ...net, saved, client, works, onTyler: saved[0], onA2: saved[1] };
  }

  it('keeps every computer working when a phone opens any of them, in any order, and after one is renamed', async () => {
    const { saved, client, works, onTyler, onA2, tyler, a2 } = await sharedPhone();
    let profiles = saved;
    for (const opened of [onA2, onTyler, onA2, { ...onTyler, label: 'Tyler, renamed' }]) {
      profiles = withNewProfiles(profiles, await fetchNewRelayProfiles(client(opened), opened, profiles));
      for (const profile of profiles) expect(await works(profile), `${profile.label} after opening ${opened.label}`).toBe(true);
    }
    for (const computer of [tyler, a2]) expect(computer.config().host.clients.filter((record) => record.phoneId === 'reader-phone')).toHaveLength(1);
  });

  it('stays removed: a linked computer that slept through it drops the token when it wakes, and can win none back meanwhile', async () => {
    const { tyler, a2, client, works, onTyler, onA2 } = await sharedPhone();
    a2.asleep = true;
    const record = tyler.config().host.clients.find((saved) => saved.access === 'read');
    // However it is removed: the row's own Remove, or the plain one, which only drops the record here.
    expect(await tyler.registry.invoke('relay:remove-phone-everywhere', [{ clientId: record?.id }])).toEqual({ removed: ['Tyler'], notReached: ['A2'] });

    a2.asleep = false;
    expect(await fetchNewRelayProfiles(client(onA2), onA2, [])).toEqual([]);
    expect(await works(onTyler)).toBe(false);
    expect(tyler.config().host.clients.some((saved) => saved.access === 'read')).toBe(false);
    // Only a token handed out before the question is asked is dropped, so it must be from an earlier millisecond.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await a2.links.followReadDevices();
    expect(await works(onA2)).toBe(false);
  });

  it('drops a linked computer\'s tokens for a device however it was removed, and keeps those it shares itself', async () => {
    const { tyler, a2, works, onA2 } = await sharedPhone();
    const own = await a2.pairPhone(await a2.link('10m', 'read'), 'other-phone');
    await tyler.links.dropClient(tyler.config().host.clients.find((saved) => saved.access === 'read')?.id ?? '');
    await tyler.links.tellReadDevices();
    expect(await works(onA2)).toBe(false);
    expect(own.ok && a2.config().host.clients.some((saved) => saved.id === own.client.id)).toBe(true);
  });

  it('refuses a link whose computer changes its level after the person agreed, and gives nothing', async () => {
    const { tyler, parsa, before } = await shared();
    const link = await tyler.link('10m', 'full');
    const preview = tyler.route.preview;
    // A changed Pane: Read only on the screen, full when it counts.
    let asked = 0;
    tyler.route.preview = async (request) => {
      const answer = await preview(request);
      asked += 1;
      return answer.ok && asked === 1 ? { ...answer, access: 'read' } : answer;
    };
    expect(await parsa.preview(link)).toMatchObject({ access: 'read' });
    await expect(parsa.redeem(link, 'read')).rejects.toMatchObject({ code: 'ERR_LINK_LEVEL_CHANGED' });
    expect([parsa.listed(), parsa.config().host.clients]).toEqual([['B2'], before.bClients]);

    // Or Read only to every preview, and a full token at the end.
    tyler.route.preview = async (request) => {
      const answer = await preview(request);
      return answer.ok ? { ...answer, access: 'read' } : answer;
    };
    const exchange = tyler.route.exchange;
    tyler.route.exchange = async (request) => exchange({ ...request, computer: { computer: { ...parsa.info }, token: 'parsa-gives-none' } });
    await expect(parsa.redeem(link, 'read')).rejects.toMatchObject({ code: 'ERR_LINK_LEVEL_CHANGED' });
    expect([parsa.listed(), parsa.config().host.clients]).toEqual([['B2'], before.bClients]);
  });

  it('passes on no token of another level from a changed linked computer', async () => {
    const { tyler, a2 } = await shared();
    const grantRead = a2.links.grantRead.bind(a2.links);
    a2.links.grantRead = async (device, caller) => ({ token: (await grantRead(device, caller)).token.replace('pane_read_', '') });
    const paired = await tyler.pairPhone(await tyler.link('10m', 'read'), 'reader-phone');
    expect(paired).toMatchObject({ ok: true, linked: [] });
  });

  it('lets a phone and browser keep nothing from an exchange that is not the Read only they agreed to', async () => {
    const { tyler } = await shared();
    const answer = (token: string) => async () => new Response(JSON.stringify({ ok: true, token, clientId: 'c', computer: tyler.info, linked: [] }));
    const scanned = { computerId: tyler.info.id, domain: DOMAIN, name: 'Tyler' };
    const request = { secret: 's', label: 'Phone' };
    await expect(exchangeRelayPairing(answer('full-token'), scanned, request, { watching: true })).rejects.toMatchObject({ code: 'ERR_PAIRING_LEVEL_CHANGED' });
    expect(await exchangeRelayPairing(answer('pane_read_x'), scanned, request, { watching: true })).toEqual([expect.objectContaining({ token: 'pane_read_x' })]);
  });

  it('forgets a watched computer whole: its Tailscale route never stays as full access', async () => {
    const { parsa, tyler } = await shared();
    await parsa.redeem(await tyler.link('10m', 'read'));
    parsa.seed(parsa.config().client.computers.map((computer) => (computer.label !== 'Tyler' ? computer : {
      ...computer,
      routes: [...computer.routes, { id: 'tailscale:https://tyler.ts.net:8443', kind: 'tailscale', source: 'found', baseUrl: 'https://tyler.ts.net:8443', token: computer.routes[0].token, tailnetMachine: 'tyler', tailnetDomain: 'ts.net' }],
    })));
    await parsa.registry.invoke('relay:unlink-computer-everywhere', [{ computerId: tyler.info.id }]);
    expect(parsa.listed()).not.toContain('Tyler');
  });

  it('removes a device at the computer that shares it, from any computer it was handed on to, or says it could not', async () => {
    const { tyler, a2, works, onTyler, onA2 } = await sharedPhone();
    const onHere = () => a2.config().host.clients.find((saved) => saved.access === 'read');
    tyler.asleep = true;
    await expect(a2.registry.invoke('relay:remove-phone-everywhere', [{ clientId: onHere()?.id }])).rejects.toMatchObject({ code: 'ERR_READ_ONLY_SHARER_UNREACHABLE' });
    expect(onHere()).toBeDefined();

    tyler.asleep = false;
    expect(await a2.registry.invoke('relay:remove-phone-everywhere', [{ clientId: onHere()?.id }])).toEqual({ removed: ['Tyler', 'A2'], notReached: [] });
    expect([await works(onTyler), await works(onA2)]).toEqual([false, false]);
  });

  it('takes back a token that was on its way when the device was removed', async () => {
    const { tyler, a2, client, works, onTyler } = await sharedPhone();
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    a2.beforeAnswer = async (channel) => { if (channel === 'relay:client:grant-read') await held; };
    const asked = client(onTyler).invoke('relay:client:computers', [{ known: [] }]);
    await Promise.resolve();
    await tyler.links.dropClient(tyler.config().host.clients.find((saved) => saved.access === 'read')?.id ?? '');
    release();

    expect(await asked).toEqual([]);
    await vi.waitFor(() => expect(a2.config().host.clients.some((saved) => saved.access === 'read')).toBe(false));
    expect(await works(onTyler)).toBe(false);
  });

  it('keeps a device\'s own read-only pairing beside another computer\'s hand-out', async () => {
    const { tyler, a2, client, works, onTyler } = await sharedPhone();
    const direct = await a2.pairPhone(await a2.link('10m', 'read'), 'reader-phone');
    if (!direct.ok) throw new Error(direct.message);
    const own = relayProfile({ computer: { ...a2.info }, token: direct.token });
    await fetchNewRelayProfiles(client(onTyler), onTyler, []);
    expect(await works(own)).toBe(true);
    // Both refresh each other's way, and neither loses its own.
    await Promise.all([tyler.links.tellReadDevices(), a2.links.tellReadDevices()]);
    expect([await works(own), await works(onTyler)]).toEqual([true, true]);
  });

  it('leaves full access as it is: a read-only link never joins a computer reached another way, and an upgrade keeps none of the old routes', async () => {
    const { parsa, tyler } = await shared();
    const tailnet: RemoteComputer = { id: 'tailnet-tyler', label: 'tyler', machineId: 'tylertylertyler0-install', routes: [{ id: 'tailscale:https://tyler.ts.net:8443', kind: 'tailscale', source: 'found', baseUrl: 'https://tyler.ts.net:8443', token: '', tailnetMachine: 'tyler', tailnetDomain: 'ts.net' }] };
    parsa.seed([...parsa.config().client.computers, tailnet]);
    await parsa.redeem(await tyler.link('10m', 'read'));
    expect(parsa.config().client.computers.find((computer) => computer.id === 'tailnet-tyler')).toEqual(tailnet);

    parsa.seed(parsa.config().client.computers.filter((computer) => computer.id !== 'tailnet-tyler'));
    expect(await parsa.redeem(await tyler.link())).toEqual({ linked: ['Tyler', 'A2', 'A3'] });
    expect(parsa.config().client.computers.filter(isWatchedComputer)).toEqual([]);
  });

  it('lets a link change no computer watched through someone else', async () => {
    const { net, parsa, tyler, a2 } = await shared();
    await parsa.redeem(await tyler.link('10m', 'read'));
    const mallory = net.add('Mallory', 'mallorymallory00');
    const exchange = mallory.route.exchange;
    mallory.route.exchange = async (request) => {
      const result = await exchange(request);
      return result.ok ? { ...result, linked: [{ computer: { ...a2.info, name: 'Mallory’s' }, token: 'pane_read_bogus' }] } : result;
    };
    await parsa.redeem(await mallory.link('10m', 'read'));
    expect(await net.reaches(parsa, a2)).toBe(true);
    expect(parsa.listed()).toContain('A2');
  });
});

describe.each([['a Pane from before signed requests', false], ['Panes that sign', true]])('a computer named by another caller, on %s', (_panes, signs) => {
  /**
   * What a caller gets asking for a token in another computer's name. A Pane from before signed requests refuses
   * it; one that signs hands out a token that opens nothing, since the named computer asks for its own with its key.
   */
  async function getsNothing(answer: Promise<PaneCommandValue>, on: Computer, older = refused, signing?: { code: string }) {
    const got = await answer.then((value) => ({ value }), (error: Error) => ({ error }));
    if (!signs || signing) {
      expect('error' in got ? got.error : got.value).toMatchObject(signs && signing ? signing : older);
      return;
    }
    expect(got).toHaveProperty('value');
    if ('value' in got) expect(accepts(on, tokenIn(got.value))).toBe(false);
  }

  it.each(['relay:client:grant-computer', 'relay:client:mint-link'])('refuses a token in a linked computer\'s name: %s', async (channel) => {
    const { net, host, x, y } = await trio({ signs });
    const before = clientsFor(host, x);
    await getsNothing(net.callAs(y, host, channel, { peer: { ...x.info } }), host);
    expect(clientsFor(host, x)).toEqual(before);
    expect(devicesIn(host.disconnected, host)).toEqual([]);
    expect(await net.reaches(x, host)).toBe(true);
  });

  it.each(['relay:client:grant-computer', 'relay:client:mint-link'])('refuses it with no route saved to that computer either: %s', async (channel) => {
    const { net, host, x, y } = await trio({ signs });
    host.seed(host.config().client.computers.filter((computer) => computer.label !== 'X'));
    await getsNothing(net.callAs(y, host, channel, { peer: { ...x.info } }), host);
    expect(await net.reaches(x, host)).toBe(true);
  });

  it('leaves no working token after the computer that asked is unlinked', async () => {
    const { net, host, x, y } = await trio({ signs });
    const tokens = entriesFor(y, host).flatMap((computer) => computer.routes.map((route) => route.token));
    for (const channel of ['relay:client:grant-computer', 'relay:client:mint-link']) {
      const answer = await net.callAs(y, host, channel, { peer: { ...x.info } }).catch(() => null);
      if (answer) tokens.push(decodeBoundary(answer, boundary.object({ token: boundary.string })).token);
    }
    await host.registry.invoke('relay:unlink-computer-everywhere', [{ computerId: y.info.id }]);
    for (const token of tokens) expect(authenticateRemoteDaemonBearerToken(`Bearer ${token}`, host.config().host.clients).ok).toBe(false);
    expect(await net.reaches(x, host)).toBe(true);
  });

  it.each(['relay:client:grant-computer', 'relay:client:mint-link'])('refuses a token in the name of a computer this one calls but has no record of: %s', async (channel) => {
    const { net, host, x, y } = await trio({ signs });
    const entries = host.config().client.computers;
    await host.links.dropClient(clientsFor(host, x)[0].id);
    host.seed(entries);
    await getsNothing(net.callAs(y, host, channel, { peer: { ...x.info } }), host);
    // Signing, X is introduced by Y: linked here with a record whose token nobody has, so X asks for its own.
    expect(clientsFor(host, x).map((client) => client.proof)).toEqual(signs ? ['key'] : []);
    expect(await net.reaches(host, x)).toBe(true);
  });

  it('keeps the working link when another computer offers one', async () => {
    const { net, host, x, y } = await trio({ signs });
    await net.callAs(y, host, 'relay:client:save-link', { peer: { ...x.info }, token: 'bogus' });
    expect(await net.reaches(host, x)).toBe(true);
  });

  it('takes no route that does not work to a computer linked one way, so it can\'t be used to ask in its name', async () => {
    const { net, host, x, y } = await trio({ signs });
    host.seed(host.config().client.computers.filter((computer) => computer.label !== 'X'));
    // Signing, X confirms it with its key: the offered token goes unused.
    await (signs ? expect(net.callAs(y, host, 'relay:client:save-link', { peer: { ...x.info }, token: 'bogus' })).resolves.toBeNull() : expect(net.callAs(y, host, 'relay:client:save-link', { peer: { ...x.info }, token: 'bogus' })).rejects.toMatchObject(unconfirmed));
    await getsNothing(net.callAs(y, host, 'relay:client:grant-computer', { peer: { ...x.info } }), host);
    expect(await net.reaches(x, host)).toBe(true);
  });

  it('asks over every saved route, so an old entry beside the working one changes nothing', async () => {
    const { net, host, x, y } = await trio({ signs });
    const [entry] = entriesFor(host, x);
    const old = { ...entry, id: 'old-x', machineId: 'old-install', routes: entry.routes.map((route) => ({ ...route, token: 'old' })) };
    host.seed([old, ...host.config().client.computers]);
    await getsNothing(net.callAs(y, host, 'relay:client:grant-computer', { peer: { ...x.info } }), host);
    expect(await net.reaches(x, host)).toBe(true);
  });

  it('refuses a code redeemed in a linked computer\'s name, and leaves it for another', async () => {
    const { net, host, x } = await trio({ signs });
    const link = await host.link();
    expect(await exchangeAs(host, link, x.info, 'bogus')).toMatchObject({ ok: false, status: 409, ...refused });
    expect([await net.reaches(x, host), await net.reaches(host, x)]).toEqual([true, true]);
    const z = net.add('Z', 'z');
    await z.redeem(link);
    expect(await net.reaches(z, host)).toBe(true);
  });

  it('keeps a linked computer when a link\'s maker names it', async () => {
    const { net, host, x } = await trio({ signs });
    const maker = net.add('Maker', 'maker');
    const { exchange } = maker.route;
    maker.route.exchange = async (request) => {
      const result = await exchange(request);
      return result.ok ? { ...result, linked: [{ computer: x.info, token: 'bogus' }] } : result;
    };
    // Signing, X is linked through the maker only if X itself asks with its key: as it is linked already, it stays as it was.
    expect(await host.redeem(await maker.link())).toEqual({ linked: signs ? ['Maker', 'X'] : ['Maker'] });
    expect([await net.reaches(x, host), await net.reaches(host, x)]).toEqual([true, true]);
  });

  it('refuses while the named computer is asleep', async () => {
    const { net, host, x, y } = await trio({ signs });
    x.asleep = true;
    const link = await host.link();
    // Signing, X's record here has proved its key, so the handed-out token opens nothing whether X answers or not.
    await getsNothing(net.callAs(y, host, 'relay:client:grant-computer', { peer: { ...x.info } }), host);
    await expect(net.callAs(y, host, 'relay:client:save-link', { peer: { ...x.info }, token: 'bogus' })).rejects.toMatchObject(refused);
    expect(await exchangeAs(host, link, x.info, 'bogus')).toMatchObject({ ok: false, ...refused });
    x.asleep = false;
    expect([await net.reaches(x, host), await net.reaches(host, x)]).toEqual([true, true]);
  });

  it('treats any other refusal as no answer', async () => {
    const { net, host, x, y } = await trio({ signs });
    x.refusesWith = 'ERR_READ_ONLY_ACCESS';
    const before = clientsFor(host, x);
    await getsNothing(net.callAs(y, host, 'relay:client:grant-computer', { peer: { ...x.info } }), host);
    expect(clientsFor(host, x)).toEqual(before);
  });

  // Signing, nobody waits: X's record here proved its key, so what Y gets opens nothing without asking X.
  it.skipIf(signs)('stops waiting for a computer that never answers after 8 seconds, and calls it once for many askers', async () => {
    const { net, host, x, y } = await trio({ signs });
    let calls = 0;
    x.beforeAnswer = () => { calls += 1; return new Promise(() => undefined); };
    vi.useFakeTimers();
    try {
      const answers: Array<string | null> = [];
      const ask = () => void net.callAs(y, host, 'relay:client:grant-computer', { peer: { ...x.info } }).then(() => answers.push('handed out'), (error: RemoteRequestError) => answers.push(error.code));
      for (let n = 0; n < 20; n += 1) ask();
      await vi.advanceTimersByTimeAsync(7_900);
      expect(answers).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      expect(answers).toEqual(Array.from({ length: 20 }, () => refused.code));
      ask();
      await vi.advanceTimersByTimeAsync(8_100);
      expect(answers.slice(20)).toEqual([refused.code]);
    } finally {
      vi.useRealTimers();
    }
    expect(calls).toBe(1);
  });

  it('keeps a phone\'s own pairing', async () => {
    const { net, host, y } = await trio({ signs });
    await host.pairPhone(await host.link(), 'phone-1');
    const own = host.config().host.clients.find((client) => client.phoneId === 'phone-1');
    await net.callAs(y, host, 'relay:client:grant-phone', { label: 'Phone', phoneId: 'phone-1' });
    await net.callAs(y, host, 'relay:client:grant-phone', { label: 'Phone', phoneId: 'phone-1' });
    const records = host.config().host.clients.filter((client) => client.phoneId === 'phone-1');
    expect(records).toContainEqual(own);
    // A second hand-out by the same computer replaces its first.
    expect(records).toHaveLength(2);
    expect(host.disconnected).not.toContain(own?.id);
  });

  it('puts no token in a refusal or a log', async () => {
    const { net, host, x, y } = await trio({ signs });
    const said: string[] = [];
    const secret = 'offered-secret-token';
    await net.callAs(y, host, 'relay:client:grant-computer', { peer: { ...x.info } }).catch((error: Error) => said.push(error.message));
    const answer = await exchangeAs(host, await host.link(), x.info, secret);
    const tokens = [secret, ...host.config().client.computers.flatMap((computer) => computer.routes.map((route) => route.token))];
    // Signing, the hand-out is a token that opens nothing, not a refusal.
    expect(said).toHaveLength(signs ? 0 : 1);
    for (const text of [...said, JSON.stringify(answer), ...host.logs]) for (const token of tokens) expect(text).not.toContain(token);
  });
});

describe.each([['a Pane from before signed requests', false], ['Panes that sign', true]])('a route another caller offers, on %s', (_panes, signs) => {
  /** A Pane from before signed requests saves an offered route only when the computer accepts its token; one that signs ignores it and asks the computer for its own token, with its key, which only a computer that links with this one gives. */
  const savedByKey = (answer: Promise<PaneCommandValue>) => (signs ? expect(answer).resolves.toBeNull() : expect(answer).rejects.toMatchObject(unconfirmed));

  const channels = ['relay:client:grant-computer', 'relay:client:mint-link'];

  it.each(channels)('is saved only when the computer accepts its token, so nothing the caller made outlives it: %s', async (channel) => {
    const { net, host, x, y } = await trio({ signs });
    await net.callAs(y, host, 'relay:client:forget-computer', { computerId: x.info.id });
    const token = tokenIn(await net.callAs(y, host, channel, { peer: { ...x.info } }));
    await savedByKey(net.callAs(y, host, 'relay:client:save-link', { peer: { ...x.info }, token: 'bogus' }));
    await host.registry.invoke('relay:unlink-computer-everywhere', [{ computerId: y.info.id }]);
    expect(accepts(host, token)).toBe(false);
    // Signing, X confirmed the link itself, so it stays; nothing Y made opens anything.
    expect(host.listed()).toEqual(signs ? ['X'] : []);
  });

  it.each(channels)('is refused for a computer the caller is not linked with: %s', async (channel) => {
    const { net, host, x, y } = await trio({ signs });
    await x.links.dropClient(clientsFor(x, y)[0].id);
    await y.links.dropClient(clientsFor(y, x)[0].id);
    await net.callAs(y, host, 'relay:client:forget-computer', { computerId: x.info.id });
    const token = tokenIn(await net.callAs(y, host, channel, { peer: { ...x.info } }));
    await savedByKey(net.callAs(y, host, 'relay:client:save-link', { peer: { ...x.info }, token: 'bogus' }));
    await host.registry.invoke('relay:unlink-computer-everywhere', [{ computerId: y.info.id }]);
    expect(accepts(host, token)).toBe(false);
  });

  it.each(channels)('is refused for a computer never linked here: %s', async (channel) => {
    const { net, host, y } = await trio({ signs });
    const z = net.add('Z', 'z');
    await expect(net.callAs(y, host, 'relay:client:save-link', { peer: { ...z.info }, token: 'bogus' })).rejects.toMatchObject(unconfirmed);
    expect(host.listed()).toEqual(['X', 'Y']);
    const token = tokenIn(await net.callAs(y, host, channel, { peer: { ...z.info } }));
    await host.registry.invoke('relay:unlink-computer-everywhere', [{ computerId: y.info.id }]);
    expect(accepts(host, token)).toBe(false);
  });

  it('takes the place of a dead one only when the computer accepts it', async () => {
    const { net, host, x, y } = await trio({ signs });
    await x.links.dropClient(clientsFor(x, host)[0].id);
    const before = host.config().client.computers;
    await expect(net.callAs(y, host, 'relay:client:save-link', { peer: { ...x.info }, token: 'bogus' })).rejects.toMatchObject(unconfirmed);
    expect(host.config().client.computers).toEqual(before);
    await net.callAs(y, host, 'relay:client:save-link', { peer: { ...x.info }, token: (await x.links.mintFor(host.info)).token });
    expect(await net.reaches(host, x)).toBe(true);
  });

  it('is never a read-only one, which is no proof of a link either', async () => {
    const { net, host, x, y } = await trio({ signs });
    const read = tokenIn(await net.callAs(y, x, 'relay:client:grant-read', { peer: { ...host.info } }));
    host.seed(host.config().client.computers.filter((computer) => computer.label !== 'X'));
    await savedByKey(net.callAs(y, host, 'relay:client:save-link', { peer: { ...x.info }, token: read }));
    // Signing, the save above linked X by its key, so a code in X's name is refused as X is linked.
    expect(await exchangeAs(host, await host.link(), x.info, read)).toMatchObject({ ok: false, ...refused });
    expect(await net.reaches(x, host)).toBe(true);
  });

  // Signing, no offered token is asked about: the computer is asked for this one's own token at its own address, pinned to its key, as 'a computer named by another caller' and linkSigning.test.ts check.
  it.skipIf(signs)('does not count when another computer answers, and is asked about one token at a time', async () => {
    const { net, host, x, y } = await trio({ signs });
    host.seed(host.config().client.computers.filter((computer) => computer.label !== 'X'));
    const own = (await x.links.mintFor(host.info)).token;
    const { id } = x.info;
    x.info.id = y.info.id;
    await expect(net.callAs(y, host, 'relay:client:save-link', { peer: { ...x.info, id }, token: own })).rejects.toMatchObject(unconfirmed);
    x.info.id = id;

    let calls = 0;
    let release = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    x.beforeAnswer = () => { calls += 1; return released; };
    const asked = ['one', 'two', 'three'].map((token) => net.callAs(y, host, 'relay:client:save-link', { peer: { ...x.info }, token }).catch((error: RemoteRequestError) => error.code));
    await vi.waitFor(() => expect(calls).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    expect(await Promise.all(asked)).toEqual(Array.from({ length: 3 }, () => unconfirmed.code));
    expect(calls).toBe(1);
  });

  it('leaves a phone to try again when the computer can\'t answer, and links the two when it can', async () => {
    const net = network({ signs });
    const host = net.add('Host', 'host');
    const x = net.add('X', 'x');
    const tokens = [];
    for (const computer of [host, x]) {
      const paired = await computer.pairPhone(await computer.link(), 'phone-1');
      if (!paired.ok) throw new Error(paired.message);
      tokens.push(paired.token);
    }
    const [onHost, onX] = [host, x].map((computer, index) => ({ computer: computer.info, client: net.phone()(relayProfile({ computer: computer.info, token: tokens[index] })) }));
    x.beforeAnswer = async (channel) => { if (channel === 'relay:client:computer') throw new Error('X did not answer'); };
    // Signing, Host asks X for its own token over the renewal route, which answers.
    expect(await linkRelayComputers(onX, [onHost])).toEqual(signs ? [] : [host.info.id]);
    expect(host.listed()).toEqual(signs ? ['X'] : []);
    x.beforeAnswer = undefined;
    expect(await linkRelayComputers(onX, [onHost])).toEqual([]);
    expect([await net.reaches(host, x), await net.reaches(x, host)]).toEqual([true, true]);
  });
});

const GRANT = 'relay:client:grant-computer';
const FORGET = 'relay:client:forget-computer';
const unlink = (on: Computer, who: Computer) => on.registry.invoke('relay:unlink-computer-everywhere', [{ computerId: who.info.id }]);
/**
 * Y, with Host, has a token on Host under X's name; X and Y don't know each other. On Panes that sign, the
 * token opens nothing from the start: X is introduced and asks for its own.
 */
async function standIn(signs: boolean) {
  const all = await trio({ signs });
  const { net, host, x, y } = all;
  await x.links.dropClient(clientsFor(x, y)[0].id);
  await y.links.dropClient(clientsFor(y, x)[0].id);
  await net.callAs(y, host, FORGET, { computerId: x.info.id });
  const token = tokenIn(await net.callAs(y, host, GRANT, { peer: { ...x.info } }));
  expect(accepts(host, token)).toBe(!signs);
  return { ...all, token };
}

describe.each([['a Pane from before signed requests', false], ['Panes that sign', true]])('what a device made here goes with it, on %s', (_panes, signs) => {
  it('after it renewed its own record', async () => {
    const { net, host, y, token } = await standIn(signs);
    y.refusesWith = 'ERR_REMOTE_DAEMON_AUTH_INVALID';
    const own = tokenIn(await net.callAs(y, host, GRANT, { peer: { ...y.info } }));
    y.refusesWith = undefined;
    // Signing, neither opens anything from the start: Y's own token is the one it asks for with its key.
    expect([accepts(host, own), accepts(host, token)]).toEqual([!signs, !signs]);
    await unlink(host, y);
    expect([accepts(host, own), accepts(host, token)]).toEqual([false, false]);
  });

  it.each([['itself', false], ['a phone it added', true]])('with the phone that linked it, after it renewed its own record through %s', async (_through, byPhone) => {
    const net = network({ signs });
    const host = net.add('Host', 'host');
    const y = net.add('Y', 'y');
    await host.pairPhone(await host.link(), 'owner-phone');
    const phone = host.config().host.clients[0].id;
    const { token } = await host.links.mintLink(y.info, phone);
    await host.links.saveLink(y.info, (await y.links.mintFor(host.info)).token, phone);
    await y.links.saveComputer({ computer: host.info, token });
    const added = byPhone ? tokenIn(await net.callAs(y, host, 'relay:client:grant-phone', { label: 'Phone', phoneId: 'p' })) : token;
    y.refusesWith = 'ERR_REMOTE_DAEMON_AUTH_INVALID';
    const asking = net.phone()(relayProfile({ computer: host.info, token: added })).invoke(byPhone ? 'relay:client:mint-link' : GRANT, [{ peer: y.info }]);
    // Signing, the token the phone made for Y opens nothing, so it renews nothing; one through a phone Y added is a token that opens nothing.
    const renewed = signs && !byPhone ? await asking.then(() => 'answered', () => null) : decodeBoundary(await asking, boundary.object({ token: boundary.string })).token;
    if (renewed !== null) expect(accepts(host, renewed)).toBe(!signs);
    await host.links.removePhoneEverywhere(phone);
    if (renewed !== null) expect(accepts(host, renewed)).toBe(false);
    expect(host.config().host.clients).toEqual([]);
  });

  it.each([['with no list of what stays', false], ['with a list naming it', true]])('when it forgets itself first, on being told, %s', async (_how, naming) => {
    const { net, host, x, y, token } = await standIn(signs);
    let told = false;
    y.beforeAnswer = async (channel) => {
      if (channel !== FORGET || told) return;
      told = true;
      await net.callAs(y, host, FORGET, naming ? { computerId: y.info.id, keep: [x.info.id] } : { computerId: y.info.id });
    };
    await unlink(host, y);
    expect(told).toBe(true);
    expect(accepts(host, token)).toBe(false);
  });

  it('after the phone token it used was handed out again, or paired here itself', async () => {
    for (const again of ['handed out', 'paired']) {
      const { net, host, x, y } = await trio({ signs });
      await net.callAs(y, host, FORGET, { computerId: x.info.id });
      // Signing, Y vouches only for phones it has.
      if (signs) await y.pairPhone(await y.link(), 'p');
      const phone = tokenIn(await net.callAs(y, host, 'relay:client:grant-phone', { label: 'Phone', phoneId: 'p' }));
      const token = decodeBoundary(await net.phone()(relayProfile({ computer: host.info, token: phone })).invoke('relay:client:mint-link', [{ peer: x.info }]), boundary.object({ token: boundary.string })).token;
      if (again === 'paired') await host.pairPhone(await host.link(), 'p');
      else await net.callAs(y, host, 'relay:client:grant-phone', { label: 'Phone', phoneId: 'p' });
      await unlink(host, y);
      expect(accepts(host, token), again).toBe(false);
      expect(host.config().host.clients.some((client) => client.phoneId === 'p'), again).toBe(again === 'paired');
    }
  });

  it('though the named computer has a route here that came with no link', async () => {
    const { host, x, y, token } = await standIn(signs);
    host.seed([...host.config().client.computers, {
      id: 'tailnet-x', label: 'X', routes: [{ id: `relay:${x.info.address}`, kind: 'relay', source: 'found', baseUrl: x.info.address, token: 'a saved password', relay: { computerId: x.info.id, fingerprint: x.info.fingerprint } }],
    }]);
    await unlink(host, y);
    expect(accepts(host, token)).toBe(false);
  });

  it('but stays when its maker only hands the same phone its token again', async () => {
    const { net, host, y } = await trio({ signs });
    const z = net.add('Z', 'z');
    if (signs) await y.pairPhone(await y.link(), 'p');
    const phone = tokenIn(await net.callAs(y, host, 'relay:client:grant-phone', { label: 'Phone', phoneId: 'p' }));
    const { token } = decodeBoundary(await net.phone()(relayProfile({ computer: host.info, token: phone })).invoke('relay:client:mint-link', [{ peer: z.info }]), boundary.object({ token: boundary.string }));
    await net.callAs(y, host, 'relay:client:grant-phone', { label: 'Phone', phoneId: 'p' });
    expect(accepts(host, token)).toBe(!signs);
    await unlink(host, y);
    expect(accepts(host, token)).toBe(false);
  });

  it('after another linked computer links the named one back, which it can do only directly', async () => {
    const { net, host, x, y, token } = await standIn(signs);
    const w = net.add('W', 'w');
    await w.redeem(await host.link());
    await w.redeem(await x.link());
    // Signing, X linked with Host by asking for its own token with its key, so it is listed, and stays when Y goes.
    expect(host.listed().includes('X')).toBe(signs);
    await unlink(host, y);
    expect(accepts(host, token)).toBe(false);
    if (!signs) await x.redeem(await host.link());
    expect([await net.reaches(x, host), await net.reaches(host, x)]).toEqual([true, true]);
  });

  it('when the named computer was still listed with a link it no longer knows', async () => {
    const { net, host, x, y } = await trio({ signs });
    turnOff(host, x);
    const [entry] = entriesFor(host, x);
    await x.links.dropClient(clientsFor(x, host)[0].id);
    const token = tokenIn(await net.callAs(y, host, GRANT, { peer: { ...x.info } }));
    // Signing, X is only introduced: the entry and its route stay as they were, and X asks for its own token.
    expect(entriesFor(host, x)).toMatchObject([{ id: entry.id, mineOverride: false, routes: [{ kind: 'relay', token: signs ? entry.routes[0].token : '' }] }]);
    await unlink(host, y);
    expect(accepts(host, token)).toBe(false);
  });

  it.each(['with a code', 'through another computer\'s link'])('with everything its stand-in made, once the named computer links %s', async (how) => {
    const { net, host, x, y, token } = await standIn(signs);
    const asX = net.phone()(relayProfile({ computer: host.info, token }));
    const z = net.add('Z', 'z');
    const schema = boundary.object({ token: boundary.string });
    // Signing, the stand-in's token opens nothing, so it makes nothing.
    if (signs) await expect(asX.invoke('relay:client:grant-phone', [{ label: 'Phone', phoneId: 'q' }])).rejects.toThrow();
    const made = signs ? [] : [
      decodeBoundary(await asX.invoke('relay:client:grant-phone', [{ label: 'Phone', phoneId: 'q' }]), schema).token,
      decodeBoundary(await asX.invoke(GRANT, [{ peer: z.info }]), schema).token,
    ];
    expect(made.map((each) => accepts(host, each))).toEqual(signs ? [] : [true, true]);
    if (how === 'with a code') await x.redeem(await host.link());
    else {
      const maker = net.add('Maker', 'maker');
      await x.redeem(await maker.link());
      await host.redeem(await maker.link());
    }
    expect([await net.reaches(x, host), await net.reaches(host, x)]).toEqual([true, true]);
    await unlink(host, y);
    expect([token, ...made].map((each) => accepts(host, each))).toEqual(signs ? [false] : [false, false, false]);
    expect(await net.reaches(x, host)).toBe(true);
  });

  /** What each command of a caller would change, asked while the write that unlinks the caller waits before it. */
  const asked: Array<[string, (all: Awaited<ReturnType<typeof trio>>, z: Computer) => Promise<JsonObject>]> = [
    [GRANT, async (_all, z) => ({ peer: { ...z.info } })],
    ['relay:client:mint-link', async (_all, z) => ({ peer: { ...z.info } })],
    ['relay:client:save-link', async ({ host }, z) => ({ peer: { ...z.info }, token: (await z.links.mintFor(host.info)).token })],
    ['relay:client:grant-phone', async () => ({ label: 'Phone', phoneId: 'new' })],
    ['relay:client:grant-read', async () => ({ label: 'Phone', phoneId: 'new' })],
    ['relay:client:remove-phone', async () => ({ phoneId: 'own' })],
    [FORGET, async ({ x }) => ({ computerId: x.info.id })],
    ['relay:client:remove-read-device', async () => ({ phoneId: 'reader' })],
    ['relay:client:read-devices-changed', async ({ net, host, y }) => {
      await net.callAs(y, host, 'relay:client:grant-read', { label: 'Phone', phoneId: 'through-y' });
      return { devices: [] };
    }],
  ];
  it.each(asked)('and it changes nothing once it is unlinked: %s', async (channel, requestFor) => {
    const all = await trio({ signs });
    const { net, host, x, y } = all;
    const z = net.add('Z', 'z');
    await host.pairPhone(await host.link(), 'own');
    await host.pairPhone(await host.link('10m', 'read'), 'reader');
    const request = await requestFor(all, z);
    // Its own hand-outs go with it; one of X's would stay.
    await net.callAs(x, host, 'relay:client:grant-read', { label: 'Phone', phoneId: 'through-x' });
    let release = () => {};
    host.heldWrites = new Promise<void>((resolve) => { release = resolve; });
    const unlinking = host.links.dropClient(clientsFor(host, y)[0].id);
    const asking = net.callAs(y, host, channel, request).then(() => 'changed', (error: RemoteRequestError) => error.code);
    await new Promise((resolve) => setTimeout(resolve, 20));
    host.heldWrites = undefined;
    release();
    await unlinking;
    expect(await asking).toBe('ERR_RELAY_CALLER_UNKNOWN');
    expect(host.listed()).toEqual(['X']);
    expect(host.config().host.clients.map((client) => client.phoneId ?? client.label).sort()).toEqual(['X', 'own', 'reader', 'through-x']);
  });

  it('but a computer that stays linked keeps its own link and what it made, however its maker goes', async () => {
    for (const how of ['unlinked', 'unlinked by a Pane that sends no list', 'its record removed here', 'linked again']) {
      const net = network({ signs });
      const [host, y, w, z] = ['Host', 'Y', 'W', 'Z'].map((name) => net.add(name, name.toLowerCase()));
      // Y brought W, and W brought Z.
      await y.redeem(await host.link());
      await w.redeem(await y.link());
      await z.redeem(await w.link());
      const by = (who: Computer) => host.config().host.clients.find((client) => client.id === clientsFor(host, who)[0].mintedBy)?.label;
      expect([by(w), by(z)], how).toEqual(['Y', 'W']);
      // Signing, W vouches only for phones it has.
      if (signs) await w.pairPhone(await w.link(), 'of-w');
      await net.callAs(w, host, 'relay:client:grant-phone', { label: 'Phone', phoneId: 'of-w' });
      if (how === 'unlinked') await unlink(host, y);
      else if (how === 'linked again') await y.redeem(await host.link());
      else if (how === 'its record removed here') await host.links.dropClient(clientsFor(host, y)[0].id);
      else await net.callAs(z, host, FORGET, { computerId: y.info.id });
      expect([await net.reaches(w, host), await net.reaches(z, host), await net.reaches(host, w), await net.reaches(host, z)], how).toEqual([true, true, true, true]);
      expect(host.config().host.clients.some((client) => client.phoneId === 'of-w'), how).toBe(true);
      expect(by(z), how).toBe('W');
      if (how === 'linked again') expect(by(w)).toBe('Y');
      // W made again directly keeps Z and its phone too.
      await w.redeem(await host.link());
      expect([await net.reaches(w, host), await net.reaches(z, host)], how).toEqual([true, true]);
      expect(host.config().host.clients.some((client) => client.phoneId === 'of-w'), how).toBe(true);
    }
  });

  it('and a phone paired again still takes the links it made when it is removed', async () => {
    const net = network({ signs });
    const host = net.add('Host', 'host');
    const x = net.add('X', 'x');
    await host.pairPhone(await host.link(), 'phone-1');
    const phone = host.config().host.clients[0].id;
    const { token } = await host.links.mintLink(x.info, phone);
    await host.links.saveLink(x.info, (await x.links.mintFor(host.info)).token, phone);
    await host.pairPhone(await host.link(), 'phone-1');
    expect(accepts(host, token)).toBe(!signs);
    const again = host.config().host.clients.find((client) => client.phoneId === 'phone-1');
    await host.links.removePhoneEverywhere(again?.id ?? '');
    expect(accepts(host, token)).toBe(false);
    expect(host.listed()).toEqual([]);
  });
});

describe('a one-time code', () => {
  it('is checked before any other computer is asked', async () => {
    const { net, host, x } = await trio();
    let asked = 0;
    x.beforeAnswer = async () => { asked += 1; };
    const wrong = new URL(await host.link());
    wrong.hash = new URLSearchParams({ s: 'wrong', c: host.info.id, n: 'Host' }).toString();
    expect(await exchangeAs(host, wrong.toString(), x.info, 'bogus')).toMatchObject({ ok: false, code: 'ERR_PAIRING_CODE_INVALID' });
    const spent = await host.link();
    await net.add('Z', 'z').redeem(spent);
    asked = 0;
    expect(await exchangeAs(host, spent, x.info, 'bogus')).toMatchObject({ ok: false, code: 'ERR_PAIRING_CODE_USED' });
    expect(asked).toBe(0);
  });

  const tailscale: RemoteComputer = { id: 'ts', label: 'x', machineId: 'x-install', routes: [{ id: 'tailscale:https://x.tail1234.ts.net:42137', kind: 'tailscale', source: 'found', baseUrl: 'https://x.tail1234.ts.net:42137', token: '', tailnetMachine: 'x', tailnetDomain: 'tail1234.ts.net' }] };

  it.each(['removed', 'linked anew'])('is said to be used when its computer is %s after it was, and leaves no token', async (change) => {
    const net = network();
    const host = net.add('Host', 'host');
    const x = net.add('X', 'x');
    host.seed([tailscale]);
    const get = net.tailnet.get.bind(net.tailnet);
    net.tailnet.get = (name) => {
      if (change === 'removed') void host.links.dropClient(clientsFor(host, x)[0].id);
      else host.seed([tailscale, { id: 'anew', label: 'X', routes: [{ id: `relay:${x.info.address}`, kind: 'relay', source: 'link', baseUrl: x.info.address, token: 'anew', relay: { computerId: x.info.id, fingerprint: x.info.fingerprint } }] }]);
      return get(name);
    };
    const link = await host.link();
    const first = await x.redeem(link).then(() => null, (error: PaneError) => error);
    net.tailnet.get = get;
    expect(first).toMatchObject({ code: 'ERR_PAIRING_CODE_USED', next: expect.stringContaining('Copy a new link') });
    await expect(x.redeem(link)).rejects.toMatchObject({ code: 'ERR_PAIRING_CODE_USED' });
    expect(clientsFor(host, x)).toEqual([]);
  });

  it('is answered within the 15 seconds its opener waits, however slow the others are', async () => {
    const { net, host, x, y } = await trio();
    const [entry] = entriesFor(host, x);
    host.seed([...host.config().client.computers.filter((computer) => computer !== entry), { ...entry, machineId: undefined }, tailscale]);
    const link = await host.link();
    const { token } = await x.links.mintFor(host.info);
    vi.useFakeTimers();
    try {
      x.beforeAnswer = () => new Promise((resolve) => { setTimeout(resolve, 7_900); });
      y.beforeAnswer = () => new Promise(() => undefined);
      net.tailnet.set('x.tail1234.ts.net', new Promise(() => undefined));
      let answer: Awaited<ReturnType<PairingRoute['exchange']>> | undefined;
      void exchangeAs(host, link, x.info, token, 'x-install').then((result) => { answer = result; });
      await vi.advanceTimersByTimeAsync(7_800);
      expect(answer).toBeUndefined();
      await vi.advanceTimersByTimeAsync(6_200);
      expect(answer).toMatchObject({ ok: true, linked: [] });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a link that changes while its computer is asked', () => {
  /** Holds X's next answer until `release`. */
  function hold(x: Computer) {
    let release = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    let asked = () => {};
    const reached = new Promise<void>((resolve) => { asked = resolve; });
    x.beforeAnswer = async () => { x.beforeAnswer = undefined; asked(); await released; };
    return { reached, release };
  }
  /** X no longer knows Host's token, as after it lost its settings, so it may be linked again. */
  const forget = (x: Computer, host: Computer) => x.links.dropClient(clientsFor(x, host)[0].id);

  // On Panes that sign, nothing a caller asks for in X's name is saved, so there is nothing to replace: see 'a computer named by another caller, on Panes that sign'.
  it('replaces nothing when another record took its place meanwhile, on a Pane from before signed requests', async () => {
    const { net, host, x, y } = await trio({ signs: false });
    const working = entriesFor(x, host);
    await forget(x, host);
    const { reached, release } = hold(x);
    const asked = net.callAs(y, host, 'relay:client:grant-computer', { peer: { ...x.info } });
    await Promise.race([reached, asked.catch(() => undefined)]);
    const renewed = await host.links.mintFor(x.info);
    x.seed(working.map((computer) => ({ ...computer, routes: computer.routes.map((route) => ({ ...route, token: renewed.token })) })));
    release();
    await expect(asked).rejects.toMatchObject(refused);
    expect(await net.reaches(x, host)).toBe(true);
  });

  it('hands out one token when two computers ask at once, on a Pane from before signed requests', async () => {
    const { net, host, x, y } = await trio({ signs: false });
    const { info } = net.add('Z', 'z');
    const answers = await Promise.allSettled([x, y].map((from) => net.callAs(from, host, 'relay:client:grant-computer', { peer: { ...info } })));
    expect(answers.map((answer) => answer.status).sort()).toEqual(['fulfilled', 'rejected']);
    const won = answers.flatMap((answer) => (answer.status === 'fulfilled' ? [decodeBoundary(answer.value, boundary.object({ token: boundary.string })).token] : []))[0];
    expect(authenticateRemoteDaemonBearerToken(`Bearer ${won}`, host.config().host.clients).ok).toBe(true);
  });

  it('keeps one record, which only the computer can get a token for, when two computers introduce it at once', async () => {
    const { net, host, x, y } = await trio();
    const z = net.add('Z', 'z');
    const answers = await Promise.all([x, y].map((from) => net.callAs(from, host, 'relay:client:grant-computer', { peer: { ...z.info } })));
    expect(answers.map((answer) => accepts(host, tokenIn(answer)))).toEqual([false, false]);
    expect(clientsFor(host, z).map((client) => client.proof)).toEqual(['key']);
  });

  it('trades a code once when two requests race, and not at all when the link changed', async () => {
    const { host, x } = await trio();
    const link = await host.link();
    await forget(x, host);
    const raced = hold(x);
    const both = [exchangeAs(host, link, x.info, 'one'), exchangeAs(host, link, x.info, 'one')];
    await Promise.race([raced.reached, Promise.all(both)]);
    raced.release();
    const results = await Promise.all(both);
    expect(results.map((result) => (result.ok ? 'linked' : result.code)).sort()).toEqual(['ERR_PAIRING_CODE_USED', 'linked']);

    const other = await trio();
    const second = await other.host.link();
    await forget(other.x, other.host);
    const changed = hold(other.x);
    const asked = exchangeAs(other.host, second, other.x.info, 'one');
    await Promise.race([changed.reached, asked]);
    await other.host.links.mintFor(other.x.info);
    changed.release();
    expect(await asked).toMatchObject({ ok: false, ...refused });
    const z = other.net.add('Z', 'z');
    await z.redeem(second);
    expect(await other.net.reaches(z, other.host)).toBe(true);
  });
});

describe('an install id another computer states', () => {
  const tailscale = { dnsName: 'x.tail1234.ts.net', machine: 'x', domain: 'tail1234.ts.net', port: 42137 };
  /** Host had X linked and marked, then unlinked it, so X is left with its Tailscale route alone. */
  async function unlinked(mark: Pick<RemoteComputer, 'mine' | 'mineOverride'>) {
    const net = network();
    const host = net.add('Host', 'host');
    const x = net.add('X', 'x', { machineId: 'x-install', tailnet: tailscale });
    await x.redeem(await host.link());
    host.seed(host.config().client.computers.map((computer) => ({ ...computer, ...mark })));
    await host.registry.invoke('relay:unlink-computer-everywhere', [{ computerId: x.info.id }]);
    return { net, host, x, left: host.config().client.computers };
  }
  const marks: Array<[string, Pick<RemoteComputer, 'mine' | 'mineOverride'>]> = [['turned on', { mineOverride: true }], ['turned off', { mineOverride: false }], ['marked by Tailscale', { mine: 'tailscale' }]];
  const answers: Array<[string, (net: ReturnType<typeof network>, x: Computer) => void]> = [
    ['another key', (net, x) => net.tailnet.set('x.tail1234.ts.net', x.info)],
    ['no key', (net) => net.tailnet.set('x.tail1234.ts.net', null)],
    ['nothing', () => undefined],
  ];
  it.each(marks.flatMap(([mark, own]) => answers.map(([answer, set]) => [mark, answer, own, set] as const)))('gives it its own entry, beside one %s, when Tailscale answers %s', async (_mark, _answer, own, set) => {
    const { net, host, x, left } = await unlinked(own);
    set(net, x);
    const y = net.add('Y', 'y', { machineId: 'x-install' });
    await y.redeem(await host.link());
    const computers = host.config().client.computers;
    expect(computers).toHaveLength(2);
    expect(computers[0]).toEqual(left[0]);
    expect(computers[1].label).toBe('Y');
    expect([computers[1].mine, computers[1].mineOverride]).toEqual([undefined, undefined]);
    expect(await net.reaches(host, y)).toBe(true);
  });

  it('joins no entry on half an answer: another fingerprint, or a name that changed meanwhile', async () => {
    for (const half of ['fingerprint', 'name']) {
      const { net, host, x, left } = await unlinked({ mineOverride: true });
      net.tailnet.set('x.tail1234.ts.net', half === 'name' ? x.info : { id: x.info.id, fingerprint: host.info.fingerprint });
      const get = net.tailnet.get.bind(net.tailnet);
      if (half === 'name') {
        net.tailnet.get = (name) => {
          host.seed(left.map((computer) => ({ ...computer, routes: computer.routes.map((route) => ({ ...route, tailnetMachine: 'other' })) })));
          return get(name);
        };
      }
      await x.redeem(await host.link());
      expect(host.config().client.computers.map((computer) => computer.id === left[0].id)).toEqual([true, false]);
    }
  });

  it('puts the same computer back on its entry when Tailscale confirms its key, and beside it when it does not', async () => {
    for (const confirmed of [true, false]) {
      const { net, host, x, left } = await unlinked({ mineOverride: true });
      if (confirmed) net.tailnet.set('x.tail1234.ts.net', x.info);
      await x.redeem(await host.link());
      expect(host.config().client.computers.map((computer) => computer.id === left[0].id)).toEqual(confirmed ? [true] : [true, false]);
      expect([await net.reaches(host, x), await net.reaches(x, host)]).toEqual([true, true]);
    }
  });
});

describe('a computer turned off with This is my computer', () => {
  const off = (host: Computer, x: Computer) => entriesFor(host, x).map((computer) => computer.mineOverride);

  it.each(['itself', 'another computer'])('stays off without its link when %s removes it, and after it links again', async (who) => {
    const { net, host, x, y } = await trio();
    turnOff(host, x);
    await net.callAs(who === 'itself' ? x : y, host, 'relay:client:forget-computer', { computerId: x.info.id });
    expect(off(host, x)).toEqual([false]);
    // Its access ended, both ways, and it reads as not linked.
    expect(clientsFor(host, x)).toEqual([]);
    expect(entriesFor(host, x)[0].routes.map((route) => route.token)).toEqual(['']);
    expect(host.links.linked().map((profile) => profile.label)).toEqual(['Y']);
    expect(await host.registry.invoke('relay:linked-computers')).toHaveLength(1);

    await x.registry.invoke('relay:unlink-computer-everywhere', [{ computerId: host.info.id }]);
    await x.redeem(await host.link());
    expect(off(host, x)).toEqual([false]);
    expect([await net.reaches(host, x), await net.reaches(x, host)]).toEqual([true, true]);
  });

  it('stays off when it was linked by a phone and removes that phone', async () => {
    const net = network();
    const host = net.add('Host', 'host');
    const x = net.add('X', 'x');
    await host.pairPhone(await host.link(), 'phone-1');
    const phone = host.config().host.clients[0].id;
    const { token } = await host.links.mintLink(x.info, phone);
    await host.links.saveLink(x.info, (await x.links.mintFor(host.info)).token, phone);
    turnOff(host, x);
    await x.links.saveComputer({ computer: host.info, token });
    await net.callAs(x, host, 'relay:client:remove-phone', { phoneId: 'phone-1' });
    expect(host.config().host.clients).toEqual([]);
    expect(off(host, x)).toEqual([false]);
  });

  it('stays off when linking it again fails partway, or it links again under another install id', async () => {
    const { host, x } = await trio();
    turnOff(host, x);
    const link = await x.link();
    const { exchange } = x.route;
    x.route.exchange = async () => { throw new Error('dropped'); };
    await expect(host.redeem(link)).rejects.toMatchObject({ code: 'ERR_LINK_UNREACHABLE' });
    expect(off(host, x)).toEqual([false]);
    x.route.exchange = exchange;
    expect(await exchangeAs(host, await host.link(), x.info, (await x.links.mintFor(host.info)).token, 'another-install')).toMatchObject({ ok: true });
    expect(off(host, x)).toEqual([false]);
  });

  it('gives up being the computer the window shows, and gets no token back from a report over Tailscale', async () => {
    const tailnet = { dnsName: 'x.tail1234.ts.net', machine: 'x', domain: 'tail1234.ts.net', port: 42137 };
    const { host, x } = await trio();
    turnOff(host, x);
    const [entry] = entriesFor(host, x);
    const remote = host.config();
    const removed = revokeClients({ ...remote, client: { ...remote.client, mode: 'remote', activeProfileId: entry.id } }, { computers: [x.info.id] }).remote.client;
    expect([removed.mode, removed.activeProfileId]).toEqual(['local', null]);

    const route: RemoteComputer['routes'][number] = { id: 'tailscale:https://x.tail1234.ts.net:42137', kind: 'tailscale', source: 'manual', baseUrl: 'https://x.tail1234.ts.net:42137', token: 'password', tailnetMachine: 'x', tailnetDomain: 'tail1234.ts.net' };
    const unlinked = removed.computers.flatMap((computer) => (computer.id === entry.id ? [{ ...computer, routes: [route, ...computer.routes] }] : []));
    const report: ComputerRoutesReport = { machineId: entry.machineId ?? '', name: 'X', tailnet, relay: { id: x.info.id, address: x.info.address, fingerprint: x.info.fingerprint, local: ['https://l10-0-0-2.example'] } };
    const { computers } = applyRoutesReport(unlinked, entry.id, route, report);
    expect(computers[0].routes.map(({ kind, token }) => [kind, token])).toEqual([['tailscale', 'password'], ['relay', '']]);
  });

  it('stays off when the owner unlinks another computer that spoke for it', async () => {
    const { net, host, x, y } = await trio();
    turnOff(host, x);
    await net.callAs(x, host, 'relay:client:forget-computer', { computerId: x.info.id });
    await net.callAs(y, host, 'relay:client:grant-computer', { peer: { ...x.info } });
    await host.registry.invoke('relay:unlink-computer-everywhere', [{ computerId: y.info.id }]);
    expect(off(host, x)).toEqual([false]);
    expect(host.config().host.clients).toEqual([]);
    expect(host.links.linked()).toEqual([]);
  });

  it('stays off when the owner removes the phone that linked it', async () => {
    const net = network();
    const host = net.add('Host', 'host');
    const x = net.add('X', 'x');
    await host.pairPhone(await host.link(), 'phone-1');
    const phone = host.config().host.clients[0].id;
    await host.links.mintLink(x.info, phone);
    await host.links.saveLink(x.info, (await x.links.mintFor(host.info)).token, phone);
    turnOff(host, x);
    await host.links.removePhoneEverywhere(phone);
    expect(off(host, x)).toEqual([false]);
    expect(host.config().host.clients).toEqual([]);
  });

  it.each([['a Pane from before signed requests', false], ['Panes that sign', true]])('stays off when it moves its own link under a phone the owner then removes, on %s', async (_panes, signs) => {
    const { net, host, x } = await trio({ signs });
    turnOff(host, x);
    const own = clientsFor(host, x).map((client) => client.id);
    const token = tokenIn(await net.callAs(x, host, 'relay:client:grant-phone', { label: 'iPhone', phoneId: 'planted' }));
    x.refusesWith = 'ERR_REMOTE_DAEMON_AUTH_INVALID';
    await net.phone()(relayProfile({ computer: host.info, token })).invoke('relay:client:mint-link', [{ peer: x.info }]);
    x.refusesWith = undefined;
    const planted = host.config().host.clients.find((client) => client.phoneId === 'planted');
    expect(planted).toBeDefined();
    await host.links.removePhoneEverywhere(planted?.id ?? '');
    expect(off(host, x)).toEqual([false]);
    // Signing, a link can't be moved under a phone: X's own record stays, since only X can get a token for it.
    expect(clientsFor(host, x).map((client) => client.id)).toEqual(signs ? own : []);
  });

  it('goes with the join that brought it when the owner undoes that join, and stays when it had left before', async () => {
    for (const left of [false, true]) {
      const { net, host, x, y } = await trio();
      const joining = net.add('Joining', 'joining');
      const brought = net.add('Brought', 'brought');
      await brought.redeem(await joining.link());
      await joining.redeem(await host.link());
      turnOff(host, brought);
      if (left) await net.callAs(brought, host, 'relay:client:forget-computer', { computerId: brought.info.id });
      await host.registry.invoke('relay:undo-join', [{ computerId: joining.info.id }]);
      expect(host.listed()).toEqual(left ? ['Brought', 'X', 'Y'] : ['X', 'Y']);
      expect([await net.reaches(x, host), await net.reaches(y, host)]).toEqual([true, true]);
    }
  });

  it('goes when the owner removes it here', async () => {
    const { net, host, x } = await trio();
    turnOff(host, x);
    await net.callAs(x, host, 'relay:client:forget-computer', { computerId: x.info.id });
    await host.registry.invoke('relay:unlink-computer-everywhere', [{ computerId: x.info.id }]);
    expect(host.listed()).toEqual(['Y']);

    const linked = await trio();
    turnOff(linked.host, linked.x);
    await linked.host.registry.invoke('relay:unlink-computer-everywhere', [{ computerId: linked.x.info.id }]);
    expect(linked.host.listed()).toEqual(['Y']);
  });
});

describe('linking the same computer again', () => {
  const bothWays = async (net: ReturnType<typeof network>, one: Computer, other: Computer) => [await net.reaches(one, other), await net.reaches(other, one)];
  /** It lost its settings but not its key. */
  const wipe = async (computer: Computer) => {
    for (const client of computer.config().host.clients) await computer.links.dropClient(client.id);
    computer.seed([]);
  };

  it('works from either side, and after it lost its settings', async () => {
    const { net, host, x } = await trio();
    await x.redeem(await host.link());
    expect(await bothWays(net, host, x)).toEqual([true, true]);
    await host.redeem(await x.link());
    expect(await bothWays(net, host, x)).toEqual([true, true]);
    await wipe(x);
    await x.redeem(await host.link());
    expect(await bothWays(net, host, x)).toEqual([true, true]);
    expect(entriesFor(host, x)).toHaveLength(1);
    expect(clientsFor(host, x)).toHaveLength(1);
  });

  it('works through another linked computer after it lost its settings', async () => {
    const { net, host, x, y } = await trio();
    await wipe(x);
    await x.redeem(await y.link());
    expect(await bothWays(net, host, x)).toEqual([true, true]);
    expect(await bothWays(net, y, x)).toEqual([true, true]);
  });

  it('works directly when only one side still had the link', async () => {
    for (const side of ['host', 'x'] as const) {
      const group = await trio();
      group[side].seed([]);
      await group.x.redeem(await group.host.link());
      expect(await bothWays(group.net, group.host, group.x)).toEqual([true, true]);
    }
  });

  it('works for a phone, twice and after it made only half a link', async () => {
    const net = network();
    const host = net.add('Host', 'host');
    const x = net.add('X', 'x');
    const peer = async (computer: Computer) => {
      const paired = await computer.pairPhone(await computer.link(), 'phone-1');
      if (!paired.ok) throw new Error(paired.message);
      return { computer: computer.info, client: net.phone()(relayProfile({ computer: computer.info, token: paired.token })) };
    };
    const onHost = await peer(host);
    const onX = await peer(x);
    await onHost.client.invoke('relay:client:mint-link', [{ peer: x.info }]);
    for (let round = 0; round < 2; round += 1) {
      expect(await linkRelayComputers(onX, [onHost])).toEqual([]);
      expect(await bothWays(net, host, x)).toEqual([true, true]);
    }
  });
});

describe('a computer kept separate', () => {
  const SEPARATE = { code: 'ERR_COMPUTER_SEPARATE' };
  const secretOf = (link: string) => new URLSearchParams(new URL(link).hash.slice(1)).get('s') ?? '';
  const computerClients = (computer: Computer) => computer.config().host.clients.filter((client) => client.kind === 'computer');

  /** Home and Work, with one phone paired with both, as a phone build from before the switch sees them. */
  async function twoComputers() {
    const net = network();
    const home = net.add('Home', 'homehomehomehom0');
    const work = net.add('Work', 'workworkworkwor0');
    work.keepSeparate(true);
    const pair = async (computer: Computer): Promise<RelayConnectionProfile> => {
      const paired = await computer.pairPhone(await computer.link(), 'my-phone');
      if (!paired.ok) throw new Error(paired.message);
      return relayProfile({ computer: computer.info, token: paired.token });
    };
    return { net, home, work, onHome: await pair(home), onWork: await pair(work), client: net.phone() };
  }

  it('still pairs a phone, hands it this computer alone, and says it is separate', async () => {
    const net = network();
    const home = net.add('Home', 'homehomehomehom0');
    const work = net.add('Work', 'workworkworkwor0');
    await work.redeem(await home.link());
    work.keepSeparate(true);
    const link = await work.link();

    expect(await work.route.preview({ secret: secretOf(link), source: '192.168.1.30' })).toMatchObject({ ok: true, group: [{ name: 'Work' }], separate: true });
    const paired = await work.pairPhone(link, 'my-phone');

    expect(paired).toMatchObject({ ok: true, token: expect.any(String), linked: [], separate: true });
    // It asked Home for nothing: Home has never heard of this phone.
    expect(home.config().host.clients.filter((client) => client.phoneId === 'my-phone')).toEqual([]);
    const onWork = work.config().host.clients.find((client) => client.phoneId === 'my-phone');
    await expect(work.registry.invokeRemote('relay:client:computers', [{ known: [] }, { clientId: onWork?.id }])).resolves.toEqual([]);
  });

  it('refuses a phone that asks it to mint or save a link, and changes nothing', async () => {
    const { home, work, onWork, client } = await twoComputers();

    await expect(client(onWork).invoke('relay:client:mint-link', [{ peer: home.info }])).rejects.toMatchObject(SEPARATE);
    await expect(client(onWork).invoke('relay:client:save-link', [{ peer: home.info, token: 'pane_token_from_home' }])).rejects.toMatchObject(SEPARATE);

    expect(computerClients(work)).toEqual([]);
    expect(work.listed()).toEqual([]);
  });

  it('is linked with nothing by a phone build from before the switch, whichever computer it paired last', async () => {
    const { net, home, work, onHome, onWork, client } = await twoComputers();
    const peer = (profile: RelayConnectionProfile) => ({ computer: relayComputerOf({ ...profile, relay: { ...profile.relay, domain: DOMAIN, local: [] } }), client: client(profile) });

    // Refused for good, so neither order reports a link to try again later.
    expect(await linkRelayComputers(peer(onWork), [peer(onHome)])).toEqual([]);
    expect(await linkRelayComputers(peer(onHome), [peer(onWork)])).toEqual([]);

    expect(computerClients(work)).toEqual([]);
    expect(work.listed()).toEqual([]);
    expect(home.listed()).toEqual([]);
    expect(await net.reaches(home, work)).toBe(false);
    expect(await net.reaches(work, home)).toBe(false);
  });

  it('is not asked at all by a phone that knows it is separate, as the new computer or a saved one', async () => {
    const { home, work, onHome, onWork } = await twoComputers();
    const stored = (profile: RelayConnectionProfile, separate: boolean): RelayConnectionProfile => ({ ...profile, relay: { ...profile.relay, domain: DOMAIN, local: [] }, ...(separate && { separate: true }) });
    const asked: string[] = [];
    const recording = (profile: RelayConnectionProfile): RelayCommandClient => ({
      invoke: async () => { asked.push(profile.label); throw new Error('a separate computer was asked to link'); },
    });

    expect(await linkWithSavedRelayComputers(stored(onWork, true), [], [stored(onHome, false)], recording)).toEqual([]);
    expect(await linkWithSavedRelayComputers(stored(onHome, false), [], [stored(onWork, true)], recording)).toEqual([]);

    expect(asked).toEqual([]);
    expect([computerClients(home), computerClients(work)]).toEqual([[], []]);
  });

  it('marks the profile a phone saves, from the pairing answer', async () => {
    const net = network();
    const work = net.add('Work', 'workworkworkwor0');
    work.keepSeparate(true);
    const link = await work.link();
    const fetch = async (_url: string, init?: { body?: unknown }) => {
      const body = decodeBoundary(JSON.parse(String(init?.body)), boundary.jsonObject);
      const result = await work.route.exchange({ secret: String(body.secret), label: String(body.label), phoneId: 'my-phone', source: '192.168.1.30' });
      if (!result.ok) return { ok: false, status: result.status, json: async () => ({ ok: false, error: { code: result.code, message: result.message } }) };
      const { client, ...rest } = result;
      return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify({ ...rest, clientId: client.id })) };
    };

    // SAFETY: the exchange reads only ok, status and json() of the response.
    const [profile, ...others] = await exchangeRelayPairing(fetch as Parameters<typeof exchangeRelayPairing>[0], { computerId: work.info.id, domain: DOMAIN, name: 'Work' }, { secret: secretOf(link), label: 'Phone' });

    expect(profile).toMatchObject({ label: 'Work', separate: true });
    expect(others).toEqual([]);
  });

  it('refuses a computer that opens its link, before the link is spent or anything is minted', async () => {
    const net = network();
    const home = net.add('Home', 'homehomehomehom0');
    const work = net.add('Work', 'workworkworkwor0');
    work.keepSeparate(true);
    const link = await work.link('1h');

    await expect(home.preview(link)).rejects.toMatchObject(SEPARATE);
    await expect(home.redeem(link, 'full')).rejects.toMatchObject(SEPARATE);
    // A computer that skips the preview and trades anyway is refused at the trade, at either level.
    const offer = { computer: home.info, token: 'pane_token_from_home' };
    expect(await work.route.exchange({ secret: secretOf(link), label: 'Home', computer: offer, source: '192.168.1.20' })).toMatchObject({ ok: false, ...SEPARATE });
    expect(await work.route.exchange({ secret: secretOf(link), label: 'Home', computer: { computer: home.info }, source: '192.168.1.20' })).toMatchObject({ ok: false, ...SEPARATE });

    expect([work.listed(), home.listed()]).toEqual([[], []]);
    expect([computerClients(work), computerClients(home)]).toEqual([[], []]);
    expect(work.paired).toEqual([]);
    // The code is still good for a phone.
    expect(await work.pairPhone(link, 'my-phone')).toMatchObject({ ok: true });
  });

  it('refuses to open another computer\'s link, and leaves that link unused', async () => {
    const net = network();
    const home = net.add('Home', 'homehomehomehom0');
    const work = net.add('Work', 'workworkworkwor0');
    const other = net.add('Other', 'otherotherother0');
    work.keepSeparate(true);
    const link = await home.link('1h');
    const watch = await home.link('1h', 'read');

    await expect(work.preview(link)).rejects.toMatchObject(SEPARATE);
    await expect(work.redeem(link, 'full')).rejects.toMatchObject(SEPARATE);
    await expect(work.redeem(watch, 'read')).rejects.toMatchObject(SEPARATE);

    expect([work.listed(), computerClients(work), home.config().host.clients]).toEqual([[], [], []]);
    expect(await other.redeem(link)).toEqual({ linked: ['Home'] });
  });

  it('turned on after it was linked: hands out and takes nothing more, and can still be unlinked', async () => {
    const net = network();
    const home = net.add('Home', 'homehomehomehom0');
    const work = net.add('Work', 'workworkworkwor0');
    const other = net.add('Other', 'otherotherother0');
    await work.redeem(await home.link());
    work.keepSeparate(true);

    // A phone that pairs with Home gets no token for Work, at either level.
    expect(await home.pairPhone(await home.link(), 'my-phone')).toMatchObject({ ok: true, linked: [] });
    expect(await home.pairPhone(await home.link('10m', 'read'), 'reader-phone')).toMatchObject({ ok: true, linked: [] });
    expect(work.config().host.clients.filter((client) => client.kind === undefined)).toEqual([]);
    // A computer that joins Home's group is not linked with Work.
    await other.redeem(await home.link());
    expect(other.listed()).toEqual(['Home']);
    expect(await net.reaches(other, work)).toBe(false);
    expect(work.listed()).toEqual(['Home']);
    await expect(net.callAs(home, work, 'relay:client:grant-computer', { peer: other.info })).rejects.toMatchObject(SEPARATE);
    await expect(net.callAs(home, work, 'relay:client:grant-phone', { label: 'Phone', phoneId: 'my-phone' })).rejects.toMatchObject(SEPARATE);
    await expect(net.callAs(home, work, 'relay:client:grant-read', { label: 'Phone', phoneId: 'reader-phone' })).rejects.toMatchObject(SEPARATE);

    const { computerId } = work.config().client.computers.map((computer) => ({ computerId: computer.id }))[0];
    await work.registry.invoke('relay:unlink-computer-everywhere', [{ computerId }]);
    expect([work.listed(), computerClients(work)]).toEqual([[], []]);
    expect(await net.reaches(home, work)).toBe(false);
  });

  it('turned on after it was linked: renews no token in either direction, and keeps the link', async () => {
    const net = network();
    const home = net.add('Home', 'homehomehomehom0');
    const work = net.add('Work', 'workworkworkwor0');
    await work.redeem(await home.link());
    // Let the checks that linking starts finish, so none is in flight when the switch turns on.
    await Promise.all([home.links.settled(), work.links.settled()]);
    work.keepSeparate(true);
    const saved = () => [home, work].map((computer) => [computer.config().host.clients, computer.config().client.computers]);
    const before = structuredClone(saved());

    // Home asks Work for its own token and is refused; Work asks Home for none.
    expect(await home.links.renewedToken(work.info.id)).toBeNull();
    expect(await work.links.renewedToken(home.info.id)).toBeNull();
    await work.links.renewAll();
    await Promise.all([home.links.settled(), work.links.settled()]);

    expect(saved()).toEqual(before);
    expect([home.listed(), work.listed()]).toEqual([['Work'], ['Home']]);
  });

  it('links again once the switch is turned off', async () => {
    const net = network();
    const home = net.add('Home', 'homehomehomehom0');
    const work = net.add('Work', 'workworkworkwor0');
    work.keepSeparate(true);
    await expect(home.redeem(await work.link(), 'full')).rejects.toMatchObject(SEPARATE);

    work.keepSeparate(false);

    expect(await home.redeem(await work.link())).toEqual({ linked: ['Work'] });
    expect(await net.reaches(work, home)).toBe(true);
  });
});

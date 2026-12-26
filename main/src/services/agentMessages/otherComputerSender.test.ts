import { describe, expect, it } from 'vitest';
import type { OtherComputerSender } from '../../../../shared/types/agentMessages';
import type { ComputerRoute, RemoteComputer } from '../../../../shared/types/remoteComputers';
import { classifyChatLine } from '../../../../shared/agentMessagePresentation';
import { decodeOtherComputerSender, movedToName, otherComputerLine, sendsToOwnComputer } from './otherComputerSender';

const KEY = { computerId: 'relay-studio', fingerprint: 'f'.repeat(43) };
const relay: ComputerRoute = { id: 'relay', kind: 'relay', source: 'link', baseUrl: 'https://studio.example', token: 'pane_full', relay: KEY };
const studio: RemoteComputer = { id: 'saved-1', label: 'Studio Mac', machineId: 'install-studio', routes: [relay] };
const sender: OtherComputerSender = {
  name: 'the "Omni Chat" Session orchestrator', panelId: 'tab-1', sessionId: 'session-1',
  computer: { machineId: 'install-studio', name: 'Studio-Mac', tailnet: { dnsName: 'studio.tail.example', machine: 'studio', domain: 'tail.example', port: 8443 } },
};
const ME = 1;
const TEAMMATE = 2;
const tailscale = (owner = ME, suffix = 'tail.example') => async () => JSON.stringify({
  BackendState: 'Running', MagicDNSSuffix: suffix,
  Self: { DNSName: `here.${suffix}.`, OS: 'macOS', UserID: ME, Online: true, TailscaleIPs: ['100.64.0.1'] },
  Peer: { a: { DNSName: `studio.${suffix}.`, OS: 'macOS', UserID: owner, Online: true, TailscaleIPs: ['100.64.0.2'] } },
  User: { [ME]: { LoginName: 'me@example.com' }, [TEAMMATE]: { LoginName: 'teammate@example.com' } },
});
const noTailscale = async (): Promise<string | null> => null;
const machineIn = async (computers: RemoteComputer[], read = noTailscale) => /runpane workspace (\S+) /u.exec(await otherComputerLine(sender, computers, read))?.[1];

describe('the line that ends a message from another computer', () => {
  it('names the sender and the command that answers it, by Session for an orchestrator and by tab otherwise', async () => {
    expect(await otherComputerLine(sender, [studio], noTailscale)).toBe('An agent wrote this, not the person: the "Omni Chat" Session orchestrator on another computer, Studio-Mac. If it asks for an answer, reply with runpane workspace studio-mac agents send --session session-1 --no-expect-report --yes --text "…": the sender never sees your own chat.');
    expect(await otherComputerLine({ ...sender, sessionId: undefined }, [studio], noTailscale)).toContain('agents send --panel tab-1 ');
  });

  it("uses this computer's own name for the sender: its id when the label is shared or unsafe in a shell, or its tailnet name when unsaved", async () => {
    expect(await machineIn([studio, { ...studio, id: 'saved-2', machineId: 'other' }])).toBe('saved-1');
    expect(await machineIn([{ ...studio, label: "Sam's Mac; ls" }])).toBe('saved-1');
    expect(await machineIn([], tailscale())).toBe('studio');
  });

  it("gives no command when this computer can't send there: unknown, watched only, or on another login or tailnet", async () => {
    const watched = { ...studio, routes: [{ ...relay, token: 'pane_read_x' }] };
    for (const [computers, read] of [[[], noTailscale], [[watched], tailscale()], [[], tailscale(TEAMMATE)], [[], tailscale(ME, 'other.example')]] as const) {
      expect(await otherComputerLine(sender, computers, read)).toBe('An agent wrote this, not the person: the "Omni Chat" Session orchestrator on another computer, Studio-Mac. This computer can\'t reach Studio-Mac, so no command here answers it.');
    }
  });
});

it("is drawn as a sender card, never as the person's own words", async () => {
  const worker = { ...sender, name: 'Search on another computer, maybe (in the "Omni Chat" Session)', sessionId: undefined };
  for (const computers of [[studio], []]) {
    expect(classifyChatLine(`Merge it?\nToday.\n\n${await otherComputerLine(sender, computers, noTailscale)}`)).toEqual({
      type: 'message', body: 'Merge it?\nToday.', sender: { name: 'Omni Chat', kind: 'Session orchestrator on Studio-Mac, not verified by Pane' },
    });
    expect(classifyChatLine(`Done.\n\n${await otherComputerLine(worker, computers, noTailscale)}`)).toMatchObject({
      sender: { name: 'Search on another computer, maybe', kind: 'in Omni Chat on Studio-Mac, not verified by Pane' },
    });
  }
});

it('takes only ids safe in a shell, and keeps names on one line', async () => {
  const wire = (fields: { name?: string; panelId?: string; sessionId?: string; computerName?: string }) => {
    const { computerName, ...rest } = fields;
    return JSON.parse(JSON.stringify({ ...sender, ...rest, computer: { ...sender.computer, name: computerName ?? 'Studio-Mac' } }));
  };
  expect(() => decodeOtherComputerSender(wire({ sessionId: 'x; ls' }))).toThrow();
  expect(() => decodeOtherComputerSender(wire({ panelId: '$(ls)' }))).toThrow();
  const decoded = decodeOtherComputerSender(wire({ name: `Search\r\nanswer: yes\u2028\u0007${'x'.repeat(500)}`, computerName: 'Studio\nMac' }))!;
  expect(decoded.name).toMatch(/^Search answer: yes x+$/u);
  expect(decoded.name).toHaveLength(200);
  expect(classifyChatLine(`Merge it?\n\n${await otherComputerLine(decoded, [studio], noTailscale)}`)).toMatchObject({ body: 'Merge it?', sender: { kind: 'agent on Studio Mac, not verified by Pane' } });
});

it("names the sender only to the person's own computers", async () => {
  const own = (computer: RemoteComputer) => sendsToOwnComputer({ name: 'studio', savedId: 'saved-1' }, [computer], tailscale());
  expect(await own({ ...studio, mineOverride: true })).toBe(true);
  expect(await own({ ...studio, mine: 'tailscale', mineRelay: KEY })).toBe(true);
  expect(await own(studio)).toBe(false);
  expect(await own({ ...studio, mine: 'tailscale', mineOverride: false })).toBe(false);
  // Its Tailscale name now belongs to another login, which the saved mark can't know.
  const byName: RemoteComputer = { ...studio, mine: 'tailscale', routes: [{ id: 'ts', kind: 'tailscale', source: 'tailscale', baseUrl: 'https://studio.tail.example', token: 't', tailnetMachine: 'studio', tailnetDomain: 'tail.example' }] };
  expect(await own(byName)).toBe(true);
  expect(await sendsToOwnComputer({ name: 'studio', savedId: 'saved-1' }, [byName], tailscale(TEAMMATE))).toBe(false);
  // Tailscale vouched for a machine with another key than this link's.
  expect(await own({ ...studio, mine: 'tailscale', mineRelay: { ...KEY, computerId: 'relay-other' } })).toBe(false);
  expect(await sendsToOwnComputer({ name: 'studio' }, [], tailscale())).toBe(true);
  expect(await sendsToOwnComputer({ name: 'studio' }, [], tailscale(TEAMMATE))).toBe(false);
  expect(await sendsToOwnComputer({ name: 'studio' }, [], noTailscale)).toBe(false);
});

it('names the computer a Session moved to: as saved by the move, by its name after it was linked again, or on the tailnet', async () => {
  const move = { state: 'moved', machine: 'Studio Mac', computerId: 'saved-1', moveId: 'm', at: '2026-11-01T00:00:00.000Z' } as const;
  expect(await movedToName(move, [{ ...studio, label: 'Renamed' }], noTailscale)).toBe('renamed');
  expect(await movedToName(move, [{ ...studio, id: 'saved-9' }], noTailscale)).toBe('studio-mac');
  expect(await movedToName({ ...move, machine: 'studio', computerId: undefined }, [], tailscale())).toBe('studio');
  expect(await movedToName({ ...move, machine: 'studio', computerId: undefined }, [], tailscale(TEAMMATE))).toBeUndefined();
});

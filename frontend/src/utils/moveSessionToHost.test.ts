import { describe, expect, it } from 'vitest';
import { moveBlockedReason, moveTargets, moveToHostPrompt, sessionHostFor, sessionHostForMachine, withLinkedComputers } from './moveSessionToHost';
import type { TailnetMachine, TailnetMachineList } from '../../../shared/types/workspaceAccess';
import type { RemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import type { ComputerRoute, RemoteComputer } from '../../../shared/types/remoteComputers';

function machine(name: string, overrides: Partial<TailnetMachine> = {}): TailnetMachine {
  return {
    name,
    dnsName: `${name}.tail1234.ts.net`,
    url: `https://${name}.tail1234.ts.net:8443`,
    os: 'macOS',
    ownerLogin: 'tyler@github',
    mine: true,
    state: 'available',
    ...overrides,
  };
}

function list(...machines: TailnetMachine[]): TailnetMachineList {
  return { ok: true, tailnet: 'example.github', domain: 'tail1234.ts.net', machines };
}

describe('moveToHostPrompt', () => {
  it('asks the Session agent to run the existing handoff to the chosen machine', () => {
    expect(moveToHostPrompt('codex', { name: 'tylers-mac-mini' })).toBe(
      'Hand this Session off to codex on tylers-mac-mini. Use the handoff skill: write the note from '
      + '`runpane handoff --template`, check it with `--dry-run`, then run '
      + '`runpane handoff "codex on tylers-mac-mini" --note-file <note>` from this Session\'s folder. '
      + 'Don\'t push anything. Tell me the Session it created.',
    );
  });

  it('names a linked computer by its id, which no other machine has', () => {
    expect(moveToHostPrompt('claude', { name: 'Studio', computerId: 'relay-studio' }))
      .toContain('`runpane handoff claude --machine "relay-studio" --note-file <note>`');
  });
});

const tailscaleRoute: ComputerRoute = {
  id: 'tailscale:https://tylers-mac-mini.tail1234.ts.net:8443', kind: 'tailscale', source: 'found',
  baseUrl: 'https://tylers-mac-mini.tail1234.ts.net:8443', token: '', tailnetMachine: 'tylers-mac-mini', tailnetDomain: 'tail1234.ts.net',
};
const relayRoute: ComputerRoute = {
  id: 'relay:https://mini.runpane.net', kind: 'relay', source: 'link', baseUrl: 'https://mini.runpane.net', token: 'synthetic',
  relay: { computerId: 'mini', fingerprint: 'f' },
};
const codeRoute: ComputerRoute = { id: 'public:https://mini.example', kind: 'public', source: 'manual', baseUrl: 'https://mini.example', token: 'code' };
const mini = (routes: ComputerRoute[]): RemoteComputer => ({ id: 'mini', label: 'Mini', routes });

describe('sessionHostFor', () => {
  const config = (mode: 'local' | 'remote', computers: RemoteComputer[]): Pick<RemoteDaemonConfig, 'client'> =>
    ({ client: { mode, activeProfileId: 'mini', computers, profiles: [] } });

  it('is this computer while the app shows its own Pane', () => {
    expect(sessionHostFor(config('local', [mini([tailscaleRoute])]))).toEqual({ kind: 'local' });
    expect(sessionHostFor(undefined)).toEqual({ kind: 'local' });
  });

  it('is the Tailscale machine of a computer with a Tailscale route, whatever route is first', () => {
    expect(sessionHostFor(config('remote', [mini([relayRoute, tailscaleRoute])])))
      .toEqual({ kind: 'tailnet', machine: 'tylers-mac-mini' });
  });

  it('is a linked computer without a Tailscale route, which moves its own Sessions', () => {
    expect(sessionHostFor(config('remote', [mini([relayRoute])]))).toEqual({ kind: 'linked' });
  });

  it('says what to do about a computer that is not linked, or only watched', () => {
    expect(sessionHostFor(config('remote', [mini([codeRoute])]))).toEqual({ kind: 'paired', reason: 'Link Mini first, in Settings › Remote Access.' });
    expect(sessionHostFor(config('remote', [mini([{ ...relayRoute, token: 'pane_read_x' }])]))).toEqual({ kind: 'paired', reason: 'You can only watch Mini.' });
  });
});

describe('sessionHostForMachine', () => {
  // The window shows this computer; All machines rows still name their own machine.
  const config = (computers: RemoteComputer[]): Pick<RemoteDaemonConfig, 'client'> =>
    ({ client: { mode: 'local', activeProfileId: null, computers, profiles: [] } });

  it('is this computer for a row on this computer, whichever host the window shows', () => {
    expect(sessionHostForMachine(config([mini([tailscaleRoute])]), 'local')).toEqual({ kind: 'local' });
  });

  it('is the Tailscale machine of the row\'s saved computer, not the host on screen', () => {
    expect(sessionHostForMachine(config([mini([tailscaleRoute])]), 'mini'))
      .toEqual({ kind: 'tailnet', machine: 'tylers-mac-mini' });
  });

  it('cannot be placed for a computer that is not linked or no longer saved, and says why', () => {
    const paired = sessionHostForMachine(config([mini([codeRoute])]), 'mini');
    expect(paired.kind === 'paired' && paired.reason).toMatch(/^Link Mini/);
    const gone = sessionHostForMachine(config([]), 'mini');
    expect(gone.kind === 'paired' && gone.reason).toMatch(/no longer saved/);
  });
});

describe('moveBlockedReason', () => {
  it('lets a Session on a placed, connected host move', () => {
    expect(moveBlockedReason({ kind: 'local' })).toBeNull();
    expect(moveBlockedReason({ kind: 'tailnet', machine: 'build-box' }, { name: 'build-box', status: 'online' })).toBeNull();
  });

  it('says why a paired host cannot move a Session', () => {
    expect(moveBlockedReason({ kind: 'paired', reason: 'Paired.' }, { name: 'mini', status: 'online' })).toBe('Paired.');
  });

  it('says a machine that is not connected cannot be asked, and how to get it back', () => {
    expect(moveBlockedReason({ kind: 'tailnet', machine: 'travel-laptop' }, { name: 'travel-laptop', status: 'offline' }))
      .toBe('travel-laptop is offline.');
    expect(moveBlockedReason({ kind: 'tailnet', machine: 'build-box' }, { name: 'build-box', status: 'connecting' }))
      .toMatch(/^build-box is still connecting/);
  });
});

describe('moveTargets', () => {
  it('leaves out the machine the Session lives on and keeps this computer as a target', () => {
    const result = moveTargets({
      machines: list(machine('tylers-mac-mini'), machine('build-box')),
      sessionHost: { kind: 'tailnet', machine: 'tylers-mac-mini' },
      thisComputer: { name: 'tylers-macbook', available: true },
    });
    expect(result.ok && result.targets.map(target => [target.name, target.available])).toEqual([
      ['tylers-macbook', true],
      ['build-box', true],
    ]);
  });

  it('shows machines that cannot take the Session as disabled, with the reason', () => {
    const result = moveTargets({
      machines: list(
        machine('tylers-mac-mini'),
        machine('tylers-mac-mini-1', { state: 'offline' }),
        machine('closed-pane', { state: 'unreachable' }),
        machine('locked', { state: 'password-required' }),
        machine('old', { state: 'outdated' }),
        machine('teammate-offline', { mine: false, ownerLogin: 'sam@github', state: 'offline' }),
        machine('teammate-private', { mine: false, ownerLogin: 'sam@github', state: 'refused' }),
      ),
      sessionHost: { kind: 'local' },
    });
    if (!result.ok) throw new Error('expected targets');
    expect(result.targets.map(target => [target.name, target.available, target.reason])).toEqual([
      ['tylers-mac-mini', true, undefined],
      ['tylers-mac-mini-1', false, 'Offline'],
      ['closed-pane', false, expect.stringMatching(/Pane is not open/)],
      ['locked', false, expect.stringMatching(/password/)],
      ['old', false, expect.stringMatching(/older Pane/)],
      ['teammate-offline', false, 'Offline'],
      ['teammate-private', false, 'Accepts only its owner\'s Tailscale login; they can set Who can connect → Everyone on tailnet'],
    ]);
    expect(result.noneReachable).toBe(false);
  });

  it('offers a teammate\'s machine that accepts this login, with its owner', () => {
    const result = moveTargets({
      machines: list(machine('tylers-mac-mini'), machine('parsa-devbox', { mine: false, ownerLogin: 'parsakhaz@github', visibility: 'tailnet' })),
      sessionHost: { kind: 'local' },
    });
    if (!result.ok) throw new Error('expected targets');
    expect(result.targets).toEqual([
      { name: 'tylers-mac-mini', os: 'macOS', available: true },
      { name: 'parsa-devbox', os: 'macOS', owner: 'parsakhaz@github', available: true },
    ]);
  });

  it('lets a teammate\'s machine be the only reachable target', () => {
    const result = moveTargets({
      machines: list(machine('parsa-devbox', { mine: false, ownerLogin: 'parsakhaz@github' })),
      sessionHost: { kind: 'local' },
    });
    expect(result.ok && result.noneReachable).toBe(false);
  });

  it('says so, with the fix, when no machine can take the Session', () => {
    const result = moveTargets({ machines: list(machine('tylers-mac-mini', { state: 'offline' })), sessionHost: { kind: 'local' } });
    expect(result.ok && result.noneReachable).toBe(true);
    const empty = moveTargets({ machines: list(), sessionHost: { kind: 'local' } });
    expect(empty.ok && empty.noneReachable).toBe(true);
  });

  it('passes on why Tailscale cannot list machines', () => {
    expect(moveTargets({ machines: { ok: false, reason: 'Tailscale is signed out', fix: 'Sign in to Tailscale.' }, sessionHost: { kind: 'local' } }))
      .toEqual({ ok: false, reason: 'Tailscale is signed out', fix: 'Sign in to Tailscale.' });
  });
});

describe('withLinkedComputers', () => {
  const studio = { id: 'relay-1', name: 'Studio Mac' };
  const targets = (...machines: TailnetMachine[]) => moveTargets({ machines: list(...machines), sessionHost: { kind: 'local' } });

  it('changes nothing when no computer is linked', () => {
    const missing = { ok: false as const, reason: 'Tailscale is not installed', fix: 'Install it.' };
    expect(withLinkedComputers(missing, [])).toBe(missing);
  });

  it('lists linked computers without Tailscale, the watched ones disabled', () => {
    expect(withLinkedComputers({ ok: false, reason: 'Tailscale is not installed', fix: '' }, [studio, { id: 'relay-2', name: 'Sam', readOnly: true }])).toEqual({
      ok: true, noneReachable: false, targets: [
        { name: 'Studio Mac', computerId: 'relay-1', available: true },
        { name: 'Sam', computerId: 'relay-2', available: false, reason: 'You can only watch it' },
      ],
    });
  });

  it('keeps a machine Tailscale reaches as it is, and uses the link for one it does not', () => {
    expect(withLinkedComputers(targets(machine('studio-mac')), [studio])).toEqual(targets(machine('studio-mac')));
    const replaced = withLinkedComputers(targets(machine('studio-mac', { state: 'offline' })), [studio]);
    expect(replaced.ok && replaced.targets).toEqual([{ name: 'Studio Mac', computerId: 'relay-1', available: true }]);
  });

  it('never takes a teammate\'s machine of the same name for the linked computer', () => {
    const result = withLinkedComputers(targets(machine('studio-mac', { mine: false, ownerLogin: 'sam@github' })), [studio]);
    expect(result.ok && result.targets.map(target => [target.owner, target.computerId])).toEqual([['sam@github', undefined], [undefined, 'relay-1']]);
  });
});

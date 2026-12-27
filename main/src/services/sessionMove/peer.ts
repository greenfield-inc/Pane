import os from 'os';
import { refuseWhileSeparate } from '../computerSeparation';
import { app } from 'electron';
import { boundary as runpaneBoundary } from '../../../../packages/runpane/src/boundaryDecoder';
import { invokeDaemon, invokeRemoteDaemon, PaneDaemonClientError, type RemoteDaemonTarget, type RemoteRoute } from '../../../../packages/runpane/src/daemonClient';
import { PaneError } from '../../../../shared/paneError';
import { boundary, decodeBoundary, type BoundarySchema, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { callWorkspace, locateTailnetCandidate, readTailscaleStatus, savedSecretKey, savedWorkspaceSecrets } from '../tailnetMachines';
import { normalizeRemoteDaemonConfig } from '../../../../shared/types/remoteDaemon';
import { computerTailnetName, isLinkedComputer, isWatchedComputer, routesReachableHere, usableRoutes, type RemoteComputer } from '../../../../shared/types/remoteComputers';
import type { LinkedMoveComputer } from '../../../../shared/types/sessionMove';
import { asTargetAnswer, TargetAnswerError } from './afterFreeze';
import type { ConfigManager } from '../configManager';

/** The other Pane in a move: one call on its daemon at a time, each with its own deadline. */
export interface MovePeer {
  name: string;
  invoke<T>(channel: string, args: JsonValue[], schema: BoundarySchema<T>, timeoutMs: number): Promise<T>;
}

/** Largest answer a move call returns (a preflight or status); chunks only go the other way. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * Loopback test machines, for QA of two isolated Pane instances on one computer (D-288): a JSON
 * list of `{ "name": "...", "paneDir": "..." }` in PANE_MOVE_TEST_PEERS. Each is reached through
 * its own daemon socket, never over the network. Packaged builds ignore it.
 */
export function testPeers(env: NodeJS.ProcessEnv = process.env, packaged = app?.isPackaged ?? true): Array<{ name: string; paneDir: string }> {
  if (packaged || !env.PANE_MOVE_TEST_PEERS) return [];
  try {
    return decodeBoundary(JSON.parse(env.PANE_MOVE_TEST_PEERS), boundary.array(boundary.object({ name: boundary.nonEmptyString, paneDir: boundary.nonEmptyString })));
  } catch (error) {
    console.warn('[SessionMove] PANE_MOVE_TEST_PEERS is not a list of { name, paneDir }:', error);
    return [];
  }
}

function socketPeer(name: string, paneDir: string): MovePeer {
  return {
    name,
    async invoke(channel, args, schema, timeoutMs) {
      const result = await invokeDaemon(channel, args, runpaneBoundary.json, { paneDir, timeoutMs }).catch(error => {
        throw error instanceof Error ? asTargetAnswer(error) : error;
      });
      return decodeBoundary(result, schema);
    },
  };
}

function tailnetPeer(name: string, configManager: Pick<ConfigManager, 'getConfig'>): MovePeer {
  return {
    name,
    async invoke(channel, args, schema, timeoutMs) {
      refuseWhileSeparate(configManager.getConfig(), `nothing was sent to ${name}`);
      const { candidate, domain, mine } = await locateTailnetCandidate(name, readTailscaleStatus);
      if (!mine) {
        throw new PaneError('ERR_MOVE_TEAMMATE_MACHINE', `${name} is a teammate's machine, and a whole Session moves only between your own machines. Nothing was sent.`, 'Use Hand off with a note… to hand the work to them instead.');
      }
      const profiles = normalizeRemoteDaemonConfig(configManager.getConfig().remoteDaemon).client.profiles;
      const secret = savedWorkspaceSecrets(profiles).get(savedSecretKey(domain, candidate.name));
      const answer = await callWorkspace(candidate, channel, args, secret, { timeoutMs, maxResponseBytes: MAX_RESPONSE_BYTES });
      if (answer.kind === 'unreachable') {
        throw new PaneError('ERR_MOVE_UNREACHABLE', `Pane on ${name} didn't answer (${answer.detail}).`, `Check that Pane is open on ${name} and that it is on your tailnet, then try again.`);
      }
      if (!answer.ok) {
        if (answer.statusCode === 404 && answer.code === 'ERR_UNKNOWN_CHANNEL') {
          throw new PaneError('ERR_MOVE_TARGET_OUTDATED', `Pane on ${name} is too old to receive a Session move.`, `Update Pane on ${name}, then try again.`);
        }
        // Pane on the target answered, with an error.
        throw new TargetAnswerError(answer.code ?? 'ERR_MOVE_TARGET_FAILED', answer.message ?? `${name} refused the call (HTTP ${answer.statusCode}).`, `Check Pane on ${name}, then try again.`);
      }
      return decodeBoundary(answer.result ?? null, schema);
    },
  };
}

type MoveConfig = Pick<ConfigManager, 'getConfig'>;

function savedComputers(configManager: MoveConfig): RemoteComputer[] {
  return normalizeRemoteDaemonConfig(configManager.getConfig().remoteDaemon).client.computers;
}

/** The computers linked with this one, as Move to machine… lists them; names and ids only, never an address or token. */
export function linkedMoveComputers(configManager: MoveConfig): LinkedMoveComputer[] {
  return savedComputers(configManager).flatMap(computer => {
    const readOnly = isWatchedComputer(computer);
    if (!readOnly && !isLinkedComputer(computer)) return [];
    const listed: LinkedMoveComputer = { id: computer.id, name: computer.label };
    const tailnet = computerTailnetName(computer);
    if (tailnet) listed.tailnetMachine = tailnet.machine;
    if (readOnly) listed.readOnly = true;
    return [listed];
  });
}

/** A linked computer's routes in the order runpane tries them. An SSH route needs a tunnel only its own connection opens. */
function computerTarget(computer: RemoteComputer): RemoteDaemonTarget {
  const interfaces = Object.values(os.networkInterfaces()).flatMap(entries => entries ?? []);
  const routes = routesReachableHere(usableRoutes(computer).filter(route => route.kind !== 'ssh'), interfaces).map(route => {
    const remote: RemoteRoute = { kind: route.kind, baseUrl: route.baseUrl };
    if (route.token) remote.token = route.token;
    if (route.relay) remote.fingerprint = route.relay.fingerprint;
    return remote;
  });
  return { machine: computer.label, id: computer.id, routes };
}

/** A computer linked with this one, over its saved routes (same network, Tailscale, public URL, Pane relay). */
function linkedPeer(name: string, computerId: string, configManager: MoveConfig): MovePeer {
  // Kept while the routes stay the same, so a call starts with the route that answered the last one.
  let target: RemoteDaemonTarget | undefined;
  return {
    name,
    async invoke(channel, args, schema, timeoutMs) {
      refuseWhileSeparate(configManager.getConfig(), `nothing was sent to ${name}`);
      const computer = savedComputers(configManager).find(candidate => candidate.id === computerId);
      if (!computer || !isLinkedComputer(computer)) {
        throw new PaneError('ERR_MOVE_NOT_LINKED', `This computer isn't linked with ${name} with full access. Nothing was sent.`, 'Link the two in Settings › Remote Access › Computers, then try again.');
      }
      const current = computerTarget(computer);
      if (!target || JSON.stringify(target) !== JSON.stringify(current)) target = current;
      let result: JsonValue;
      try {
        result = await invokeRemoteDaemon(target, channel, args, runpaneBoundary.json, timeoutMs);
      } catch (error) {
        throw error instanceof PaneDaemonClientError ? linkedCallError(name, error) : error;
      }
      return decodeBoundary(result, schema);
    },
  };
}

function linkedCallError(name: string, error: PaneDaemonClientError): Error {
  switch (error.code) {
    case 'ERR_WORKSPACE_UNREACHABLE':
    case 'ERR_WORKSPACE_TIMEOUT':
      console.warn('[SessionMove]', error.message);
      return new PaneError('ERR_MOVE_UNREACHABLE', `Pane on ${name} didn't answer.`, `Check that Pane is open on ${name} and both computers are online, then try again.`);
    case 'ERR_UNKNOWN_CHANNEL':
      return new PaneError('ERR_MOVE_TARGET_OUTDATED', `Pane on ${name} is too old to receive a Session move.`, `Update Pane on ${name}, then try again.`);
    case 'ERR_WORKSPACE_ONLY_COMMAND':
    case 'ERR_READ_ONLY_ACCESS':
    case 'ERR_REMOTE_DAEMON_AUTH_REQUIRED':
    case 'ERR_REMOTE_DAEMON_AUTH_INVALID':
      // Pane there answered, and no longer takes this link: after the freeze that is no proof of a roll-back.
      return new TargetAnswerError('ERR_MOVE_NOT_LINKED', `${name} doesn't give this computer full access.`, 'Link the two again in Settings › Remote Access › Computers, then try again.');
    default:
      return asTargetAnswer(error);
  }
}

/**
 * The peer for a target: a loopback test peer when one has that name, else the linked computer
 * `computerId` names, else the tailnet machine.
 */
export function resolvePeer(name: string, configManager: MoveConfig, computerId?: string): MovePeer {
  const test = testPeers().find(peer => peer.name === name);
  if (test) return socketPeer(test.name, test.paneDir);
  return computerId ? linkedPeer(name, computerId, configManager) : tailnetPeer(name, configManager);
}

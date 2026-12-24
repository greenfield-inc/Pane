import {
  computerRelayId, computerTailnetName, decodeComputerRoutesReport, machineNameKey, usableRoutes,
  type ComputerRoutesReport, type RemoteComputer,
} from '../../../../shared/types/remoteComputers';
import { tokenAccess } from '../../../../shared/types/accessLevel';
import type { OtherComputerSender } from '../../../../shared/types/agentMessages';
import { boundary, decodeBoundary, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { ownedNow } from '../machineConnections';
import { locateTailnetCandidate } from '../tailnetMachines';

type ReadTailscale = () => Promise<string | null>;

const senderSchema = boundary.object({
  name: boundary.nonEmptyString,
  panelId: boundary.nonEmptyString,
  sessionId: boundary.optional(boundary.nonEmptyString),
  computer: boundary.json,
});

export function decodeOtherComputerSender(value: JsonValue): OtherComputerSender | undefined {
  const { computer, ...sender } = decodeBoundary(value, senderSchema);
  const report = decodeComputerRoutesReport(computer);
  return report && { ...sender, computer: report };
}

/** Whether the computer runpane is about to send to is the person's own on every route it could take, so a Session's name may go there. */
export async function sendsToOwnComputer(target: { name: string; savedId?: string }, computers: readonly RemoteComputer[], readTailscale: ReadTailscale): Promise<boolean> {
  if (target.savedId === undefined) return locateTailnetCandidate(target.name, readTailscale).then(({ mine }) => mine, () => false);
  const computer = computers.find(candidate => candidate.id.toLowerCase() === target.savedId);
  return computer !== undefined && usableRoutes(computer).every(route => ownedNow(computer, route));
}

/** What `runpane workspace <name>` calls the sending computer here; undefined when this computer can't send to it. */
async function nameHere(sender: ComputerRoutesReport, computers: readonly RemoteComputer[], readTailscale: ReadTailscale): Promise<string | undefined> {
  const { tailnet } = sender;
  const onTailnet = (computer: RemoteComputer) => {
    const name = computerTailnetName(computer);
    return tailnet !== undefined && name?.machine === tailnet.machine && name.domain === tailnet.domain;
  };
  const saved = computers.find(computer => computer.machineId === sender.machineId)
    ?? computers.find(computer => (sender.relay !== undefined && computerRelayId(computer) === sender.relay.id) || onTailnet(computer));
  if (saved) {
    if (!usableRoutes(saved).some(route => tokenAccess(route.token) !== 'read')) return undefined;
    const label = machineNameKey(saved.label);
    const shared = computers.some(other => other !== saved && (machineNameKey(other.label) === label || computerTailnetName(other)?.machine === label));
    // Typed into a shell as is, so a label with other characters gives way to the computer's id.
    return [...(shared ? [] : [label]), saved.id, sender.machineId].find(name => /^[\w.-]+$/u.test(name));
  }
  if (!tailnet) return undefined;
  const found = await locateTailnetCandidate(tailnet.machine, readTailscale).catch(() => undefined);
  return found?.mine && found.domain === tailnet.domain ? found.candidate.name : undefined;
}

/**
 * The last line of a message from an agent on another computer. It says first that this isn't the person's
 * word, which an orchestrator would take as permission. The chat reads it back (shared/agentMessagePresentation.ts).
 */
export async function otherComputerLine(sender: OtherComputerSender, computers: readonly RemoteComputer[], readTailscale: ReadTailscale): Promise<string> {
  const from = `An agent wrote this, not the person: ${sender.name} on another computer, ${sender.computer.name}.`;
  const machine = await nameHere(sender.computer, computers, readTailscale);
  if (!machine) return `${from} This computer can't reach ${sender.computer.name}, so no command here answers it.`;
  const to = sender.sessionId ? `--session ${sender.sessionId}` : `--panel ${sender.panelId}`;
  return `${from} If it asks for an answer, reply with runpane workspace ${machine} agents send ${to} --no-expect-report --yes --text "…": the sender never sees your own chat.`;
}

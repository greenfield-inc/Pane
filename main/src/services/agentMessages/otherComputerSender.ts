import {
  computerRelayId, computerTailnetName, decodeComputerRoutesReport, machineNameKey, usableRoutes,
  type ComputerRoutesReport, type RemoteComputer,
} from '../../../../shared/types/remoteComputers';
import { tokenAccess } from '../../../../shared/types/accessLevel';
import type { OtherComputerSender } from '../../../../shared/types/agentMessages';
import type { SessionMoveMark } from '../../../../shared/types/sessionMove';
import { boundary, decodeBoundary, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { ownedNow } from '../machineConnections';
import { locateTailnetCandidate, tailnetLoginMatches } from '../tailnetMachines';
import { sendThereCommand } from './agentMessageText';

type ReadTailscale = () => Promise<string | null>;

/** Printed inside a command, so nothing a shell reads. */
const idSchema = boundary.refine(boundary.nonEmptyString, id => /^[\w-]+$/u.test(id), 'an id of letters, digits, - and _');
const MAX_NAME = 200;
/** One line of a sensible length: a line break would end the line the chat reads back. */
const oneLine = (name: string) => Array.from(name.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim()).slice(0, MAX_NAME).join('');

const senderSchema = boundary.object({
  name: boundary.nonEmptyString,
  panelId: idSchema,
  sessionId: boundary.optional(idSchema),
  computer: boundary.json,
});

export function decodeOtherComputerSender(value: JsonValue): OtherComputerSender | undefined {
  const { computer, ...sender } = decodeBoundary(value, senderSchema);
  const report = decodeComputerRoutesReport(computer);
  return report && { ...sender, name: oneLine(sender.name), computer: { ...report, name: oneLine(report.name) } };
}

/** Whether the computer runpane is about to send to is the person's own on every route it could take, so a Session's name may go there. */
export async function sendsToOwnComputer(target: { name: string; savedId?: string }, computers: readonly RemoteComputer[], readTailscale: ReadTailscale): Promise<boolean> {
  if (target.savedId === undefined) return locateTailnetCandidate(target.name, readTailscale).then(({ mine }) => mine, () => false);
  const computer = computers.find(candidate => candidate.id.toLowerCase() === target.savedId);
  if (!computer || !usableRoutes(computer).every(route => ownedNow(computer, route))) return false;
  // A Tailscale mark holds only while that name still has the person's login; the switch in Settings needs no check.
  const tailnet = computer.mineOverride === undefined ? computerTailnetName(computer) : undefined;
  return !tailnet || await tailnetLoginMatches({ name: tailnet.machine, domain: tailnet.domain }, readTailscale) !== false;
}

/** What `runpane workspace <name>` calls a saved computer; undefined when this computer may only watch it. */
function savedName(saved: RemoteComputer, computers: readonly RemoteComputer[]): string | undefined {
  if (!usableRoutes(saved).some(route => tokenAccess(route.token) !== 'read')) return undefined;
  const label = machineNameKey(saved.label);
  const shared = computers.some(other => other !== saved && (machineNameKey(other.label) === label || computerTailnetName(other)?.machine === label));
  // Typed into a shell as is, so a label with other characters gives way to the computer's id.
  return [...(shared ? [] : [label]), saved.id, saved.machineId].find(name => name !== undefined && /^[\w.-]+$/u.test(name));
}

/** The same for the computer a Session moved to, from its move's mark. */
export async function movedToName(move: SessionMoveMark, computers: readonly RemoteComputer[], readTailscale: ReadTailscale): Promise<string | undefined> {
  const saved = computers.find(computer => computer.id === move.computerId)
    ?? computers.find(computer => machineNameKey(computer.label) === machineNameKey(move.machine));
  if (saved) return savedName(saved, computers);
  const found = await locateTailnetCandidate(move.machine, readTailscale).catch(() => undefined);
  return found?.mine ? found.candidate.name : undefined;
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
  if (saved) return savedName(saved, computers);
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
  return `${from} If it asks for an answer, reply with ${sendThereCommand(machine, sender)}: the sender never sees your own chat.`;
}

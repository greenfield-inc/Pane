import { LOCAL_MACHINE_ID } from './types/machineConnections';
import { boundary, decodeOptionalBoundary } from './validation/boundaryDecoder';
import type { PaneChatAgent } from './types/paneChat';

export interface SessionMention {
  name: string;
  id: string;
  machine: { id: string; name: string };
  orchestrator: { agent: PaneChatAgent; panelId: string };
}

const REFERENCES = '\n\nPane Session references:\n';
const referencesSchema = boundary.array(boundary.object({
  id: boundary.nonEmptyString,
  read: boundary.nonEmptyString,
  message: boundary.nonEmptyString,
}));

function shellWord(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

/** A prompt keeps the person's words first, followed by a single JSON array of picked Sessions. */
export function sessionMentionPrompt(text: string, mentions: readonly SessionMention[], hostId: string): string {
  if (!mentions.length) return text;
  const unique = new Map(mentions.map(mention => [JSON.stringify([mention.machine.id, mention.id]), mention]));
  const references = [...unique.values()].map(mention => {
    // Saved machine IDs are stable on the desktop that picked them. An agent on another
    // machine can look up the target by name in its own workspace list.
    const machine = hostId === LOCAL_MACHINE_ID ? mention.machine.id : mention.machine.name;
    const run = mention.machine.id === hostId ? 'runpane' : `runpane workspace ${shellWord(machine)}`;
    const selector = `--session ${shellWord(mention.id)}`;
    return {
      ...mention,
      read: `${run} sessions get ${selector} --json`,
      message: `${run} agents send ${selector} --text '<message>' --yes`,
    };
  });
  return text + REFERENCES + JSON.stringify(references).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
}

/** Display the person's words in the transcript. The host still delivers the full prompt. */
export function sessionMentionText(prompt: string): string {
  const at = prompt.lastIndexOf(REFERENCES);
  if (at < 0) return prompt;
  try {
    const references = decodeOptionalBoundary(JSON.parse(prompt.slice(at + REFERENCES.length)), referencesSchema);
    if (references?.length) return prompt.slice(0, at);
  } catch {
    // A person can type or paste the marker as ordinary text.
  }
  return prompt;
}

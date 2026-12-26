import fs from 'fs';
import path from 'path';
import { isAgentFarmLaunchCommand } from '../../../../shared/types/customCommandResume';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import { agentExecutableEnd, resolveAgentTypeFromCommand } from './agentIdentity';

/**
 * Codex reads only the first `project_doc_max_bytes` of a folder's AGENTS.md, 32 KiB unless set, and
 * drops the rest. A Session's AGENTS.md is Pane's own and can be longer, so Pane raises the limit for
 * each Codex it starts there. An override replaces the person's config.toml value, so this one is
 * higher than any they would set: it never lowers theirs.
 */
const CODEX = 'codex';
const LIMIT_KEY = 'project_doc_max_bytes';
const CODEX_DEFAULT_LIMIT = 32_768;
const SESSION_LIMIT = 2_147_483_647;
const OVERRIDE = `${LIMIT_KEY}=${SESSION_LIMIT}`;

export interface SessionInstructionsLaunch {
  /** The tab's saved launch command, which `command` begins with. */
  saved: string;
  /** The command Pane is about to run: `saved` with its resume or first-prompt arguments. */
  command: string;
  agent: string | undefined;
  platform: NodeJS.Platform;
  /** The Session's folder, to check its AGENTS.md when Codex may still cut it. */
  folder?: string;
}

/** `command` with the limit raised, when it starts Codex; otherwise unchanged, with a warning if Codex would cut the file. */
export function withWholeSessionInstructions({ saved, command, agent, platform, folder }: SessionInstructionsLaunch): string {
  if (agent !== CODEX) return command;
  const added = addition(saved, platform);
  const raised = added !== undefined && command.startsWith(saved.slice(0, added.at));
  // Codex uses the last value, so a limit in the person's own command wins over Pane's.
  const own = new RegExp(`${LIMIT_KEY}\\s*=\\s*(\\d+)`).exec(saved)?.[1];
  const limit = own ? Number(own) : raised ? SESSION_LIMIT : CODEX_DEFAULT_LIMIT;
  if (folder) warnIfCut(path.join(folder, 'AGENTS.md'), limit);
  return raised ? `${command.slice(0, added.at)} ${added.flags}${command.slice(added.at)}` : command;
}

/** Where the override goes in a saved command: right after Codex itself, or after Agent Farm's own arguments. */
function addition(saved: string, platform: NodeJS.Platform): { at: number; flags: string } | undefined {
  // `--config`, not `-c`: if the profile turns out to run Claude, it refuses to start instead of continuing an old conversation.
  if (isAgentFarmLaunchCommand(saved)) return { at: saved.trimEnd().length, flags: `--native-arg=--config --native-arg=${OVERRIDE}` };
  if (resolveAgentTypeFromCommand(saved, platform) !== CODEX) return undefined;
  const at = agentExecutableEnd(saved, CODEX, platform);
  return at === undefined ? undefined : { at, flags: `-c ${OVERRIDE}` };
}

function warnIfCut(file: string, limit: number): void {
  const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (size <= limit) return;
  console.warn(`[Sessions] ${file} is ${size} bytes, and this Codex launch reads only the first ${limit}, so its agent misses the rest. Next: add \`-c ${OVERRIDE}\` to the tab's Codex command, or set ${LIMIT_KEY} in Codex's config.toml.`);
}

/** Raises the limit in the Codex chat adapter's CODEX_CONFIG (JSON), for a chat that runs Codex; a limit already in it stays. */
export function raiseSessionInstructionLimit(agent: string, env: NodeJS.ProcessEnv): void {
  if (agent !== CODEX) return;
  try {
    env.CODEX_CONFIG = JSON.stringify({ [LIMIT_KEY]: SESSION_LIMIT, ...decodeBoundary(JSON.parse(env.CODEX_CONFIG || '{}'), boundary.jsonObject) });
  } catch {
    // The adapter reports a config it can't read.
  }
}

import fs from 'fs';
import path from 'path';
import { isAgentFarmLaunchCommand } from '../../../../shared/types/customCommandResume';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import { agentExecutableEnd, tokenizeShellCommand } from './agentIdentity';

/**
 * Codex reads only the first `project_doc_max_bytes` of a folder's AGENTS.md, 32 KiB unless set, and
 * drops the rest. A Session's AGENTS.md is Pane's own and can be longer, so Pane raises the limit for
 * each Codex it starts there. This fixed value replaces config.toml's, lower or higher; a limit given for the launch itself wins.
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
  const added = addition(saved, platform);
  // Pane doesn't detect `codex.exe` as an agent, so such a tab may name none.
  if (agent !== CODEX && (agent || !added || isAgentFarmLaunchCommand(saved))) return command;
  const own = explicitLimit(tokenizeShellCommand(command, platform) ?? tokenizeShellCommand(saved, platform) ?? []);
  const raised = own === undefined && added !== undefined && command.startsWith(saved.slice(0, added.at));
  if (folder) warnIfCut(folder, own ?? (raised ? SESSION_LIMIT : CODEX_DEFAULT_LIMIT));
  return raised ? `${command.slice(0, added.at)} ${added.flags}${command.slice(added.at)}` : command;
}

/** Where the override goes in a saved command: right after Codex itself, or after Agent Farm's own arguments. */
function addition(saved: string, platform: NodeJS.Platform): { at: number; flags: string } | undefined {
  // `--config`, not `-c`: if the profile turns out to run Claude, it refuses to start instead of continuing an old conversation.
  if (isAgentFarmLaunchCommand(saved)) return { at: saved.trimEnd().length, flags: `--native-arg=--config --native-arg=${OVERRIDE}` };
  const at = agentExecutableEnd(saved, CODEX, platform);
  return at === undefined ? undefined : { at, flags: `-c ${OVERRIDE}` };
}

/** The last limit a command's own `-c`/`--config` sets, which Codex uses, directly or in Agent Farm's `--native-arg`; NaN when it isn't a plain number. */
function explicitLimit(tokens: string[]): number | undefined {
  const args = tokens.map(token => token.replace(/^--native-arg=/, '')).filter(token => token !== '--native-arg');
  const values = args.flatMap((arg, i) => {
    const setting = /^(?:-c|--config)$/.test(args[i - 1] ?? '') ? arg : /^(?:-c=?|--config=)(.+)$/s.exec(arg)?.[1];
    const [key, value] = setting?.split('=') ?? [];
    return key?.trim() === LIMIT_KEY ? [Number((value ?? '').replace(/_/g, '') || NaN)] : [];
  });
  return values.at(-1);
}

function warnIfCut(folder: string, limit: number): void {
  const file = path.join(folder, 'AGENTS.md');
  let size = 0;
  try {
    size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  } catch (error) {
    // Only a check: the launch goes on, and the log gets the code alone.
    console.warn(`[Sessions] Couldn't check whether Codex reads a Session's whole AGENTS.md (${error instanceof Error && 'code' in error ? String(error.code) : 'unknown error'}).`);
  }
  if (!(size > limit)) return;
  console.warn(`[Sessions] ${file} is ${size} bytes, and this Codex launch reads only the first ${limit}, so its agent misses the rest. Next: set ${OVERRIDE} where this launch gets its Codex settings: \`-c\` in the tab's command, CODEX_CONFIG for a chat, or config.toml.`);
}

/** Raises the limit in the Codex chat adapter's CODEX_CONFIG (JSON), for a chat that runs Codex; a limit already in it stays, with a warning if it cuts the file. */
export function raiseSessionInstructionLimit(agent: string, env: NodeJS.ProcessEnv, folder: string): void {
  if (agent !== CODEX) return;
  try {
    const config = { [LIMIT_KEY]: SESSION_LIMIT, ...decodeBoundary(JSON.parse(env.CODEX_CONFIG || '{}'), boundary.jsonObject) };
    env.CODEX_CONFIG = JSON.stringify(config);
    warnIfCut(folder, Number(config[LIMIT_KEY]));
  } catch {
    // The adapter reports a config it can't read.
  }
}

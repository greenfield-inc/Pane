import { execFile } from 'child_process';
import { homedir } from 'os';
import { promisify } from 'util';
import { modelDisplayName } from '../../../../shared/newSession/sessionChoices';
import type { SessionAgentChoices } from '../../../../shared/types/orchestrationSession';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import { getShellPath } from '../../utils/shellPath';
import { windowsLookupGuardEnv, windowsProgramToStart } from '../../utils/windowsProgram';
import { hostCommand } from '../agentChat/hostCommand';

const execFileAsync = promisify(execFile);
const codexCatalog = boundary.object({ models: boundary.array(boundary.object({ slug: boundary.string, visibility: boundary.string })) });

/** What an installed CLI prints. Run from the home folder, so no project's file or setting takes part. */
async function printed(program: string, args: string[], PATH: string): Promise<string> {
  const cwd = homedir();
  const executable = windowsProgramToStart(program, { cwd, path: PATH });
  const command = hostCommand(executable, args);
  const { stdout } = await execFileAsync(command.executable, command.args, { cwd, env: { ...process.env, PATH, ...windowsLookupGuardEnv(executable, cwd) }, timeout: 3000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, windowsVerbatimArguments: command.windowsVerbatimArguments });
  return stdout;
}

/** Claude Code's short names, which it resolves to its latest models: the usual ones, and any other its `--model` help quotes. */
export function claudeShortNames(help: string): string[] {
  const about = /--model <model>([\s\S]*?)\n\s*-/.exec(help)?.[1] ?? '';
  return [...new Set(['default', 'opus', 'sonnet', 'haiku', ...[...about.matchAll(/'([a-z]+)'/g)].map(match => match[1])])];
}

/** The models Codex lists in its own picker, from `codex debug models`. */
export function codexModels(catalog: string): string[] {
  return decodeBoundary(JSON.parse(catalog), codexCatalog).models.filter(model => model.visibility === 'list').map(model => model.slug);
}

const readers = {
  claude: async (PATH: string) => claudeShortNames(await printed('claude', ['--help'], PATH)).map(value => ({ value, name: value === 'default' ? 'Default (recommended)' : value.charAt(0).toUpperCase() + value.slice(1) })),
  codex: async (PATH: string) => codexModels(await printed('codex', ['debug', 'models'], PATH)).map(value => ({ value, name: modelDisplayName(value) })),
};

/**
 * `known`, what each agent's chats here showed, with the models of an agent that has shown none yet as
 * its installed CLI names them. Neither read needs a sign-in. An agent that isn't installed, or is too
 * old to say, stays without.
 */
export async function withStartingModels(known: Partial<Record<string, SessionAgentChoices>>, PATH = getShellPath()): Promise<Partial<Record<string, SessionAgentChoices>>> {
  const read = await Promise.all(Object.entries(readers).filter(([agent]) => !known[agent]?.model).map(async ([agent, models]) => {
    const options = await models(PATH).catch(() => []);
    return options.length ? [[agent, { ...known[agent], model: { id: 'model', name: 'Model', category: 'model', currentValue: '', options } }] as const] : [];
  }));
  return { ...known, ...Object.fromEntries(read.flat()) };
}

/** The entry of a chat's own list that one of Claude Code's short names means there: `opus` is `opus[1m]` for some accounts. */
export function shortNameOption<T extends { value: string }>(agent: string, wanted: string, options: readonly T[]): T | undefined {
  if (agent !== 'claude' || !/^[a-z]+$/.test(wanted)) return undefined;
  return options.find(option => option.value.split(/[^a-z]+/).includes(wanted));
}

import { execFile } from 'child_process';
import { homedir } from 'os';
import { promisify } from 'util';
import { agentConfig, CONFIGURED_AGENT_IDS, type AgentConfig } from '../../../../shared/agents';
import { modelDisplayName } from '../../../../shared/newSession/sessionChoices';
import type { SessionAgentChoices } from '../../../../shared/types/orchestrationSession';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import { getShellPath } from '../../utils/shellPath';
import { windowsLookupGuardEnv, windowsProgramToStart } from '../../utils/windowsProgram';
import { hostCommand } from '../agentChat/hostCommand';

const execFileAsync = promisify(execFile);
type AgentModels = NonNullable<AgentConfig['models']>;
const jsonModels = boundary.object({ models: boundary.array(boundary.object({ slug: boundary.string, visibility: boundary.string })) });

/** What an installed CLI prints. Run from the home folder, so no project's file or setting takes part. */
async function printed(program: string, args: string[], PATH: string): Promise<string> {
  const cwd = homedir();
  const executable = windowsProgramToStart(program, { cwd, path: PATH });
  const command = hostCommand(executable, args);
  const { stdout } = await execFileAsync(command.executable, command.args, { cwd, env: { ...process.env, PATH, ...windowsLookupGuardEnv(executable, cwd) }, timeout: 3000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, windowsVerbatimArguments: command.windowsVerbatimArguments });
  return stdout;
}

/** The short names a CLI resolves to its latest models: the agents config's, and any other its help quotes for the model flag. */
export function shortNames({ flag, aliases = [] }: AgentModels, help: string): string[] {
  const about = help.split(`${flag} <model>`)[1]?.split(/\n\s*-/)[0] ?? '';
  return [...new Set(['default', ...aliases, ...[...about.matchAll(/'([a-z]+)'/g)].map(match => match[1])])];
}

/** The models a CLI lists in its own picker (the agents config's `json-models`). */
export function listedModels(catalog: string): string[] {
  return decodeBoundary(JSON.parse(catalog), jsonModels).models.filter(model => model.visibility === 'list').map(model => model.slug);
}

async function installedModels({ executables: [program], models }: AgentConfig, PATH: string): Promise<Array<{ value: string; name: string }>> {
  if (models?.list) return listedModels(await printed(program, [...models.list.args], PATH)).map(value => ({ value, name: modelDisplayName(value) }));
  if (!models?.aliases) return [];
  return shortNames(models, await printed(program, ['--help'], PATH)).map(value => ({ value, name: value === 'default' ? 'Default (recommended)' : value.charAt(0).toUpperCase() + value.slice(1) }));
}

/**
 * `known`, what each agent's chats here showed, with the models of an agent that has shown none yet as
 * its installed CLI names them, without a sign-in. An agent that isn't installed, or is too old to say,
 * stays without.
 */
export async function withStartingModels(known: Partial<Record<string, SessionAgentChoices>>, PATH = getShellPath()): Promise<Partial<Record<string, SessionAgentChoices>>> {
  const read = await Promise.all(CONFIGURED_AGENT_IDS.map(async agent => {
    const config = agentConfig(agent);
    // New Session has a model menu only for these.
    if (!config?.chat?.profileModel || known[agent]?.model) return [];
    const options = await installedModels(config, PATH).catch(() => []);
    return options.length ? [[agent, { ...known[agent], model: { id: 'model', name: 'Model', category: 'model', currentValue: '', options } }] as const] : [];
  }));
  return { ...known, ...Object.fromEntries(read.flat()) };
}

/** The entry of a chat's own list that a short name means there: `opus` is `opus[1m]` for some accounts. */
export function shortNameOption<T extends { value: string }>(agent: string, wanted: string, options: readonly T[]): T | undefined {
  if (!agentConfig(agent)?.models?.aliases || !/^[a-z]+$/.test(wanted)) return undefined;
  return options.find(option => option.value.split(/[^a-z]+/).includes(wanted));
}

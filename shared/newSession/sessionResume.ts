import { isAgentFarmLaunchCommand, type CustomCommandResume } from '../types/customCommandResume';
import type { AppConfig } from '../types/config';
import { DEFAULT_PANE_CHAT_AGENT, type PaneChatAgent } from '../types/paneChat';

/** The config Settings' Session launch defaults live in: the legacy global and each agent's own. */
type SessionDefaultsConfig = Pick<AppConfig, 'defaultSessionCommand' | 'defaultSessionCommands' | 'defaultSessionResume' | 'customCommands' | 'sessionProfilesEnabled'>;

/** Every command Settings saved as a Session default: the legacy global one, and each agent's own (#2023). */
function savedDefaultCommands(config: SessionDefaultsConfig): (string | undefined)[] {
  return [config.defaultSessionCommand, ...Object.values(config.defaultSessionCommands ?? {})];
}

/**
 * The launch command Settings saved for `agent`'s new Sessions (#2023). An agent
 * without its own gets the saved wrapper: configManager moves every legacy global command it can
 * name an agent for to that agent, so what stays global is a wrapper that suits them all.
 */
export function sessionDefaultCommand(config: Pick<AppConfig, 'defaultSessionCommand' | 'defaultSessionCommands'> | null | undefined, agent: PaneChatAgent): string {
  return config?.defaultSessionCommands?.[agent] ?? config?.defaultSessionCommand ?? '';
}

/**
 * The resume template a Session made in Create New starts with (T-63 build 8). Create New has no
 * resume options: Pane reconnects a chat Session itself, and Agent Farm resumes a profile or plain
 * Claude/Codex. Only a custom launch command needs a template, and it comes from Settings: the
 * saved custom command's own, or Session defaults' for a Session defaults command.
 */
export function settingsResume(
  config: SessionDefaultsConfig | null,
  launchCommand: string,
): CustomCommandResume | null {
  const command = launchCommand.trim();
  if (!command || !config) return null;
  const saved = config.customCommands?.find(item => item.command.trim() === command);
  if (saved) return saved.resume ?? null;
  if (savedDefaultCommands(config).some(defaultCommand => (defaultCommand ?? '').trim() === command)) return config.defaultSessionResume ?? null;
  return null;
}

/** A command OpenCode Sessions accept: `opencode` itself, after optional `NAME=value` or `env` prefixes. */
const DIRECT_OPENCODE_COMMAND = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:env\s+(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*)?(?:\S*[\\/])?opencode(?:\.exe)?(?:\s|$)/i;

/**
 * Whether the computer that creates the Session should apply `agent`'s saved default itself, because
 * the default runs an Agent Farm profile and only that computer knows which agent the profile runs.
 * A profile saved for every agent is still offered to Claude as it stands.
 */
export function hostChecksDefault(config: SessionDefaultsConfig | null, agent: PaneChatAgent): boolean {
  return isAgentFarmLaunchCommand(sessionDefaultCommand(config, agent))
    && (agent !== DEFAULT_PANE_CHAT_AGENT || config?.defaultSessionCommands?.[agent] !== undefined);
}

/** The launch settings New Session offers for an agent: a command and the resume template paired with it. */
export interface SessionLaunchDefaults {
  launchCommand: string;
  customResume: CustomCommandResume | null;
}

/**
 * The app's default launch settings as offered for `agent` (#2023): the command Settings saved
 * for that agent or a wrapper saved for them all, never another agent's, with the resume template Settings pairs with it.
 * OpenCode Sessions refuse wrappers and custom resume, so such defaults are left out for
 * OpenCode rather than offered and then refused. A saved `agent-farm run` is left out too, as main
 * does: with Profiles on a picked agent runs on its own, and with it off a profile saved for every
 * agent is offered only to the default one, since its own agent can't be told from here.
 */
export function defaultLaunch(config: SessionDefaultsConfig | null, agent: PaneChatAgent): SessionLaunchDefaults {
  const launchCommand = sessionDefaultCommand(config, agent);
  if (isAgentFarmLaunchCommand(launchCommand)
    && (config?.sessionProfilesEnabled || (agent !== DEFAULT_PANE_CHAT_AGENT && config?.defaultSessionCommands?.[agent] === undefined))) {
    return { launchCommand: '', customResume: null };
  }
  if (agent !== 'opencode') return { launchCommand, customResume: settingsResume(config, launchCommand) };
  return { launchCommand: !launchCommand.trim() || DIRECT_OPENCODE_COMMAND.test(launchCommand.trim()) ? launchCommand : '', customResume: null };
}

import { agentConfig } from '../../../../shared/agents';
import type { DefaultPermissionMode } from '../../../../shared/types/config';
import { tokenizeShellCommand } from './agentIdentity';

/**
 * The flags an agent launches with so it acts without Pane asking: its
 * `autoModeArgs` under `auto` when the agents config gives it some, otherwise
 * its `fullAccessArgs` (`ignore`, `approve`, and agents with no auto mode).
 */
export function agentPermissionArgs(agent: string, mode: DefaultPermissionMode | undefined): readonly string[] {
  const terminal = agentConfig(agent)?.terminal;
  if (!terminal) return [];
  return mode === 'auto' && terminal.autoModeArgs ? terminal.autoModeArgs : terminal.fullAccessArgs;
}

/** Whether the agents config gives `agent` an auto mode (`autoModeArgs`). */
export function agentHasAutoMode(agent: string | undefined): boolean {
  return Boolean(agent && agentConfig(agent)?.terminal.autoModeArgs);
}

/**
 * An agent's terminal launch under `defaultPermissionMode`. With `auto`, the
 * `fullAccessArgs` words of a direct launch of an agent with `autoModeArgs`
 * (Claude Code: `--dangerously-skip-permissions`) become those args
 * (`--permission-mode auto`), and the rest of the command is unchanged. Any
 * other mode, an agent with no auto mode, a wrapper (a shell's `-c` string,
 * Agent Farm) or a command that already names the auto-mode flag is returned
 * as it is.
 */
export function withAgentPermissionMode(command: string, agent: string | undefined, mode: DefaultPermissionMode | undefined, platform: NodeJS.Platform = process.platform): string {
  const config = agent ? agentConfig(agent) : undefined;
  const autoModeArgs = config?.terminal.autoModeArgs;
  const fullAccessArgs = config?.terminal.fullAccessArgs ?? [];
  if (mode !== 'auto' || !config || !autoModeArgs || fullAccessArgs.length === 0) return command;
  const spans: Array<{ start: number; end: number }> = [];
  const words = tokenizeShellCommand(command, platform, spans);
  if (!words) return command;
  const executable = words.findIndex(word => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
  const program = executable < 0 ? '' : words[executable].split(/[\\/]/).pop()!.replace(/\.(?:exe|cmd)$/i, '');
  if (!config.executables.includes(program)) return command;
  const args = words.slice(executable + 1);
  if (args.some(word => word === autoModeArgs[0] || word.startsWith(`${autoModeArgs[0]}=`))) return command;
  const at = args.findIndex(word => fullAccessArgs.includes(word));
  if (at < 0) return command;
  // Drop every full-access word; the auto-mode args take the first one's place.
  let result = command;
  for (let index = args.length - 1; index >= at; index -= 1) {
    if (!fullAccessArgs.includes(args[index])) continue;
    const span = spans[executable + 1 + index];
    const replacement = index === at ? autoModeArgs.join(' ') : '';
    const end = replacement ? span.end : span.end + (/^\s+/.exec(result.slice(span.end))?.[0].length ?? 0);
    result = `${result.slice(0, span.start)}${replacement}${result.slice(end)}`;
  }
  return result;
}

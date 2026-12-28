import type { ProjectDirectory } from '../../../../shared/types/projectDirectory';
import { quoteShellWord } from './shellWord';
import type { RunpaneResolvedTool } from '../../../../shared/types/runpaneOrchestration';
import { agentConfig, agentTerminalCommand } from '../../../../shared/agents';

/**
 * Claude Code settings that make a Session folder readable but not editable.
 * `additionalDirectories` makes it a working directory, so reads pass
 * `permissions.blockReadsOutsideWorkingDirectories` (an `allow` rule alone does
 * not); the `Edit` deny rule takes back the write access a working directory
 * gets (Claude Code applies `Edit` rules to every file-editing tool and ignores
 * `Write` path rules).
 * A single `--settings` value, unlike the variadic `--add-dir`, cannot swallow a
 * launch prompt argument and keeps `claudeResumeBase` able to parse the command.
 */
export function claudeSessionFolderSettings(folder: string) {
  return claudeFolderSettings([{ path: folder, editable: false }]);
}

export function claudeFolderSettings(folders: readonly ProjectDirectory[]) {
  const deny = folders.filter(folder => !folder.editable).map(folder => {
    const absolute = folder.path.replace(/^([A-Za-z]):[\\/]/, (_, drive: string) => '/' + drive.toLowerCase() + '/')
      .replaceAll('\\', '/').replace(/\/+$/u, '');
    return 'Edit(/' + absolute + '/**)';
  });
  return { permissions: { additionalDirectories: folders.map(folder => folder.path), deny } };
}

/** Whether a `--settings` value is exactly the Session folder access Pane gave a Claude terminal for `folder`. */
export function isSessionFolderSettings(value: string, folder: string): boolean {
  try { return JSON.stringify(JSON.parse(value)) === JSON.stringify(claudeSessionFolderSettings(folder)); }
  catch { return false; }
}

/**
 * The tool with read access to its Pane's Session folder, when Pane can grant it
 * through the agent's own flags. Only Claude Code's built-in template on macOS
 * and Linux gets a flag: Codex's built-in template runs without a sandbox, and
 * every Codex sandbox mode reads the whole disk (its `--add-dir` grants writes).
 * Wrapper and custom commands own their flags; they get only `PANE_SESSION_DIR`.
 */
export function withSessionFolderAccess(
  tool: RunpaneResolvedTool,
  folder: string,
  platform: NodeJS.Platform = process.platform,
): RunpaneResolvedTool {
  // Only an agent whose config accepts Session folder settings, on its plain built-in launch.
  if (platform === 'win32' || !tool.agent || !agentConfig(tool.agent)?.chat?.adapter?.sessionFolderSettingsMeta || tool.launchMode || tool.command !== agentTerminalCommand(tool.agent)) {
    return tool;
  }
  const quoted = `'${JSON.stringify(claudeSessionFolderSettings(folder)).replace(/'/gu, `'\\''`)}'`;
  return { ...tool, command: `${tool.command} --settings ${quoted}` };
}

/** Inject flags only into Pane's own commands. Other launchers can read PANE_EXTRA_DIRECTORIES. */
export function terminalFolderAccess(
  agent: RunpaneResolvedTool['agent'], initial: string, command: string, folders: readonly ProjectDirectory[],
  shell: string | undefined, wsl: boolean, sessionFolder?: string,
) {
  if (!folders.length) return { command };
  const config = agent && agentConfig(agent);
  const preset = agent && agentTerminalCommand(agent);
  const worker = sessionFolder && preset && withSessionFolderAccess({ agent, title: '', command: preset }, sessionFolder).command;
  if (!config || (initial !== preset && initial !== worker && initial !== config.executables[0])) {
    return { command, warning: 'This launcher controls folder access. Pane shares paths through PANE_EXTRA_DIRECTORIES.' };
  }
  const args: string[] = [];
  if (config.chat?.adapter?.sessionFolderSettingsMeta) {
    const settings = claudeFolderSettings(folders);
    if (!wsl) return { command, settings };
    args.push('--settings', quoteShellWord(JSON.stringify(settings), 'bash')!);
  } else if (config.terminal.editableDirectoryFlag) {
    for (const folder of folders) {
      if (!folder.editable) continue;
      const word = quoteShellWord(folder.path, wsl ? 'bash' : shell);
      if (!word) return { command, warning: 'This shell cannot quote the extra folder "' + folder.path + '". Open the tab in another shell.' };
      args.push(config.terminal.editableDirectoryFlag, word);
    }
  } else {
    return { command };
  }
  // Before any positional prompt or resume subcommand.
  const end = config.executables[0].length;
  return { command: args.length ? command.slice(0, end) + ' ' + args.join(' ') + command.slice(end) : command };
}

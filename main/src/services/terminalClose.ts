import { commandOf, type TerminalCloseCheck, type ToolPanel } from '../../../shared/types/panels';
import { readTerminalProcesses } from '../utils/foregroundProcess';
import { programsUnderShell, readProcessTable } from '../utils/processTree';
import { isShellProcessName, normalizeProcessName } from './agents/agentIdentity';
import { terminalPanelManager } from './terminalPanelManager';

function running(executables: string[]): TerminalCloseCheck {
  const names = executables.map(name => name.split(/[\\/]/u).pop()).filter((name): name is string => !!name);
  return { state: 'running', names: [...new Set(names)] };
}

async function windowsProcesses(pid: number, id: string): Promise<TerminalCloseCheck> {
  // As in shellRunsNothing, double-check an empty read before dismissing an agent.
  for (let attempt = 0; attempt < 2; attempt++) {
    const table = await readProcessTable();
    const shell = table.find(row => row.pid === pid);
    // Windows can't see the programs inside a WSL distribution.
    if (!shell || !isShellProcessName(shell.executable)) return { state: 'unknown' };
    const gitBash = normalizeProcessName(shell.executable) === 'bash';
    const programs = programsUnderShell(table, pid, gitBash);
    if (programs.length) return running(table.filter(row => programs.includes(row.pid)).map(row => row.executable));
    // Git Bash scripts can launch an agent outside the Windows process tree.
    // A live read fails closed if the emulator is unavailable. Refresh the
    // screen mode too: an alternate-screen footer can wrap onto a lone '#'
    // before the emulator pushes its next update.
    const [line] = gitBash ? await Promise.all([
      terminalPanelManager.getCleanTerminalScrollback(id, 1),
      terminalPanelManager.waitForTerminalState(id),
    ]) : [];
    const snapshot = terminalPanelManager.getTerminalSnapshot(id);
    if (gitBash) {
      const prompt = snapshot?.screenText?.trimEnd().split('\n').at(-1)?.trim();
      if (snapshot?.isAlternateScreen !== false || (prompt !== '$' && prompt !== '#') || line?.trim() !== prompt) {
        return { state: 'unknown' };
      }
    }
    if (!snapshot?.agentType) break;
  }
  return { state: 'idle' };
}

/** Read-only. Only the renderer asks, before it removes a tab from the layout. */
export async function checkTerminalClose(panel: ToolPanel): Promise<TerminalCloseCheck> {
  const id = panel.id;
  if (!terminalPanelManager.isCommandLive(id)) return { state: 'idle' };
  if (commandOf(panel)) return running([]);
  const shellPid = () => terminalPanelManager.getPanelPids().find(row => row.panelId === id)?.pid;
  const pid = shellPid();
  if (!pid) return { state: 'unknown' };
  const foreground = terminalPanelManager.getForegroundProcess(id);
  if (foreground && !foreground.isShell) return running([foreground.name]);
  const activity = terminalPanelManager.getLastActivity(id);
  try {
    let result: TerminalCloseCheck;
    if (process.platform === 'win32') {
      result = await windowsProcesses(pid, id);
    } else {
      const processes = await readTerminalProcesses(pid);
      if (!processes) return { state: 'unknown' };
      if (!isShellProcessName(processes.shell)) return running([processes.shell]);
      result = processes.foreground !== pid || processes.jobs.length ? running(processes.jobs) : { state: 'idle' };
    }
    // The same shell can start a new job while the process table is in flight.
    if (result.state === 'idle' && (shellPid() !== pid || terminalPanelManager.getLastActivity(id) !== activity)) {
      return { state: 'unknown' };
    }
    return result;
  } catch {
    return { state: 'unknown' };
  }
}

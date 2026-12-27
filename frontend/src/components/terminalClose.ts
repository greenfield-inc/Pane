import { create } from 'zustand';
import type { TerminalCloseCheck, ToolPanel } from '../../../shared/types/panels';
import { shownHostId, useConfigStore } from '../stores/configStore';
import { usePanelStore } from '../stores/panelStore';

interface Request {
  title: string;
  message: string;
  resolve: (close: boolean) => void;
}

export const useCloseStore = create<{ request: Request | null }>(() => ({ request: null }));
let checking = false;

export async function confirmTerminalClose(panel: ToolPanel): Promise<boolean> {
  const { config } = useConfigStore.getState();
  if (config?.terminalConfirmClose === false) return true;
  if (checking) return false;
  checking = true;
  const stillOpen = () => shownHostId(useConfigStore.getState().config) === shownHostId(config)
    && usePanelStore.getState().panels[panel.sessionId]?.some(tab => tab.id === panel.id);
  try {
    let check: TerminalCloseCheck;
    try {
      check = await window.electronAPI.invoke('terminal:close-check', panel.id);
    } catch {
      check = { state: 'unknown' };
    }
    if (!stillOpen()) return false;
    if (check?.state === 'idle') return true;
    const message = check?.state === 'running'
      ? check.names.length
        ? `Closing this tab will stop ${check.names.slice(0, 4).join(', ')}${check.names.length > 4 ? ' and other processes' : ''}.`
        : 'Closing this tab will stop the running command.'
      : 'Pane couldn’t check what’s running in this terminal. Closing it may stop running processes.';
    const confirmed = await new Promise<boolean>(resolve => {
      useCloseStore.setState({ request: { title: panel.title, message, resolve } });
    });
    return confirmed && stillOpen();
  } finally {
    checking = false;
  }
}

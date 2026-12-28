import { Copy, Pause, Play, Square } from 'lucide-react';
import type { ChatAgentEntry, ChatPanelState } from '../../../../shared/types/chatTab';
import { commandOf, pausedMarkOf, type ToolPanel } from '../../../../shared/types/panels';
import { chatAgentLabel } from '../../../../shared/chatAgentMenu';
import { cn } from '../../utils/cn';
import { runPauseAction } from '../../utils/pause';
import { runCommandAgain } from '../../utils/runCommandAgain';
import { copyConversation } from '../chatTab/copyConversation';
import type { DropdownItem } from '../ui/Dropdown';

/** Resume's play mark is filled, as in the Pane and Session menus. */
const FilledPlay = ({ className }: { className?: string }) => <Play className={cn(className, 'fill-current')} />;

/** Copy conversation, for a chat. */
export function copyConversationItems(panel: ToolPanel, agents: readonly ChatAgentEntry[] | undefined): DropdownItem[] {
  if (panel.type !== 'chat') return [];
  // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
  const chat = panel.state.customState as ChatPanelState | undefined;
  return chat ? [{
    id: 'copy-conversation', label: 'Copy conversation', icon: Copy,
    onClick: () => void copyConversation(window.electronAPI.chatTab, panel.id, chatAgentLabel(agents, chat.agent)),
  }] : [];
}

/** Pause or resume a terminal, or stop or rerun its command. `noun`: what the menu calls it. */
export function pauseItems(panel: ToolPanel, noun: 'tab' | 'agent'): DropdownItem[] {
  const paused = pausedMarkOf(panel);
  // A tab its Session's move stopped starts again only through the move.
  if (panel.type !== 'terminal' || paused?.by === 'move') return [];
  const command = commandOf(panel);
  if (command?.finishedAt) return [{ id: 'run-again', label: 'Run again', icon: FilledPlay, onClick: () => void runCommandAgain(panel) }];
  if (command) return [{ id: 'pause', label: 'Stop command', icon: Square, onClick: () => void runPauseAction({ kind: 'panel', id: panel.id, command: true }, true) }];
  return [paused
    ? { id: 'resume', label: `Resume ${noun}`, icon: FilledPlay, onClick: () => void runPauseAction({ kind: 'panel', id: panel.id }, false) }
    : { id: 'pause', label: `Pause ${noun}`, icon: Pause, onClick: () => void runPauseAction({ kind: 'panel', id: panel.id }, true) }];
}

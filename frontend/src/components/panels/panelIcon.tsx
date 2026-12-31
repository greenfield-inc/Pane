import type React from 'react';
import { Terminal, GitBranch, FileCode, FileDiff, FileText, FolderTree, BarChart3, Globe, Monitor, Smartphone } from 'lucide-react';
import type { EditorPanelState, TerminalPanelState, ToolPanel, ToolPanelType } from '../../../../shared/types/panels';
import { agentIdIcon, getCliBrandIcon } from '../ui/brandIconRegistry';
import type { ChatPanelState } from '../../../../shared/types/chatTab';

/** The tab icon for a panel type; an agent terminal gets its CLI's brand icon. Shared by desktop and the Remote Pane PWA. */
export function getPanelIcon(type: ToolPanelType, panel?: Pick<ToolPanel, 'title'> & Partial<Pick<ToolPanel, 'state'>>, iconClass = 'w-4 h-4'): React.ReactNode {
  switch (type) {
    case 'terminal': {
      // SAFETY: Terminal panels store their agent identity in TerminalPanelState.
      const agent = (panel?.state?.customState as TerminalPanelState | undefined)?.agentType;
      if (agent) return agentIdIcon(agent, iconClass);
      if (panel?.title) {
        const brandIcon = getCliBrandIcon(panel.title, iconClass);
        if (brandIcon) return brandIcon;
      }
      return <Terminal className={iconClass} />;
    }
    case 'chat': {
      // SAFETY: The panel type discriminator determines the custom-state shape.
      const agent = (panel?.state?.customState as ChatPanelState | undefined)?.agent;
      return agentIdIcon(agent, iconClass);
    }
    case 'diff':
      return <GitBranch className={iconClass} />;
    case 'explorer':
      return <FolderTree className={iconClass} />;
    case 'notes':
      return <FileText className={iconClass} />;
    case 'editor': {
      // SAFETY: The panel type discriminator determines the custom-state shape.
      const state = panel?.state?.customState as EditorPanelState | undefined;
      return state?.diff ? <FileDiff className={iconClass} /> : <FileText className={iconClass} />;
    }
    case 'logs':
      return <FileCode className={iconClass} />;
    case 'dashboard':
      return <BarChart3 className={iconClass} />;
    case 'browser':
      return <Globe className={iconClass} />;
    case 'device':
      return <Smartphone className={iconClass} />;
    case 'computer':
      return <Monitor className={iconClass} />;
    default:
      return null;
  }
}

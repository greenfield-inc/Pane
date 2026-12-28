import { useMemo, useState } from 'react';
import { FileText, Globe, Plus, Terminal, TerminalSquare } from 'lucide-react';
import type { ComputerPanelState } from '../../../shared/types/computerScreen';
import type { PanelCreateOptions } from '../types/panelComponents';
import { isNotesEnabled, useConfigStore } from '../stores/configStore';
import { visibleAgentPresets } from '../utils/agentPresets';
import { useComputerItems } from './ComputerMenu';
import { cn } from '../utils/cn';
import { Dropdown, type DropdownItem } from './ui/Dropdown';
import { getCliBrandIcon } from './ui/brandIconRegistry';

/** A tool the Session "+" menu can open as a tab. */
export interface SessionToolSpec extends PanelCreateOptions {
  type: 'terminal' | 'browser' | 'notes' | 'computer';
  /** The computer whose screen a `computer` tab shows. */
  computer?: ComputerPanelState;
}

/** One thing the Session stage can open, as its "+" menu and an empty right side offer it. */
export interface SessionTool {
  id: string;
  name: string;
  icon: React.ReactNode;
  /** One of the built-in agents. */
  isAgent?: boolean;
  spec: SessionToolSpec;
}

const ICON = 'h-3.5 w-3.5 flex-shrink-0';

/** Everything a Session's stage can open now, in the "+" menu's order. */
export function useSessionTools(): SessionTool[] {
  const customCommands = useConfigStore(state => state.config?.customCommands);
  const notesEnabled = useConfigStore(state => isNotesEnabled(state.config));
  return useMemo<SessionTool[]>(() => [
    ...(notesEnabled ? [{ id: 'notes', name: 'Notes', icon: <FileText className={ICON} />, spec: { type: 'notes' as const, title: 'Notes' } }] : []),
    { id: 'terminal', name: 'Terminal', icon: <Terminal className={ICON} />, spec: { type: 'terminal', title: 'Terminal' } },
    { id: 'browser', name: 'Browser', icon: <Globe className={ICON} />, spec: { type: 'browser', title: 'Browser' } },
    ...visibleAgentPresets().map(preset => ({
      id: `preset-${preset.id}`,
      name: preset.title,
      icon: getCliBrandIcon(preset.iconKey, ICON),
      isAgent: true,
      spec: { type: 'terminal' as const, title: preset.title, initialCommand: preset.command },
    })),
    ...(customCommands ?? []).map((command, index) => ({
      id: `custom-${index}`,
      name: command.name,
      icon: getCliBrandIcon(command.command, ICON) ?? <TerminalSquare className={ICON} />,
      spec: { type: 'terminal' as const, savedCommand: command },
    })),
  ], [customCommands, notesEnabled]);
}

/** A tool as a menu row shows it. */
export const toolLabel = ({ icon, name }: SessionTool) => (
  <span className="flex min-w-0 items-center gap-2">{icon}<span className="truncate">{name}</span></span>
);

/**
 * The Session stage's "+" menu: the same tools a pane's Add tool menu offers —
 * a terminal, a browser, the built-in agents, and saved custom commands — opened
 * as tabs in the Session's workspace, then the person's other computers, whose screens open as tabs.
 */
export function SessionAddToolMenu({ onAdd, disabled = false, inHeader = false }: {
  onAdd: (tool: SessionToolSpec) => void;
  disabled?: boolean;
  /** Beside a header's controls (the title bar, a tile's header), sized like them. */
  inHeader?: boolean;
}) {
  const tools = useSessionTools();
  const [open, setOpen] = useState(false);
  const computers = useComputerItems(open, onAdd);
  const items = useMemo<DropdownItem[]>(() => tools.map(tool => ({
    id: tool.id,
    label: toolLabel(tool),
    onClick: () => onAdd(tool.spec),
  })), [tools, onAdd]);

  return (
    <Dropdown
      trigger={(
        <button
          type="button"
          aria-label="Add tool"
          disabled={disabled}
          className={cn('needs-full-access inline-flex flex-shrink-0 items-center justify-center rounded hover:bg-surface-hover hover:text-text-primary disabled:opacity-50',
            inHeader ? 'h-8 w-8 text-text-secondary' : 'h-7 w-7 text-text-tertiary')}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
      items={[...items, ...computers.items]}
      submenu={computers.submenu}
      onOpenChange={setOpen}
      position="bottom-left"
      width="md"
    />
  );
}

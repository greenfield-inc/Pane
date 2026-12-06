import { Maximize2, Minimize2 } from 'lucide-react';
import { useHotkeyStore } from '../../stores/hotkeyStore';
import { isExpandedTab, toggleExpandedTab } from '../../stores/expandedTabStore';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import type { DropdownItem } from '../ui/Dropdown';
import { coveredByMaximize, expandTargets } from './expandTargets';

/**
 * The Expand (or Collapse) item for a tab's right-click menu. `before` runs first, such as
 * selecting the tab, so the tab that expands is the one shown.
 */
export function expandMenuItem(id: string, before?: () => void): DropdownItem {
  const expanded = isExpandedTab(id);
  const keys = useHotkeyStore.getState().hotkeys.get('toggle-expand-tab')?.keys;
  return {
    id: 'expand',
    label: expanded ? 'Collapse' : 'Expand',
    icon: expanded ? Minimize2 : Maximize2,
    shortcut: keys ? formatKeyDisplay(keys) : undefined,
    // Under a maximized region it would be drawn over it (K-3). A tab not in view isn't registered:
    // the item shows it first.
    disabled: !expanded && (() => { const target = expandTargets().get(id); return target !== undefined && coveredByMaximize(target); })(),
    onClick: () => { before?.(); void toggleExpandedTab(id); },
  };
}

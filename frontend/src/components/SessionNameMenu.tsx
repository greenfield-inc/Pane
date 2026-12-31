import { useState, type MouseEvent, type ReactElement } from 'react';
import type { ToolPanel } from '../../../shared/types/panels';
import { useChatAgents } from '../stores/chatAgentsStore';
import { isChatTabsEnabled, useConfigStore } from '../stores/configStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { usePanelStore } from '../stores/panelStore';
import { useReadOnlyHost } from '../stores/readOnlyHostStore';
import { SwitchToChatDialog } from './panels/SwitchToChat';
import { switchToChatMenuItems } from './panels/switchToChatMenu';
import { copyConversationItems, pauseItems } from './panels/tabMenuItems';
import { Dropdown } from './ui/Dropdown';

/** The menu opens on a click; a right-click on its trigger is one too. */
export function openMenuOnRightClick(event: MouseEvent<HTMLElement>): void {
  event.preventDefault();
  event.currentTarget.click();
}

/** A Session's name, which opens its conversation's menu on a click or a right-click. */
export function SessionNameMenu({ sessionId, className, children }: {
  sessionId: string;
  className?: string;
  /** The name: a button once there is a menu to open. */
  children: (opensMenu: boolean) => ReactElement;
}) {
  const record = useOrchestrationSessionStore(state => state.sessions.find(session => session.id === sessionId));
  const panel = usePanelStore(state => record && state.panels[record.internalSessionId]?.find(candidate => candidate.id === record.panelIds[record.agent]));
  const chatTabsEnabled = useConfigStore(state => isChatTabsEnabled(state.config));
  const agents = useChatAgents(window.electronAPI?.chatTab);
  const readOnly = useReadOnlyHost();
  const [switching, setSwitching] = useState<ToolPanel | null>(null);
  const items = !panel ? [] : [
    ...copyConversationItems(panel, agents),
    ...(readOnly ? [] : [
      ...(panel.type === 'chat' ? [] : switchToChatMenuItems(panel, chatTabsEnabled, agents, () => setSwitching(panel))),
      ...pauseItems(panel, 'agent'),
    ]),
  ];
  return (
    <>
      {items.length === 0 ? children(false)
        : <Dropdown className={className} position="bottom-left" menuLabel={`${record?.name ?? 'Session'} actions`} trigger={children(true)} items={items} />}
      {switching && <SwitchToChatDialog panel={switching} isOpen onClose={() => setSwitching(null)} />}
    </>
  );
}

/** The name as a tile's header, and the row above the chat in a window with no Pane title bar, show it. */
export function SessionHeaderName({ sessionId, name }: { sessionId: string; name: string }) {
  return (
    <SessionNameMenu sessionId={sessionId} className="flex min-w-0">
      {opensMenu => opensMenu ? (
        <button type="button" onContextMenu={openMenuOnRightClick}
          className="min-w-0 truncate rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle">{name}</button>
      ) : <span className="truncate">{name}</span>}
    </SessionNameMenu>
  );
}

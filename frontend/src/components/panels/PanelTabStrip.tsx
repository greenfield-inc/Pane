/**
 * PanelTabStrip: renders a horizontal strip of panel tab items.
 *
 * Shared by the primary group (via PanelTabBar) and secondary groups
 * (via PanelGroupView) so there is one tab-rendering implementation.
 */

import { isReadOnlyHost, useReadOnlyHost } from '../../stores/readOnlyHostStore';
import React, { useCallback, useEffect, useState, useRef, useMemo, useSyncExternalStore } from 'react';
import { Copy, Keyboard, Pause, Pencil, Play, Radio, Square, X } from 'lucide-react';
import { cn } from '../../utils/cn';
import { isImeComposing } from '../../utils/ime';
import { ToolPanel, LogsPanelState, commandOf, pausedMarkOf, type BrowserPanelState } from '../../../../shared/types/panels';
import type { ChatPanelState } from '../../../../shared/types/chatTab';
import { offersViewLive, streamChoices, streamingKey, viewLive } from '../../../../shared/utils/streamChoice';
import { Dropdown, type DropdownItem } from '../ui/Dropdown';
import { runPauseAction } from '../../utils/pause';
import { runCommandAgain } from '../../utils/runCommandAgain';
import { useHotkeyStore } from '../../stores/hotkeyStore';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import { Tooltip } from '../ui/Tooltip';
import { Kbd } from '../ui/Kbd';
import { usePanelStore } from '../../stores/panelStore';
import { showActionError } from '../../stores/errorStore';
import { PanelTabStatusDot } from './PanelTabStatusDot';
import { tabShowsPaused } from '../../utils/tabPaused';
import type { PanelTabPresentationResolver } from '../../types/panelComponents';
import { getPanelTabId, getPanelTabPanelId } from './panelTabIds';
import { getPanelIcon } from './panelIcon';
import { focusChatSoon, useFocusRegionStore } from '../../services/regionFocus';
import { editorPanelState, pinEditorPanel } from '../../services/openFileInEditor';
import { isChatTabsEnabled, useConfigStore } from '../../stores/configStore';
import { SwitchToChatDialog } from './SwitchToChat';
import { switchToChatMenuItems } from './switchToChatMenu';
import { useChatAgents } from '../../stores/chatAgentsStore';
import { ChatTabIcon } from '../chatTab/chatPhoto';
import { copyConversation } from '../chatTab/copyConversation';
import { chatAgentLabel } from '../../../../shared/chatAgentMenu';
import { expandMenuItem } from '../expand/expandMenu';
import { browserExpandId, computerExpandId, useExpandedTabStore } from '../../stores/expandedTabStore';
import { useComputerScreens } from '../../stores/computerScreens';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PanelTabStripProps {
  /** Panels in layout order (no re-sort). */
  panels: ToolPanel[];
  /** Currently active (visible) panel in this group. */
  activePanelId: string | null;
  /** Called when the user clicks a tab. */
  onPanelSelect: (panel: ToolPanel) => void;
  /** Called when the user clicks a tab's close button. */
  onPanelClose: (panel: ToolPanel) => void;
  /** Whether this is the primary group (shown in PanelTabBar; hides shortcut hints in strip). */
  isPrimary?: boolean;
  /** Whether this strip is inside a focused group. */
  isFocused?: boolean;
  /**
   * Quiet focus (D-237): the active tab keeps its accent only while this is the
   * focused group and keyboard focus is in the main area; otherwise it dims.
   */
  quietFocus?: boolean;
  /** Show shortcut hints (only for primary group in PanelTabBar). */
  showShortcutHints?: boolean;
  /** Keep close buttons visible when the strip lives in window chrome. */
  alwaysShowClose?: boolean;
  /**
   * Visual variant: 'bar' is the full-size strip used by the primary tab bar;
   * 'compact' is the slim treatment used by the group strip rows on split
   * panes (roughly half height, smaller type, shrink-wrapped tabs).
   */
  variant?: 'bar' | 'compact';

  // --- Drag-and-drop ---
  /** Called when a drag starts on a tab. */
  onDragStart?: (panelId: string) => void;
  /** Called when a drag ends (regardless of drop). */
  onDragEnd?: () => void;
  /** Called when a tab is dropped onto the strip (reorder). */
  onStripDrop?: (panelId: string, insertIndex: number) => void;
  /** Whether a tab drag is currently in progress (to show drop targets). */
  isTabDragging?: boolean;
  /** The panel id being dragged (to highlight the source). */
  draggedPanelId?: string | null;
  /** Optional per-panel title/disabled presentation override. */
  getPanelTabPresentation?: PanelTabPresentationResolver;
  /** Stable group/strip namespace used for tab and tabpanel relationships. */
  idNamespace: string;
}

/** Resume's play mark is filled, as in the Pane and Session menus. */
const FilledPlay = ({ className }: { className?: string }) => <Play className={cn(className, 'fill-current')} />;

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const PanelTabStrip: React.FC<PanelTabStripProps> = React.memo(({
  panels,
  activePanelId,
  onPanelSelect,
  onPanelClose,
  isPrimary = false,
  isFocused = false,
  quietFocus = false,
  showShortcutHints = false,
  alwaysShowClose = false,
  variant = 'bar',
  onDragStart,
  onDragEnd,
  onStripDrop,
  isTabDragging = false,
  draggedPanelId = null,
  getPanelTabPresentation,
  idNamespace,
}) => {
  // A browser tab's View live item follows which tabs this screen streams; input on a stream changes nothing here.
  useSyncExternalStore(streamChoices.subscribe, streamingKey);
  const compact = variant === 'compact';
  const [editingPanelId, setEditingPanelId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const editInputRef = useRef<HTMLInputElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [stripDropIndex, setStripDropIndex] = useState<number | null>(null);
  const [rovingPanelId, setRovingPanelId] = useState<string | null>(activePanelId ?? panels[0]?.id ?? null);
  const previousActivePanelIdRef = useRef(activePanelId);

  useEffect(() => {
    const activePanelChanged = previousActivePanelIdRef.current !== activePanelId;
    previousActivePanelIdRef.current = activePanelId;
    setRovingPanelId((current) => {
      if (activePanelChanged && panels.some((panel) => panel.id === activePanelId)) return activePanelId;
      if (current && panels.some((panel) => panel.id === current)) return current;
      if (panels.some((panel) => panel.id === activePanelId)) return activePanelId;
      return panels[0]?.id ?? null;
    });
  }, [activePanelId, panels]);

  const [menuPanelId, setMenuPanelId] = useState<string | null>(null);
  const chatTabsEnabled = useConfigStore(state => isChatTabsEnabled(state.config));
  // Read even with chat tabs off: an agent tab still offers Switch to chat, disabled, with Turn on.
  const chatAgents = useChatAgents(window.electronAPI.chatTab);
  // The menus' Expand reads Collapse while one of these tabs is expanded.
  useExpandedTabStore(state => state.expandedId);
  const readOnly = useReadOnlyHost();
  // The tab whose computer this window's keyboard goes to.
  const keyboardPanelId = useComputerScreens(state => (state.keys === null ? undefined : state.screens[state.keys]?.live?.panelId));
  const [switchingPanel, setSwitchingPanel] = useState<ToolPanel | null>(null);
  const hotkeys = useHotkeyStore(s => s.hotkeys);
  const hotkeyDisplay = useCallback((id: string) => {
    const keys = hotkeys.get(id)?.keys;
    return keys ? formatKeyDisplay(keys) : null;
  }, [hotkeys]);

  // --- Rename handlers ---
  const startRename = useCallback((panel: ToolPanel) => {
    if (panel.type === 'diff' || isReadOnlyHost()) return;
    setEditingPanelId(panel.id);
    setEditingTitle(panel.title);
  }, []);

  const handleRenameSubmit = useCallback(async () => {
    if (editingPanelId && editingTitle.trim()) {
      try {
        const response: { success?: boolean; error?: string } | undefined = await window.electron?.invoke('panels:update', editingPanelId, {
          title: editingTitle.trim()
        });
        const panel = panels.find(p => p.id === editingPanelId);
        if (response?.success === false) {
          showActionError('Could not rename the tab', response.error);
        } else if (panel) {
          usePanelStore.getState().updatePanelState({ ...panel, title: editingTitle.trim() });
        }
      } catch (error) {
        console.error('Failed to rename panel:', error);
        showActionError('Could not rename the tab', error);
      }
    }
    setEditingPanelId(null);
    setEditingTitle('');
  }, [editingPanelId, editingTitle, panels]);

  const handleRenameCancel = useCallback(() => {
    setEditingPanelId(null);
    setEditingTitle('');
  }, []);

  const handleRenameKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === 'Enter') {
      handleRenameSubmit();
    } else if (e.key === 'Escape') {
      handleRenameCancel();
    }
  }, [handleRenameSubmit, handleRenameCancel]);

  // --- Close handler ---
  const closePanel = useCallback((panel: ToolPanel) => {
    // Prevent closing logs panel while it's running
    if (panel.type === 'logs') {
      // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
      const logsState = panel.state?.customState as LogsPanelState;
      if (logsState?.isRunning) {
        alert('Cannot close logs panel while process is running. Please stop the process first.');
        return;
      }
    }
    const panelIndex = panels.findIndex((candidate) => candidate.id === panel.id);
    const isFocusable = (candidate: ToolPanel) => !getPanelTabPresentation?.(candidate)?.disabled;
    const focusTarget = panels.slice(panelIndex + 1).find(isFocusable)
      ?? panels.slice(0, panelIndex).reverse().find(isFocusable);
    onPanelClose(panel);
    requestAnimationFrame(() => {
      if (panel.type === 'terminal' && document.getElementById(getPanelTabId(idNamespace, panel.id))) return;
      const preferredTarget = focusTarget
        ? document.getElementById(getPanelTabId(idNamespace, focusTarget.id))
        : null;
      const fallbackTarget = stripRef.current?.querySelector<HTMLElement>('[role="tab"][tabindex="0"]');
      (preferredTarget ?? fallbackTarget)?.focus();
    });
  }, [getPanelTabPresentation, idNamespace, onPanelClose, panels]);

  // --- Drag handlers ---
  const handleDragStart = useCallback((e: React.DragEvent, panelId: string) => {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', panelId);
    onDragStart?.(panelId);
  }, [onDragStart]);

  const handleDragEnd = useCallback(() => {
    onDragEnd?.();
    setStripDropIndex(null);
  }, [onDragEnd]);

  // VS Code midpoint rule: the cursor's half of the hovered tab decides
  // whether the drop inserts before (left half) or after (right half) it.
  const handleStripDragOver = useCallback((e: React.DragEvent, index: number) => {
    if (!isTabDragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const after = e.clientX > rect.left + rect.width / 2;
    setStripDropIndex(index + (after ? 1 : 0));
  }, [isTabDragging]);

  // The empty space after the last tab appends to the strip.
  const handleTrailingDragOver = useCallback((e: React.DragEvent) => {
    if (!isTabDragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setStripDropIndex(panels.length);
  }, [isTabDragging, panels.length]);

  const handleStripDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (draggedPanelId && onStripDrop && stripDropIndex !== null) {
      onStripDrop(draggedPanelId, stripDropIndex);
    }
    setStripDropIndex(null);
  }, [draggedPanelId, onStripDrop, stripDropIndex]);

  const handleStripDragLeave = useCallback(() => {
    setStripDropIndex(null);
  }, []);

  // Focus the rename input when it appears
  const setEditInputRefCallback = useCallback((el: HTMLInputElement | null) => {
    editInputRef.current = el;
    if (el) el.focus();
  }, []);

  // The divider separates the default tool tabs (diff/explorer/browser) from
  // the working tabs. It sits after the RIGHTMOST default in the strip, not
  // after a hardcoded type, so reordering the defaults moves it correctly.
  // Suppressed when the rightmost default is the strip's last tab.
  const lastDefaultIndex = useMemo(() => {
    let last = -1;
    panels.forEach((p, idx) => {
      if (p.type === 'diff' || p.type === 'explorer' || p.type === 'browser') last = idx;
    });
    return last;
  }, [panels]);

  // Shortcut hints are only truthful when the hotkeys actually target this
  // strip's panels: Mod+Shift+1-9 act on the focused group, so hide hints
  // while a different group has focus.
  const mainHasFocus = useFocusRegionStore((state) => state.region === null || state.region === 'main');
  const dimActive = quietFocus && !(isFocused && mainHasFocus);
  const shortcutHintsEnabled = showShortcutHints && isPrimary && isFocused;

  // Memoize the shortcut hints
  const shortcutHints = useMemo(() => {
    if (!shortcutHintsEnabled) return [];
    return panels.map((_, index) =>
      index < 9 ? hotkeyDisplay(`panel-tab-${index + 1}`) ?? undefined : undefined
    );
  }, [shortcutHintsEnabled, panels, hotkeyDisplay]);

  const handleTabKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const currentPanel = panels[index];
    if (!currentPanel) return;
    const currentDisabled = getPanelTabPresentation?.(currentPanel)?.disabled === true;

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (currentDisabled) return;
      onPanelSelect(currentPanel);
      // Enter on a chat tab goes on into its message box; Space only shows the tab (D-328).
      if (event.key === 'Enter' && currentPanel.type === 'chat') focusChatSoon(currentPanel.id);
      return;
    }

    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;

    const navigableIndexes = panels.map((_, panelIndex) => panelIndex);
    if (navigableIndexes.length === 0) return;

    event.preventDefault();
    const currentPosition = navigableIndexes.indexOf(index);
    let targetIndex: number;
    if (event.key === 'Home') targetIndex = navigableIndexes[0];
    else if (event.key === 'End') targetIndex = navigableIndexes[navigableIndexes.length - 1];
    else {
      const step = event.key === 'ArrowRight' ? 1 : -1;
      const start = currentPosition >= 0 ? currentPosition : 0;
      targetIndex = navigableIndexes[(start + step + navigableIndexes.length) % navigableIndexes.length];
    }

    const targetPanel = panels[targetIndex];
    setRovingPanelId(targetPanel.id);
    if (!getPanelTabPresentation?.(targetPanel)?.disabled) onPanelSelect(targetPanel);
    requestAnimationFrame(() => document.getElementById(getPanelTabId(idNamespace, targetPanel.id))?.focus());
  }, [getPanelTabPresentation, idNamespace, onPanelSelect, panels]);

  return (
    <div
      ref={stripRef}
      data-pane-part="tab-bar"
      className={cn(
        "flex items-center overflow-x-auto scrollbar-none min-w-0",
        !compact && "panel-tab-strip",
        dimActive && "panel-tab-strip-dimmed",
        quietFocus && !dimActive && "panel-tab-strip-focused",
        // The strip hugs its tabs so the "+" sits right after the last one;
        // while a tab is being dragged it grows to offer the trailing drop zone.
        compact ? "max-w-full" : isTabDragging ? "flex-1" : "flex-initial max-w-full",
      )}
      onDragLeave={handleStripDragLeave}
    >
      {/* Drag/drop requires tabs to remain siblings, so this semantic tablist
          owns the rendered tab buttons instead of wrapping them. */}
      <div
        role="tablist"
        aria-label="Panel tabs"
        aria-owns={panels
          .filter((panel) => panel.id !== editingPanelId)
          .map((panel) => getPanelTabId(idNamespace, panel.id))
          .join(' ') || undefined}
        className="contents"
      />
      {panels.map((panel, index) => {
        const isPermanent = panel.metadata?.permanent === true;
        const isEditing = editingPanelId === panel.id;
        const isDiffPanel = panel.type === 'diff';
        const presentation = getPanelTabPresentation?.(panel);
        const isDisabled = presentation?.disabled === true;
        const displayTitle = presentation?.title ?? (isDiffPanel ? 'Review' : panel.title);
        const isActive = panel.id === activePanelId;
        const isDragged = panel.id === draggedPanelId;
        const isCompactTab = panel.type === 'diff' || panel.type === 'explorer' || panel.type === 'browser';
        const isPreviewTab = editorPanelState(panel)?.isPreview === true;
        const pausedMark = pausedMarkOf(panel);
        const isPaused = pausedMark !== undefined;
        const command = commandOf(panel);
        // A tab its Session's move stopped starts again only through the move.
        const movePaused = pausedMark?.by === 'move';
        const shortcutHint = shortcutHints[index];
        const tabId = getPanelTabId(idNamespace, panel.id);
        const tabPanelId = getPanelTabPanelId(idNamespace, panel.id);
        const tooltipContent = presentation?.disabledReason || panel.progress || shortcutHint ? (
          <span className="flex flex-col items-start gap-1">
            <span className="text-text-secondary">{presentation?.disabledReason ?? displayTitle}</span>
            {panel.progress && <span className="max-w-xs break-words">{panel.progress}</span>}
            {shortcutHint && (
              <Kbd variant="inline">{shortcutHint}</Kbd>
            )}
          </span>
        ) : null;

        const tabButton = !isEditing ? (
          <button
            id={tabId}
            type="button"
            role="tab"
            data-pane-part="tab"
            aria-selected={isActive}
            data-panel-id={panel.id}
            data-panel-type={panel.type}
            aria-disabled={isDisabled || undefined}
            aria-controls={tabPanelId}
            aria-label={[displayTitle, panel.progress, presentation?.badge?.label].filter(Boolean).join(', ')}
            tabIndex={panel.id === rovingPanelId ? 0 : -1}
            onFocus={() => setRovingPanelId(panel.id)}
            onClick={() => { if (!isDisabled) onPanelSelect(panel); }}
            onDoubleClick={(event) => {
              if (isDisabled) return;
              // Editor tabs pin on double-click (VS Code); other tabs rename.
              if (panel.type === 'editor') { void pinEditorPanel(panel); return; }
              if (!isPermanent && !isDiffPanel) { event.stopPropagation(); startRename(panel); }
            }}
            onKeyDown={(event) => handleTabKeyDown(event, index)}
            className="absolute inset-0 z-0"
          />
        ) : null;

        // The hover tooltip stays hidden while this tab's right-click menu is open, so it never covers the menu.
        const tooltipTab = tooltipContent && tabButton ? <Tooltip content={menuPanelId === panel.id ? null : tooltipContent} side="bottom">{tabButton}</Tooltip> : tabButton;
        const onMenuOpenChange = (open: boolean) => setMenuPanelId(open ? panel.id : current => (current === panel.id ? null : current));
        // Right-click: View live (a page from another computer an agent used), Expand (a browser or computer tab), rename, switch to chat, pause or resume,
        // then close past a divider. A disabled tab offers none.
        // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
        const page = panel.type === 'browser' ? panel.state.customState as BrowserPanelState | undefined : undefined;
        // Only a tab this desktop streams from another computer has a choice (StreamedBrowserPanel).
        const choice = streamChoices.all().get(panel.id);
        const live = choice !== undefined && offersViewLive(choice, page);
        // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
        const chat = panel.type === 'chat' ? panel.state.customState as ChatPanelState | undefined : undefined;
        const copyItems: DropdownItem[] = chat ? [{
          id: 'copy-conversation', label: 'Copy conversation', icon: Copy,
          onClick: () => void copyConversation(window.electronAPI.chatTab, panel.id, chatAgentLabel(chatAgents, chat.agent)),
        }] : [];
        const menuItems: DropdownItem[] = isDisabled ? [] : readOnly ? copyItems : [
          ...(live ? [{ id: 'view-live', label: 'View live', icon: Radio, onClick: () => { viewLive(panel.id, page); onPanelSelect(panel); } }] : []),
          // Fill the window with this tab, then back (T-161); it is shown first so it is the one that expands.
          ...(panel.type === 'browser' || panel.type === 'computer' ? [expandMenuItem((panel.type === 'browser' ? browserExpandId : computerExpandId)(panel.id), () => onPanelSelect(panel))] : []),
          ...(!isPermanent && !isDiffPanel ? [{ id: 'rename', label: 'Rename tab…', icon: Pencil, onClick: () => startRename(panel) }] : []),
          ...copyItems,
          ...switchToChatMenuItems(panel, chatTabsEnabled, chatAgents, () => setSwitchingPanel(panel)),
          ...(panel.type === 'terminal' && !movePaused ? [command?.finishedAt
            ? { id: 'run-again', label: 'Run again', icon: FilledPlay, onClick: () => void runCommandAgain(panel) }
            : command
            ? { id: 'pause', label: 'Stop command', icon: Square, onClick: () => void runPauseAction({ kind: 'panel', id: panel.id, command: true }, true) }
            : isPaused
            ? { id: 'resume', label: 'Resume tab', icon: FilledPlay, onClick: () => void runPauseAction({ kind: 'panel', id: panel.id }, false) }
            : { id: 'pause', label: 'Pause tab', icon: Pause, onClick: () => void runPauseAction({ kind: 'panel', id: panel.id }, true) }] : []),
          ...(!isPermanent ? [{ id: 'close', label: 'Close tab', icon: X, separatorBefore: true, onClick: () => closePanel(panel) }] : []),
        ];
        const contextualTab = tooltipTab && menuItems.length > 0
          ? <Dropdown className="contents" contextMenu menuLabel={`${displayTitle} actions`} width="sm" trigger={tooltipTab} items={menuItems} onOpenChange={onMenuOpenChange} />
          : tooltipTab;
        const tab = (
          <div
            className={cn(
              "group relative inline-flex items-center justify-center whitespace-nowrap select-none",
              isDisabled ? "cursor-not-allowed" : "cursor-default",
              compact
                ? cn(
                    "h-6 text-[11px]",
                    isPermanent ? "px-2" : "px-2 pr-7",
                  )
                : cn(
                    'h-[38px]',
                    isCompactTab
                      ? cn("min-w-[5rem] text-xs", isPermanent ? "px-2" : "px-2 pr-8")
                      : cn("min-w-[8rem] text-sm", isPermanent ? "px-3" : "px-3 pr-8"),
                  ),
              isActive
                ? (dimActive ? "text-text-tertiary" : "text-text-primary")
                : isDisabled
                  ? "text-text-muted opacity-50"
                  : "text-text-tertiary hover:text-text-primary hover:bg-surface-hover",
              isDragged && "opacity-50",
            )}
            draggable={!isEditing && !isDisabled}
            onDragStart={(e) => handleDragStart(e, panel.id)}
            onDragEnd={handleDragEnd}
            onDragOver={(e) => handleStripDragOver(e, index)}
            onDrop={handleStripDrop}
          >
            {contextualTab}
            {/* Strip drop indicator line. Between-tab boundaries render as the
                next tab's left edge; only the strip's end renders a right edge. */}
            {isTabDragging && stripDropIndex === index && (
              <div className="absolute left-0 top-1 bottom-1 w-0.5 bg-interactive z-10" />
            )}
            {isTabDragging && stripDropIndex === index + 1 && index === panels.length - 1 && (
              <div className="absolute right-0 top-1 bottom-1 w-0.5 bg-interactive z-10" />
            )}

            {isEditing ? (
              <input
                ref={setEditInputRefCallback}
                type="text"
                aria-label={`Rename ${displayTitle}`}
                value={editingTitle}
                onChange={(e) => setEditingTitle(e.target.value)}
                onKeyDown={handleRenameKeyDown}
                onBlur={handleRenameSubmit}
                className={cn(
                  "relative z-20 px-1 bg-bg-primary border border-border-primary rounded outline-none focus:border-border-focus focus:ring-1 focus:ring-border-focus text-text-primary",
                  compact ? "text-[11px]" : "text-sm",
                )}
                onClick={(e) => e.stopPropagation()}
                style={{ width: `${Math.max(50, editingTitle.length * 8)}px` }}
              />
            ) : (
              <span className={cn(
                "relative z-10 pointer-events-none inline-flex items-center justify-center min-w-0",
                compact ? "gap-1" : "gap-2",
                isPaused && !isActive && "opacity-60",
              )}>
                {(panel.type === 'terminal' || panel.type === 'chat') && (
                  <PanelTabStatusDot panelId={panel.id} sessionId={panel.sessionId} paused={tabShowsPaused(panel)} ended={Boolean(commandOf(panel)?.finishedAt)} />
                )}
                {presentation?.icon ?? (panel.type === 'chat'
                  ? <ChatTabIcon panel={panel} size={compact ? 14 : 16} fallback={getPanelIcon(panel.type, panel, compact ? 'w-3.5 h-3.5 flex-shrink-0' : 'w-4 h-4 flex-shrink-0')} />
                  : getPanelIcon(panel.type, panel, compact ? 'w-3.5 h-3.5 flex-shrink-0' : 'w-4 h-4 flex-shrink-0'))}
                {/* Bold marks the primary group's strip: the group the top
                    bar's tool tabs and the un-split gesture belong to.
                    The title is the only shrinkable element in the tab, so
                    squeezed tabs truncate the text instead of crushing the
                    status dot / icon or spilling under the close button. */}
                <span className={cn(
                  "min-w-0 truncate",
                  compact && isPrimary && "font-semibold",
                  isPreviewTab && "italic",
                  isPaused && (isActive ? "text-text-secondary" : "text-text-tertiary"),
                )}>{displayTitle}{panel.progress && <span className="font-normal text-text-secondary"> · {panel.progress}</span>}</span>
                {panel.id === keyboardPanelId && <Keyboard className="h-3.5 w-3.5 flex-shrink-0 text-interactive" role="img" aria-label="Has your keyboard" />}
                {presentation?.badge && (
                  <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-status-warning px-[5px] text-[11px] font-semibold tabular-nums text-text-on-status-warning" title={presentation.badge.label} data-testid="panel-tab-badge">
                    {presentation.badge.count}
                  </span>
                )}
              </span>
            )}

            {!isPermanent && !isEditing && (
              <button
                type="button"
                aria-label={`Close ${displayTitle}`}
                className={cn(
                  "needs-full-access absolute z-20 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded transition-opacity transition-colors text-text-muted hover:bg-surface-hover hover:text-status-error focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle",
                  alwaysShowClose ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
                  compact ? "right-1" : "right-1.5",
                )}
                onClick={(e) => { e.stopPropagation(); closePanel(panel); }}
              >
                <X className="w-2.5 h-2.5" />
              </button>
            )}
          </div>
        );

        const showDividerAfter = !compact && index === lastDefaultIndex && index < panels.length - 1;
        const divider = showDividerAfter ? (
          <div className="h-4 w-px bg-border-primary mx-1 flex-shrink-0" aria-hidden="true" />
        ) : null;

        return <React.Fragment key={panel.id}>{tab}{divider}</React.Fragment>;
      })}
      {/* Trailing drop target: the strip's empty space appends after the last tab */}
      {isTabDragging && (
        <div
          className="flex-1 self-stretch min-w-8"
          onDragOver={handleTrailingDragOver}
          onDrop={handleStripDrop}
        />
      )}
      {switchingPanel && <SwitchToChatDialog panel={switchingPanel} isOpen onClose={() => setSwitchingPanel(null)} />}
    </div>
  );
});

PanelTabStrip.displayName = 'PanelTabStrip';

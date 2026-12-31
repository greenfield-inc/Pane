/**
 * PanelGroupView: renders a single tab group within the split layout.
 *
 * Each group has:
 * - A tab strip row once the pane is split: the group's working tabs and a
 *   "+" for adding a tool to this group. It occupies a layout row so it
 *   pushes content down instead of covering it. Single-group panes render no
 *   strip here at all (the top bar is the strip then).
 * - An absolute-positioned panel stack (the editor-stage pattern: inactive
 *   terminals stay mounted behind display:none so xterm never reflows).
 * - A DropOverlay when a tab drag is in progress.
 * - A drag shield to intercept mouse events from webviews/xterm during drags.
 */

import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { Plus } from 'lucide-react';
import { PanelTabStrip } from './PanelTabStrip';
import { getPanelTabId, getPanelTabPanelId } from './panelTabIds';
import { PanelContainer } from './PanelContainer';
import type { ToolPanel, PanelGroupNode } from '../../../../shared/types/panels';
import { subsetInsertIndex, type DropZone } from '../../utils/panelLayout';
import { DropOverlay } from './DropOverlay';
import { RestoreRegionButton } from '../RestoreRegionButton';
import { useRegionActions } from '../../hooks/useRegionNavigation';
import { noteFocusIn } from '../../services/regionFocus';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import type { PanelTabPresentationResolver } from '../../types/panelComponents';

// ---------------------------------------------------------------------------
// PanelGroupView
// ---------------------------------------------------------------------------

export interface PanelGroupViewProps {
  group: PanelGroupNode;
  /** All panels available for this group (resolved from panelIds). */
  groupPanels: ToolPanel[];
  /** Whether this is the primary (first) group — its tabs render in PanelTabBar. */
  isPrimary: boolean;
  /** Whether this group has keyboard focus. */
  isFocusedGroup: boolean;
  /**
   * Whether the session layout has more than one group. Gates focus chrome:
   * a single-group session must render pixel-identically to the pre-split UI,
   * so the focus ring only appears once a real split exists.
   */
  multiGroup: boolean;
  /** Whether this is a main repo session. */
  isMainRepo: boolean;

  // --- Tab strip callbacks ---
  onPanelSelect: (panel: ToolPanel) => void;
  onPanelClose: (panel: ToolPanel) => void;

  // --- Focus ---
  onFocusGroup: (groupId: string) => void;

  // --- Drag & drop ---
  isTabDragging?: boolean;
  draggedPanelId?: string | null;
  activeDropZone?: DropZone | null;
  onDropZoneChange?: (groupId: string, zone: DropZone | null) => void;
  onDropTab?: (groupId: string, zone: DropZone) => void;
  onDragStart?: (panelId: string) => void;
  onDragEnd?: () => void;
  onStripDrop?: (panelId: string, insertIndex: number) => void;
  getPanelTabPresentation?: PanelTabPresentationResolver;
  emptyState?: React.ReactNode;
  showAddTool?: boolean;
  alwaysShowClose?: boolean;
  keepPermanentTabsInGroups?: boolean;
  /** Replaces the strip's "+" button, for views with their own Add tool menu. */
  renderAddTool?: (groupId: string) => React.ReactNode;
  /** This group is maximized over the others (P4); its strip shows a pressed restore button. */
  isMaximized?: boolean;
  /** Another group is maximized, or the whole layout is covered: terminals here deactivate. */
  isHidden?: boolean;
  /** Maximize this group or restore it; absent where there is nothing to grow over. */
  onToggleMaximize?: (groupId: string) => void;
  /** Content for a tab with no panel component of its own (a Session's Overview); undefined renders the panel. */
  renderPanelContent?: (panel: ToolPanel) => React.ReactNode | undefined;
  /** This group is a Session's conversation, by this name: no tab row, and no tab drops on it. */
  chatLabel?: string;
}

export const PanelGroupView: React.FC<PanelGroupViewProps> = React.memo(({
  group,
  groupPanels,
  isPrimary,
  isFocusedGroup,
  multiGroup,
  isMainRepo,
  onPanelSelect,
  onPanelClose,
  onFocusGroup,
  isTabDragging = false,
  draggedPanelId = null,
  activeDropZone = null,
  onDropZoneChange,
  onDropTab,
  onDragStart,
  onDragEnd,
  onStripDrop,
  getPanelTabPresentation,
  emptyState,
  showAddTool = true,
  alwaysShowClose = false,
  keepPermanentTabsInGroups = false,
  renderAddTool,
  isMaximized = false,
  isHidden = false,
  onToggleMaximize,
  renderPanelContent,
  chatLabel,
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  // A click inside a browser page reaches main, not this DOM: main says which
  // tab's page took focus, and its split becomes the active one.
  const panelIdsKey = group.panelIds.join('|');
  useEffect(() => {
    const handler = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const panelId = decodeOptionalBoundary(event.detail, boundary.object({ panelId: boundary.string }))?.panelId;
      if (!panelId || !panelIdsKey.split('|').includes(panelId)) return;
      if (!isFocusedGroup) onFocusGroup(group.id);
      noteFocusIn(rootRef.current);
    };
    window.addEventListener('browser-panel:page-focused', handler);
    return () => window.removeEventListener('browser-panel:page-focused', handler);
  }, [panelIdsKey, isFocusedGroup, onFocusGroup, group.id]);
  useRegionActions(rootRef, {
    toggleMaximize: onToggleMaximize ? () => onToggleMaximize(group.id) : undefined,
  });

  const handleMouseDownCapture = useCallback(() => {
    onFocusGroup(group.id);
  }, [onFocusGroup, group.id]);

  const handleZoneChange = useCallback((zone: DropZone | null) => {
    onDropZoneChange?.(group.id, zone);
  }, [onDropZoneChange, group.id]);

  const handleDrop = useCallback((zone: DropZone) => {
    onDropTab?.(group.id, zone);
  }, [onDropTab, group.id]);

  // Resolve panels in layout order
  const orderedPanels = useMemo(() => {
    const panelMap = new Map(groupPanels.map(p => [p.id, p]));
    return group.panelIds.map(id => panelMap.get(id)).filter((p): p is ToolPanel => !!p);
  }, [group.panelIds, groupPanels]);

  // Permanent tool tabs (Diff/Explorer/Browser) are hoisted to PanelTabBar
  // from EVERY group while split, so strips carry only working tabs. Their
  // content still renders inside whichever group owns them. Views without a
  // top bar keep them here instead.
  const stripPanels = useMemo(
    () => keepPermanentTabsInGroups ? orderedPanels : orderedPanels.filter(p => p.metadata?.permanent !== true),
    [orderedPanels, keepPermanentTabsInGroups],
  );

  // Strip drop indexes are relative to the displayed subset; translate to the
  // group's full panel order before moving.
  const handleStripDrop = useCallback((panelId: string, subsetIndex: number) => {
    if (!onStripDrop) return;
    onStripDrop(panelId, subsetInsertIndex(
      group.panelIds,
      stripPanels.map(p => p.id),
      subsetIndex,
    ));
  }, [onStripDrop, group.panelIds, stripPanels]);

  // New tools land in the focused group, so focus this one before asking the
  // top bar (which owns the menu) to open it here.
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const handleAddTool = useCallback(() => {
    onFocusGroup(group.id);
    window.dispatchEvent(new CustomEvent('pane:open-add-tool', {
      detail: { rect: addButtonRef.current?.getBoundingClientRect() ?? null },
    }));
  }, [onFocusGroup, group.id]);

  return (
    <div
      ref={rootRef}
      className="h-full flex flex-col"
      data-panel-group-id={group.id}
      data-group-focused={isFocusedGroup}
      onMouseDownCapture={handleMouseDownCapture}
      // Keyboard focus arriving in a group (⌘⌥+arrows, F6, Tab) makes it the active split.
      onFocusCapture={isFocusedGroup ? undefined : handleMouseDownCapture}
    >
      {/* Once the pane is split each group owns a full tab strip — its working
          tabs plus a "+" that opens the add-tool menu for this group. The row
          pushes content down so it never covers it. Single-group panes
          render no strip here (the top bar is the strip then). */}
      {multiGroup && !chatLabel && (
        <div className="panel-group-tab-bar flex min-h-[38px] flex-shrink-0 items-center bg-column pr-2">
          <PanelTabStrip
            idNamespace={group.id}
            panels={stripPanels}
            activePanelId={group.activePanelId}
            onPanelSelect={onPanelSelect}
            onPanelClose={onPanelClose}
            isPrimary={isPrimary}
            isFocused={isFocusedGroup}
            quietFocus
            showShortcutHints={false}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onStripDrop={handleStripDrop}
            isTabDragging={isTabDragging}
            draggedPanelId={draggedPanelId}
            getPanelTabPresentation={getPanelTabPresentation}
            alwaysShowClose={alwaysShowClose}
          />
          {renderAddTool ? renderAddTool(group.id) : showAddTool && <button
            ref={addButtonRef}
            type="button"
            aria-label="Add tool"
            aria-haspopup="menu"
            className="needs-full-access inline-flex items-center justify-center h-7 w-7 ml-0.5 flex-shrink-0 text-text-tertiary hover:text-text-primary hover:bg-surface-hover rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
            onClick={handleAddTool}
          >
            <Plus className="w-4 h-4" />
          </button>}
          {isMaximized && onToggleMaximize && (
            <RestoreRegionButton className="ml-auto" onRestore={() => onToggleMaximize(group.id)} />
          )}
        </div>
      )}

      {/* Panel content stack: only the active tab is displayed. Terminals stay
          mounted so xterm never reflows; Review stays mounted so navigation
          does not discard the user's local diff state. */}
      <div className="flex-1 relative min-h-0 overflow-hidden bg-bg-editor">
        {orderedPanels.map(panel => {
          const isActiveTab = panel.id === group.activePanelId;
          const keepAlive = panel.type === 'terminal' || panel.type === 'diff';
          const panelTabNamespace = !multiGroup || (panel.metadata?.permanent === true && !keepPermanentTabsInGroups) ? 'top' : group.id;
          if (!isActiveTab && !keepAlive) return null;
          return (
            <div
              key={panel.id}
              id={getPanelTabPanelId(panelTabNamespace, panel.id)}
              role="tabpanel"
              data-pane-part="panel"
              aria-label={chatLabel}
              aria-labelledby={chatLabel ? undefined : getPanelTabId(panelTabNamespace, panel.id)}
              aria-hidden={!isActiveTab}
              inert={!isActiveTab ? true : undefined}
              className="absolute inset-0"
              style={{
                display: isActiveTab ? 'block' : 'none',
                pointerEvents: isActiveTab ? 'auto' : 'none',
              }}
            >
              {renderPanelContent?.(panel) ?? (
                <PanelContainer
                  panel={panel}
                  isActive={isActiveTab && !isHidden}
                  autoFocus={isFocusedGroup && isActiveTab && !isHidden}
                  isMainRepo={isMainRepo}
                />
              )}
            </div>
          );
        })}

        {/* Drag shield: prevents webview/xterm from swallowing drag events */}
        {isTabDragging && (
          <div className="absolute inset-0 z-10" style={{ background: 'transparent' }} />
        )}

        {/* Drop overlay: 5-zone targeting */}
        {isTabDragging && !chatLabel && (
          <DropOverlay
            onZoneChange={handleZoneChange}
            onDrop={handleDrop}
            activeZone={activeDropZone}
          />
        )}

        {/* Empty state */}
        {orderedPanels.length === 0 && (emptyState ?? (
          <div className="flex-1 flex items-center justify-center text-text-secondary h-full">
            <div className="text-center p-4">
              <p className="text-sm">Empty group</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
});

PanelGroupView.displayName = 'PanelGroupView';

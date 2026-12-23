import { AppWindow, Copy, ExternalLink, FolderOpen, RotateCw, X } from 'lucide-react';
import { isTabLink, type NotifyLink } from '../../../../shared/types/notify';
import type { DropdownItem } from '../ui/Dropdown';

/** What a reference tab's menu can do here; each one Pane can't do on this screen is absent. */
export interface ApprovalTabActions {
  copy(text: string): void;
  /** The system browser. */
  openExternal?(url: string): void;
  /** Finder (or the file manager). */
  reveal?(path: string): void;
  /** A tab in the asking Pane, beside its conversation. */
  openInPane?(paneId: string, target: { url: string } | { filePath: string }): void;
}

export interface ApprovalTabMenuContext {
  /** The Pane that asked, for Open in a Pane tab. */
  paneId?: string;
  /** The file is on this computer, so it can be revealed and opened here. */
  fileHere: boolean;
  /** The other machine the file is on, for why its local actions are off. */
  machine?: string;
  /** "Reveal in Finder", "Show in Explorer", "Show in folder". */
  revealLabel: string;
  /** Reloads the page this tab shows; only a page shown in the column has one. */
  refresh?: () => void;
  /** Takes the tab off the column's tab bar; its reference opens it again. */
  close?: () => void;
}

/**
 * A reference tab's right-click menu (T-153), like Pane's other tab menus: copy what it points
 * at, Refresh a page, open it outside Pane or in a Pane tab, then Close past a divider. A link to
 * another approval, or to a Pane tab, only closes.
 */
export function approvalTabMenu(link: NotifyLink, context: ApprovalTabMenuContext, actions: ApprovalTabActions): DropdownItem[] {
  const items: DropdownItem[] = [];
  const { paneId } = context;
  const { openInPane, reveal, openExternal } = actions;
  // A Pane tab has its own menu in its Pane; here it only closes.
  if (isTabLink(link)) {
    if (context.close) items.push({ id: 'close', label: 'Close tab', icon: X, onClick: context.close });
    return items;
  }
  if ('url' in link) {
    items.push({ id: 'copy', label: 'Copy URL', icon: Copy, onClick: () => actions.copy(link.url) });
    if (context.refresh) items.push({ id: 'refresh', label: 'Refresh', icon: RotateCw, onClick: context.refresh });
    if (openExternal) items.push({ id: 'open-external', label: 'Open in browser', icon: ExternalLink, separatorBefore: true, onClick: () => openExternal(link.url) });
    if (openInPane) {
      items.push({
        id: 'open-in-pane', label: 'Open in a Pane tab', icon: AppWindow, disabled: !paneId, separatorBefore: !openExternal,
        description: paneId ? undefined : 'Asked from outside a Pane', descriptionInTooltip: true,
        onClick: () => { if (paneId) openInPane(paneId, { url: link.url }); },
      });
    }
  } else if ('path' in link) {
    const elsewhere = context.fileHere ? undefined : `On ${context.machine ?? 'another machine'}`;
    items.push({ id: 'copy', label: 'Copy path', icon: Copy, onClick: () => actions.copy(link.path) });
    if (reveal) {
      items.push({
        id: 'reveal', label: context.revealLabel, icon: FolderOpen, separatorBefore: true, disabled: !context.fileHere,
        description: elsewhere, descriptionInTooltip: true, onClick: () => reveal(link.path),
      });
    }
    if (openInPane) {
      const why = elsewhere ?? (paneId ? undefined : 'Asked from outside a Pane');
      items.push({
        id: 'open-in-pane', label: 'Open in a Pane tab', icon: AppWindow, disabled: why !== undefined, separatorBefore: !reveal,
        description: why, descriptionInTooltip: true,
        onClick: () => { if (paneId) openInPane(paneId, { filePath: link.path }); },
      });
    }
  }
  if (context.close) items.push({ id: 'close', label: 'Close tab', icon: X, separatorBefore: items.length > 0, onClick: context.close });
  return items;
}

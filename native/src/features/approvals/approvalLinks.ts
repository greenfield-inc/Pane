import { router } from 'expo-router';

import { isTabLink, type NotifyItem, type NotifyLink, type NotifySharedState, type NotifyTabLink } from '@shared/types/notify';
import { viewLive } from '@shared/utils/streamChoice';

import { openOnce } from '@/features/app/openOnce';
import { approvalFile } from '@/features/sessionFiles/sessionFiles';
import { openFileViewer } from '@/features/sessionFiles/openFile';
import { toastFailure } from '@/ui';

import { approvalLinkTarget, tabLinkOpen } from './approvals';

/**
 * A card's link to a Pane tab (#1975): with the Pane's tabs `beside` the approval it opens there,
 * else on its Pane's screen. A browser tab shows the computer's live page (where the agent stopped,
 * such as a sign-in), as View live does, not the phone's own copy; a local page or file opens as the
 * copy, with Watch live in its agent's card.
 */
export function openTabLink(item: NotifyItem, link: NotifyTabLink, beside: boolean): void {
  const open = tabLinkOpen(item, link);
  if (open.kind === 'elsewhere') {
    toastFailure(`Couldn’t open ${link.label}`, `It is a tab on ${open.machine}. Connect the phone to ${open.machine} to open it.`);
    return;
  }
  viewLive(link.panel, undefined);
  if (open.kind === 'tab' && beside) router.setParams({ panelId: open.panelId });
  else openOnce({ pathname: '/pane/[paneId]', params: { paneId: link.pane, panelId: link.panel } });
}

/**
 * Opens one of an approval's links: a Pane tab, another approval (on this screen, with Back to this
 * one), or a file or page in the viewer, which reads a file on another computer from there.
 */
export function openApprovalLink(item: NotifyItem, link: NotifyLink, { shared, machine, beside }: { shared: NotifySharedState; machine: string; beside: boolean }): void {
  if (isTabLink(link)) {
    openTabLink(item, link, beside);
    return;
  }
  if ('approval' in link) {
    const target = approvalLinkTarget(shared, link.approval, Date.now());
    if (target) router.push({ pathname: '/approval/[notifyId]', params: target.list === 'waiting' ? { notifyId: target.id } : { notifyId: target.id, list: target.list } });
    else toastFailure(`Couldn’t open ${link.label}`, `${machine} doesn’t list it on Approvals: it may be older than a day or named by its Q-n. Open it in Pane on ${machine}.`);
    return;
  }
  const file = approvalFile(item, link, machine);
  if (file) openFileViewer({ notifyId: item.id }, file);
}

/** What a link is, under its name. */
export function linkKind(link: NotifyLink): string {
  if (isTabLink(link)) return 'Tab in Pane';
  if ('approval' in link) return 'Approval';
  if ('url' in link) return /^https?:\/\/([^/?#]+)/i.exec(link.url)?.[1] ?? 'Page';
  const name = link.path.split(/[\\/]/).filter(Boolean).pop() ?? '';
  return name === link.label ? 'File' : name;
}

import { router } from 'expo-router';

import { isTabLink, type NotifyItem, type NotifyLink, type NotifySharedState, type NotifyTabLink } from '@shared/types/notify';
import { viewLive } from '@shared/utils/streamChoice';

import { toastFailure } from '@/ui';

import { approvalLinkTarget, summaryItemId, tabLinkOpen } from './approvals';

/**
 * A card's link to a Pane tab (#1975): with the Pane's tabs `beside` the approval it opens there,
 * else on its Pane's screen. A browser tab shows the computer's live page (where the agent stopped,
 * such as a sign-in), as View live does, not the phone's own copy.
 */
export function openTabLink(item: NotifyItem, link: NotifyTabLink, beside: boolean): void {
  const open = tabLinkOpen(item, link);
  if (open.kind === 'elsewhere') {
    toastFailure(`Couldn’t open ${link.label}`, `It is a tab on ${open.machine}. Connect the phone to ${open.machine} to open it.`);
    return;
  }
  viewLive(link.panel, undefined);
  if (open.kind === 'tab' && beside) router.setParams({ panelId: open.panelId });
  else router.push({ pathname: '/pane/[paneId]', params: { paneId: link.pane, panelId: link.panel } });
}

/**
 * Opens one of an approval's links: a Pane tab, another approval (on this screen, with Back to this
 * one), or a file or page in the viewer. Only the machine the phone is on serves its own files.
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
  if ('url' in link) {
    router.push({ pathname: '/autopilot/doc', params: { notifyId: item.id, url: link.url, label: link.label } });
    return;
  }
  if (!summaryItemId(item)) {
    const there = item.machine ?? 'its machine';
    toastFailure(`Couldn’t open ${link.label}`, `It is on ${there}. Connect the phone to ${there} to read it, or open it in Pane there.`);
    return;
  }
  router.push({ pathname: '/autopilot/doc', params: { notifyId: item.id, path: link.path, label: link.label } });
}

/** What a link is, under its name. */
export function linkKind(link: NotifyLink): string {
  if (isTabLink(link)) return 'Tab in Pane';
  if ('approval' in link) return 'Approval';
  if ('url' in link) return /^https?:\/\/([^/?#]+)/i.exec(link.url)?.[1] ?? 'Page';
  const name = link.path.split(/[\\/]/).filter(Boolean).pop() ?? '';
  return name === link.label ? 'File' : name;
}

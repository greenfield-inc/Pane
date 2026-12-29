import { PaneError } from '../../../../shared/paneError';
import { isTabLink, NOTIFY_LINK_LABEL_MAX, tabLink, type NotifyLink, type NotifyTabLink } from '../../../../shared/types/notify';
import { databaseService } from '../database';
import { panelManager } from '../panelManager';

/** A Pane or panel id, as a pane:// link takes it. */
const TAB_ID = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/u;
export const TAB_LINK_FORM = '{"label":…,"panel":"<panel-id>"}';

function invalid(reason: string): PaneError {
  return new PaneError('ERR_NOTIFY_INVALID', `Pane can't show this notify call: ${reason} Nothing was shown.`, 'Fix the field named above and call notify again.');
}

function localPane(paneId: string): boolean {
  try {
    return panelManager.getPanelsForSession(paneId).length > 0 || !!databaseService.getSession(paneId);
  } catch {
    return false;
  }
}

/** A label cut to fit a link's. */
function fitLabel(label: string): string {
  return [...label].length > NOTIFY_LINK_LABEL_MAX ? `${[...label].slice(0, NOTIFY_LINK_LABEL_MAX - 1).join('')}…` : label;
}

/**
 * A link to a Pane tab, checked (#1975). A tab on this computer must exist, and a `pane` given
 * with it must be its Pane, which is filled in when left out; one this computer doesn't hold needs
 * its `pane` (a Session member on another machine). Without a label, the tab's own title names it.
 */
export function checkedTabLink(input: { label?: string; panel: string; pane?: string; main?: boolean }, where: string): NotifyTabLink {
  const { panel, pane } = input;
  if (!TAB_ID.test(panel)) throw invalid(`${where}.panel must be a tab's panel id, from runpane panels list.`);
  if (pane !== undefined && !TAB_ID.test(pane)) throw invalid(`${where}.pane must be a Pane id, from runpane panes list.`);
  const local = panelManager.getPanel(panel);
  if (local && pane && local.sessionId !== pane) throw invalid(`${where}.panel ${panel} is a tab of Pane ${local.sessionId}, not ${pane}; leave pane out, or give that Pane.`);
  // A Pane this computer holds, without that tab: the tab closed, so the card would open nothing.
  if (!local && pane && localPane(pane)) throw invalid(`${where}.panel ${panel} is no longer a tab of Pane ${pane}: it closed. Link a tab that is open (runpane panels list --pane ${pane}).`);
  const paneId = local?.sessionId ?? pane;
  if (!paneId) throw invalid(`${where}.panel ${panel} is no tab on this computer (runpane panels list --pane <pane-id> shows a Pane's tabs); for a tab on another machine, also give its "pane".`);
  const label = input.label?.trim() || local?.title?.trim() || 'Pane tab';
  return tabLink(fitLabel(label), paneId, panel, input.main === true);
}

/**
 * The tab links a status file's `needs_you.files` or a report's summary gave, through the same
 * check as `--links`. Their pane:// address is all they carry: one that names no tab is refused.
 */
export function checkedFileTabLinks(links: readonly NotifyLink[] | undefined, where: string): NotifyLink[] | undefined {
  return links?.map((link, index) => {
    if (!isTabLink(link)) return link;
    if (!link.panel) throw invalid(`${where}[${index}] ${link.url} names no tab: link a tab as pane://open?pane=<pane-id>&panel=<panel-id>, as runpane links create --pane <id> --panel <id> prints it.`);
    return checkedTabLink({ panel: link.panel, pane: link.pane || undefined, main: link.main, label: link.main ? link.label : undefined }, `${where}[${index}]`);
  });
}

/** The same, for a card rebuilt later: a tab link that no longer checks out is left off, not refused. */
export function keptFileTabLinks(links: readonly NotifyLink[] | undefined): NotifyLink[] | undefined {
  return links?.flatMap((link) => {
    if (!isTabLink(link)) return [link];
    try {
      return checkedFileTabLinks([link], 'files') ?? [];
    } catch {
      return [];
    }
  });
}

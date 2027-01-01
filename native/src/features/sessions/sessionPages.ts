import type { BrowserPanelState, ToolPanel } from '@shared/types/panels';

import { splitAddress } from '../browser/browserPage';
import { tabView } from '../terminal/panels';

/** One of a Session's browser pages, as the switch lists it. */
export interface SessionPage {
  id: string;
  name: string;
  /** The agent using it now. */
  agent?: string;
}

export function sessionPages(tabs: readonly ToolPanel[]): SessionPage[] {
  return tabs.filter(tab => tabView(tab) === 'browser').map(tab => {
    // SAFETY: the panel type 'browser' carries BrowserPanelState as its custom state.
    const state = tab.state.customState as BrowserPanelState | undefined;
    return { id: tab.id, name: pageName(state?.currentUrl, tab.title), agent: state?.driver?.by === 'agent' ? state.driver.agent : undefined };
  });
}

/** A web page goes by its address without its query, a file by its tab's title. */
function pageName(url: string | undefined, title: string): string {
  if (!url || !/^https?:/i.test(url)) return title;
  return splitAddress(url.replace(/[?#].*$/, '')).join('') || title;
}

/** The page the switch goes back to: the one last shown, else the one an agent is using, else the first. */
export function pageToShow(pages: readonly SessionPage[], last: string | undefined): SessionPage | undefined {
  return pages.find(page => page.id === last) ?? pages.find(page => page.agent) ?? pages[0];
}

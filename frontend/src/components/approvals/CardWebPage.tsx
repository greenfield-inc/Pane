import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { Globe } from 'lucide-react';
import type { NotifyItem } from '../../../../shared/types/notify';
import { useIsExpanded } from '../../stores/expandedTabStore';
import { WebPage } from '../documents/DocumentView';
import { ExpandIdContext, useExpandId } from '../expand/expandContext';
import { EXPANDED_Z_INDEX } from '../expand/expandTargets';
import { CARD_PAGE_Z_INDEX } from '../panels/browser/BrowserLayer';
import { HistoryButtons, hostOf, PageFrame, useWebState } from './ApprovalPageArea';
import { CARD_PAGE_ATTRIBUTE, holdCardPageSlot, noteCardPage, refreshCardPages, useCardWebPages, watchCardPages, type CardPage, type CardPageSlot, type WebState } from './cardWebPages';

/** A card's web link: the bar, and the place CardWebPageLayer draws its page over. `bar` off (a PR): the page alone. */
export function CardWebPage({ item, url, label, bar }: { item: NotifyItem; url: string; label: string; bar: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const slot = useRef<CardPageSlot>(undefined);
  const expandId = useExpandId();
  const expanded = useIsExpanded(expandId ?? '');
  const page = useCardWebPages((state) => state.pages.find((candidate) => candidate.slot !== undefined && candidate.slot === slot.current));
  // Each render: what moved the column re-renders it. Before the slot is held, so its page opens with these.
  useLayoutEffect(() => {
    if (!ref.current) return;
    slot.current = Object.assign(slot.current ?? {}, { itemId: item.id, url, title: label, element: ref.current, expandId, expanded, framed: bar });
    refreshCardPages();
  });
  useLayoutEffect(() => {
    if (!slot.current) return;
    const release = holdCardPageSlot(slot.current);
    refreshCardPages();
    return release;
  }, []);
  const place = (
    <div ref={ref} className="absolute inset-0 flex" data-testid="approval-web-slot">
      {/* Behind the page; seen only when another place on screen has it. */}
      {!page && <p className="m-auto px-6 text-center text-[13px] text-text-tertiary">This page is showing where its approval was opened last.</p>}
    </div>
  );
  if (!bar) return place;
  const web = page?.web;
  const host = web?.host || hostOf(url);
  return (
    <PageFrame testId="approval-web-page" bar={<>
      <HistoryButtons canGoBack={web?.canGoBack === true} canGoForward={web?.canGoForward === true} onBack={() => page?.webview?.goBack()} onForward={() => page?.webview?.goForward()} />
      <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate font-medium text-text-secondary" data-testid="approval-page-name">{web?.title || host}</span>
      {web?.title && <span className="min-w-0 shrink truncate" data-testid="approval-page-host">· {host}</span>}
    </>}>{place}</PageFrame>
  );
}

/** Every card web page kept, over its slot or hidden. Mounted once, at the app root. */
export function CardWebPageLayer() {
  const pages = useCardWebPages((state) => state.pages);
  useEffect(watchCardPages, []);
  // In the order opened: React never moves a page's element, which would reload it.
  return pages.map((page) => <KeptPage key={page.id} page={page} />);
}

function KeptPage({ page: { id, url, title, slot, expanded, rect, webview } }: { page: CardPage }) {
  const shown = slot !== undefined;
  const attach = useCallback((element: Electron.WebviewTag | null) => noteCardPage(id, { webview: element }), [id]);
  const onState = useCallback((web: WebState | null) => noteCardPage(id, { web }), [id]);
  useWebState(webview, shown, onState);
  // An inert element loses focus only at the next frame: the keys of the person who left would go to the page.
  useLayoutEffect(() => { if (!shown && webview && document.activeElement === webview) webview.blur(); }, [shown, webview]);
  return (
    <div {...{ [CARD_PAGE_ATTRIBUTE]: id }} data-testid="card-web-page" data-shown={shown} aria-hidden={!shown} inert={!shown}
      className={`fixed flex flex-col bg-bg-primary ${slot?.framed ? 'overflow-hidden rounded-b-[11px]' : ''}`}
      style={{ ...rect, zIndex: expanded ? EXPANDED_Z_INDEX : shown ? CARD_PAGE_Z_INDEX : 0, visibility: shown ? 'visible' : 'hidden' }}>
      <ExpandIdContext.Provider value={slot?.expandId ?? null}><WebPage src={url} title={title} onWebview={attach} /></ExpandIdContext.Provider>
    </div>
  );
}

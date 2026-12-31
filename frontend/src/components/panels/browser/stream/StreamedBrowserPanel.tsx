import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Printer } from 'lucide-react';
import type { BrowserPanelState, ToolPanel } from '../../../../../../shared/types/panels';
import type { BrowserInput } from '../../../../../../shared/types/browserStream';
import type { JsonValue } from '../../../../../../shared/validation/boundaryDecoder';
import { normalizeUrl } from '../browserUrl';
import { isHostLocalUrl } from '../../../../../../shared/utils/browserUrl';
import { BROWSER_NAVIGATE_EVENT, navigateRequestAction, type BrowserNavigateRequest } from '../browserNavigation';
import { BrowserStreamView } from './BrowserStreamView';
import { streamClient } from './streamClient';
import { useBrowserStream } from './useBrowserStream';
import { useStreamWatch } from './useStreamWatch';
import { useStreamChoice } from './useStreamChoice';
import { useBrowserZoomKeys } from '../BrowserZoom';
import { BrowserBar } from '../BrowserBar';
import { usePrintTab } from '../usePrintTab';
import { TabNotices } from '../TabNotices';
import { forgetAppOffer, useAppOfferStore, type AppOffer } from '../../../../stores/appOfferStore';
import { pageTakesChord } from '../../../../stores/hotkeyStore';
import { useRemoteRuntimeState } from '../../../../hooks/useRemoteRuntimeState';
import { LiveChip } from './LiveChip';
import { registerExpandTarget } from '../../../expand/expandTargets';
import { browserExpandId } from '../../../../stores/expandedTabStore';

const invokeHost = (channel: string, ...args: Parameters<Parameters<typeof useStreamWatch>[0]>[1][]): Promise<JsonValue> => window.electronAPI.invoke(channel, ...args);

const NO_OFFERS: AppOffer[] = [];

/**
 * Agent-opened web tabs start live on paired desktops, including panels open before
 * the first browser call. Files and dev servers use this desktop's copy.
 */
export function StreamedBrowserPanel({ panel, isActive, ownCopy, hostOnly, hostName }: {
  panel: ToolPanel;
  isActive: boolean;
  hostName: string;
  ownCopy: (onViewLive?: () => void) => ReactNode;
  /** The page exists only in a hidden window on its host (this computer included), so there is no copy to show. */
  hostOnly?: boolean;
}) {
  // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
  const state = panel.state.customState as BrowserPanelState | undefined;
  const hostLocal = isHostLocalUrl(state?.currentUrl);
  const openedByAgent = panel.metadata.openedBy?.source === 'agent';
  const choice = useStreamChoice(panel.id, state, openedByAgent && !hostLocal);
  // A sign-in popup's page exists only on the host, linked to its opener: there is no copy to show.
  // Nor is there for a page the host's main process loaded for an agent: a copy would be a second page.
  const canCopy = !state?.signInPopup && !hostOnly;
  if (canCopy && (hostLocal || !choice.stream)) {
    return <>{ownCopy(!hostLocal && (openedByAgent || state?.agentUse) ? choice.live : undefined)}</>;
  }
  return <HostStreamPanel panel={panel} isActive={isActive} hostName={hostName} ownCopy={hostOnly ? undefined : ownCopy}
    onBack={canCopy ? choice.back : undefined} onInput={choice.input} onTakeOver={canCopy ? choice.live : undefined} />;
}

/**
 * The host's page as a stream: this desktop draws its frames and sends input back. A host on an
 * older Pane streams nothing: `ownCopy` then renders this desktop's own copy.
 */
function HostStreamPanel({ panel, isActive, hostName, ownCopy, onBack, onInput, onTakeOver }: {
  panel: ToolPanel;
  isActive: boolean;
  hostName: string;
  ownCopy?: () => ReactNode;
  onBack?: () => void;
  onInput(): void;
  onTakeOver?: () => void;
}) {
  const client = useMemo(() => streamClient((channel, ...args) => window.electronAPI.invoke(channel, ...args)), []);
  const stream = useBrowserStream(client, panel.id, isActive);
  // This desktop reports the stream's own box (below the address bar), so a Take over sizes the page to it.
  const rootRef = useRef<HTMLDivElement>(null);
  // Expand fills the main content with the stream (T-161): BrowserLayer draws this tab's page over it.
  const expandId = browserExpandId(panel.id);
  useEffect(() => registerExpandTarget(expandId, {
    root: () => document.querySelector(`[data-browser-page="${CSS.escape(panel.id)}"]`),
    slot: () => document.querySelector(`[data-browser-slot="${CSS.escape(panel.id)}"]`),
  }), [expandId, panel.id]);
  useStreamWatch(invokeHost, panel.id, 'desktop', rootRef, isActive && stream.stop !== 'older');
  const view = stream.view;
  const [error, setError] = useState('');
  const host = view?.host ?? hostName;
  // An editor's preview or a project's run URL asks this tab to load a page: it loads on the host.
  const shownUrl = useRef(view?.url);
  useEffect(() => { shownUrl.current = view?.url; }, [view?.url]);
  useEffect(() => {
    const onNavigate = (event: Event) => {
      // SAFETY: requestBrowserNavigation is the only sender of this event.
      const request = (event as CustomEvent<BrowserNavigateRequest>).detail;
      const action = navigateRequestAction(request, { panelId: panel.id, sessionId: panel.sessionId, shownUrl: shownUrl.current });
      if (action === 'reload') void client.input(panel.id, [{ kind: 'history', go: 'reload' }]).catch(() => undefined);
      else if (action === 'navigate') void client.input(panel.id, [{ kind: 'navigate', url: normalizeUrl(request.url) }]).catch(() => undefined);
    };
    window.addEventListener(BROWSER_NAVIGATE_EVENT, onNavigate);
    return () => window.removeEventListener(BROWSER_NAVIGATE_EVENT, onNavigate);
  }, [client, panel.id, panel.sessionId]);

  // While the host can't be reached nothing is sent; a refusal or a missed deadline shows under the address bar.
  const act = (input: BrowserInput) => {
    if (stream.stop === 'unreachable' || stream.stop === 'gone') return;
    onInput();
    if (stream.stop === 'asleep') stream.wake();
    void client.input(panel.id, [input]).catch((cause: unknown) => setError(`${host} didn't take that: ${cause instanceof Error ? cause.message : String(cause)}`));
  };
  const zoomUnavailable = view?.zoom !== undefined ? undefined
    : !view || view.stopped ? ''
    : view.size?.mobile ? 'A phone controls this page. Take over to zoom it here.'
    : `${host} runs an older Pane, which can't zoom a page for another computer. Update Pane there.`;
  const zoomKeyFocus = useBrowserZoomKeys(panel.id, step => { if (zoomUnavailable === undefined) act({ kind: 'zoom', step }); });

  // A page on another computer would print there, where nobody sees the dialog.
  const { connectionKnown, connectionState } = useRemoteRuntimeState();
  const pageIsHere = connectionKnown && connectionState.mode !== 'remote';
  const print = usePrintTab(panel.id, setError, pageIsHere);
  const offers = useAppOfferStore(state => state.offers[panel.id]) ?? NO_OFFERS;
  const openApp = (_key: string, id: string) => {
    forgetAppOffer(panel.id, id);
    void window.electronAPI.invoke('browser-panel:open-app-link', id).then((result: { success: boolean; error?: string }) => {
      if (!result.success) setError(result.error || 'Pane could not open the app.');
    });
  };

  if (stream.stop === 'older' && ownCopy) {
    return (
      <div className="flex h-full flex-col">
        <p role="status" className="border-b border-border-primary bg-bg-chrome px-3 py-1 text-xs text-text-secondary">
          {host} runs an older Pane. Sign-ins on this copy stay on this computer. Sign in on {host} or update Pane there to use View live.
        </p>
        <div className="min-h-0 flex-1">{ownCopy()}</div>
      </div>
    );
  }

  const go = (text: string): boolean => {
    const url = normalizeUrl(text);
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('not web');
    } catch {
      setError('Enter a valid http or https URL');
      return false;
    }
    setError('');
    act({ kind: 'navigate', url });
    return true;
  };
  const history = (to: 'back' | 'forward' | 'reload') => act({ kind: 'history', go: to });

  return (
    <div ref={rootRef} {...zoomKeyFocus} className="flex h-full flex-col bg-bg-primary" data-browser-streamed={panel.id}>
      <BrowserBar
        shown={isActive}
        address={view?.url ?? ''}
        placeholder="Enter a URL"
        addressInvalid={error !== ''}
        onNavigate={go}
        onEditAddress={() => setError('')}
        canGoBack={view?.canGoBack ?? false}
        canGoForward={view?.canGoForward ?? false}
        loading={view?.loading ?? false}
        onBack={() => history('back')}
        onForward={() => history('forward')}
        onRefresh={() => history('reload')}
        copyText={() => view?.url ?? ''}
        actions={pageIsHere ? [{ label: 'Print…', icon: Printer, disabled: !view || view.stopped !== undefined, onClick: print }] : []}
        zoom={view?.zoom ?? 1}
        zoomUnavailable={zoomUnavailable}
        onZoom={step => act({ kind: 'zoom', step })}
        expandId={expandId}
      />
      {onBack && <LiveChip host={host} onBack={onBack} />}
      {error && <div className="border-b border-border-primary bg-bg-primary px-2 py-1 text-xs text-status-error">{error}</div>}
      {/* The stream shows its own line for the other notices. */}
      {pageIsHere && <TabNotices notices={offers} onOpenApp={openApp} onDismiss={key => forgetAppOffer(panel.id, key)} onOpenSignIn={() => undefined} onShowInFolder={() => undefined} />}
      <BrowserStreamView client={client} panelId={panel.id} stream={stream} hostName={host} onPersonInput={onInput} onTakeOver={onTakeOver} takesChord={pageIsHere ? pageTakesChord : undefined} onPasteImage={pageIsHere ? () => { void window.electronAPI.invoke('browser-panel:paste', panel.id); } : undefined} openOutside={url => { void window.electronAPI.openExternal(url).then(result => { if (!result.success) setError(result.error || 'Pane could not open your browser.'); }); }} />
    </div>
  );
}

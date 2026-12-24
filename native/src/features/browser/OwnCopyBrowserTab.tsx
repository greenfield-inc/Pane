import type { BrowserPanelState, ToolPanel } from '@shared/types/panels';
import { isRelayProfile, RemoteUnconfirmedResultError } from '@shared/remoteClient';
import { RELAY_CLIENT_COMMANDS } from '@shared/types/relay';
import { relayPreview, type RelayPreview } from '@shared/utils/phonePage';
import { normalizeUrl } from '@shared/utils/browserUrl';
import { useQueryClient } from '@tanstack/react-query';
import * as Linking from 'expo-linking';
import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { invokeChannel, useDaemon, useDaemonQueryKey, useInvokeMutation, useInvokeQuery } from '@/daemon';
import { useTheme } from '@/theme';
import { Button, ErrorState, Icon, Skeleton, SkeletonSwap, Text, toastFailure } from '@/ui';
import { WebView } from '@/ui/WebView';

import { isDemoProfile } from '../demo/demoHost';
import { useConnectionPresence } from '../hosts/useConnectionPresence';
import { BrowserBar, type AgentAction } from './BrowserBar';
import { copyStatus, driverAction } from './browserStream';
import { browserChannels } from './useBrowserStream';
import { AddressAsker, type AddressFailure } from './addressAsker';
import { GoogleSignInLine } from './GoogleSignInLine';
import { browserPage, handOffSrc, htmlFromBase64, onTailnet, openingSrc, relayBrowserPage, reloadFile, splitAddress, type BrowserPage, type PageLeft } from './browserPage';
import { StateScreen } from '../tabs/StateScreen';
import { usePorts } from './usePorts';

const TAILSCALE_APP_URL = 'tailscale://';
const TAILSCALE_DOWNLOAD_URL = Platform.OS === 'android' ? 'https://tailscale.com/download/android' : 'https://tailscale.com/download/ios';

// Switching tabs, or an agent's live view, takes the page view away; this keeps the page each tab was on until the app closes.
const pagesLeft = new Map<string, PageLeft>();

/**
 * This phone's own copy of a page tab, shown unless an agent is acting on the page (or the host
 * is on an older Pane, which streams nothing), over its one bar (`BrowserBar`). Pages on the computer
 * load through the phone addresses it creates over Tailscale; HTML files fall back to reading the
 * file through the computer. Each case that can't load has its own screen.
 */
export function OwnCopyBrowserTab({ panel, onWatchLive }: { panel: ToolPanel; onWatchLive?: () => void }) {
  const theme = useTheme();
  const { colors } = theme;
  const { client, profile } = useDaemon();
  const { presence, retry } = useConnectionPresence();
  const read = usePorts();
  // SAFETY: The panel type discriminator determines the corresponding custom-state shape.
  const state = panel.state.customState as BrowserPanelState | undefined;
  const url = state?.currentUrl ?? '';
  const webView = useRef<WebView>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [nav, setNav] = useState({ back: false, forward: false });
  const [progress, setProgress] = useState(1);
  // The address the page view is on now, which leaves the tab's address as the person follows links. It starts as the tab was left.
  const [at, setAt] = useState<PageLeft | null>(() => pagesLeft.get(panel.id) ?? null);
  const nowAt = (page: PageLeft | null) => {
    setAt(page);
    if (page) pagesLeft.set(panel.id, page);
    else pagesLeft.delete(panel.id);
  };
  // The load that last finished, so the opening screen covers only a page's first load.
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  // The page view failed to load: an unreachable phone address, or a page that refused.
  const [loadError, setLoadError] = useState<{ src: string; message: string; /** The page answered, with an error: the phone does reach the computer. */ answered: boolean } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // An agent reopened the page after rewriting it (runpane panels open): load it again.
  const reopenedAt = state?.reopenedAt;
  const lastReopenedAt = useRef(reopenedAt);
  useEffect(() => {
    if (!reopenedAt || reopenedAt === lastReopenedAt.current) return;
    lastReopenedAt.current = reopenedAt;
    setReloadKey(key => key + 1);
  }, [reopenedAt]);

  // A computer reached through a relay hands out a one-time address for each page on it.
  const preview = isRelayProfile(profile) ? relayPreviewFor(url, panel.id) : null;
  const relayAsk = preview?.ask ?? null;
  const ticket = useInvokeQuery<{ url: string }>(RELAY_CLIENT_COMMANDS.previewAddress, [relayAsk], {
    enabled: relayAsk !== null,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  let page: BrowserPage = relayAsk !== null
    ? relayBrowserPage(url, read, panel.id, profile.label, ticket.data?.url ?? null)
    : browserPage(url, read, panel.id);
  // The demo's pages are sample files on the phone.
  if (isDemoProfile(profile) && page.kind !== 'web' && page.kind !== 'empty' && page.kind !== 'invalid') page = { kind: 'file', url, address: page.address };
  // A files address the phone can't reach (not on Tailscale): read the file through the computer instead.
  if (page.kind === 'web' && url.startsWith('file:') && loadError?.src === page.src) page = { kind: 'file', url, address: page.address };

  const requestAddress = useInvokeMutation<[number]>('ports:phone-address');
  const requested = page.kind === 'loading' ? page.request : undefined;
  const [askFailure, setAskFailure] = useState<AddressFailure | null>(null);
  const [asker] = useState(() => new AddressAsker(port => requestAddress.mutateAsync([port]), failure => {
    setAskFailure(failure);
    // The computer may have made the address anyway: read its ports to see.
    if (failure?.error instanceof RemoteUnconfirmedResultError) read.refetch();
  }));
  useEffect(() => {
    if (requested !== undefined) asker.ask(requested);
    else asker.settled();
  }, [requested, asker]);
  const addressError = relayAsk !== null ? ticket.error : requested !== undefined && askFailure?.port === requested ? askFailure.error : null;

  const save = useInvokeMutation<[string, Partial<ToolPanel>]>('panels:update', { invalidates: ['panels:list'] });
  const submit = (text: string) => {
    const next = normalizeUrl(text);
    if (!/^https?:\/\//i.test(next)) {
      setInputError('Enter a web address, like localhost:5173 or example.com.');
      return;
    }
    setInputError(null);
    setLoadError(null);
    if (next === url) {
      // Typed again: the tab's own address, not the page it was left on.
      nowAt(null);
      reload();
      return;
    }
    // Saved on the tab, so the computer's tab moves to it too.
    save.mutate([panel.id, { state: { ...panel.state, customState: { ...panel.state.customState, currentUrl: next } } }], {
      onError: error => setInputError(`Couldn’t open ${next}: ${error.message}`),
    });
  };

  const queryClient = useQueryClient();
  const fileKey = useDaemonQueryKey('panels:read-browser-file', [panel.id, url]);
  const reload = () => {
    setLoadError(null);
    if (page.kind === 'web') webView.current?.reload();
    else if (page.kind === 'file') void reloadFile(queryClient, fileKey);
    else read.refetch();
    if (requested !== undefined && addressError) asker.retry(requested);
    if (relayAsk !== null && page.kind !== 'web') void ticket.refetch();
    setReloadKey(key => key + 1);
  };
  const src = page.kind === 'web' ? page.src : null;
  const loadKey = `${src}#${reloadKey}`;
  // Settled as a load starts: following a link must not load the page again.
  const [start, setStart] = useState<{ key: string; src: string } | null>(null);
  if (src !== null && start?.key !== loadKey) {
    const relay = preview && ticket.data ? { ticketUrl: ticket.data.url, preview } : null;
    setStart({ key: loadKey, src: openingSrc(src, { tab: url, reopenedAt }, at, relay) });
  }
  /** The load that failed. What the page view still tells of it is no page to come back to. */
  const failedLoad = useRef<string | null>(null);
  const failedToLoad = (message: string, answered: boolean) => {
    failedLoad.current = loadKey;
    // The next load, now or on Reload, is of the tab's own address.
    nowAt(null);
    // The page the tab was left on no longer opens: the tab's own may, and only its error is worth showing.
    if (start && start.src !== src) setReloadKey(key => key + 1);
    else setLoadError({ src: src ?? '', message, answered });
  };
  const openOutside = () => {
    if (!src) return;
    if (!preview) {
      void Linking.openURL(src);
      return;
    }
    // The page view already used its one-time address: Safari gets its own.
    invokeChannel<{ url: string }>(client, RELAY_CLIENT_COMMANDS.previewAddress, [preview.ask])
      .then(({ url: ticketUrl }) => Linking.openURL(handOffSrc(ticketUrl, preview, at?.src === src ? at.url : null)))
      .catch(error => toastFailure(Platform.OS === 'ios' ? 'Couldn’t open the page in Safari' : 'Couldn’t open the page in the browser', error));
  };
  const openTailscale = () => {
    Linking.openURL(TAILSCALE_APP_URL).catch(() => void Linking.openURL(TAILSCALE_DOWNLOAD_URL));
  };

  const [host] = splitAddress(page.address);
  // The person took over: the agent gets the page back from here too.
  const driver = state?.driver?.by === 'person' ? driverAction(state.driver, undefined) : undefined;
  const actions: AgentAction[] = [
    ...(onWatchLive && (state?.agentUse || state?.driver?.by === 'agent') ? [{ id: 'watch-live', title: 'Watch live', icon: { ios: 'eye', android: 'visibility' } as const, onPress: onWatchLive }] : []),
    ...(driver ? [{ id: 'driver-action', title: driver.title, onPress: () => void browserChannels(client).driver(panel.id, driver.to).catch(error => toastFailure('Couldn’t hand the page back', error)) }] : []),
  ];
  const offline = presence === 'unreachable';
  const loaded = page.kind === 'web' && loadedKey === loadKey;
  const failed = page.kind === 'web' && loadError?.src === page.src;
  // A page's first load, and the wait for its phone address, draw a page skeleton over the body.
  const opening = !offline && (
    (page.kind === 'web' && !loaded && !failed)
    || (page.kind === 'loading' && !read.error && !addressError)
  );

  const offlineScreen = (
    <StateScreen
      testID="browser-offline"
      icon={{ ios: 'icloud.slash', android: 'cloud_off' }}
      title={`${profile.label} is offline`}
      message="The page opens again when it is back."
      actions={<Button title="Try again" variant="secondary" onPress={retry} />}
    />
  );

  return (
    <View testID="browser-tab" style={[styles.fill, { backgroundColor: colors.background }]}>
      {/* One fixed-height track, so the page never shifts when loading starts or ends. */}
      <View style={styles.track}>
        {src && progress < 1 && !failed ? <View style={[styles.progress, { width: `${Math.max(progress, 0.05) * 100}%`, backgroundColor: colors.accent }]} /> : null}
      </View>
      {inputError ? (
        <Pressable testID="browser-input-error" onPress={() => setInputError(null)} accessibilityHint="Dismiss" style={styles.notice}>
          <Text variant="footnote" tone="danger">{inputError}</Text>
        </Pressable>
      ) : null}
      {!offline && page.kind === 'web' && at?.src === page.src ? <GoogleSignInLine url={at.url} onWatchLive={onWatchLive} /> : null}
      <View style={styles.fill}>
        {offline && !loaded ? offlineScreen : page.kind === 'web' ? (
          <>
            <WebView
              key={loadKey}
              ref={webView}
              testID="browser-webview"
              source={{ uri: start?.src ?? page.src }}
              originWhitelist={['*']}
              allowsBackForwardNavigationGestures
              allowsInlineMediaPlayback
              setSupportMultipleWindows={false}
              onNavigationStateChange={state => {
                setNav({ back: state.canGoBack, forward: state.canGoForward });
                if (failedLoad.current !== loadKey) nowAt({ tab: url, reopenedAt, src: page.src, url: state.url });
              }}
              onLoadProgress={event => setProgress(event.nativeEvent.progress)}
              onLoadStart={() => setProgress(0)}
              onLoadEnd={() => {
                setProgress(1);
                setLoadedKey(loadKey);
              }}
              onError={event => failedToLoad(event.nativeEvent.description, false)}
              onHttpError={event => { if (event.nativeEvent.url === (start?.src ?? page.src)) failedToLoad(`The page answered HTTP ${event.nativeEvent.statusCode}.`, true); }}
              style={[styles.fill, { backgroundColor: colors.background }]}
              webviewDebuggingEnabled={__DEV__}
            />
            {failed ? (
              <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}>
                {onTailnet(page.src) && !loadError?.answered ? (
                  <StateScreen
                    testID="browser-tailscale"
                    icon={{ ios: 'shield', android: 'shield' }}
                    title={`Pages from ${profile.label} open over Tailscale`}
                    message="Turn on Tailscale on this phone to see this page. Pages from the internet still open here."
                    actions={<>
                      <Button title="Open Tailscale" onPress={openTailscale} />
                      <Button title="Safari" variant="secondary" icon={<Icon ios="safari" android="open_in_browser" size={16} color={colors.text} />} onPress={openOutside} />
                    </>}
                  />
                ) : (
                  <StateScreen
                    testID="browser-load-error"
                    icon={{ ios: 'exclamationmark.triangle', android: 'warning' }}
                    title={`Couldn’t open ${host}`}
                    message={loadError?.message ?? ''}
                    actions={<Button title="Reload" onPress={reload} />}
                  />
                )}
              </View>
            ) : null}
            {/* Over the page, which stays as it is underneath: its scroll and what was typed in it. */}
            {offline ? <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}>{offlineScreen}</View> : null}
          </>
        ) : page.kind === 'file' ? (
          <FileView key={reloadKey} panelId={panel.id} page={page} onNavigate={setNav} webView={webView} />
        ) : page.kind === 'loading' ? (
          read.error ? <ErrorState title="Couldn’t read the computer’s pages" error={read.error} onRetry={read.refetch} />
            : addressError ? <ErrorState title={`Couldn’t open ${host} on this phone`} error={addressError} onRetry={reload} testID="browser-address-error" />
            : null
        ) : page.kind === 'refused' ? (
          <StateScreen
            testID="browser-refused"
            icon={{ ios: 'powerplug', android: 'power' }}
            title={`Nothing on ${page.host} listens on port ${page.port}`}
            message="Start the dev server there, then reload."
            actions={<Button title="Reload" icon={<Icon ios="arrow.clockwise" android="refresh" size={16} color={colors.onAccent} />} onPress={reload} />}
          />
        ) : page.kind === 'not-web' ? (
          <StateScreen
            testID="browser-not-web"
            icon={{ ios: 'powerplug', android: 'power' }}
            title={`localhost:${page.port} isn’t a web page`}
            message={`It doesn’t answer HTTP, so it opens only on ${page.host}.`}
          />
        ) : page.kind === 'pages-off' ? (
          <StateScreen
            testID="browser-pages-off"
            icon={{ ios: 'shield', android: 'shield' }}
            title={`Pages from ${page.host} don’t open on phones right now`}
            message={`${page.host} says: ${page.reason}. Pane checks again every minute. Pages from the internet still open here.`}
            actions={<Button title="Reload" variant="secondary" onPress={reload} />}
          />
        ) : page.kind === 'update' ? (
          <StateScreen
            testID="browser-update"
            icon={{ ios: 'arrow.down.circle', android: 'system_update' }}
            title={`Update Pane on ${profile.label}`}
            message={`Its Pane is too old to show its pages on phones. HTML files and pages from the internet still open here.`}
          />
        ) : (
          <StateScreen
            testID={page.kind === 'invalid' ? 'browser-invalid' : 'browser-empty'}
            icon={{ ios: 'globe', android: 'language' }}
            title={page.kind === 'invalid' ? 'This address isn’t a web address' : 'No page open'}
            message="Tap the address below and enter one, like localhost:5173."
          />
        )}
        <SkeletonSwap loading={opening} skeleton={<PageSkeleton overlay />}>{null}</SkeletonSwap>
      </View>
      <BrowserBar
        address={page.address}
        onGo={submit}
        agent={copyStatus(state, profile.label)}
        actions={actions}
        menu={[
          ...(nav.back ? [{ label: 'Back', icon: { ios: 'chevron.left', android: 'arrow_back' }, onPress: () => webView.current?.goBack() } as const] : []),
          ...(nav.forward ? [{ label: 'Forward', icon: { ios: 'chevron.right', android: 'arrow_forward' }, onPress: () => webView.current?.goForward() } as const] : []),
          { label: 'Reload', icon: { ios: 'arrow.clockwise', android: 'refresh' }, onPress: reload },
          ...(src ? [{ label: Platform.OS === 'ios' ? 'Open in Safari' : 'Open in the browser', icon: { ios: 'safari', android: 'open_in_browser' }, onPress: openOutside } as const] : []),
        ]}
      />
    </View>
  );
}

/** An HTML file read through the computer, for when its files address is out of reach. Only self-contained pages load fully. */
function FileView({ panelId, page, onNavigate, webView }: {
  panelId: string;
  page: Extract<BrowserPage, { kind: 'file' }>;
  onNavigate: (nav: { back: boolean; forward: boolean }) => void;
  webView: React.RefObject<WebView | null>;
}) {
  const { colors } = useTheme();
  const file = useInvokeQuery<{ data: string }>('panels:read-browser-file', [panelId, page.url], { retry: false });
  let html: string | null = null;
  let problem: unknown = file.error;
  if (file.data) {
    try {
      html = htmlFromBase64(file.data.data);
    } catch {
      problem = new Error(`${page.address} isn’t a UTF-8 text file, so it can’t show here.`);
    }
  }
  return (
    <SkeletonSwap loading={file.isPending} skeleton={<PageSkeleton />} style={styles.fill}>
      {file.isPending ? null : html === null ? (
        <ErrorState title={`Couldn’t open ${page.address}`} error={problem} onRetry={() => void file.refetch()} testID="browser-file-error" />
      ) : (
        <WebView
          ref={webView}
          testID="browser-webview"
          source={{ html }}
          originWhitelist={['*']}
          setSupportMultipleWindows={false}
          onNavigationStateChange={state => onNavigate({ back: state.canGoBack, forward: state.canGoForward })}
          style={[styles.fill, { backgroundColor: colors.background }]}
          webviewDebuggingEnabled={__DEV__}
        />
      )}
    </SkeletonSwap>
  );
}

/** A page not drawn yet: a heading and paragraphs in the body's footprint. `overlay` covers a page view that loads underneath. */
function PageSkeleton({ overlay = false }: { overlay?: boolean }) {
  const { colors } = useTheme();
  return (
    <View
      testID="browser-skeleton"
      accessible
      accessibilityLabel="Loading page"
      style={[overlay ? StyleSheet.absoluteFill : styles.fill, styles.page, { backgroundColor: colors.background }]}
    >
      <Skeleton width="55%" height={22} />
      <Skeleton height={120} />
      {(['100%', '92%', '96%', '64%'] as const).map(width => <Skeleton key={width} width={width} height={14} />)}
    </View>
  );
}

/** The tab's page on the computer, or null for a page that isn't on it. */
function relayPreviewFor(url: string, panelId: string): RelayPreview | null {
  try {
    return url ? relayPreview(url, panelId) : null;
  } catch {
    return null;
  }
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  track: { height: 2 },
  progress: { height: 2 },
  notice: { paddingHorizontal: 12, paddingVertical: 6 },
  page: { padding: 16, gap: 12 },
});

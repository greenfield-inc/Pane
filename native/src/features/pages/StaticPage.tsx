import { useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import type { DataDetectorTypes } from 'react-native-webview/lib/WebViewTypes';

import { documentFileName } from '@shared/utils/documentFile';
import { mediaFileWords } from '@shared/utils/mediaFile';
import { withSummaryPolicy } from '@shared/utils/summaryPolicy';

import { useDaemon } from '@/daemon';
import type { BrowserPage } from '@/features/browser/browserPage';
import { GoogleSignInLine } from '@/features/browser/GoogleSignInLine';
import { useHostPage } from '@/features/browser/useHostPage';
import { MarkdownView } from '@/features/files/FileViewer';
import { ScrollView } from '@/features/layout/scrollBar';
import { useOpenLink } from '@/features/links/LinkPane';
import { opensInGitHubApp } from '@/features/links/links';
import { openOutside } from '@/features/links/openOutside';
import { ZoomableImage } from '@/features/files/ZoomableImage';
import { StateScreen } from '@/features/tabs/StateScreen';
import { monoFontFamily, useTheme } from '@/theme';
import { Button, ErrorState, Skeleton, SkeletonSwap, Text } from '@/ui';
import { WebView } from '@/ui/WebView';

import { FileCard } from './FileCard';
import { isPdfSentAsText, tooBigMessage } from './fileDoc';
import { tappedPicture, withPictureTaps } from './pagePictures';
import { pageLoad } from './pages';
import { PdfDoc } from './PdfDoc';
import { PictureViewer, type PictureSource } from './PictureViewer';
import { useDoc, useDocMachine, type DocSource } from './useDoc';

// An array: Android passes this prop to native as it is, and a bare string aborts the app. One
// constant, since iOS warns when it changes between renders.
const NO_DATA_DETECTORS: DataDetectorTypes[] = ['none'];

/**
 * An html page drawn as it is, with scripts off: the WebView turns JavaScript off and injects
 * nothing. It loads only the page and its own anchors; a tapped web link opens as `useOpenLink`
 * says, a tapped picture in the full-screen viewer over the page, and every other navigation is
 * refused. The Explainer and linked files use it.
 */
export function StaticPage({ html, testID, source }: { html: string; testID: string; source?: PictureSource }) {
  const { colors } = useTheme();
  const { openLink } = useOpenLink();
  const page = withPictureTaps(html);
  const [picture, setPicture] = useState<number | null>(null);
  return (
    <>
      <WebView
        testID={testID}
        source={{ html: page.html }}
        // Every URL reaches onShouldStartLoadWithRequest, which decides for all of them. A narrower
        // list would hand the URLs it doesn't match to the phone to open (react-native-webview).
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={request => {
          const tapped = tappedPicture(request.url);
          if (tapped !== undefined && page.pictures[tapped]) setPicture(tapped);
          const action = pageLoad(request.url, request.isTopFrame ?? true);
          if (action === 'open') openLink(request.url);
          return action === 'load';
        }}
        javaScriptEnabled={false}
        javaScriptCanOpenWindowsAutomatically={false}
        setSupportMultipleWindows={false}
        allowFileAccess={false}
        allowsLinkPreview={false}
        dataDetectorTypes={NO_DATA_DETECTORS}
        cacheEnabled={false}
        style={[styles.fill, { backgroundColor: colors.surface }]}
      />
      <PictureViewer pictures={page.pictures} open={picture} source={source} onClose={() => setPicture(null)} />
    </>
  );
}

/** A page's footprint while it loads: a heading and two paragraphs. */
export function PageSkeleton({ testID, label }: { testID: string; label: string }) {
  const { colors } = useTheme();
  return (
    <View testID={testID} accessible accessibilityLabel={label} style={[styles.fill, styles.page, { backgroundColor: colors.surface }]}>
      <Skeleton width="60%" height={22} style={styles.heading} />
      {[[1, 0.95, 0.9, 0.55], [0.95, 1, 0.7]].map(lines => (
        <View key={lines.join()} style={styles.paragraph}>
          {lines.map((width, index) => <Skeleton key={index} width={`${width * 100}%`} height={14} />)}
        </View>
      ))}
    </View>
  );
}

/**
 * A linked file read through the phone's connection (`autopilot:read-doc`, as the desktop's
 * Approvals tabs read it): an html page drawn as a `StaticPage` under the Explainer's content
 * policy (nothing from the network, no form posts), a PDF in its viewer, audio or video as where
 * it plays, Markdown rendered, other text as text, a picture to pinch, and any other file as a card to save or share it from.
 */
export function FileDoc({ onZoomed, offline = false, viewer, ...source }: DocSource & {
  /** The phone's computer can't be reached: a file not read yet says so in place of loading. */
  offline?: boolean;
  /** Android: a zoomed picture takes one-finger drags, so a pager around it must hold still. */
  onZoomed?: (zoomed: boolean) => void;
  /** Whether a picture file is open in the full-screen viewer, for a screen that opens it itself. */
  viewer?: [open: boolean, setOpen: (open: boolean) => void];
}) {
  const own = useState(false);
  const [viewing, setViewing] = viewer ?? own;
  const { path } = source;
  const { colors } = useTheme();
  const machine = useDocMachine(source);
  const name = documentFileName(path);
  const doc = useDoc(source);
  const read = doc.data;
  let content: ReactNode = null;
  const away = offline && !source.machine && !read;
  if (away) content = <OfflineDoc computer={machine.label} />;
  else if (doc.isError) content = <ErrorState title={`Couldn’t open ${name}${source.machine ? ` on ${source.machine.label}` : ''}`} error={doc.error} onRetry={() => void doc.refetch()} testID="linked-doc-error" />;
  else if (read?.kind === 'missing') content = <StateScreen testID="linked-doc-missing" icon={{ ios: 'doc.questionmark', android: 'draft' }} title={`Can’t open ${name}`} message={read.message.replaceAll(path, name)} />;
  // The computer streams audio and video only to its own desktop.
  else if (read?.kind === 'media') content = <StateScreen testID="linked-doc-media" icon={read.mediaKind === 'audio' ? { ios: 'waveform', android: 'audio_file' } : { ios: 'film', android: 'video_file' }} title={`${name} is ${mediaFileWords(read.mediaKind)}`} message={`Play it in Pane on ${machine.label}.`} />;
  else if (read?.kind === 'pdf') {
    content = read.data === undefined
      // Over the limit: the computer says what it is and keeps the bytes.
      ? <FileCard testID="linked-doc-pdf-large" source={source} size={read.size} canHandOver={false} note={tooBigMessage(read.size, machine.label)} />
      : <PdfDoc key={read.data.length} source={source} data={read.data} size={read.size} />;
  }
  else if (read?.kind === 'file') content = <FileCard source={source} size={read.size} />;
  else if (read && isPdfSentAsText(read)) content = <StateScreen testID="linked-doc-update" icon={{ ios: 'arrow.down.circle', android: 'system_update' }} title="Update Pane on the computer" message={`${machine.label}’s Pane is too old to send this PDF to the phone. Update it, or open the PDF in Pane there.`} />;
  else if (read?.kind === 'image') {
    content = (
      <>
        <ZoomableImage testID="linked-doc-image" uri={read.dataUrl} label={name} onZoomed={onZoomed} onTap={() => setViewing(true)} />
        <PictureViewer pictures={[{ src: read.dataUrl, label: name }]} open={viewing ? 0 : null} onClose={() => setViewing(false)} />
      </>
    );
  }
  else if (read?.kind === 'html') {
    content = read.html === undefined
      // A computer from before the phone could read pages inline sends only its file URL.
      ? <StateScreen testID="linked-doc-update" icon={{ ios: 'arrow.down.circle', android: 'system_update' }} title="Update Pane on the computer" message={`${machine.label}’s Pane is too old to send this page to the phone. Update it, or open the page in Pane there.`} />
      : <StaticPage testID="linked-doc-page" html={withSummaryPolicy(read.html)} source={source.approval ? { approval: source.approval, page: { kind: 'link', path }, machine: source.machine } : undefined} />;
  }
  else if (read?.kind === 'text') {
    content = /\.(?:md|markdown)$/iu.test(path) ? <MarkdownView linked content={read.text} /> : (
      <ScrollView testID="linked-doc-text" style={styles.fill} contentContainerStyle={styles.text}>
        <Text variant="footnote" selectable style={{ fontFamily: monoFontFamily, color: colors.text }}>{read.text}</Text>
      </ScrollView>
    );
  }
  return <SkeletonSwap loading={doc.isPending && !away} skeleton={<PageSkeleton testID="doc-skeleton" label={`Loading ${name}`} />} style={styles.fill}>{content}</SkeletonSwap>;
}

function OfflineDoc({ computer }: { computer: string }) {
  return <StateScreen testID="doc-offline" icon={{ ios: 'desktopcomputer', android: 'desktop_windows' }} title={`${computer} is offline`} message="This file shows here once it’s back online." />;
}

/**
 * A page: through the address the computer gives the phone for its dev server (`useHostPage`), or the address itself.
 * A GitHub page (reached by a swipe in the viewer) offers the GitHub app in place of loading here.
 */
export function UrlDoc({ url, offline = false }: { url: string; offline?: boolean }) {
  const { profile } = useDaemon();
  const { page, read, addressError, askAgain } = useHostPage(url, 'autopilot');
  if (opensInGitHubApp(url)) {
    return <StateScreen testID="linked-doc-github" icon={{ ios: 'arrow.up.forward.app', android: 'open_in_new' }} title="Opens in GitHub" message="GitHub pages open in the GitHub app, or in the browser without it."
      actions={<Button title="Open in GitHub" variant="secondary" onPress={() => openOutside(url)} />} />;
  }
  if (page.kind === 'loading' && offline) return <OfflineDoc computer={profile.label} />;
  const failure = page.kind === 'loading' ? read.error ?? addressError : null;
  if (failure) return <ErrorState title={`Couldn’t open ${page.address}`} error={failure} onRetry={askAgain} testID="linked-doc-error" />;
  return (
    <SkeletonSwap loading={page.kind === 'loading'} skeleton={<PageSkeleton testID="doc-skeleton" label="Loading the page" />} style={styles.fill}>
      <UrlDocBody url={url} page={page} />
    </SkeletonSwap>
  );
}

function UrlDocBody({ url, page }: { url: string; page: BrowserPage }) {
  if (page.kind === 'web') return <UrlDocPage key={page.src} src={page.src} />;
  if (page.kind === 'loading') return null;
  let message = 'The phone can’t load this page here.';
  if (page.kind === 'refused') message = `Nothing is listening on port ${page.port} on the computer right now.`;
  else if (page.kind === 'pages-off') message = page.reason;
  else if (page.kind === 'update') message = 'The computer’s Pane is too old to share its pages with the phone.';
  return <StateScreen testID="linked-doc-unavailable" icon={{ ios: 'globe', android: 'language' }} title={`Can’t open ${page.address || url}`} message={message} />;
}

/** A web page, with the line that offers Google's sign-in in the phone's browser. */
function UrlDocPage({ src }: { src: string }) {
  // The address the page is on now, which leaves `src` as the person follows links.
  const [at, setAt] = useState<string | null>(null);
  return (
    <View style={styles.fill}>
      <GoogleSignInLine url={at} />
      {/* As the page tabs do: every scheme stays in the view, and a link that asks for a new window opens here. */}
      <WebView testID="linked-doc-page" source={{ uri: src }} originWhitelist={['*']} setSupportMultipleWindows={false}
        onNavigationStateChange={state => setAt(state.url)} style={styles.fill} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  text: { padding: 16 },
  page: { padding: 16, gap: 18 },
  heading: { marginBottom: 4 },
  paragraph: { gap: 8 },
});

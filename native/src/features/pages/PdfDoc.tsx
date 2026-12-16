import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { WebViewMessageEvent } from 'react-native-webview';

import { useTheme } from '@/theme';
import { Text } from '@/ui';
import { WebView } from '@/ui/WebView';

import { FileCard, HandOverButton } from './FileCard';
import { base64Chunks, parsePdfEvent, pdfCommandScript } from './pdfBridge';
import { pdfHtml } from './pdfHtml.generated';
import { useDocMachine, type DocSource } from './useDoc';

/**
 * A PDF read from the computer, drawn by pdf.js in a page of the app's own: every page in one
 * column, scrolled and pinched like a web page, sharp again once a pinch ends. The page has no
 * network and no address to navigate to, and nothing in the file runs. Above it, the page the
 * person is on and Share (iPhone, iPad) or Save a copy (Android). A file pdf.js can't open (it
 * asks for a password, or is damaged) shows as a file card that can still be handed on.
 */
export function PdfDoc({ source, data, size }: { source: DocSource; data: string; size: number }) {
  const { colors } = useTheme();
  const machine = useDocMachine(source);
  const view = useRef<WebView>(null);
  const [pages, setPages] = useState(0);
  const [page, setPage] = useState(1);
  const [failed, setFailed] = useState<'password' | 'damaged' | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // The page reloads when iOS or Android reclaims its process.
  const [load, setLoad] = useState(0);

  const onMessage = (event: WebViewMessageEvent) => {
    const message = parsePdfEvent(event.nativeEvent.data);
    if (!message) return;
    if (message.type === 'ready') {
      const send = (script: string) => view.current?.injectJavaScript(script);
      send(pdfCommandScript({ type: 'theme', backdrop: colors.surfaceRaised, edge: colors.border }));
      for (const chunk of base64Chunks(data)) send(pdfCommandScript({ type: 'chunk', data: chunk }));
      send(pdfCommandScript({ type: 'open' }));
    } else if (message.type === 'loaded') setPages(message.pages);
    else if (message.type === 'page') setPage(message.page);
    else setFailed(message.reason);
  };

  if (failed) {
    return (
      <FileCard
        testID="autopilot-doc-pdf-failed"
        source={source}
        size={size}
        data={data}
        note={failed === 'password'
          ? `It asks for a password, which Pane can’t enter here. Open it in another app, or on ${machine.label}.`
          : `Pane can’t read this PDF. Open it in another app, or on ${machine.label}.`}
      />
    );
  }
  return (
    <View testID="autopilot-doc-pdf" style={styles.fill}>
      <View style={[styles.bar, { borderBottomColor: colors.border, backgroundColor: colors.surface }]}>
        <Text testID="autopilot-doc-pdf-page" variant="footnote" tone="secondary" numberOfLines={2} style={styles.where} accessibilityLiveRegion="polite">
          {note ?? (pages ? `Page ${page} of ${pages}` : 'Opening…')}
        </Text>
        <HandOverButton compact source={source} data={data} onNote={setNote} />
      </View>
      <WebView
        key={load}
        ref={view}
        testID="autopilot-doc-pdf-pages"
        source={{ html: pdfHtml }}
        originWhitelist={['about:*']}
        onShouldStartLoadWithRequest={request => request.url.startsWith('about:')}
        onMessage={onMessage}
        onContentProcessDidTerminate={() => setLoad(load + 1)}
        onRenderProcessGone={() => setLoad(load + 1)}
        javaScriptCanOpenWindowsAutomatically={false}
        setSupportMultipleWindows={false}
        allowFileAccess={false}
        allowsLinkPreview={false}
        textInteractionEnabled={false}
        cacheEnabled={false}
        setBuiltInZoomControls
        setDisplayZoomControls={false}
        webviewDebuggingEnabled={__DEV__}
        style={[styles.fill, { backgroundColor: colors.surfaceRaised }]}
        containerStyle={{ backgroundColor: colors.surfaceRaised }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  bar: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16, paddingRight: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  where: { flex: 1, minWidth: 0 },
});

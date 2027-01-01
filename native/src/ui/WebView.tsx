import type { Ref } from 'react';
import { WebView as LibraryWebView, type WebViewProps } from 'react-native-webview';

export type WebView = LibraryWebView;

/**
 * The app's web view: never `react-native-webview`'s own. On iOS that one remembers the status bar's colour from
 * when it was made, and puts it back whenever any window opens or closes (the keyboard, a menu), to tidy up after
 * a full-screen video. The terminal's page loads once at launch and stays, so the clock went white on a light
 * screen. The status bar is the app's alone.
 */
export function WebView(props: WebViewProps & { ref?: Ref<LibraryWebView> }) {
  return <LibraryWebView {...props} autoManageStatusBarEnabled={false} />;
}

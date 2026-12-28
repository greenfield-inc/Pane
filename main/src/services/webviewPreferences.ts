import type { WebPreferences } from 'electron';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';

/** The page whose link opened a tab (BrowserPanelState.openedFrom). */
export const openedFromSchema = boundary.object({
  url: boundary.string,
  policy: boundary.enumeration('default', 'unsafe-url', 'no-referrer-when-downgrade', 'no-referrer', 'origin', 'strict-origin-when-cross-origin', 'same-origin', 'strict-origin'),
  to: boundary.string,
});

/**
 * A browser tab's <webview> names the page that opened it, with that page's referrer policy, as JSON:
 * the tag's own attribute carries only an address. Electron loads the guest with what is left here.
 */
export function readWebviewReferrer(params: Record<string, string>): void {
  if (!params.httpreferrer) return;
  Object.assign(params, { httpreferrer: decodeOptionalBoundary(JSON.parse(params.httpreferrer), openedFromSchema) });
}

/**
 * Settings every <webview> guest gets, whatever the renderer asked for: no preload,
 * no Node, a sandbox, and an opaque page. A preload the guest's session registers
 * runs in its frames too, where many sites keep their sign-in. Electron makes guests transparent by
 * default, so a page without its own background showed Pane's panel through it.
 */
export function hardenWebviewPreferences(webPreferences: WebPreferences): void {
  delete webPreferences.preload;
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = true;
  webPreferences.contextIsolation = true;
  webPreferences.sandbox = true;
  webPreferences.transparent = false;
}

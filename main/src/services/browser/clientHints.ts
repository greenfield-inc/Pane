import { WebContentsView, type Session } from 'electron';
import path from 'path';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';

const engineSchema = boundary.object({
  brands: boundary.array(boundary.object({ brand: boundary.string, version: boundary.string })),
  mobile: boundary.boolean,
  platform: boundary.string,
});

interface ClientHints { 'sec-ch-ua': string; 'sec-ch-ua-mobile': string; 'sec-ch-ua-platform': string }

const quoted = (text: string) => `"${text.replace(/["\\]/g, '\\$&')}"`;

/** The three headers Chromium sends by default, from what `navigator.userAgentData` says on this engine. */
export function clientHintsFrom(userAgentData: Parameters<typeof decodeBoundary>[0]): ClientHints {
  const { brands, mobile, platform } = decodeBoundary(userAgentData, engineSchema);
  return {
    'sec-ch-ua': brands.map(({ brand, version }) => `${quoted(brand)};v=${quoted(version)}`).join(', '),
    'sec-ch-ua-mobile': mobile ? '?1' : '?0',
    'sec-ch-ua-platform': quoted(platform),
  };
}

/** Where Chromium sends client hints: https, and this computer's own addresses. */
function trustworthy(url: string): boolean {
  const { protocol, hostname } = new URL(url);
  return protocol === 'https:' || /^(?:localhost|.+\.localhost|127(?:\.\d+){3}|\[::1\])$/.test(hostname);
}

/** A page load's headers with the hints it lacks, or without any where Chromium sends none (a redirect keeps them). */
export function withClientHints(url: string, headers: Record<string, string>, hints: ClientHints) {
  if (trustworthy(url)) {
    const sent = new Set(Object.keys(headers).map(name => name.toLowerCase()));
    return { ...headers, ...Object.fromEntries(Object.entries(hints).filter(([name]) => !sent.has(name))) };
  }
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !(name.toLowerCase() in hints)));
}

/** Asks the engine, in a page nobody sees: only a page has `navigator.userAgentData`, and only in a secure context (a local file). */
async function readEngineHints(): Promise<ClientHints> {
  const { webContents } = new WebContentsView({ webPreferences: { sandbox: true } });
  try {
    await webContents.loadFile(path.join(__dirname, '..', '..', 'browserPagePreload.js'));
    return clientHintsFrom(await webContents.executeJavaScript('navigator.userAgentData.toJSON()'));
  } finally {
    webContents.close();
  }
}

/**
 * Electron sends Chromium's client hints on a page's own requests but not on page loads (its
 * GetClientHintsControllerDelegate returns null, electron#34762), so a tab contradicts itself.
 * This adds them to page and frame loads. Electron keeps one onBeforeSendHeaders listener per session.
 */
export function sendClientHints(browserSession: Session): void {
  let reading: Promise<ClientHints | undefined> | undefined;
  browserSession.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'], types: ['mainFrame', 'subFrame'] }, ({ url, requestHeaders }, answer) => {
    // Read once, for the first page load, so starting Pane doesn't wait on a page.
    reading ??= readEngineHints().catch((cause: unknown) => {
      console.warn('[browser] Could not read the engine\'s client hints, so page loads go without them:', cause);
      return undefined;
    });
    void reading.then(hints => answer(hints ? { requestHeaders: withClientHints(url, requestHeaders, hints) } : {}));
  });
}

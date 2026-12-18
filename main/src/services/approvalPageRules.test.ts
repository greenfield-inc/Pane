import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { WebContents, WebPreferences } from 'electron';
import { APPROVAL_PAGE_CSP, APPROVAL_PAGE_PARTITION } from '../../../shared/types/approvalPage';
import {
  APPROVAL_PAGE_PROXY, approvalPagePreferences, approvalPageRequestAllowed, approvalPageResponse, confineApprovalPage, isApprovalPageWebview,
  registerApprovalPage, releaseApprovalPage, wallOffPageSession,
} from './approvalPageRules';

describe('approval pages (D-680)', () => {
  it('serves a registered page at its own random origin, under the policy header, and nothing else', async () => {
    const url = registerApprovalPage('<p>hello</p><script>1</script>');
    const other = registerApprovalPage('<p>other</p>');
    expect(url).toMatch(/^pane-page:\/\/[0-9a-f-]{36}\/$/u);
    expect(new URL(url).host).not.toBe(new URL(other).host);

    const page = approvalPageResponse(url);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe('<p>hello</p><script>1</script>');
    expect(page.headers.get('content-security-policy')).toBe(APPROVAL_PAGE_CSP);
    // The same page with a fragment is the same page; any other path, host or scheme is not served.
    expect(approvalPageResponse(`${url}#shots`).status).toBe(200);
    expect(approvalPageResponse(`${url}img/a.png`).status).toBe(404);
    expect(approvalPageResponse('pane-page://unknown/').status).toBe(404);

    releaseApprovalPage(url);
    expect(approvalPageResponse(url).status).toBe(404);
    releaseApprovalPage(other);
  });

  it('lets a page load only itself and data: URLs: no network, no file, no other page', () => {
    const url = registerApprovalPage('<p>x</p>');
    expect(approvalPageRequestAllowed(url)).toBe(true);
    expect(approvalPageRequestAllowed('data:image/png;base64,AAAA')).toBe(true);
    expect(approvalPageRequestAllowed('https://example.com/a.png')).toBe(false);
    expect(approvalPageRequestAllowed('file:///etc/passwd')).toBe(false);
    expect(approvalPageRequestAllowed('pane-page://someone-else/')).toBe(false);
    expect(approvalPageRequestAllowed('pane-media://x')).toBe(false);
    releaseApprovalPage(url);
  });

  it('policy: inline scripts and styles run; nothing is fetched, framed or posted', () => {
    expect(APPROVAL_PAGE_CSP).toContain("default-src 'none'");
    expect(APPROVAL_PAGE_CSP).toContain("script-src 'unsafe-inline'");
    expect(APPROVAL_PAGE_CSP).toContain('img-src data:');
    expect(APPROVAL_PAGE_CSP).toContain("form-action 'none'");
    expect(APPROVAL_PAGE_CSP).not.toMatch(/connect-src|frame-src|https?:/u);
  });

  it('keeps only the newest pages registered', () => {
    const first = registerApprovalPage('first');
    const later = Array.from({ length: 48 }, (_, index) => registerApprovalPage(`page ${index}`));
    expect(approvalPageResponse(first).status).toBe(404);
    expect(approvalPageResponse(later[47]).status).toBe(200);
    for (const url of later) releaseApprovalPage(url);
  });

  it('gives an approval page Pane preload, scripts and a sandbox, whatever the renderer asked for', () => {
    expect(isApprovalPageWebview({ partition: APPROVAL_PAGE_PARTITION })).toBe(true);
    expect(isApprovalPageWebview({ partition: 'persist:pane-browser' })).toBe(false);
    const preferences: WebPreferences = { preload: '/tmp/evil.js', nodeIntegration: true, contextIsolation: false, javascript: false };
    const folder = path.join('app', 'dist', 'main', 'src');
    approvalPagePreferences(preferences, folder);
    expect(preferences).toMatchObject({
      preload: path.join(folder, 'approvalPagePreload.js'), javascript: true, sandbox: true, contextIsolation: true,
      nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, disableDialogs: true,
    });
    expect(preferences.additionalArguments).toContain('--blink-settings=dnsPrefetchingEnabled=false');
  });

  it('confines the page: no window opens and no navigation leaves it', () => {
    const handlers = new Map<string, (event: { preventDefault: () => void }) => void>();
    let opener: (() => { action: string }) | undefined;
    let webrtc: string | undefined;
    confineApprovalPage({
      on(name, handler) { handlers.set(name, handler); },
      setWindowOpenHandler(handler) { opener = handler; },
      setWebRTCIPHandlingPolicy(policy) { webrtc = policy; },
    });
    // WebRTC's own sockets bypass the policy and the request filter: UDP only through the (dead) proxy.
    expect(webrtc).toBe('disable_non_proxied_udp');
    expect(opener?.()).toEqual({ action: 'deny' });
    for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
      const preventDefault = vi.fn();
      handlers.get(name)?.({ preventDefault });
      expect(preventDefault, name).toHaveBeenCalled();
    }
  });

  it('walls the session off: every permission refused, and a proxy that goes nowhere (WebRTC over TCP)', async () => {
    let proxy: typeof APPROVAL_PAGE_PROXY | undefined;
    let request: ((contents: WebContents, permission: string, callback: (granted: boolean) => void) => void) | undefined;
    let check: (() => boolean) | undefined;
    await wallOffPageSession({
      setProxy: async (config) => { proxy = config; },
      setPermissionRequestHandler(handler) { request = handler; },
      setPermissionCheckHandler(handler) { check = handler; },
    });
    expect(proxy).toEqual({ proxyRules: 'socks5://127.0.0.1:9', proxyBypassRules: '<-loopback>' });
    const granted = vi.fn();
    // SAFETY: the handler never reads the contents asking; any value stands in for it.
    request?.({} as WebContents, 'media', granted);
    expect(granted).toHaveBeenCalledWith(false);
    expect(check?.()).toBe(false);
  });
});

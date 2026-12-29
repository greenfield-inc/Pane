import type { Session, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { hardenWebviewPreferences, limitPagePermissions, readWebviewReferrer } from './webviewPreferences';

describe('hardenWebviewPreferences', () => {
  it('attaches every guest opaque and sandboxed, overriding what the renderer asked for', () => {
    const webPreferences = { preload: '/tmp/preload.js', nodeIntegration: true, contextIsolation: false, sandbox: false, transparent: true };
    hardenWebviewPreferences(webPreferences);
    expect(webPreferences).toEqual({ nodeIntegration: false, nodeIntegrationInSubFrames: true, contextIsolation: true, sandbox: true, transparent: false });
  });
});

describe('readWebviewReferrer', () => {
  it("gives Electron the opening page's address with its policy, and nothing for anything else", () => {
    const params = { src: 'https://example.com/', httpreferrer: JSON.stringify({ url: 'https://opener.example/a', policy: 'origin', to: 'https://example.com/' }) };
    readWebviewReferrer(params);
    expect(params.httpreferrer).toMatchObject({ url: 'https://opener.example/a', policy: 'origin' });
    const odd = { httpreferrer: '"https://opener.example/a"' };
    readWebviewReferrer(odd);
    expect(odd.httpreferrer).toBeUndefined();
  });
});

describe('limitPagePermissions', () => {
  function pageSession() {
    let onRequest: Parameters<Session['setPermissionRequestHandler']>[0] = null;
    let onCheck: Parameters<Session['setPermissionCheckHandler']>[0] = null;
    const session: Parameters<typeof limitPagePermissions>[0] = {
      setPermissionRequestHandler: (handler) => { onRequest = handler; },
      setPermissionCheckHandler: (handler) => { onCheck = handler; },
    };
    // SAFETY: the rules only read the page type and the app link in a request's details.
    const page = { id: 7, getType: () => 'webview' } as WebContents;
    return {
      session,
      page,
      ask: (permission: string, externalURL?: string) => {
        const answers: boolean[] = [];
        // SAFETY: as above; the permission names are Electron's own.
        onRequest?.(page, permission as never, granted => answers.push(granted), (externalURL ? { externalURL } : {}) as never);
        return answers;
      },
      // SAFETY: as above.
      check: (permission: string) => onCheck?.(page, permission as never, 'https://example.com', {} as never),
    };
  }

  it.each(['media', 'display-capture', 'geolocation', 'midi', 'midiSysex', 'idle-detection'])('refuses a page %s', (permission) => {
    const { session, ask, check } = pageSession();
    limitPagePermissions(session, vi.fn());
    expect(ask(permission)).toEqual([false]);
    expect(check(permission)).toBe(false);
  });

  it.each(['deprecated-sync-clipboard-read', 'hid', 'serial', 'usb'])('refuses a page %s where it only checks', (permission) => {
    const { session, check } = pageSession();
    limitPagePermissions(session, vi.fn());
    expect(check(permission)).toBe(false);
  });

  it.each(['fullscreen', 'pointerLock', 'clipboard-read', 'clipboard-sanitized-write', 'notifications', 'storage-access', 'mediaKeySystem'])('lets a page have %s', (permission) => {
    const { session, ask, check } = pageSession();
    limitPagePermissions(session, vi.fn());
    expect(ask(permission)).toEqual([true]);
    expect(check(permission)).toBe(true);
  });

  it('never opens an app link itself, and offers it to the person once', () => {
    const { session, page, ask } = pageSession();
    const offerApp = vi.fn();
    limitPagePermissions(session, offerApp);
    expect(ask('openExternal', 'zoommtg://zoom.us/join')).toEqual([false]);
    expect(offerApp.mock.calls).toEqual([['zoommtg://zoom.us/join', page]]);
  });

  it('keeps a window’s app links when a hidden page of the same session opens, whichever came first', () => {
    const { session, ask } = pageSession();
    const offerApp = vi.fn();
    limitPagePermissions(session);
    expect(ask('openExternal', 'slack://open')).toEqual([false]);
    expect(ask('media')).toEqual([false]);
    limitPagePermissions(session, offerApp);
    limitPagePermissions(session);
    ask('openExternal', 'slack://open');
    expect(offerApp).toHaveBeenCalledOnce();
  });
});

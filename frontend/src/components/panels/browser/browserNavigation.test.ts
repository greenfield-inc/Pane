import { describe, expect, it } from 'vitest';
import { browserPageFor, browserPagePhase, browserPageReducer, isSavedUrlRequest, navigateRequestAction, saveAnswered, webviewSrcFor, worktreeFileOf, type PendingSaves } from './browserNavigation';

describe('navigateRequestAction', () => {
  const tab = { panelId: 'tab-2', sessionId: 'session', shownUrl: 'http://localhost:5173/about' };

  it('leaves every tab but the named one alone', () => {
    expect(navigateRequestAction({ url: 'http://localhost:5173/', sessionId: 'session', panelId: 'tab-1' }, tab)).toBe('ignore');
    expect(navigateRequestAction({ url: 'http://localhost:5173/', sessionId: 'other', panelId: 'tab-2' }, tab)).toBe('ignore');
  });

  it('reloads only when the tab is already showing the page', () => {
    expect(navigateRequestAction({ url: 'http://localhost:5173/about', sessionId: 'session', panelId: 'tab-2' }, tab)).toBe('reload');
  });

  it('loads the requested page when a link took the tab somewhere else, even if it was the original URL', () => {
    expect(navigateRequestAction({ url: 'http://localhost:5173/', sessionId: 'session', panelId: 'tab-2' }, tab)).toBe('navigate');
  });
});

describe('isSavedUrlRequest', () => {
  it('treats a saved page the tab is showing as no request', () => {
    expect(isSavedUrlRequest('file:///site/about.html', { shownUrl: 'file:///site/about.html', pendingSaves: new Map(), now: 0 })).toBe(false);
  });

  it('ignores the late echo of an earlier save after the person followed another link', () => {
    const pendingSaves: PendingSaves = new Map([[1, { url: 'file:///site/about.html' }]]);
    const tab = { shownUrl: 'file:///site/contact.html', pendingSaves, now: 0 };
    expect(isSavedUrlRequest('file:///site/about.html', tab)).toBe(false);
    expect(pendingSaves.size).toBe(0);
  });

  it('navigates for a saved URL someone else set', () => {
    expect(isSavedUrlRequest('http://localhost:3000/', { shownUrl: 'file:///site/about.html', pendingSaves: new Map(), now: 0 })).toBe(true);
  });
});

describe('a save and the panel update it causes', () => {
  const about = 'http://localhost:5173/about';
  const docs = 'http://localhost:5173/docs';
  const answeredAt = 10_000;

  it('does not send the person back when the update arrives after the save was answered (a desktop showing another computer)', () => {
    const pendingSaves: PendingSaves = new Map([[1, { url: about }]]);
    saveAnswered(pendingSaves, 1, true, answeredAt);
    // The person has moved on to another page when the update for the first one lands.
    expect(isSavedUrlRequest(about, { shownUrl: docs, pendingSaves, now: answeredAt + 300 })).toBe(false);
    // That update is spent: the next change to the page is a request.
    expect(isSavedUrlRequest(about, { shownUrl: docs, pendingSaves, now: answeredAt + 400 })).toBe(true);
  });

  it('does not hide a later request for the page when the save failed', () => {
    const pendingSaves: PendingSaves = new Map([[1, { url: about }]]);
    saveAnswered(pendingSaves, 1, false, answeredAt);
    expect(isSavedUrlRequest(about, { shownUrl: docs, pendingSaves, now: answeredAt + 1 })).toBe(true);
  });

  it('does not hide a later request once a save that caused no update has expired', () => {
    const pendingSaves: PendingSaves = new Map([[1, { url: about }]]);
    saveAnswered(pendingSaves, 1, true, answeredAt);
    // 5 s is the grace an update gets after its save is answered.
    expect(isSavedUrlRequest(about, { shownUrl: docs, pendingSaves, now: answeredAt + 5001 })).toBe(true);
  });

  it('does not hide a later request when a newer save replaced its update', () => {
    const pendingSaves: PendingSaves = new Map([[1, { url: about }], [2, { url: docs }]]);
    // Only the second save's update reaches the tab.
    expect(isSavedUrlRequest(docs, { shownUrl: docs, pendingSaves, now: answeredAt })).toBe(false);
    expect(isSavedUrlRequest(about, { shownUrl: docs, pendingSaves, now: answeredAt })).toBe(true);
  });

  it('still expects the update of a save the host has not answered', () => {
    const pendingSaves: PendingSaves = new Map([[1, { url: about }]]);
    expect(isSavedUrlRequest(about, { shownUrl: docs, pendingSaves, now: answeredAt + 60_000 })).toBe(false);
  });
});

describe('webviewSrcFor', () => {
  it('keeps the src when a ports update remaps where the same URL loads', () => {
    const first = webviewSrcFor('http://localhost:5173/', { kind: 'load', url: 'http://localhost:61000/' }, null);
    const afterPortsUpdate = webviewSrcFor('http://localhost:5173/', { kind: 'load', url: 'http://localhost:62000/' }, first);
    expect(afterPortsUpdate).toBe(first);
    expect(afterPortsUpdate?.src).toBe('http://localhost:61000/');
  });

  it('takes the new address when the tab is asked for a new URL', () => {
    const first = webviewSrcFor('http://localhost:5173/', { kind: 'load', url: 'http://localhost:61000/' }, null);
    expect(webviewSrcFor('http://localhost:5173/docs', { kind: 'load', url: 'http://localhost:62000/docs' }, first)?.src).toBe('http://localhost:62000/docs');
  });

  it('has no src while the address is unreachable', () => {
    expect(webviewSrcFor('http://localhost:5173/', { kind: 'waiting' }, null)).toBeNull();
  });
});

describe('what a tab\'s page area shows', () => {
  const app = 'http://localhost:5173/';
  const noFile = { needed: false, prepared: false };

  it('is empty until the tab is asked for a page', () => {
    expect(browserPagePhase(browserPageFor('', { kind: 'load', url: '' }), { kind: 'load', url: '' }, noFile)).toBe('empty');
  });

  it('waits for the host\'s ports, then loads the page where this computer reaches it', () => {
    const waiting = browserPageFor(app, { kind: 'waiting' });
    expect(browserPagePhase(waiting, { kind: 'waiting' }, noFile)).toBe('waiting_for_tunnel');

    const tunnel = { kind: 'load', url: 'http://localhost:61000/' } as const;
    // The ports arrive: the page keeps waiting for the render that gives it a src.
    expect(browserPagePhase(waiting, tunnel, noFile)).toBe('waiting_for_tunnel');
    const loaded = browserPageReducer(waiting, { type: 'target', target: tunnel });
    expect(browserPagePhase(loaded, tunnel, noFile)).toBe('ready');
    expect(loaded.webviewSrc?.src).toBe('http://localhost:61000/');
  });

  it('says a host port with no tunnel is unreachable, and loads it again when the tunnel is back', () => {
    const loaded = browserPageFor(app, { kind: 'load', url: 'http://localhost:61000/' });
    const gone = { kind: 'unreachable', port: 5173, listed: false } as const;
    expect(browserPagePhase(loaded, gone, noFile)).toBe('unreachable');
    const dropped = browserPageReducer(loaded, { type: 'target', target: gone });
    expect(dropped.webviewSrc).toBeNull();
    const back = browserPageReducer(dropped, { type: 'target', target: { kind: 'load', url: 'http://localhost:62000/' } });
    expect(back.webviewSrc?.src).toBe('http://localhost:62000/');
  });

  it('holds a file page back until main has prepared where it loads', () => {
    const file = 'file:///repo/site/index.html';
    const target = { kind: 'load', url: file } as const;
    const page = browserPageFor(file, target);
    expect(browserPagePhase(page, target, { needed: true, prepared: false })).toBe('preparing_file');
    expect(browserPagePhase(page, target, { needed: true, prepared: true })).toBe('ready');
  });

  it('gives a new page its src in the same step, and keeps the state when nothing changed', () => {
    const page = browserPageFor(app, { kind: 'load', url: app });
    const docs = browserPageReducer(page, { type: 'navigate', url: `${app}docs`, target: { kind: 'load', url: `${app}docs` } });
    expect(docs).toEqual({ url: `${app}docs`, webviewSrc: { url: `${app}docs`, src: `${app}docs` } });
    expect(browserPageReducer(page, { type: 'target', target: { kind: 'load', url: 'http://localhost:61000/' } })).toBe(page);
  });
});

describe('worktreeFileOf', () => {
  it('finds a worktree file, including a URL-encoded name', () => {
    expect(worktreeFileOf('file:///repo/wt/site/my%20page.html', '/repo/wt')).toBe('site/my page.html');
  });

  it('handles Windows drive paths', () => {
    expect(worktreeFileOf('file:///C:/Repo/wt/site/index.html', 'c:\\repo\\wt\\')).toBe('site/index.html');
  });

  it('handles Windows UNC paths such as a WSL worktree, keeping the host', () => {
    expect(worktreeFileOf('file://wsl.localhost/Ubuntu/home/user/repo/site/index.html', '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo')).toBe('site/index.html');
    expect(worktreeFileOf('file://other-host/Ubuntu/home/user/repo/index.html', '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo')).toBeNull();
  });

  it.each([
    ['https://example.com/index.html', '/repo/wt'],
    ['file:///repo/wt-other/index.html', '/repo/wt'],
    ['file:///etc/hosts', '/repo/wt'],
    ['file:///repo/wt/index.html', undefined],
  ])('offers no source for %s', (pageUrl, worktreePath) => {
    expect(worktreeFileOf(pageUrl, worktreePath)).toBeNull();
  });
});

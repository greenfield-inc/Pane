import { EventEmitter } from 'events';
import { webContents, WebContentsView, type BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPaneRuntimeForTests, setPaneRuntime, type PaneRuntime, type PaneWebviewContext } from '../../core/runtime';
import { panelManager } from '../panelManager';
import { closeInlineDevTools, openInlineDevTools, registerWebview } from './browserPanelHost';

/** Stands in for an object of Electron's or Pane's that the host reads only a few members of. */
function partial<Contract>(fake: Partial<Contract>): Contract {
  // SAFETY: each fake has every member the host reads of the object it stands in for.
  return fake as Contract;
}

/** A tab's page as Electron makes one: it says so when it is destroyed. */
class FakePage extends EventEmitter {
  private gone = false;
  devToolsOpen = false;
  /** The address its frame has loaded, if any. */
  readonly mainFrame = { url: '' };
  constructor(readonly id: number) { super(); }
  isDestroyed(): boolean { return this.gone; }
  setDevToolsWebContents(): void {}
  openDevTools(): void { this.devToolsOpen = true; }
  closeDevTools(): void { this.devToolsOpen = false; }
  destroy(): void {
    this.gone = true;
    this.emit('destroyed');
  }
}

class FakeView {
  closed = false;
  readonly webContents = { isDestroyed: () => this.closed, close: () => { this.closed = true; } };
  setBounds(): void {}
}

const bounds = { x: 0, y: 0, width: 400, height: 300 };

describe('what main keeps for a browser tab\'s page', () => {
  let contexts: Map<number, PaneWebviewContext>;
  let pages: Map<number, FakePage>;
  let views: FakeView[];
  let drawn: Electron.View[];
  let window: BrowserWindow;

  /** Which of the views made, by the order they were made, the window draws now. */
  const drawnViews = (): number[] => views.flatMap((view, index) => (drawn.includes(partial<Electron.View>(view)) ? [index] : []));

  const page = (id: number): FakePage => {
    const made = new FakePage(id);
    pages.set(id, made);
    return made;
  };

  beforeEach(() => {
    contexts = new Map();
    pages = new Map();
    views = [];
    drawn = [];
    setPaneRuntime(partial<PaneRuntime>({ getWebviewContextMap: () => contexts }));
    vi.mocked(webContents.fromId).mockImplementation(id => partial<Electron.WebContents>(pages.get(id)));
    vi.mocked(WebContentsView).mockImplementation(function () {
      const view = new FakeView();
      views.push(view);
      return partial<WebContentsView>(view);
    });
    window = partial<BrowserWindow>({
      isDestroyed: () => false,
      contentView: partial<Electron.View>({
        addChildView: (view: Electron.View) => { drawn.push(view); },
        removeChildView: (view: Electron.View) => { drawn = drawn.filter(shown => shown !== view); },
      }),
    });
  });

  afterEach(() => {
    for (const made of pages.values()) made.destroy();
    vi.mocked(webContents.fromId).mockReset();
    vi.mocked(WebContentsView).mockReset();
    resetPaneRuntimeForTests();
  });

  it('forgets a page and removes its DevTools when the tab remounts its webview under a new id', () => {
    const first = page(7);
    registerWebview(7, 'tab', 'pane');
    // A tab registers its page again on every load.
    registerWebview(7, 'tab', 'pane');
    openInlineDevTools(window, 7, bounds);
    expect(drawnViews()).toEqual([0]);

    first.destroy();
    page(8);
    registerWebview(8, 'tab', 'pane');

    expect([...contexts]).toEqual([[8, { panelId: 'tab', sessionId: 'pane', viewLive: undefined }]]);
    expect(drawnViews()).toEqual([]);
    expect(views[0].closed).toBe(true);
  });

  it('removes the DevTools of a page that was never registered when the page is destroyed', () => {
    const unregistered = page(7);
    openInlineDevTools(window, 7, bounds);
    unregistered.destroy();
    expect(drawnViews()).toEqual([]);
    expect(views[0].closed).toBe(true);
  });

  it('maps nothing for a page that is already gone', () => {
    page(7).destroy();
    registerWebview(7, 'tab', 'pane');
    registerWebview(9, 'tab', 'pane');
    expect(contexts.size).toBe(0);
  });

  it('draws one DevTools view per page, and none after closing', () => {
    const shown = page(7);
    openInlineDevTools(window, 7, bounds);
    openInlineDevTools(window, 7, bounds);
    expect(drawnViews()).toEqual([1]);
    expect(views[0].closed).toBe(true);

    closeInlineDevTools(7);
    expect(drawnViews()).toEqual([]);
    expect(views[1].closed).toBe(true);
    expect(shown.devToolsOpen).toBe(false);
  });

  it('forgets the page that opened a tab as soon as the tab has loaded', () => {
    const customState = { currentUrl: 'https://pay.example/', openedFrom: { url: 'https://example.com/account?id=7', policy: 'default' as const, to: 'https://pay.example/' } };
    vi.spyOn(panelManager, 'getPanel').mockReturnValue({ id: 'tab', sessionId: 'pane', type: 'browser', title: 'pay', state: { isActive: true, customState }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } });
    const update = vi.spyOn(panelManager, 'updatePanel').mockResolvedValue(undefined);
    const loading = page(7);
    registerWebview(7, 'tab', 'pane');
    expect(update).not.toHaveBeenCalled();
    loading.emit('did-navigate');
    expect(update).toHaveBeenCalledTimes(1);
    // A page that loaded before its tab named it.
    page(8).mainFrame.url = 'https://pay.example/';
    registerWebview(8, 'tab', 'pane');
    expect(update).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledWith('tab', { state: { isActive: true, customState: { currentUrl: 'https://pay.example/', openedFrom: undefined } } });
  });
});

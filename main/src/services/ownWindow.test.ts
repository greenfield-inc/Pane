import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepOwnPage, OWN_WINDOW_PREFERENCES, type OwnWindowContents } from './ownWindow';

const PAGE = 'file:///Applications/Pane.app/frontend/dist/index.html';

function guarded(openOutside = vi.fn(async (_url: string) => undefined)) {
  let navigate: Parameters<OwnWindowContents['on']>[1] = () => undefined;
  let openWindow: Parameters<OwnWindowContents['setWindowOpenHandler']>[0] = () => ({ action: 'deny' });
  keepOwnPage({
    getURL: () => `${PAGE}?theme=dark`,
    on: (_event, listener) => { navigate = listener; },
    setWindowOpenHandler: (handler) => { openWindow = handler; },
  }, openOutside);
  const goesTo = (url: string) => {
    const preventDefault = vi.fn();
    navigate({ url, preventDefault });
    return preventDefault.mock.calls.length === 0;
  };
  return { goesTo, open: (url: string) => openWindow({ url }), openOutside };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('keepOwnPage', () => {
  it.each([
    'https://docs.example/',
    'http://localhost:4521/',
    'file:///Users/ann/repo/notes.html',
    'file:///Applications/Pane.app/frontend/dist/index.html/../../notes.html',
    'data:text/html,<p>Notes</p>',
  ])('never loads %s in the window, and hands it to the opener that checks it', (url) => {
    const { goesTo, openOutside } = guarded();
    expect(goesTo(url)).toBe(false);
    expect(openOutside).toHaveBeenCalledWith(url);
  });

  it('lets the page reload itself, whatever its query or hash', () => {
    const { goesTo, openOutside } = guarded();
    expect(goesTo(PAGE)).toBe(true);
    expect(goesTo(`${PAGE}?theme=dark#top`)).toBe(true);
    expect(openOutside).not.toHaveBeenCalled();
  });

  it('opens no window, and hands its link over except a blank one', () => {
    const { open, openOutside } = guarded();
    expect(open('https://example.com/')).toEqual({ action: 'deny' });
    expect(open('about:blank')).toEqual({ action: 'deny' });
    expect(openOutside.mock.calls).toEqual([['https://example.com/']]);
  });

  it('still blocks the page when the opener refuses its address', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { goesTo } = guarded(vi.fn(async () => { throw new Error('ERR_EXTERNAL_URL_BLOCKED'); }));
    expect(goesTo('file:///Users/ann/repo/notes.html')).toBe(false);
    await vi.waitFor(() => expect(logged).toHaveBeenCalled());
  });

  it('turns off opening a dropped file or link in the window', () => {
    expect(OWN_WINDOW_PREFERENCES.navigateOnDragDrop).toBe(false);
  });
});

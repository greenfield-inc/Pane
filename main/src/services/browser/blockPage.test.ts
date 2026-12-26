import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import { showsBlockPage, watchForBlockPage } from './blockPage';

/** Akamai's block page as the page's own text reads, with a made-up site and reference. */
const BLOCK_PAGE = 'Access Denied\n\nAccess Denied\n \nYou don\'t have permission to access "http://shop.example/" on this server.\nReference #18.1a2b3c4d.1700000000.abcdef0\nhttps://errors.edgesuite.net/18.1a2b3c4d.1700000000.abcdef0\n';

async function load(status: number, text: string) {
  const page = Object.assign(new EventEmitter(), { id: 1, executeJavaScriptInIsolatedWorld: async () => text });
  const onBlocked = vi.fn();
  watchForBlockPage(page, onBlocked);
  page.emit('did-navigate', {}, 'https://shop.example/', status);
  page.emit('dom-ready');
  return { page, onBlocked, blocked: await showsBlockPage(page) };
}

describe('watchForBlockPage', () => {
  it.each([403, 429])('knows Akamai\'s block page with status %i, until the tab loads another page', async status => {
    const { page, onBlocked, blocked } = await load(status, BLOCK_PAGE);
    expect(blocked).toBe(true);
    expect(onBlocked).toHaveBeenCalledOnce();
    page.emit('did-navigate', {}, 'https://shop.example/help', 200);
    page.emit('dom-ready');
    expect(await showsBlockPage(page)).toBe(false);
  });

  it.each([
    ['a site\'s own 403 page', 403, 'Access Denied\nAsk the owner for access.'],
    ['a page about the block page', 200, BLOCK_PAGE],
  ])('leaves %s alone', async (_name, status, text) => {
    const { onBlocked, blocked } = await load(status, text);
    expect(blocked).toBe(false);
    expect(onBlocked).not.toHaveBeenCalled();
  });
});

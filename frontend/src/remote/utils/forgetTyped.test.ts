// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TextFileHost } from '../../services/openTextFile';

const laptop = { id: 'saved-1', baseUrl: 'https://laptop.example' };
const DAY = 24 * 60 * 60 * 1000;
const host: TextFileHost = {
  read: async () => ({ success: true, content: 'API_URL=x\n', savesSafely: true }),
  write: async () => ({ success: true }),
  closeKept: async () => undefined,
};

/** The page, loaded anew: nothing of an earlier test is left in its memory. */
async function page() {
  vi.resetModules();
  const [{ OpenTextFile }, { forgetTyped }, { unsavedFileKey, unsavedFiles }, terminals] = await Promise.all([
    import('../../services/openTextFile'), import('./forgetTyped'), import('./unsavedFiles'), import('./terminalDrafts'),
  ]);
  const edit = async (address: string, content: string) => {
    const draftKey = unsavedFileKey(address, 'pane', '.env');
    const opened = await OpenTextFile.open({ host, draftKey, autosaveMs: null, machine: () => null });
    if (!(opened instanceof OpenTextFile)) throw new Error(opened.error);
    unsavedFiles.set(draftKey, opened);
    opened.edit(content);
    return opened;
  };
  return { edit, forgetTyped, unsavedFiles, ...terminals };
}
const closes = () => { window.dispatchEvent(new Event('pagehide')); };
const stored = () => JSON.stringify({ ...localStorage });

beforeEach(() => { localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); });

it('leaves nothing of a file edited and not saved after a sign-out, also once the page closes, and keeps another computer\'s', async () => {
  const { edit, forgetTyped, unsavedFiles } = await page();
  await edit(laptop.baseUrl, 'TOKEN=secret\n');
  await edit(`${laptop.baseUrl}:8443`, 'on another computer\n');
  closes();
  expect(stored()).toContain('TOKEN=secret');

  await forgetTyped(laptop);
  closes();
  expect(stored()).not.toContain('TOKEN=secret');
  expect(stored()).toContain('on another computer');
  expect([...unsavedFiles.keys()]).toEqual([`${laptop.baseUrl}:8443:pane:.env`]);

  // Whoever signs in next, in the same page, has their own edits kept.
  await edit(laptop.baseUrl, 'typed after signing in again\n');
  closes();
  expect(stored()).toContain('typed after signing in again');
});

it('stops this tab from writing a file\'s text again when another tab of the browser signs out', async () => {
  const { edit } = await page();
  const open = await edit(laptop.baseUrl, 'TOKEN=secret\n');
  closes();
  const anotherTab = new BroadcastChannel('pane-remote-forget-typed');
  anotherTab.postMessage(laptop);
  await vi.waitFor(() => { expect(stored()).not.toContain('TOKEN=secret'); });
  anotherTab.close();

  open.edit('TOKEN=other\n');
  await edit(laptop.baseUrl, 'opened after it\n');
  closes();
  expect(stored()).not.toMatch(/TOKEN|opened after it/u);
  expect(open.get().content).toBe('TOKEN=other\n');
});

it('keeps a terminal\'s text through a reload, and drops it 90 days after the last key', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  (await page()).keepTerminalDraft(laptop.id, 'panel', 'export TOKEN=secret');
  vi.setSystemTime(Date.now() + 89 * DAY);
  expect((await page()).terminalDraft(laptop.id, 'panel')).toBe('export TOKEN=secret');

  vi.setSystemTime(Date.now() + 2 * DAY);
  await page();
  expect(stored()).toBe('{}');
});

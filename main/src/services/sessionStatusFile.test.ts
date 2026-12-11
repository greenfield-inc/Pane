import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readSessionStatusFile } from './sessionStatusFile';

let folder: string;
beforeEach(() => { folder = mkdtempSync(path.join(tmpdir(), 'pane-status-')); mkdirSync(path.join(folder, '.agent')); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const write = (content: string) => writeFileSync(path.join(folder, '.agent', 'status.json'), content);

describe("a Session's status file", () => {
  it('gives the board its items, done work, decisions and pages as plain text with safe links', async () => {
    write(JSON.stringify({
      items: [{ name: 'Order search', pr: '#809', paneLink: 'pane://open?pane=pane-1&panel=tab', state: 'need', step: 'merge', next: 'You approve <b>#809</b> &amp; it <code>merges</code>.' }],
      done: [{ label: '#801 Store hours', link: 'https://example.com/801', detail: 'merged 9:40' }],
      decisions: [{ id: 'D-4', item: 'Gift cards', answer: 'One card per order', by: 'You', when: '10:02' }],
      sources: [{ label: 'Plan', link: '../plans/brief.html', group: 'Plan and decisions' }, { label: 'Bad', link: 'javascript:alert(1)' }],
      links: [{ label: 'PR #809', link: 'https://example.com/809' }],
    }));
    expect(await readSessionStatusFile(folder)).toEqual({
      items: [{ name: 'Order search', paneId: 'pane-1', pr: 809, step: 'merge', state: 'need', next: 'You approve #809 & it merges.' }],
      done: [{ label: '#801 Store hours', link: 'https://example.com/801', detail: 'merged 9:40' }],
      decisions: [{ id: 'D-4', item: 'Gift cards', answer: 'One card per order', by: 'You', when: '10:02' }],
      pages: [
        { label: 'Plan', link: pathToFileURL(path.join(folder, 'plans', 'brief.html')).href, group: 'Plan and decisions' },
        { label: 'PR #809', link: 'https://example.com/809' },
      ],
    });
  });

  it('keeps what it can read of a half-broken file', async () => {
    write(JSON.stringify({ items: [{ name: 'Good', pr: null, step: 'ship it', state: 7, paneLink: 'https://example.com/?pane=x' }, { pr: '#1' }, 'text'], done: 'none', decisions: [null] }));
    expect(await readSessionStatusFile(folder)).toEqual({ items: [{ name: 'Good' }], done: [], decisions: [], pages: [] });
  });

  it('is absent when the file is missing, is not JSON, or is not an object', async () => {
    expect(await readSessionStatusFile(folder)).toBeUndefined();
    for (const content of ['{ "items": [', '[]', 'null']) {
      write(content);
      expect(await readSessionStatusFile(folder)).toBeUndefined();
    }
  });
});

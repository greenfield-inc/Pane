import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PaneCommandRegistry, type PaneCommandValue } from '../daemon/commandRegistry';
import { NotifyQueue } from '../services/notify/notifyQueue';
import { DEFAULT_NOTIFY_SETTINGS, NOTIFY_PAGE_LIMIT_BYTES } from '../../../shared/types/notify';
import { readDocument, registerReadDoc, streamDocumentMedia } from './linkedFiles';

let root: string;
let queue: NotifyQueue;
const pending: AbortController[] = [];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'linked-files-'));
  queue = new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [] });
});

afterEach(() => {
  for (const controller of pending.splice(0)) controller.abort();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('autopilot:read-doc', () => {
  const page = () => {
    const file = path.join(root, 'linked', 'cover-sheet.html');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '<h1>Plan</h1>');
    return file;
  };

  it('gives the phone an HTML page inline, and the desktop only its file URL', async () => {
    const file = page();
    const links = () => [file];
    expect(await readDocument(file, { links })).toEqual({ kind: 'html', path: file, url: expect.stringMatching(/^file:/) });
    expect(await readDocument(file, { links, inline: true })).toMatchObject({ kind: 'html', path: file, html: '<h1>Plan</h1>' });
  });

  it('opens a waiting item\'s linked file, and refuses one nothing names', async () => {
    const file = page();
    expect(await readDocument(file, { inline: true })).toMatchObject({ kind: 'missing', message: 'This file is not linked from anything here.' });
    expect((await readDocument(file, { inline: true, links: () => [file] })).kind).toBe('html');
  });

  // T-76: a Session's review page inlines its screenshots (6.6 MB on the person's Mac mini). Another
  // machine reads it inline, so a page refused here was a card whose file never opened on the desktop.
  it('gives another machine a linked review page of several MiB, with its screenshots inlined', async () => {
    const file = path.join(root, 'linked', 'review', 'index.html');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const shot = `<img src="data:image/png;base64,${'A'.repeat(1024 * 1024)}">`;
    const html = `<!doctype html><h1>PR 4 review</h1>${shot.repeat(6)}`;
    fs.writeFileSync(file, html);
    expect(await readDocument(file, { inline: true, links: () => [file] })).toMatchObject({ kind: 'html', path: file, html });
  });

  // T-181: another machine shows the page as text, so the images beside it go inline.
  it('gives another machine a linked page with the images beside it inline; the desktop file URL is unchanged', async () => {
    const file = path.join(root, 'linked', 'mock', 'index.html');
    fs.mkdirSync(path.join(path.dirname(file), 'shots'), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(file), 'shots', 'a.png'), 'PNG');
    fs.writeFileSync(file, '<img src="shots/a.png">');
    expect(await readDocument(file, { inline: true, links: () => [file] })).toMatchObject({ kind: 'html', html: `<img src="data:image/png;base64,${Buffer.from('PNG').toString('base64')}">` });
    expect(await readDocument(file, { links: () => [file] })).toEqual({ kind: 'html', path: file, url: expect.stringMatching(/^file:/) });
  });

  // T-181 review 2: the read names its approval; only that approval's scope widens what the page loads.
  it('serves a linked page with the files its own approval\'s scope allows, through the registered handler', async () => {
    const work = path.join(root, 'linked', 'scoped');
    const file = path.join(work, 'mock', 'index.html');
    fs.mkdirSync(path.join(work, 'mock'), { recursive: true });
    fs.mkdirSync(path.join(work, 'current'), { recursive: true });
    fs.writeFileSync(path.join(work, 'current', 'b.png'), 'B');
    fs.writeFileSync(file, '<img src="../current/b.png">');
    const other = path.join(root, 'linked', 'other.html');
    fs.writeFileSync(other, '<p>other</p>');
    const registry = new PaneCommandRegistry();
    registerReadDoc(registry, {
      queue,
      // A to-do attaches the same page.
      attachedFiles: () => [file],
      scopes: { paneWorktree: (paneId) => (paneId === 'pane-wide' ? work : undefined) },
    });
    const ask = (paneId: string, title: string) => {
      const controller = new AbortController();
      pending.push(controller);
      void queue.ask({ question: { ui: 'approve', title, links: [{ label: 'Mock-ups', path: file }] }, source: { paneId, panelId: `${paneId}-tab`, name: paneId, agent: 'Claude' } }, controller.signal).catch(() => undefined);
      const item = queue.snapshot().items.find(candidate => candidate.title === title);
      if (!item) throw new Error(`no item ${title}`);
      return item.id;
    };
    // Two approvals link the same page: one from the Pane whose worktree holds both folders, one from elsewhere.
    const wide = ask('pane-wide', 'Wide: pick a direction');
    const narrow = ask('pane-narrow', 'Narrow: pick a direction');
    const inlined = `<img src="data:image/png;base64,${Buffer.from('B').toString('base64')}">`;
    const read = (args: PaneCommandValue[]) => registry.invoke('autopilot:read-doc', args);
    expect(await read([file, { inline: true, approval: wide }])).toMatchObject({ kind: 'html', html: inlined });
    expect(await read([file, { inline: true, approval: narrow }])).toMatchObject({ kind: 'html', html: '<img src="../current/b.png">' });
    // The to-do's attachment, or any read that names no approval: the page's own folder only.
    expect(await read([file, { inline: true }])).toMatchObject({ kind: 'html', html: '<img src="../current/b.png">' });
    const download = (target: string) => registry.invokeRemote('autopilot:read-doc', [target, { download: true, approval: wide }]);
    expect(await download(file)).toMatchObject({ data: Buffer.from('<img src="../current/b.png">').toString('base64') });
    expect(await download(other)).toMatchObject({ kind: 'missing' });
    // An approval serves only its own links.
    expect(await read([other, { inline: true, approval: wide }])).toMatchObject({ kind: 'missing', message: 'This file is not linked from that approval.' });
    expect(await read([file, { inline: true, approval: 'no-such-approval' }])).toMatchObject({ kind: 'missing' });
  });

  it('serves an option\'s picture to its own approval only, and only a picture', async () => {
    const at = (name: string) => path.join(root, name);
    for (const name of ['bar.png', 'column.webp', 'other.png', 'notes.txt']) fs.writeFileSync(at(name), name);
    fs.writeFileSync(at('huge.png'), Buffer.alloc(8 * 1024 * 1024 + 1));
    const registry = new PaneCommandRegistry();
    registerReadDoc(registry, { queue, attachedFiles: () => [], scopes: { paneWorktree: () => undefined } });
    const ask = (id: string, question: Parameters<NotifyQueue['ask']>[0]['question']) => {
      const controller = new AbortController();
      pending.push(controller);
      void queue.ask({ id, question, source: { paneId: 'p1', panelId: id, name: 'checkout', agent: 'Claude' } }, controller.signal).catch(() => undefined);
    };
    ask('looks', { ui: 'options', title: 'Which look?', questions: [
      { title: 'Desktop?', choices: [{ label: 'Bar', image: at('bar.png') }, { label: 'Notes', image: at('notes.txt') }] },
      { title: 'Phone?', choices: [{ label: 'Column', image: at('column.webp') }, { label: 'Gone', image: at('gone.png') }, { label: 'Huge', image: at('huge.png') }] },
    ] });
    ask('else', { ui: 'options', title: 'Ship it?', choices: [{ label: 'Yes' }, { label: 'No' }] });
    const read = (name: string, options: Record<string, string>) => registry.invoke('autopilot:read-doc', [at(name), { inline: true, ...options }]);
    const looks = { approval: 'looks' };
    for (const name of ['bar.png', 'column.webp']) expect(await read(name, looks)).toMatchObject({ kind: 'image' });
    for (const name of ['gone.png', 'huge.png', 'notes.txt', 'other.png']) expect(await read(name, looks)).toMatchObject({ kind: 'missing' });
    expect(await read('bar.png', { approval: 'else' })).toMatchObject({ kind: 'missing' });
    expect(await read('bar.png', {})).toMatchObject({ kind: 'missing' });
  });

  it('refuses a page past the inline limit by naming the limit, which another machine reads as too large, not gone', async () => {
    const file = path.join(root, 'linked', 'huge.html');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(NOTIFY_PAGE_LIMIT_BYTES + 1, 'a'));
    expect(await readDocument(file, { inline: true, links: () => [file] })).toMatchObject({ kind: 'missing', message: 'huge.html is larger than 16 MiB; open it in Pane instead.' });
    // The desktop on this machine still opens it from its file URL, whatever its size.
    expect(await readDocument(file, { links: () => [file] })).toMatchObject({ kind: 'html', url: expect.stringMatching(/^file:/) });
  });

  it('keeps the 2 MiB limit for a text file', async () => {
    const file = path.join(root, 'linked', 'big.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(2 * 1024 * 1024 + 1, 'a'));
    expect(await readDocument(file, { inline: true, links: () => [file] })).toMatchObject({ kind: 'missing', message: 'big.log is larger than 2 MiB; open it in Pane instead.' });
  });

  // An audio file linked from a card showed its bytes as garbled text; it plays instead.
  it('gives the desktop an audio or video file as a stream to play, never as text', async () => {
    const file = path.join(root, 'linked', 'take-1.mp3');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0xff, 0xfb, 0x90]));
    expect(await readDocument(file, { links: () => [file] })).toEqual({ kind: 'media', path: file, mediaKind: 'audio', size: 8, url: `pane-media://doc/${encodeURIComponent(file)}` });
    const video = path.join(root, 'linked', 'demo.mp4');
    fs.writeFileSync(video, Buffer.alloc(16));
    expect(await readDocument(video, { links: () => [video] })).toMatchObject({ kind: 'media', mediaKind: 'video' });
  });

  it('tells another screen a linked file is audio, with no stream it couldn\'t reach', async () => {
    const file = path.join(root, 'linked', 'take-1.wav');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(16));
    expect(await readDocument(file, { inline: true, links: () => [file] })).toEqual({ kind: 'media', path: file, mediaKind: 'audio', size: 16 });
  });

  it('streams a linked audio file in byte ranges, and refuses one nothing links', async () => {
    const file = path.join(root, 'linked', 'take-1.mp3');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from('0123456789'));
    const doc = await readDocument(file, { links: () => [file] });
    if (doc.kind !== 'media' || !doc.url) throw new Error('expected a media stream');
    const url = new URL(doc.url);
    const ranged = await streamDocumentMedia(new Request(doc.url, { headers: { Range: 'bytes=2-5' } }), url, () => [file]);
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(ranged.headers.get('Content-Range')).toBe('bytes 2-5/10');
    expect(await ranged.text()).toBe('2345');
    expect((await streamDocumentMedia(new Request(doc.url), url, () => [])).status).toBe(403);
    // Only audio and video stream here: a linked text file is read through readDocument, not this route.
    const notes = path.join(root, 'linked', 'notes.txt');
    fs.writeFileSync(notes, 'secret');
    const notesUrl = new URL(`pane-media://doc/${encodeURIComponent(notes)}`);
    expect((await streamDocumentMedia(new Request(notesUrl), notesUrl, () => [notes])).status).toBe(403);
  });

  // A PDF linked from an approval showed its bytes (%PDF-1.4, streams…) as text on the phone and the desktop.
  it('gives the desktop a PDF as a stream for its viewer, never as text', async () => {
    const file = path.join(root, 'linked', 'terms.PdF');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '%PDF-1.4\n1 0 obj\n<</Title (Terms)>>\nendobj\n');
    const doc = await readDocument(file, { links: () => [file] });
    expect(doc).toEqual({ kind: 'pdf', path: file, size: 43, url: `pane-media://doc/${encodeURIComponent(file)}` });
    if (doc.kind !== 'pdf' || !doc.url) throw new Error('expected a PDF stream');
    const streamed = await streamDocumentMedia(new Request(doc.url), new URL(doc.url), () => [file]);
    expect(streamed.status).toBe(200);
    expect(streamed.headers.get('Content-Type')).toBe('application/pdf');
    expect(await streamed.text()).toContain('%PDF-1.4');
    const range = new Request(doc.url, { headers: { Range: 'bytes=9-15' } });
    const part = await streamDocumentMedia(range, new URL(doc.url), () => [file]);
    expect(part.status).toBe(206);
    expect(part.headers.get('Content-Range')).toBe('bytes 9-15/43');
    expect(await part.text()).toBe('1 0 obj');
    expect((await streamDocumentMedia(new Request(doc.url), new URL(doc.url), () => [])).status).toBe(403);
  });

  it('sends another screen a PDF as its bytes, and only says it is a PDF when it is over 8 MiB', async () => {
    const file = path.join(root, 'linked', 'Terms.PDF');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const bytes = Buffer.from('%PDF-1.4\n\xff\xfe\x00 binary');
    fs.writeFileSync(file, bytes);
    expect(await readDocument(file, { inline: true, links: () => [file] })).toEqual({ kind: 'pdf', path: file, size: bytes.length, data: bytes.toString('base64') });
    const big = path.join(root, 'linked', 'scan.pdf');
    fs.writeFileSync(big, Buffer.alloc(8 * 1024 * 1024 + 1, 'a'));
    expect(await readDocument(big, { inline: true, links: () => [big] })).toEqual({ kind: 'pdf', path: big, size: 8 * 1024 * 1024 + 1 });
    // Not a file anything links: no bytes leave for it.
    expect((await readDocument(big, { inline: true, bytes: true })).kind).toBe('missing');
  });

  it('answers a file that is not text (zip, docx, unknown) as a file, whatever its size, with bytes only when asked', async () => {
    const dir = path.join(root, 'linked');
    fs.mkdirSync(dir, { recursive: true });
    const zip = path.join(dir, 'export.zip');
    const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]);
    fs.writeFileSync(zip, zipBytes);
    const links = () => [zip, path.join(dir, 'report.docx'), path.join(dir, 'model.bin'), path.join(dir, 'build.log'), path.join(dir, 'empty')];
    expect(await readDocument(zip, { links })).toEqual({ kind: 'file', path: zip, size: 10 });
    expect(await readDocument(zip, { inline: true, links })).toEqual({ kind: 'file', path: zip, size: 10 });
    expect(await readDocument(zip, { inline: true, bytes: true, links })).toEqual({ kind: 'file', path: zip, size: 10, data: zipBytes.toString('base64') });
    // The desktop reads its own disk: it is never sent the bytes.
    expect(await readDocument(zip, { bytes: true, links })).toEqual({ kind: 'file', path: zip, size: 10 });
    // Over the 2 MiB a text file may be, and over the 8 MiB sent to another screen: still a file, without bytes.
    fs.writeFileSync(links()[1], Buffer.concat([zipBytes, Buffer.alloc(8 * 1024 * 1024)]));
    expect(await readDocument(links()[1], { inline: true, bytes: true, links })).toEqual({ kind: 'file', path: links()[1], size: 8 * 1024 * 1024 + 10 });
    fs.writeFileSync(links()[2], Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x80, 0x81]));
    expect((await readDocument(links()[2], { inline: true, links })).kind).toBe('file');
    // Text stays text: a log with colour codes, non-ASCII, and an empty file.
    fs.writeFileSync(links()[3], '\x1b[32m✓ built\x1b[0m in 2 s\r\n\tdone — ok\n');
    expect(await readDocument(links()[3], { inline: true, links })).toMatchObject({ kind: 'text', text: expect.stringContaining('✓ built') });
    fs.writeFileSync(links()[4], '');
    expect(await readDocument(links()[4], { inline: true, links })).toEqual({ kind: 'text', text: '', path: links()[4] });
  });

  it('serves an SVG as an image data URL, which an <img> shows without running its scripts', async () => {
    const file = path.join(root, 'linked', 'diagram.svg');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>';
    fs.writeFileSync(file, svg);
    const doc = await readDocument(file, { inline: true, links: () => [file] });
    expect(doc).toEqual({ kind: 'image', path: file, dataUrl: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` });
  });
});

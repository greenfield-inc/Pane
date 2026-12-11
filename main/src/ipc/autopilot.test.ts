import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PaneCommandRegistry, paneCommandCaller, type PaneCommandValue } from '../daemon/commandRegistry';
import { AutopilotManager } from '../services/autopilot/autopilotManager';
import { NotifyQueue } from '../services/notify/notifyQueue';
import { DEFAULT_NOTIFY_SETTINGS, NOTIFY_PAGE_LIMIT_BYTES } from '../../../shared/types/notify';
import { parsePaneDaemonFrame, type PaneDaemonCaller } from '../../../shared/types/daemon';
import { readDocument, refusePersonOnly, registerReadDoc, streamDocumentMedia } from './autopilot';

let root: string;
let queue: NotifyQueue;
let manager: AutopilotManager;
const pending: AbortController[] = [];

const AUTOPILOT: PaneDaemonCaller = { paneId: '__autopilot_owner_run-1', panelId: '__autopilot_panel_run-1' };
const AUTOPILOT_PANEL_ONLY: PaneDaemonCaller = { panelId: '__autopilot_panel_run-1' };
const WORKER: PaneDaemonCaller = { paneId: 'pane-1', panelId: 'panel-1' };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'autopilot-ipc-'));
  queue = new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [] });
  manager = new AutopilotManager({
    root,
    config: { autopilotEnabled: () => true, chatTabsEnabled: () => true, setAutopilotEnabled: async () => undefined },
    owner: { exists: () => false, create: () => undefined },
    chat: {
      exists: () => false, create: async () => undefined, ensure: async () => undefined,
      isRunning: () => false, send: () => undefined, stop: async () => undefined,
    },
    notify: { items: () => [], notReadYet: () => false, subscribe: () => () => undefined },
    sessions: { list: () => [], subscribe: () => () => undefined },
    launch: () => ({ kind: 'agent' }),
    skillPath: '/pane/skills/pane-autopilot/SKILL.md',
  });
  // A permission prompt waiting on another tab's screen: typing into that tab would answer it.
  const controller = new AbortController();
  pending.push(controller);
  void queue.ask({
    question: { ui: 'approve', title: 'Allow rm -rf build?', agentPrompt: { yes: '1', no: '3' } },
    source: { paneId: 'pane-1', panelId: 'panel-prompt', name: 'Worker', agent: 'Claude' },
  }, controller.signal).catch(() => undefined);
});

afterEach(() => {
  for (const controller of pending.splice(0)) controller.abort();
  fs.rmSync(root, { recursive: true, force: true });
});

/** Every answer route refusePersonOnly knows, with the arguments Pane's UI or runpane send. */
const ANSWER_ROUTES: Array<[string, PaneCommandValue[]]> = [
  ['notify:remote-command', [{ type: 'answer', id: 'n-1', answer: { approved: true } }]],
  ['notify:remote-command', [{ type: 'undo', id: 'n-1' }]],
  ['permission:respond', [{ requestId: 'r-1', allow: true }]],
  ['chat-tab:permission', ['panel-other', { requestId: 'r-1', allow: true }]],
  ['chat-tab:answer', ['panel-other', { requestId: 'r-1', answer: 'yes' }]],
  ['runpane:panels:input', [{ panelId: 'panel-1', text: '1' }]],
  ['runpane:panels:submit', [{ panelId: 'panel-prompt', text: '1' }]],
  ['runpane:panels:submit-composer', [{ panelId: 'panel-prompt' }]],
  // Every raw-input route: typing into a tab is how a terminal prompt is answered.
  ['terminal:input', ['panel-prompt', 'y\r']],
  ['terminal:paste-file', ['panel-prompt', '/tmp/a.txt']],
  ['terminal:paste-image', ['panel-prompt', 'data']],
  ['panels:send-input', ['panel-prompt', 'y\r']],
  ['panels:send-terminal-input', ['panel-prompt', 'y\r']],
  ['sessions:input', ['pane-1', 'y\r']],
  ['sessions:send-terminal-input', ['pane-1', 'y\r']],
  // Hiding, skipping or snoozing a card takes it away from the person.
  ['notify:remote-command', [{ type: 'close', id: 'n-1' }]],
  ['notify:remote-command', [{ type: 'reopen', id: 'n-1' }]],
  ['notify:remote-command', [{ type: 'override', id: 'n-1', answer: { text: 'x' } }]],
  ['notify:remote-command', [{ type: 'dismiss', id: 'n-1' }]],
  ['notify:remote-command', [{ type: 'skip', id: 'n-1' }]],
  ['notify:remote-command', [{ type: 'remind', id: 'n-1', after: '1h' }]],
  // F-1: the fix of how a reply was taken is the person's, both ways.
  ['notify:remote-command', [{ type: 'fix-reply', id: 'n-1', as: 'answer' }]],
  ['notify:remote-command', [{ type: 'fix-reply', id: 'n-1', as: 'question' }]],
];

const refuse = (channel: string, args: PaneCommandValue[], caller: PaneDaemonCaller | undefined) =>
  () => refusePersonOnly(manager, { queue }, channel, args, caller);

describe('refusePersonOnly (D-149)', () => {
  it.each(ANSWER_ROUTES)('refuses %s from Autopilot\'s panel', (channel, args) => {
    for (const caller of [AUTOPILOT, AUTOPILOT_PANEL_ONLY]) {
      expect(refuse(channel, args, caller)).toThrow(expect.objectContaining({ code: 'AUTOPILOT_CANNOT_ANSWER' }));
    }
  });

  it.each(ANSWER_ROUTES)('allows %s from any other caller, and from Pane\'s own UI (no caller)', (channel, args) => {
    expect(refuse(channel, args, WORKER)).not.toThrow();
    expect(refuse(channel, args, undefined)).not.toThrow();
  });

  it('lets Autopilot do everything that is not an answer', () => {
    // Its own chat tab's questions are the person's to answer there.
    expect(refuse('chat-tab:answer', [AUTOPILOT.panelId ?? '', { answer: 'yes' }], AUTOPILOT)).not.toThrow();
    // Submitting to a tab with no prompt waiting answers nothing.
    expect(refuse('runpane:panels:submit', [{ panelId: 'panel-quiet', text: 'next task' }], AUTOPILOT)).not.toThrow();
    expect(refuse('runpane:autopilot:stack-push', [{ item: 'n-1' }], AUTOPILOT)).not.toThrow();
    expect(refuse('runpane:panes:list', [], AUTOPILOT)).not.toThrow();
    // Its own commands record it; the machine that holds the item refuses a permission prompt (J13).
    expect(refuse('runpane:autopilot:answer', [{ id: 'n-1', answer: { text: 'x' }, because: 'D-1' }], AUTOPILOT)).not.toThrow();
    expect(refuse('notify:remote-command', [{ type: 'agent-answer', id: 'n-1', answer: { text: 'x' }, because: 'D-1' }], AUTOPILOT)).not.toThrow();
    expect(refuse('notify:remote-command', [{ type: 'agent-close', id: 'n-1', reason: 'x' }], AUTOPILOT)).not.toThrow();
  });
});

describe('the caller on daemon request frames', () => {
  it('decodes a request frame\'s caller and gives it to the guard and to the handler', async () => {
    const frame = parsePaneDaemonFrame({ type: 'request', id: 1, channel: 'runpane:panels:input', args: [{ panelId: 'panel-1', text: '1' }], caller: AUTOPILOT });
    if (frame.type !== 'request') throw new Error('expected a request frame');
    expect(frame.caller).toEqual(AUTOPILOT);
    const older = parsePaneDaemonFrame({ type: 'request', id: 2, channel: 'runpane:panes:list', args: [] });
    expect(older.type === 'request' && older.caller).toBe(undefined);

    const registry = new PaneCommandRegistry();
    registry.addGuard((channel, args, caller) => refusePersonOnly(manager, { queue }, channel, args, caller));
    const seen: Array<PaneDaemonCaller | undefined> = [];
    registry.register('runpane:panels:input', async () => { await Promise.resolve(); seen.push(paneCommandCaller()); return { ok: true }; });
    registry.register('runpane:panes:list', async () => { await Promise.resolve(); seen.push(paneCommandCaller()); return { ok: true }; });
    const signal = new AbortController().signal;

    await expect(registry.invokeConnected(frame.channel, frame.args, signal, frame.caller)).rejects.toMatchObject({ code: 'AUTOPILOT_CANNOT_ANSWER' });
    await expect(registry.invokeConnected('runpane:panes:list', [], signal, frame.caller)).resolves.toEqual({ ok: true });
    await expect(registry.invokeConnected('runpane:panels:input', [{ panelId: 'panel-1', text: '1' }], signal, WORKER)).resolves.toEqual({ ok: true });
    await expect(registry.invokeConnected('runpane:panels:input', [{ panelId: 'panel-1', text: '1' }], signal)).resolves.toEqual({ ok: true });
    expect(seen).toEqual([AUTOPILOT, WORKER, undefined]);
  });

  it('refuses an answer from Autopilot that arrives over another machine\'s /invoke too', async () => {
    const registry = new PaneCommandRegistry();
    registry.addGuard((channel, args, caller) => refusePersonOnly(manager, { queue }, channel, args, caller));
    registry.register('notify:remote-command', async () => null);
    await expect(registry.invokeRemote('notify:remote-command', [{ type: 'answer', id: 'n-1', answer: { approved: true } }, { device: 'studio' }], { caller: AUTOPILOT })).rejects.toMatchObject({ code: 'AUTOPILOT_CANNOT_ANSWER' });
    // A phone or another screen sends no caller: the person answering is never refused.
    await expect(registry.invokeRemote('notify:remote-command', [{ type: 'answer', id: 'n-1', answer: { approved: true } }, { device: 'iPhone' }])).resolves.toBeNull();
  });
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
    expect(await readDocument(manager, file, { links })).toEqual({ kind: 'html', path: file, url: expect.stringMatching(/^file:/) });
    expect(await readDocument(manager, file, { links, inline: true })).toMatchObject({ kind: 'html', path: file, html: '<h1>Plan</h1>' });
  });

  it('opens a waiting item\'s linked file, and refuses one nothing names', async () => {
    const file = page();
    expect(await readDocument(manager, file, { inline: true })).toMatchObject({ kind: 'missing', message: "This file is not on Autopilot's stack." });
    expect((await readDocument(manager, file, { inline: true, links: () => [file] })).kind).toBe('html');
  });

  // T-76: a Session's review page inlines its screenshots (6.6 MB on the person's Mac mini). Another
  // machine reads it inline, so a page refused here was a card whose file never opened on the desktop.
  it('gives another machine a linked review page of several MiB, with its screenshots inlined', async () => {
    const file = path.join(root, 'linked', 'review', 'index.html');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const shot = `<img src="data:image/png;base64,${'A'.repeat(1024 * 1024)}">`;
    const html = `<!doctype html><h1>PR 4 review</h1>${shot.repeat(6)}`;
    fs.writeFileSync(file, html);
    expect(await readDocument(manager, file, { inline: true, links: () => [file] })).toMatchObject({ kind: 'html', path: file, html });
  });

  // T-181: another machine shows the page as text, so the images beside it go inline.
  it('gives another machine a linked page with the images beside it inline; the desktop file URL is unchanged', async () => {
    const file = path.join(root, 'linked', 'mock', 'index.html');
    fs.mkdirSync(path.join(path.dirname(file), 'shots'), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(file), 'shots', 'a.png'), 'PNG');
    fs.writeFileSync(file, '<img src="shots/a.png">');
    expect(await readDocument(manager, file, { inline: true, links: () => [file] })).toMatchObject({ kind: 'html', html: `<img src="data:image/png;base64,${Buffer.from('PNG').toString('base64')}">` });
    expect(await readDocument(manager, file, { links: () => [file] })).toEqual({ kind: 'html', path: file, url: expect.stringMatching(/^file:/) });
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
      manager,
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
    // An approval serves only its own links.
    expect(await read([other, { inline: true, approval: wide }])).toMatchObject({ kind: 'missing', message: 'This file is not linked from that approval.' });
    expect(await read([file, { inline: true, approval: 'no-such-approval' }])).toMatchObject({ kind: 'missing' });
  });

  it('serves an option\'s picture under its approval, and no picture that approval does not show', async () => {
    const shots = path.join(root, 'shots');
    fs.mkdirSync(shots, { recursive: true });
    const [a, b, stranger] = ['a.png', 'b.webp', 'stranger.png'].map(name => path.join(shots, name));
    for (const file of [a, b, stranger]) fs.writeFileSync(file, 'PIXELS');
    const registry = new PaneCommandRegistry();
    registerReadDoc(registry, { manager, queue, attachedFiles: () => [], scopes: { paneWorktree: () => undefined } });
    const controller = new AbortController();
    pending.push(controller);
    const questions = [
      { title: 'Which header?', choices: [{ label: 'Header A', image: a }, { label: 'Header B' }] },
      { title: 'Which footer?', choices: [{ label: 'Footer B', image: b }, { label: 'None' }] },
    ];
    void queue.ask({ question: { ui: 'options', title: 'Pick the layout', questions }, source: { paneId: 'p', panelId: 'p-tab', name: 'p', agent: 'Claude' } }, controller.signal).catch(() => undefined);
    const id = queue.snapshot().items.find(item => item.title === 'Pick the layout')?.id;
    const read = (file: string) => registry.invoke('autopilot:read-doc', [file, { inline: true, approval: id ?? '' }]);
    const dataUrl = (type: string) => `data:${type};base64,${Buffer.from('PIXELS').toString('base64')}`;
    expect(await read(a)).toEqual({ kind: 'image', path: a, dataUrl: dataUrl('image/png') });
    expect(await read(b)).toEqual({ kind: 'image', path: b, dataUrl: dataUrl('image/webp') });
    expect(await read(stranger)).toMatchObject({ kind: 'missing', message: 'This file is not linked from that approval.' });
  });

  it('refuses a page past the inline limit by naming the limit, which another machine reads as too large, not gone', async () => {
    const file = path.join(root, 'linked', 'huge.html');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(NOTIFY_PAGE_LIMIT_BYTES + 1, 'a'));
    expect(await readDocument(manager, file, { inline: true, links: () => [file] })).toMatchObject({ kind: 'missing', message: 'huge.html is larger than 16 MiB; open it in Pane instead.' });
    // The desktop on this machine still opens it from its file URL, whatever its size.
    expect(await readDocument(manager, file, { links: () => [file] })).toMatchObject({ kind: 'html', url: expect.stringMatching(/^file:/) });
  });

  it('keeps the 2 MiB limit for a text file', async () => {
    const file = path.join(root, 'linked', 'big.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(2 * 1024 * 1024 + 1, 'a'));
    expect(await readDocument(manager, file, { inline: true, links: () => [file] })).toMatchObject({ kind: 'missing', message: 'big.log is larger than 2 MiB; open it in Pane instead.' });
  });

  // An audio file linked from a card showed its bytes as garbled text; it plays instead.
  it('gives the desktop an audio or video file as a stream to play, never as text', async () => {
    const file = path.join(root, 'linked', 'take-1.mp3');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0xff, 0xfb, 0x90]));
    expect(await readDocument(manager, file, { links: () => [file] })).toEqual({ kind: 'media', path: file, mediaKind: 'audio', size: 8, url: `pane-media://doc/${encodeURIComponent(file)}` });
    const video = path.join(root, 'linked', 'demo.mp4');
    fs.writeFileSync(video, Buffer.alloc(16));
    expect(await readDocument(manager, video, { links: () => [video] })).toMatchObject({ kind: 'media', mediaKind: 'video' });
  });

  it('tells another screen a linked file is audio, with no stream it couldn\'t reach', async () => {
    const file = path.join(root, 'linked', 'take-1.wav');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(16));
    expect(await readDocument(manager, file, { inline: true, links: () => [file] })).toEqual({ kind: 'media', path: file, mediaKind: 'audio', size: 16 });
  });

  it('streams a linked audio file in byte ranges, and refuses one nothing links', async () => {
    const file = path.join(root, 'linked', 'take-1.mp3');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from('0123456789'));
    const doc = await readDocument(manager, file, { links: () => [file] });
    if (doc.kind !== 'media' || !doc.url) throw new Error('expected a media stream');
    const url = new URL(doc.url);
    const ranged = await streamDocumentMedia(manager, new Request(doc.url, { headers: { Range: 'bytes=2-5' } }), url, () => [file]);
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(ranged.headers.get('Content-Range')).toBe('bytes 2-5/10');
    expect(await ranged.text()).toBe('2345');
    expect((await streamDocumentMedia(manager, new Request(doc.url), url, () => [])).status).toBe(403);
    // Only audio and video stream here: a linked text file is read through readDocument, not this route.
    const notes = path.join(root, 'linked', 'notes.txt');
    fs.writeFileSync(notes, 'secret');
    const notesUrl = new URL(`pane-media://doc/${encodeURIComponent(notes)}`);
    expect((await streamDocumentMedia(manager, new Request(notesUrl), notesUrl, () => [notes])).status).toBe(403);
  });

  // A PDF linked from an approval showed its bytes (%PDF-1.4, streams…) as text on the phone and the desktop.
  it('gives the desktop a PDF as a stream for its viewer, never as text', async () => {
    const file = path.join(root, 'linked', 'terms.pdf');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '%PDF-1.4\n1 0 obj\n<</Title (Terms)>>\nendobj\n');
    const doc = await readDocument(manager, file, { links: () => [file] });
    expect(doc).toEqual({ kind: 'pdf', path: file, size: 43, url: `pane-media://doc/${encodeURIComponent(file)}` });
    if (doc.kind !== 'pdf' || !doc.url) throw new Error('expected a PDF stream');
    const streamed = await streamDocumentMedia(manager, new Request(doc.url), new URL(doc.url), () => [file]);
    expect(streamed.status).toBe(200);
    expect(streamed.headers.get('Content-Type')).toBe('application/pdf');
    expect(await streamed.text()).toContain('%PDF-1.4');
    expect((await streamDocumentMedia(manager, new Request(doc.url), new URL(doc.url), () => [])).status).toBe(403);
  });

  it('sends another screen a PDF as its bytes, and only says it is a PDF when it is over 8 MiB', async () => {
    const file = path.join(root, 'linked', 'Terms.PDF');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const bytes = Buffer.from('%PDF-1.4\n\xff\xfe\x00 binary');
    fs.writeFileSync(file, bytes);
    expect(await readDocument(manager, file, { inline: true, links: () => [file] })).toEqual({ kind: 'pdf', path: file, size: bytes.length, data: bytes.toString('base64') });
    const big = path.join(root, 'linked', 'scan.pdf');
    fs.writeFileSync(big, Buffer.alloc(8 * 1024 * 1024 + 1, 'a'));
    expect(await readDocument(manager, big, { inline: true, links: () => [big] })).toEqual({ kind: 'pdf', path: big, size: 8 * 1024 * 1024 + 1 });
    // Not a file anything links: no bytes leave for it.
    expect((await readDocument(manager, big, { inline: true, bytes: true })).kind).toBe('missing');
  });

  it('answers a file that is not text (zip, docx, unknown) as a file, whatever its size, with bytes only when asked', async () => {
    const dir = path.join(root, 'linked');
    fs.mkdirSync(dir, { recursive: true });
    const zip = path.join(dir, 'export.zip');
    const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]);
    fs.writeFileSync(zip, zipBytes);
    const links = () => [zip, path.join(dir, 'report.docx'), path.join(dir, 'model.bin'), path.join(dir, 'build.log'), path.join(dir, 'empty')];
    expect(await readDocument(manager, zip, { links })).toEqual({ kind: 'file', path: zip, size: 10 });
    expect(await readDocument(manager, zip, { inline: true, links })).toEqual({ kind: 'file', path: zip, size: 10 });
    expect(await readDocument(manager, zip, { inline: true, bytes: true, links })).toEqual({ kind: 'file', path: zip, size: 10, data: zipBytes.toString('base64') });
    // The desktop reads its own disk: it is never sent the bytes.
    expect(await readDocument(manager, zip, { bytes: true, links })).toEqual({ kind: 'file', path: zip, size: 10 });
    // Over the 2 MiB a text file may be, and over the 8 MiB sent to another screen: still a file, without bytes.
    fs.writeFileSync(links()[1], Buffer.concat([zipBytes, Buffer.alloc(8 * 1024 * 1024)]));
    expect(await readDocument(manager, links()[1], { inline: true, bytes: true, links })).toEqual({ kind: 'file', path: links()[1], size: 8 * 1024 * 1024 + 10 });
    fs.writeFileSync(links()[2], Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x80, 0x81]));
    expect((await readDocument(manager, links()[2], { inline: true, links })).kind).toBe('file');
    // Text stays text: a log with colour codes, non-ASCII, and an empty file.
    fs.writeFileSync(links()[3], '\x1b[32m✓ built\x1b[0m in 2 s\r\n\tdone — ok\n');
    expect(await readDocument(manager, links()[3], { inline: true, links })).toMatchObject({ kind: 'text', text: expect.stringContaining('✓ built') });
    fs.writeFileSync(links()[4], '');
    expect(await readDocument(manager, links()[4], { inline: true, links })).toEqual({ kind: 'text', text: '', path: links()[4] });
  });

  it('serves an SVG as an image data URL, which an <img> shows without running its scripts', async () => {
    const file = path.join(root, 'linked', 'diagram.svg');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>';
    fs.writeFileSync(file, svg);
    const doc = await readDocument(manager, file, { inline: true, links: () => [file] });
    expect(doc).toEqual({ kind: 'image', path: file, dataUrl: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` });
  });
});

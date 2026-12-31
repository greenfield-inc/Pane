import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AgentChatReceipt } from '@shared/types/agentChat';
import type { ChatTabClient, ChatTabSend } from '@shared/types/chatTab';

import { addToChatDraft, takeChatDraftAddition } from './chatDraftAdditions';
import { ChatDrafts, type ChatDraftFiles } from './chatDrafts';

/** The phone's files: they outlive the app, which is a new ChatDrafts after each quit. */
function phone() {
  const disk = new Map<string, string>();
  const broken = { write: false };
  const files: ChatDraftFiles = {
    read: (host, name) => disk.get(`${host}/${name}`) ?? null,
    write: (host, name, text) => {
      // A full disk empties the file before the write fails, as the system's own write does.
      disk.set(`${host}/${name}`, broken.write ? '' : text);
      return !broken.write;
    },
    remove: (host, name) => { for (const key of disk.keys()) if (name === undefined ? key.startsWith(`${host}/`) : key === `${host}/${name}`) disk.delete(key); },
  };
  return { disk, broken, files, launch: () => new ChatDrafts(files) };
}

function computer(receipt: (operationId: string) => Promise<AgentChatReceipt | undefined> = async () => undefined) {
  const unused = async (): Promise<never> => { throw new Error('not used'); };
  const send = vi.fn(unused);
  const client: ChatTabClient = {
    get: async panelId => ({ panelId, agent: 'claude', generation: 1, status: 'idle', canAttachImages: true, controls: [], commands: [], permissions: [], questions: [], queue: [], messageCount: 0, transcript: { panelId, generation: 1, revision: 0, start: 0, messages: [] } }),
    history: async () => [], onEvent: () => () => undefined, onState: () => () => undefined,
    send, receipt: (_panelId, operationId) => receipt(operationId),
    unqueue: unused, sendNow: unused, editQueued: unused, clear: unused, stopTask: unused, configure: unused, cancel: unused, permission: unused, answer: unused, restart: unused, signIn: unused,
    conversations: unused, resume: unused, dismissBanner: unused, files: unused, agents: unused,
  };
  return { client, send };
}

const answer = (state: AgentChatReceipt['state'], error?: string): AgentChatReceipt => ({ operationId: 'op-1', generation: 1, fingerprint: 'f', state, error });

/** The app is killed while `request` waits for its answer. */
function killedMidSend(files: ReturnType<typeof phone>, request: ChatTabSend) {
  const drafts = files.launch();
  const viewer = drafts.viewer('mac', 'chat', computer().client);
  viewer.setDraft(request.text);
  void viewer.confirmDelivery(request, () => { drafts.leaving(viewer, request); return new Promise(() => undefined); });
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('brings back each chat’s own text after a kill, per chat and per computer', () => {
  const files = phone();
  const before = files.launch();
  const { client } = computer();
  before.viewer('mac', 'one', client).setDraft('first');
  before.viewer('mac', 'two', client).setDraft('second');
  before.viewer('office', 'one', client).setDraft('elsewhere');
  vi.advanceTimersByTime(200);

  const after = files.launch();
  expect(after.viewer('mac', 'one', client).snapshot().draft).toBe('first');
  expect(after.viewer('mac', 'two', client).snapshot().draft).toBe('second');
  expect(after.viewer('office', 'one', client).snapshot().draft).toBe('elsewhere');
  expect(after.viewer('office', 'two', client).snapshot().draft).toBe('');
});

it('saves at least every 200 ms while typing goes on, and at once when the app leaves the screen', () => {
  const files = phone();
  const drafts = files.launch();
  const { client } = computer();
  const viewer = drafts.viewer('mac', 'chat', client);
  let typed = '';
  for (let key = 0; key < 10; key++) { typed += key; viewer.setDraft(typed); vi.advanceTimersByTime(50); }
  expect(files.launch().viewer('mac', 'chat', client).snapshot().draft.length).toBeGreaterThanOrEqual(6);
  viewer.setDraft(`${typed}!`);
  drafts.flush();
  expect(files.launch().viewer('mac', 'chat', client).snapshot().draft).toBe('0123456789!');
});

it('removes the saved copy when the box is emptied', () => {
  const files = phone();
  const viewer = files.launch().viewer('mac', 'chat', computer().client);
  viewer.setDraft('never mind');
  vi.advanceTimersByTime(200);
  expect(files.disk.size).toBe(1);
  viewer.setDraft('');
  expect(files.disk.size).toBe(0);
});

it('keeps the last good copy when a write is cut short, and typing goes on', () => {
  const files = phone();
  const { client } = computer();
  const viewer = files.launch().viewer('mac', 'chat', client);
  viewer.setDraft('good');
  vi.advanceTimersByTime(200);
  files.broken.write = true;
  for (const text of ['good a', 'good ab', 'good abc']) { viewer.setDraft(text); vi.advanceTimersByTime(200); }
  expect(viewer.snapshot().draft).toBe('good abc');
  expect(files.launch().viewer('mac', 'chat', client).snapshot().draft).toBe('good');
  files.broken.write = false;
  viewer.setDraft('good abcd');
  vi.advanceTimersByTime(200);
  expect(files.launch().viewer('mac', 'chat', client).snapshot().draft).toBe('good abcd');
});

it('opens an empty box when the saved files can’t be read', () => {
  const files = phone();
  const { client } = computer();
  files.launch().viewer('mac', 'chat', client).setDraft('lost');
  vi.advanceTimersByTime(200);
  for (const value of ['{"panelId":"chat","te', 'null', '[]', '{"panelId":"other","save":9,"text":"not this chat"}']) {
    for (const key of files.disk.keys()) files.disk.set(key, value);
    expect(files.launch().viewer('mac', 'chat', client).snapshot().draft).toBe('');
  }
});

it('deletes a removed computer’s text, and a box still on screen can’t bring it back', () => {
  const files = phone();
  const drafts = files.launch();
  const { client } = computer();
  const viewer = drafts.viewer('mac', 'chat', client);
  viewer.setDraft('private');
  drafts.viewer('office', 'chat', client).setDraft('stays');
  vi.advanceTimersByTime(200);
  viewer.setDraft('private, and more');
  drafts.forget('mac');
  viewer.setDraft('late');
  vi.advanceTimersByTime(1000);
  expect(drafts.viewer('mac', 'chat', client).snapshot().draft).toBe('');
  expect(files.launch().viewer('mac', 'chat', client).snapshot().draft).toBe('');
  expect(files.launch().viewer('office', 'chat', client).snapshot().draft).toBe('stays');
});

it('empties the box when the computer already has the interrupted message, and sends nothing', async () => {
  const files = phone();
  killedMidSend(files, { operationId: 'op-1', text: 'ship it' });
  const host = computer(async () => answer('accepted'));
  const after = files.launch();
  const viewer = after.viewer('mac', 'chat', host.client);
  expect(viewer.snapshot()).toMatchObject({ draft: 'ship it', pendingDelivery: { operationId: 'op-1', text: 'ship it' } });
  await after.checkPendingSend(viewer, host.client);
  expect(viewer.snapshot()).toMatchObject({ draft: '', pendingDelivery: undefined, error: undefined });
  expect(files.disk.size).toBe(0);
  expect(host.send).not.toHaveBeenCalled();
});

it('gives an undelivered message back to the person, and sending the same text again uses its ID', async () => {
  const files = phone();
  killedMidSend(files, { operationId: 'op-1', text: 'ship it' });
  const host = computer();
  const after = files.launch();
  const viewer = after.viewer('mac', 'chat', host.client);
  await after.checkPendingSend(viewer, host.client);
  expect(viewer.snapshot()).toMatchObject({ draft: 'ship it', pendingDelivery: undefined });
  expect(after.notice(viewer)).toContain('still in the box');
  await viewer.refresh();
  expect(after.notice(viewer)).toContain('still in the box');
  expect(host.send).not.toHaveBeenCalled();
  expect(after.operationId(viewer, 'ship it')).toBe('op-1');
  expect(after.operationId(viewer, 'ship it now')).toBeUndefined();

  // Quit again before sending it: the ID is still with the text.
  const again = files.launch().viewer('mac', 'chat', host.client);
  expect(again.snapshot()).toMatchObject({ draft: 'ship it', pendingDelivery: { operationId: 'op-1' } });

  viewer.setDraft('ship it now');
  expect(after.notice(viewer)).toBeUndefined();
  vi.advanceTimersByTime(200);
  expect(files.launch().viewer('mac', 'chat', host.client).snapshot()).toMatchObject({ draft: 'ship it now', pendingDelivery: undefined });
});

it('keeps the text unconfirmed while the computer can’t be reached, through another quit', async () => {
  const files = phone();
  killedMidSend(files, { operationId: 'op-1', text: 'ship it' });
  const away = computer(async () => { throw new Error('offline'); });
  const after = files.launch();
  const viewer = after.viewer('mac', 'chat', away.client);
  await after.checkPendingSend(viewer, away.client);
  expect(viewer.snapshot()).toMatchObject({ draft: 'ship it', pendingDelivery: { operationId: 'op-1' } });

  const back = computer(async () => answer('completed'));
  const later = files.launch();
  const reopened = later.viewer('mac', 'chat', back.client);
  await later.checkPendingSend(reopened, back.client);
  expect(reopened.snapshot().draft).toBe('');
});

it('never offers to resend an interrupted message without its photos', async () => {
  const files = phone();
  killedMidSend(files, { operationId: 'op-1', text: 'look', images: [{ mimeType: 'image/png', data: 'UEhPVE8=' }] });
  expect([...files.disk.values()].join()).not.toContain('UEhPVE8=');
  const host = computer();
  const after = files.launch();
  const viewer = after.viewer('mac', 'chat', host.client);
  const pending = viewer.snapshot().pendingDelivery!;
  expect(after.lostPhotos(pending)).toBe(1);
  await after.checkPendingSend(viewer, host.client);
  expect(viewer.snapshot()).toMatchObject({ draft: 'look', pendingDelivery: undefined });
  expect(after.notice(viewer)).toContain('photos were not kept');
});

it('keeps the text of a send the computer refused', async () => {
  const files = phone();
  const host = computer(async () => answer('accepted'));
  const drafts = files.launch();
  const viewer = drafts.viewer('mac', 'chat', host.client);
  const request = { operationId: 'op-1', text: 'ship it' };
  viewer.setPendingDelivery(request);
  expect(drafts.settle(viewer, request, undefined)).toBe(false);
  expect(viewer.snapshot().pendingDelivery).toBe(request);
  expect(drafts.settle(viewer, request, answer('failed', 'Removed from the queue before it was sent.'))).toBe(false);
  expect(viewer.snapshot()).toMatchObject({ draft: 'ship it', pendingDelivery: undefined, error: 'Removed from the queue before it was sent.' });
  expect(files.launch().viewer('mac', 'chat', host.client).snapshot()).toMatchObject({ draft: 'ship it', pendingDelivery: undefined });
});

it('leaves newer text alone when an older delivery check answers late', async () => {
  const files = phone();
  killedMidSend(files, { operationId: 'op-1', text: 'ship it' });
  const { client } = computer();
  const drafts = files.launch();
  const viewer = drafts.viewer('mac', 'chat', client);
  const request = viewer.snapshot().pendingDelivery!;

  // Retry is on its way when the check from before it says "no record": still the same unconfirmed send.
  drafts.leaving(viewer, request);
  expect(drafts.settle(viewer, request, undefined)).toBe(false);
  expect(viewer.snapshot().pendingDelivery).toBe(request);
  expect(drafts.settle(viewer, request, answer('accepted'))).toBe(true);

  viewer.setDraft('brand new words');
  vi.advanceTimersByTime(200);
  expect(drafts.settle(viewer, request, answer('accepted'))).toBeUndefined();
  expect(viewer.snapshot().draft).toBe('brand new words');
  expect(files.launch().viewer('mac', 'chat', client).snapshot().draft).toBe('brand new words');
});

/** A send of this run that has left the box, its answer still out. */
function sending(drafts: ChatDrafts, client: ChatTabClient, request: ChatTabSend) {
  const viewer = drafts.viewer('mac', 'chat', client);
  viewer.setDraft(request.text);
  viewer.setPendingDelivery(request);
  drafts.leaving(viewer, request);
  return viewer;
}

it('empties the box as a message leaves, and keeps what is typed meanwhile, even the same words', () => {
  const drafts = phone().launch();
  const request = { operationId: 'op-1', text: 'yes' };
  const viewer = sending(drafts, computer().client, request);
  expect(viewer.snapshot().draft).toBe('');
  viewer.setDraft('yes');
  expect(drafts.settle(viewer, request, answer('accepted'))).toBe(true);
  expect(viewer.snapshot()).toMatchObject({ draft: 'yes', pendingDelivery: undefined });
});

it('gives an unconfirmed message back above newer typing, once, and takes it out again if it arrived', () => {
  const drafts = phone().launch();
  const request = { operationId: 'op-1', text: 'ship it' };
  const viewer = sending(drafts, computer().client, request);
  viewer.setDraft('then rest');
  drafts.giveBack(viewer, request);
  drafts.giveBack(viewer, request);
  expect(viewer.snapshot().draft).toBe('ship it\nthen rest');
  expect(drafts.settle(viewer, request, answer('accepted'))).toBe(true);
  expect(viewer.snapshot()).toMatchObject({ draft: 'then rest', pendingDelivery: undefined });
  expect(drafts.returned(viewer)).toBeUndefined();
});

it('leaves a given-back message alone once the person has edited it', () => {
  const drafts = phone().launch();
  const request = { operationId: 'op-1', text: 'ship it' };
  const viewer = sending(drafts, computer().client, request);
  drafts.giveBack(viewer, request);
  viewer.setDraft('ship items');
  drafts.settle(viewer, request, answer('accepted'));
  expect(viewer.snapshot().draft).toBe('ship items');
});

it('keeps a returned photo out of the box once the person removes it, and keeps the others', () => {
  const drafts = phone().launch();
  const { client } = computer();
  const photo = (data: string) => ({ mimeType: 'image/png', data });
  const viewer = sending(drafts, client, { operationId: 'op-1', text: 'look', images: [photo('AAAA'), photo('BBBB')] });
  drafts.notSent(viewer, viewer.snapshot().pendingDelivery!, 'Not connected');
  const [first, second] = drafts.returnedPhotos(viewer);
  drafts.photoRemoved(viewer, first!.id);
  // The chat is left and opened again: the box is filled from here.
  expect(drafts.returnedPhotos(drafts.viewer('mac', 'chat', client))).toEqual([second]);
});

it('gives a chat’s own photos back to the next screen that shows it, once, without its returned ones', () => {
  const drafts = phone().launch();
  const { client } = computer();
  const viewer = sending(drafts, client, { operationId: 'op-1', text: 'look', images: [{ mimeType: 'image/png', data: 'AAAA' }] });
  drafts.notSent(viewer, viewer.snapshot().pendingDelivery!, 'Not connected');
  const picked = { id: 'picked-1', type: 'image' as const, name: 'shot.png', contentType: 'image/png', content: [{ type: 'image' as const, image: 'data:image/png;base64,BBBB' }] };
  // The tab is left with the returned photo and one the person attached in the box.
  drafts.keepPhotos(viewer, [...drafts.returnedPhotos(viewer), picked]);
  expect(drafts.takePhotos(drafts.viewer('mac', 'chat', client))).toEqual([picked]);
  expect(drafts.takePhotos(viewer)).toEqual([]);
});

it('brings back a killed send and what was typed after it, each once', () => {
  const files = phone();
  const viewer = sending(files.launch(), computer().client, { operationId: 'op-1', text: 'ship it' });
  viewer.setDraft('then rest');
  vi.advanceTimersByTime(200);
  for (let launch = 0; launch < 2; launch++) {
    const back = files.launch().viewer('mac', 'chat', computer().client);
    expect(back.snapshot()).toMatchObject({ draft: 'ship it\nthen rest', pendingDelivery: { operationId: 'op-1', text: 'ship it' } });
    // Typed into after it came back: saved whole from then on.
    back.setDraft('ship it\nthen rest');
    vi.advanceTimersByTime(200);
  }
});

it('asks about a send of this run on a reconnect, without sending it again', async () => {
  const drafts = phone().launch();
  const request = { operationId: 'op-1', text: 'ship it' };
  let receipt: AgentChatReceipt | undefined;
  const host = computer(async () => receipt);
  const viewer = sending(drafts, host.client, request);
  drafts.giveBack(viewer, request);
  viewer.setError('Delivery unknown');
  await drafts.checkPendingSend(viewer, host.client);
  expect(viewer.snapshot()).toMatchObject({ draft: 'ship it', pendingDelivery: request, error: expect.stringContaining('no record') });
  receipt = answer('accepted');
  await drafts.checkPendingSend(viewer, host.client);
  expect(viewer.snapshot()).toMatchObject({ draft: '', pendingDelivery: undefined, error: undefined });
  expect(host.send).not.toHaveBeenCalled();
});

it('brings back a first message New couldn’t send, after text already in the box', () => {
  const files = phone();
  const { client } = computer();
  const viewer = files.launch().viewer('mac', 'chat', client);
  viewer.setDraft('typed here');
  const [copied, unsent] = [{ name: 'spec.pdf', mimeType: 'application/pdf', size: 1, path: '/files/spec.pdf' }, { name: 'site.zip', mimeType: 'application/zip', size: 1, md5: '', uri: 'file:///site.zip', isImage: false, read: async () => '' }];
  addToChatDraft('chat', { text: 'fix the login', images: [], files: [copied], uploads: [unsent] });
  expect(takeChatDraftAddition(viewer, 'chat')).toEqual({ draft: 'typed here fix the login ', images: [], files: [copied], uploads: [unsent] });
  // Taken once: the next look adds nothing.
  expect(takeChatDraftAddition(viewer, 'chat')).toEqual({ images: [], files: [], uploads: [] });
  vi.advanceTimersByTime(200);
  expect(files.launch().viewer('mac', 'chat', client).snapshot().draft).toBe('typed here fix the login ');
});

it('says when the box should open for typing, as Ask about a file wants', () => {
  const { client } = computer();
  const viewer = phone().launch().viewer('mac', 'chat', client);
  addToChatDraft('chat', { text: 'plan.html', images: [], focus: true });
  expect(takeChatDraftAddition(viewer, 'chat')).toMatchObject({ draft: 'plan.html ', focus: true });
});

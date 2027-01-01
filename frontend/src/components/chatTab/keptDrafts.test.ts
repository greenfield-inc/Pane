import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment } from '@assistant-ui/react';
import type { ChatTabClient } from '../../../../shared/types/chatTab';
import type { AgentChatReceipt } from '../../../../shared/types/agentChat';
import { ChatTabViewer } from '../../../../shared/chatTabViewer';
import type { DraftMark, DraftStorage, SavedDraft } from './chatDraftStorage';
import { KeptDrafts, textSince, type DraftPlace, type SentMessage } from './keptDrafts';

/** This computer's disk: what outlives a run of Pane. */
class Disk {
  drafts = new Map<string, SavedDraft>();
  files = new Map<string, File>();
  writes = 0;
  full: 'no' | 'files' | 'all' = 'no';
  storage(): DraftStorage {
    return {
      load: async () => [...this.drafts.values()],
      save: async (draft, added, removed) => {
        this.writes += 1;
        if (this.full === 'all' || (this.full === 'files' && added.size)) throw new Error('QuotaExceededError');
        this.drafts.set(draft.key, structuredClone(draft));
        for (const [id, file] of added) this.files.set(`${draft.key} ${id}`, file);
        for (const id of removed) this.files.delete(`${draft.key} ${id}`);
      },
      remove: async key => {
        this.drafts.delete(key);
        for (const file of [...this.files.keys()]) if (file.startsWith(`${key} `)) this.files.delete(file);
      },
      keys: async () => [...this.drafts.keys()],
      file: async (key, id) => this.files.get(`${key} ${id}`),
    };
  }
}

/** One run of Pane: its own memory over the same disk. */
function run(disk: Disk, storage = disk.storage()) {
  const attachments = new Map<ChatTabViewer, readonly Attachment[]>();
  const marks = new Map<ChatTabViewer, DraftMark[]>();
  const sent = new Map<ChatTabViewer, SentMessage>();
  const drafts = new KeptDrafts(storage, {
    attachments: viewer => attachments.get(viewer) ?? [],
    sent: viewer => sent.get(viewer),
    setAttachments: (viewer, next) => { attachments.set(viewer, next); },
    marks: viewer => marks.get(viewer) ?? [],
    setMarks: (viewer, _text, next) => { marks.set(viewer, next); },
  });
  // SAFETY: nothing here reads the host through the viewer.
  const viewer = () => new ChatTabViewer({} as ChatTabClient, 'chat');
  const place = (over: Partial<DraftPlace> = {}): DraftPlace => ({
    machine: 'local', paneId: 'pane', panelId: 'chat', receipt: async () => undefined, fileExists: async () => true, ...over,
  });
  const open = async (over: Partial<DraftPlace> = {}) => {
    const chat = viewer();
    drafts.show(chat, place(over));
    await vi.advanceTimersByTimeAsync(0);
    return chat;
  };
  const attach = (chat: ChatTabViewer, attachment: Attachment) => {
    attachments.set(chat, [...attachments.get(chat) ?? [], attachment]);
    drafts.changed(chat);
  };
  /** Sends what is in the box as the panel does: its attachments leave with it. */
  const send = async (chat: ChatTabViewer, operationId: string) => {
    const text = chat.snapshot().draft;
    sent.set(chat, { text, attachments: attachments.get(chat) ?? [] });
    attachments.set(chat, []);
    chat.setPendingDelivery({ operationId, text });
    await drafts.beforeSend(chat);
  };
  return { drafts, attachments, marks, viewer, place, open, attach, send };
}

const image = (name: string, bytes = 4): Attachment => {
  const file = new File([new Uint8Array(bytes)], name, { type: 'image/png' });
  return { id: name, type: 'image', name, contentType: 'image/png', file, status: { type: 'requires-action', reason: 'composer-send' } };
};
const copied = (name: string, path: string): Attachment => ({ id: name, type: 'file', name, content: [{ type: 'text', text: path }], status: { type: 'complete' } });
const saved = () => vi.advanceTimersByTimeAsync(1000);
const receipt: AgentChatReceipt = { operationId: 'op', generation: 1, fingerprint: 'f', state: 'accepted' };

async function files({ drafts }: ReturnType<typeof run>, chat: ChatTabViewer) {
  const back: Array<string | undefined> = [];
  for (let next = drafts.nextFile(chat); next; next = drafts.nextFile(chat)) {
    const opened = await drafts.openFile(chat, next);
    if (!opened) { drafts.fileIsMissing(chat, next); back.push(undefined); continue; }
    back.push(opened && (opened instanceof File ? `${opened.name}:${opened.size}` : `${opened.name}@${JSON.stringify(opened.content)}`));
    drafts.fileIsBack(chat, next);
  }
  return back;
}

describe('unsent chat messages kept through a restart', () => {
  let disk: Disk;
  beforeEach(() => { vi.useFakeTimers(); disk = new Disk(); });
  afterEach(() => { vi.useRealTimers(); });

  it('brings the text and its image back in the same chat, and only there', async () => {
    const first = run(disk);
    const chat = await first.open();
    chat.setDraft('look at this');
    first.attach(chat, image('shot.png', 7));
    await saved();

    const second = run(disk);
    const back = await second.open();
    expect(back.snapshot().draft).toBe('look at this');
    expect(back.snapshot().pendingDelivery).toBeUndefined();
    expect(await files(second, back)).toEqual(['shot.png:7']);
    expect((await second.open({ panelId: 'other' })).snapshot().draft).toBe('');
    expect((await second.open({ machine: 'server' })).snapshot().draft).toBe('');
  });

  it('keeps nothing of a computer that is removed, not even from a chat still on screen, and leaves the others', async () => {
    const first = run(disk);
    (await first.open({ machine: 'server' })).setDraft('for the server');
    (await first.open({ panelId: 'other' })).setDraft('for this one');
    await saved();

    const second = run(disk);
    const showing = await second.open({ machine: 'server' });
    await second.drafts.machineForgotten('server');
    showing.setDraft('typed as it closed');
    await saved();

    const third = run(disk);
    expect((await third.open({ machine: 'server' })).snapshot().draft).toBe('');
    expect((await third.open({ panelId: 'other' })).snapshot().draft).toBe('for this one');
  });

  it('reaches what another window kept, which keeps nothing more for that computer', async () => {
    const one = run(disk);
    const other = run(disk);
    const there = await other.open({ machine: 'server' });
    there.setDraft('typed in the other window');
    await saved();

    await one.drafts.machineForgotten('server');
    await other.drafts.machineForgotten('server', true);
    there.setDraft('typed after it');
    (await other.open({ machine: 'server', panelId: 'other' })).setDraft('in another chat');
    await saved();
    expect([...disk.drafts.keys()]).toEqual([]);
  });

  it('does not bring back what another window sent since this one read it, nor save it again', async () => {
    const one = run(disk);
    const here = await one.open();
    here.setDraft('deploy to production');
    await saved();
    const other = run(disk);
    await saved();
    here.setDraft('');
    one.drafts.sent(here);

    expect((await other.open()).snapshot().draft).toBe('');
    await saved();
    expect(disk.drafts.size).toBe(0);
  });

  it('brings back a message the disk had no room for, while Pane runs', async () => {
    const { open, place, drafts } = run(disk);
    const chat = await open();
    chat.setDraft('one');
    await saved();
    disk.full = 'all';
    disk.drafts.clear();
    chat.setDraft('one and more');
    await saved();
    drafts.show(chat, place({ machine: 'server' }));
    await saved();
    drafts.show(chat, place());
    await saved();
    expect(chat.snapshot().draft).toBe('one and more');
  });

  it('writes once for a burst of typing, and at once when the page goes', async () => {
    const { drafts, open } = run(disk);
    const chat = await open();
    for (const text of ['a', 'ab', 'abc']) chat.setDraft(text);
    expect(disk.writes).toBe(0);
    drafts.saveNow();
    expect([...disk.drafts.values()].map(draft => draft.messages.map(({ text }) => text))).toEqual([['abc']]);
    await saved();
    expect(disk.writes).toBe(1);
  });

  it('drops the saved copy once the box is emptied or the message is sent', async () => {
    const { drafts, open, attach, attachments } = run(disk);
    const chat = await open();
    chat.setDraft('hello');
    attach(chat, image('a.png'));
    await saved();
    expect(disk.files.size).toBe(1);
    attachments.set(chat, []);
    chat.setDraft('');
    drafts.sent(chat);
    expect(disk.drafts.size + disk.files.size).toBe(0);
  });

  it('does not bring back a message the host took as Pane closed, and keeps one it never got', async () => {
    const first = run(disk);
    const chat = await first.open();
    chat.setDraft('did it go?');
    chat.setPendingDelivery({ operationId: 'op', text: 'did it go?' });
    await first.drafts.beforeSend(chat);

    const kept = await run(disk).open({ receipt: async () => undefined });
    expect(kept.snapshot().draft).toBe('did it go?');
    expect(kept.snapshot().pendingDelivery).toBeUndefined();
    const third = run(disk);
    const taken = await third.open({ receipt: async id => (id === 'op' ? receipt : undefined) });
    expect(taken.snapshot().draft).toBe('');
    await saved();
    expect(disk.drafts.size).toBe(0);
  });

  it('says so when the host cannot be asked whether it took the message', async () => {
    const first = run(disk);
    const chat = await first.open();
    chat.setDraft('did it go?');
    chat.setPendingDelivery({ operationId: 'op', text: 'did it go?' });
    await first.drafts.beforeSend(chat);

    const second = run(disk);
    const back = await second.open({ receipt: async () => { throw new Error('offline'); } });
    expect(back.snapshot().draft).toBe('');
    await vi.advanceTimersByTimeAsync(6000);
    expect(back.snapshot().draft).toBe('did it go?');
    expect(second.drafts.state(back).unsure).toBe('did it go?');
  });

  it('stops waiting for a host that never answers, keeps the draft, and leaves no timer once one does', async () => {
    const first = run(disk);
    const chat = await first.open();
    chat.setDraft('did it go?');
    chat.setPendingDelivery({ operationId: 'op', text: 'did it go?' });
    await first.drafts.beforeSend(chat);

    const silent = vi.fn(() => new Promise<never>(() => undefined));
    const second = run(disk);
    const back = await second.open({ receipt: silent });
    expect(silent).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(silent).toHaveBeenCalledTimes(4);
    expect(back.snapshot().draft).toBe('did it go?');
    expect(back.snapshot().pendingDelivery).toBeUndefined();
    expect(second.drafts.state(back).unsure).toBe('did it go?');
    expect([...disk.drafts.values()].map(draft => draft.messages.map(({ text }) => text))).toEqual([['did it go?']]);

    const third = run(disk);
    expect((await third.open({ receipt: async () => receipt })).snapshot().draft).toBe('');
    third.drafts.saveNow();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets a send go when storage never answers, keeps the draft, and leaves no timer once it does', async () => {
    const storage = disk.storage();
    let stuck = true;
    const { drafts, open } = run(disk, { ...storage, save: (...args) => stuck ? new Promise<never>(() => undefined) : storage.save(...args) });
    const chat = await open();
    chat.setDraft('on its way');
    chat.setPendingDelivery({ operationId: 'op', text: 'on its way' });
    const going = vi.fn();
    void drafts.beforeSend(chat).then(going);
    await vi.advanceTimersByTimeAsync(249);
    expect(going).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(going).toHaveBeenCalledTimes(1);
    expect(chat.snapshot().draft).toBe('on its way');

    stuck = false;
    await drafts.beforeSend(chat);
    expect(vi.getTimerCount()).toBe(0);
    expect([...disk.drafts.values()].map(draft => draft.messages.map(({ text, sending }) => [text, sending]))).toEqual([[['on its way', 'op']]]);
  });

  it('asks again after another restart about a send nobody could confirm', async () => {
    const unreachable = { receipt: async () => { throw new Error('offline'); } };
    const first = run(disk);
    const chat = await first.open();
    chat.setDraft('did it go?');
    chat.setPendingDelivery({ operationId: 'op', text: 'did it go?' });
    await first.drafts.beforeSend(chat);
    for (let restart = 0; restart < 2; restart += 1) {
      const again = run(disk);
      const back = await again.open(unreachable);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(again.drafts.state(back).unsure).toBe('did it go?');
    }
    expect((await run(disk).open({ receipt: async () => receipt })).snapshot().draft).toBe('');
  });

  describe('a message whose send nobody could confirm, once the host says it has it', () => {
    /** Restored without an answer from the host, changed by `change`, then restored with one. */
    const afterChange = async (text: string, change: (chat: ChatTabViewer, again: ReturnType<typeof run>) => void) => {
      const first = run(disk);
      const chat = await first.open();
      chat.setDraft(text);
      first.attach(chat, image('sent.png'));
      chat.setPendingDelivery({ operationId: 'op', text });
      await first.drafts.beforeSend(chat);
      const second = run(disk);
      const back = await second.open({ receipt: async () => { throw new Error('offline'); } });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(second.drafts.state(back).unsure).toBe(text);
      for (let next = second.drafts.nextFile(back); next; next = second.drafts.nextFile(back)) {
        const file = await second.drafts.openFile(back, next);
        if (file instanceof File) second.attach(back, { ...image(file.name), file });
        second.drafts.fileIsBack(back, next);
      }
      change(back, second);
      await saved();
      const third = run(disk);
      const last = await third.open({ receipt: async () => receipt });
      return { text: last.snapshot().draft, files: await files(third, last) };
    };

    it('is gone when nothing changed', async () => {
      expect(await afterChange('sent', () => undefined)).toEqual({ text: '', files: [] });
      expect(await afterChange('', () => undefined)).toEqual({ text: '', files: [] });
    });

    it('stays with a file added to it', async () => {
      const add = (chat: ChatTabViewer, again: ReturnType<typeof run>) => again.attach(chat, image('added.png'));
      expect(await afterChange('sent', add)).toEqual({ text: 'sent', files: ['sent.png:4', 'added.png:4'] });
    });

    it('stays when its only image was swapped for another', async () => {
      const swap = (chat: ChatTabViewer, again: ReturnType<typeof run>) => { again.attachments.set(chat, []); again.drafts.changed(chat); again.attach(chat, image('other.png')); };
      expect(await afterChange('', swap)).toEqual({ text: '', files: ['other.png:4'] });
    });

    it('stays when the same words were typed again', async () => {
      const retype = (chat: ChatTabViewer) => { chat.setDraft(''); chat.setDraft('sent'); };
      expect((await afterChange('sent', retype)).text).toBe('sent');
    });
  });

  it('asks about a message sent while the host was still being asked about an older one', async () => {
    const silent = { receipt: () => new Promise<never>(() => undefined) };
    const first = run(disk);
    const chat = await first.open();
    chat.setDraft('older');
    chat.setPendingDelivery({ operationId: 'old', text: 'older' });
    await first.drafts.beforeSend(chat);
    const second = run(disk);
    const asking = await second.open(silent);
    asking.setDraft('newer');
    asking.setPendingDelivery({ operationId: 'new', text: 'newer' });
    await second.drafts.beforeSend(asking);

    const third = run(disk);
    const back = await third.open({ receipt: async id => (id === 'new' ? receipt : undefined) });
    expect(back.snapshot().draft).toBe('older');
    expect(third.drafts.state(back)).toMatchObject({ olderWaits: false });
    expect(third.drafts.state(back).unsure).toBeUndefined();
  });

  it('keeps a file attached while the host is asked apart from the older message', async () => {
    const first = run(disk);
    const chat = await first.open();
    chat.setDraft('older');
    chat.setPendingDelivery({ operationId: 'op', text: 'older' });
    await first.drafts.beforeSend(chat);
    const second = run(disk);
    const back = await second.open({ receipt: () => new Promise<never>(() => undefined) });
    second.attach(back, image('new.png'));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(back.snapshot().draft).toBe('');
    expect(second.drafts.state(back).olderWaits).toBe(true);
  });

  describe('something added after a send left, when Pane closes before its answer', () => {
    const closeWhileSending = async () => {
      const first = run(disk);
      const chat = await first.open();
      chat.setDraft('sent');
      first.attach(chat, image('sent.png'));
      await first.send(chat, 'op');
      first.attach(chat, image('added.png'));
      chat.setDraft('sent and dictated since');
      await saved();
    };

    it('comes back without the message the host took', async () => {
      await closeWhileSending();
      const second = run(disk);
      const back = await second.open({ receipt: async () => receipt });
      expect(back.snapshot().draft).toBe('and dictated since');
      expect(await files(second, back)).toEqual(['added.png:4']);
      expect(second.drafts.state(back)).toMatchObject({ olderWaits: false, unsure: undefined });
    });

    it('waits behind the message the host never got', async () => {
      await closeWhileSending();
      const second = run(disk);
      const back = await second.open();
      expect(back.snapshot().draft).toBe('sent');
      expect(await files(second, back)).toEqual(['sent.png:4']);
      expect(second.drafts.state(back).olderWaits).toBe(true);
      second.attachments.set(back, []);
      back.setDraft('');
      second.drafts.sent(back);
      expect(back.snapshot().draft).toBe('and dictated since');
      expect(await files(second, back)).toEqual(['added.png:4']);
    });
  });

  it('keeps every text typed while the host is asked, through one interrupted start after another', async () => {
    const silent = { receipt: () => new Promise<never>(() => undefined) };
    const first = run(disk);
    const chat = await first.open();
    chat.setDraft('sent');
    await first.send(chat, 'op');
    for (const text of ['first', 'second']) {
      (await run(disk).open(silent)).setDraft(text);
      await saved();
    }
    const last = run(disk);
    const back = await last.open({ receipt: async () => undefined });
    for (const text of ['second', 'first', 'sent']) {
      expect(back.snapshot().draft).toBe(text);
      back.setDraft('');
      last.drafts.sent(back);
    }
    expect(disk.drafts.size).toBe(0);
  });

  it('tells text added after a send from the text that left', () => {
    expect(textSince('sent', 'sent')).toBe('');
    expect(textSince('sent', 'sent and more')).toBe('and more');
    expect(textSince('', 'typed since')).toBe('typed since');
    expect(textSince('sent', 'handed over')).toBe('handed over');
  });

  it('moves a saved draft with its chat, so deleting the Pane it left keeps it', async () => {
    const { drafts, open } = run(disk);
    (await open()).setDraft('moving');
    await saved();
    drafts.tabDeleted('local', 'chat');
    drafts.tabCreated('local', 'chat', 'new pane');
    await saved();
    drafts.paneDeleted('local', 'pane');
    expect(disk.drafts.size).toBe(1);
    drafts.paneDeleted('local', 'new pane');
    expect(disk.drafts.size).toBe(0);
  });

  it('saves text typed while a silent host is asked about an older send, and keeps both through a quit', async () => {
    const first = run(disk);
    const chat = await first.open();
    chat.setDraft('older');
    chat.setPendingDelivery({ operationId: 'op', text: 'older' });
    await first.drafts.beforeSend(chat);

    const silent = { receipt: () => new Promise<never>(() => undefined) };
    const asking = run(disk);
    (await asking.open(silent)).setDraft('typed meanwhile');
    await saved();
    // Pane quits here, before the host said anything.
    const third = run(disk);
    const back = await third.open(silent);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(back.snapshot().draft).toBe('typed meanwhile');
    expect(third.drafts.state(back).olderWaits).toBe(true);
    back.setDraft('');
    third.drafts.sent(back);
    expect(back.snapshot().draft).toBe('older');
    expect(third.drafts.state(back).unsure).toBe('older');
    third.drafts.unsureSaid(back);
    expect(third.drafts.state(back).unsure).toBeUndefined();
  });

  it('keeps both a saved message and text typed or handed over before it was read', async () => {
    const first = run(disk);
    (await first.open()).setDraft('older');
    await saved();

    const second = run(disk);
    const chat = second.viewer();
    chat.setDraft('handed over');
    second.drafts.show(chat, second.place());
    await saved();
    expect(chat.snapshot().draft).toBe('handed over');
    expect(second.drafts.state(chat).olderWaits).toBe(true);
    // Both outlive another restart.
    const third = run(disk);
    const again = await third.open();
    expect(again.snapshot().draft).toBe('handed over');
    again.setDraft('');
    third.drafts.sent(again);
    expect(again.snapshot().draft).toBe('older');
    expect(third.drafts.state(again).olderWaits).toBe(false);
  });

  it('sets a restored message aside with its image for a text handed to the chat, then brings both back', async () => {
    const first = run(disk);
    const typed = await first.open();
    typed.setDraft('restored');
    first.attach(typed, image('a.png', 9));
    await saved();

    const second = run(disk);
    const chat = await second.open();
    expect(second.drafts.setAside(chat)).toBe(true);
    expect(second.drafts.nextFile(chat)).toBeUndefined();
    chat.setDraft('from the launch box');
    await saved();
    chat.setDraft('');
    second.drafts.sent(chat);
    expect(chat.snapshot().draft).toBe('restored');
    expect(await files(second, chat)).toEqual(['a.png:9']);
  });

  it('keeps the text when a file is gone, and a copied file by its path', async () => {
    const first = run(disk);
    const chat = await first.open();
    chat.setDraft('three files');
    for (const attachment of [image('lost.png'), copied('gone.pdf', '/files/gone.pdf'), copied('here.pdf', '/files/here.pdf'), copied('maybe.pdf', '/files/maybe.pdf')]) first.attach(chat, attachment);
    await saved();
    disk.files.clear();

    const second = run(disk);
    const back = await second.open({ fileExists: async path => (path.includes('maybe') ? undefined : path.includes('here')) });
    expect(back.snapshot().draft).toBe('three files');
    expect(await files(second, back)).toEqual([undefined, undefined, expect.stringContaining('/files/here.pdf'), expect.stringContaining('/files/maybe.pdf')]);
    expect(second.drafts.state(back).missing).toEqual(['lost.png', 'gone.pdf']);
    await saved();
    // Said again after another restart, until dismissed.
    const third = run(disk);
    const again = await third.open();
    expect(third.drafts.state(again).missing).toEqual(['lost.png', 'gone.pdf']);
    third.drafts.dismissMissing(again);
    await saved();
    expect([...disk.drafts.values()][0].missing).toBeUndefined();
  });

  it('keeps the text when the disk has no room for the file, and never throws when it has none at all', async () => {
    disk.full = 'files';
    const first = run(disk);
    const chat = await first.open();
    chat.setDraft('text');
    first.attach(chat, image('big.png'));
    await saved();
    expect([...disk.drafts.values()]).toMatchObject([{ messages: [{ text: 'text', attachments: [{ name: 'big.png', lost: true }] }] }]);
    const second = run(disk);
    expect(await files(second, await second.open())).toEqual([undefined]);

    disk.full = 'all';
    chat.setDraft('more');
    await saved();
    expect(chat.snapshot().draft).toBe('more');
  });

  it('leaves the box alone when storage does not open', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { open } = run(disk, { ...disk.storage(), load: async () => { throw new Error('blocked'); } });
    const chat = await open();
    chat.setDraft('still here');
    await saved();
    expect(chat.snapshot().draft).toBe('still here');
    expect(warn).toHaveBeenCalledWith(expect.not.stringContaining('still here'));
    warn.mockRestore();
  });

  it('forgets a closed chat, but not one moved to another Pane or on another machine', async () => {
    const { drafts, open } = run(disk);
    (await open()).setDraft('here');
    (await open({ machine: 'server' })).setDraft('there');
    await saved();
    drafts.tabDeleted('local', 'chat');
    drafts.tabCreated('local', 'chat', 'other pane');
    await saved();
    expect(disk.drafts.size).toBe(2);
    drafts.tabDeleted('local', 'chat');
    await saved();
    expect([...disk.drafts.values()].map(draft => draft.messages[0].text)).toEqual(['there']);
    drafts.paneDeleted('local', 'pane');
    expect(disk.drafts.size).toBe(1);
    drafts.paneDeleted('server', 'pane');
    expect(disk.drafts.size).toBe(0);
  });

  it('swaps the message when one viewer goes to the same tab ID on another machine', async () => {
    const { drafts, open, place } = run(disk);
    const chat = await open();
    chat.setDraft('for this computer');
    drafts.show(chat, place({ machine: 'server' }));
    expect(chat.snapshot().draft).toBe('');
    chat.setDraft('for the server');
    drafts.show(chat, place());
    expect(chat.snapshot().draft).toBe('for this computer');
  });
});

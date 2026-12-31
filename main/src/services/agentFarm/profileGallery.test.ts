import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { createServer, type Server, type ServerResponse } from 'http';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isHardToUndo } from '../../../../shared/approvalTalk';
import { PaneError } from '../../../../shared/paneError';
import { DEFAULT_NOTIFY_SETTINGS } from '../../../../shared/types/notify';
import { NotifyQueue } from '../notify/notifyQueue';
import { bundledAgentFarm } from './bundledAgentFarm';
import { GalleryCards, galleryCard } from './galleryCards';
import { ProfileGallery } from './profileGallery';
import { galleryPowerText, type GalleryInstalled, type GalleryPower } from '../../../../shared/types/profileGallery';

const ID = '@night-owls/night-shift';
const HOOK: GalleryPower = { kind: 'hook', title: ['Runs a command when a session starts'], code: 'node hooks/start.mjs', more: undefined, file: 'agents/lead.md' };
const POWERS: GalleryInstalled = {
  name: 'night-shift', profile: ID, version: '1.0.0', follows: true, pinned: false, edited: [], off: undefined,
  waiting: { version: '1.1.0', fingerprint: 'f2', fresh: [HOOK], clashes: [], merged: undefined, merge: '/farm/.plugins/merge-night-shift/SKILL.md' },
};
const CLASH: GalleryInstalled = { ...POWERS, edited: ['agents/lead.md'], waiting: { ...POWERS.waiting!, clashes: ['agents/lead.md'] } };

const BUNDLE = bundledAgentFarm();
const temporary: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function paneDir(url?: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'pane-gallery-'));
  temporary.push(dir);
  mkdirSync(path.join(dir, 'agent-farm'));
  if (url) writeFileSync(path.join(dir, 'agent-farm', 'settings.json'), JSON.stringify({ registry: { url } }));
  return dir;
}

/** A registry that answers everything with this; returns its address. */
async function registry(answer: string | ((response: ServerResponse) => void)): Promise<string> {
  const server = createServer((_request, response) => { if (answer instanceof Function) answer(response); else response.end(answer); });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!(address instanceof Object)) throw new Error('Expected a port');
  return `http://127.0.0.1:${address.port}`;
}

/** Agent Farm with these answers; records every command. `refuses`: what it says to an --accept. */
function gallery(installed: GalleryInstalled[] = [], url = 'http://127.0.0.1:9', refuses?: string) {
  const ran: string[] = [];
  const service = new ProfileGallery({
    paneDir: paneDir(url),
    bundle: BUNDLE,
    run: async ({ args }) => {
      const line = args.slice(args.findIndex(arg => ['installed', 'subscribe', 'install', 'update', 'pin', 'unpin', 'remove'].includes(arg))).join(' ').replace(/ --config-root \S+/, '');
      ran.push(line);
      if (refuses && line.includes('--accept')) throw Object.assign(new Error('failed'), { stderr: refuses });
      if (line.startsWith('installed')) return JSON.stringify({ schema: 1, profiles: installed });
      if (line.includes('--preview')) return JSON.stringify({ schema: 1, profile: ID, version: '1.1.0', fingerprint: 'f2', fresh: [HOOK], kept: [], flags: [], clashes: [], changes: [] });
      return '';
    },
  });
  return { service, changes: () => ran.filter(line => !line.startsWith('installed') && !line.includes('--preview')) };
}

describe('ProfileGallery', () => {
  it('installs only the version it showed, by its fingerprint', async () => {
    const { service, changes } = gallery();
    await expect(service.accept('subscribe', ID, 'f2')).rejects.toMatchObject({ code: 'GALLERY_NOT_SHOWN' });
    await service.preview(ID);
    await expect(service.accept('subscribe', ID, 'f3')).rejects.toMatchObject({ code: 'GALLERY_NOT_SHOWN' });
    expect(changes()).toEqual([]);
    await service.accept('subscribe', ID, 'f2');
    expect(changes()).toEqual([`subscribe ${ID} --accept f2`]);
  });

  it('refuses a name that could be read as an option', async () => {
    const { service, changes } = gallery();
    await expect(service.change('remove', '--all')).rejects.toMatchObject({ code: 'GALLERY_NAME_INVALID' });
    expect(changes()).toEqual([]);
  });

  it('finishes a merge an agent made, and only for the version it merged', async () => {
    const merged = gallery([{ ...CLASH, waiting: { ...CLASH.waiting!, clashes: [], merged: true } }]);
    await merged.service.acceptUpdate(ID, 'f2');
    await merged.service.acceptUpdate(ID, 'f3');
    expect(merged.changes()).toEqual([`update ${ID} --merged --accept f2`, `update ${ID} --accept f3`]);
  });

  it('is off without a registry address', async () => {
    expect(await new ProfileGallery({ paneDir: paneDir() }).state()).toEqual({ on: false, installed: [] });
  });

  it('says so when a newer version is out than the one the card named', async () => {
    const versions = [{ version: '1.2.0', status: 'live', notes: '', live_at: '2026-12-20T00:00:00Z' }];
    const url = await registry(JSON.stringify({ profile: ID, title: null, description: null, publisher: { name: 'night-owls', verified: false }, featured: false, current_version: '1.2.0', versions }));
    await expect(gallery([POWERS], url, 'error: --accept is for f2').service.acceptUpdate(ID, 'f2')).rejects.toMatchObject({ code: 'GALLERY_NEWER', message: `1.2.0 of ${ID} is out, so 1.1.0 was not installed.` });
    await expect(gallery([POWERS], undefined, 'error: --accept is for f2').service.acceptUpdate(ID, 'f2')).rejects.toMatchObject({ code: 'GALLERY_FAILED' });
  });

  it('stops reading an answer that is too long', async () => {
    let sent = 0;
    const url = await registry(response => {
      const more = () => { while (sent < 64 * 1024 * 1024 && !response.destroyed) { sent += 65_536; if (!response.write(' '.repeat(65_536))) { response.once('drain', more); return; } } response.end(); };
      more();
    });
    await expect(gallery([], url).service.search('', 0)).rejects.toMatchObject({ code: 'GALLERY_UNREACHABLE' });
    expect(sent).toBeLessThan(32 * 1024 * 1024);
  });

  it('only warns when it can\'t make or watch its folder', () => {
    const dir = paneDir();
    writeFileSync(path.join(dir, 'agent-farm', '.plugins'), '');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    new ProfileGallery({ paneDir: dir }).watch(() => undefined)();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('writes out what a stranger hid in a title, and says when the registry is away', async () => {
    const { service } = gallery([], await registry(JSON.stringify({ profiles: [{ profile: ID, title: 'P\u0430ne\u202E tool', description: '', version: '1.0.0', featured: false, verified: false }] })));
    expect((await service.search('', 0))[0].title).toBe('P\\u{430}ne\\u{202e} tool');
    await expect(gallery().service.search('', 0)).rejects.toMatchObject({ code: 'GALLERY_UNREACHABLE' });
  });
});

describe('the card for an update that waits', () => {
  function cards(first: GalleryInstalled[]) {
    let installed = first;
    let saved: Record<string, string> = {};
    const start = () => new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [] });
    let queue = start();
    const acceptUpdate = vi.fn(async () => undefined);
    const change = vi.fn(async () => undefined);
    const askAgent = vi.fn(async () => undefined);
    const controller = () => new GalleryCards({
      gallery: { state: async () => ({ on: true, installed }), acceptUpdate, change, mergeRequest: async () => 'Merge my profile update' },
      queue: () => queue, on: () => true, readPutOff: () => saved, writePutOff: next => { saved = next; }, askAgent,
    });
    let running = controller();
    return {
      acceptUpdate, change, askAgent,
      refresh: () => running.refresh(),
      restart: () => { queue = start(); running = controller(); },
      now: (next: GalleryInstalled[]) => { installed = next; },
      waiting: () => queue.snapshot().items.filter(item => item.state === 'waiting'),
      all: () => queue.snapshot().items,
      answer: async (choice: string, note?: string) => {
        vi.useFakeTimers();
        try {
          queue.run({ type: 'answer', id: queue.snapshot().items.find(item => item.state === 'waiting')!.id, answer: { choice, note } });
          await vi.advanceTimersByTimeAsync(10_000);
        } finally { vi.useRealTimers(); }
      },
      submit: (choice: string, text: string) => {
        const [item] = queue.snapshot().items.filter(entry => entry.state === 'waiting');
        return queue.run({ type: 'comment', id: item.id, text, picks: [choice], submit: true, version: item.version ?? 1 });
      },
    };
  }

  it('is raised once, names the exact command, and Accept takes the version it named', async () => {
    const test = cards([POWERS]);
    await test.refresh();
    await test.refresh();
    expect(test.waiting()).toHaveLength(1);
    expect(test.waiting()[0].context).toContain('node hooks/start.mjs');
    await test.answer('Accept 1.1.0');
    expect(test.acceptUpdate).toHaveBeenCalledWith(ID, 'f2');
  });

  it('is taken back when the update no longer waits, and comes back for the next version', async () => {
    const test = cards([POWERS]);
    await test.refresh();
    test.now([{ ...POWERS, waiting: undefined }]);
    await test.refresh();
    expect(test.waiting()).toHaveLength(0);
    test.now([{ ...POWERS, waiting: { ...POWERS.waiting!, version: '1.2.0', fingerprint: 'f3' } }]);
    await test.refresh();
    expect(test.waiting().map(item => item.title)).toEqual(['Night shift 1.2.0 can do more, so it waits for you']);
  });

  it('isn\'t asked again after Not now, even after a restart', async () => {
    const test = cards([POWERS]);
    await test.refresh();
    await test.answer('Not now');
    test.restart();
    await test.refresh();
    expect(test.waiting()).toHaveLength(0);
    expect(test.acceptUpdate).not.toHaveBeenCalled();
  });

  it('pins, or for a clash asks an agent and offers no Accept', async () => {
    const pin = cards([POWERS]);
    await pin.refresh();
    await pin.answer('Pin 1.0.0');
    expect(pin.change).toHaveBeenCalledWith('pin', ID);
    const clash = cards([CLASH]);
    await clash.refresh();
    expect(clash.waiting()[0].choices?.map(choice => choice.label)).toEqual(['Ask my agent to merge', 'Not now', 'Pin 1.0.0']);
    await clash.answer('Ask my agent to merge');
    expect(clash.askAgent).toHaveBeenCalledWith('Merge my profile update');
  });

  it('installs nothing on an Accept with words, and keeps the card; Not now and Pin take words', async () => {
    const test = cards([POWERS]);
    await test.refresh();
    expect(isHardToUndo(test.waiting()[0])).toBe(true);
    await expect(test.answer('Accept 1.1.0', 'Is the hook safe?')).rejects.toMatchObject({ code: 'ERR_NOTIFY_INVALID' });
    expect(() => test.submit('Accept 1.1.0', 'Is the hook safe?')).toThrow(/can't take a comment/);
    expect(() => test.submit('Accept 1.1.0', '')).toThrow(/can't take a comment/);
    expect(test.waiting()).toHaveLength(1);
    expect(test.acceptUpdate).not.toHaveBeenCalled();
    await test.answer('Accept 1.1.0');
    expect(test.acceptUpdate).toHaveBeenCalledOnce();

    const pin = cards([POWERS]);
    await pin.refresh();
    await pin.answer('Pin 1.0.0', 'Too much');
    expect(pin.change).toHaveBeenCalledWith('pin', ID);
    const later = cards([POWERS]);
    await later.refresh();
    await later.answer('Not now', 'After the release');
    await later.refresh();
    expect(later.waiting()).toHaveLength(0);
    expect(later.acceptUpdate).not.toHaveBeenCalled();
  });

  it('isn\'t raised again when a newer version is out, but the next version is', async () => {
    const test = cards([POWERS]);
    await test.refresh();
    test.acceptUpdate.mockRejectedValueOnce(new PaneError('GALLERY_NEWER', '1.2.0 is out.', 'Open it in Profiles.'));
    await test.answer('Accept 1.1.0');
    await test.refresh();
    expect(test.waiting()).toHaveLength(0);
    expect(test.all().map(item => item.context)).toContain('1.2.0 is out. Open it in Profiles.');
    test.now([{ ...POWERS, waiting: { ...POWERS.waiting!, version: '1.2.0', fingerprint: 'f3' } }]);
    await test.refresh();
    expect(test.waiting()).toHaveLength(1);
  });

  it('offers Accept only when every new power is in plain keyboard characters', () => {
    const labels = (power: GalleryPower) => galleryCard({ ...POWERS, waiting: { ...POWERS.waiting!, fresh: [HOOK, power] } });
    for (const text of ['caf\u00e9', '\u65e5\u672c\u8a9e', '\u201d']) {
      for (const power of [{ ...HOOK, code: text }, { ...HOOK, title: ['Hook on ', { theirs: text }] }, { ...HOOK, more: [{ theirs: text }] }, { ...HOOK, file: text }]) {
        const card = labels(power);
        expect(card.choices?.map(choice => choice.label)).toEqual(['Not now', 'Pin 1.0.0']);
        expect(card.profileUpdate).toEqual({});
        expect(card.context).toContain('can\'t be shown in full here');
      }
    }
    expect(labels(HOOK).profileUpdate).toEqual({ accept: 'Accept 1.1.0' });
  });

  it('keeps a profile\'s own words inside their quote marks', () => {
    expect(galleryPowerText({ ...HOOK, title: ['Hook on ', { theirs: 'a "b" c' }], more: ['when ', { theirs: '"d"' }] })).toBe('Hook on \u201ca \'b\' c\u201d: node hooks/start.mjs, when \u201c\'d\'\u201d (agents/lead.md)');
  });

  it('offers no Accept when it can\'t show every new power', () => {
    const card = galleryCard({ ...POWERS, waiting: { ...POWERS.waiting!, fresh: Array.from({ length: 7 }, () => HOOK) } });
    expect(card.choices?.map(choice => choice.label)).toEqual(['Not now', 'Pin 1.0.0']);
    expect(card.profileUpdate).toEqual({});
  });
});

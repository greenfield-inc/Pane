import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { createServer, type Server } from 'http';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFY_SETTINGS } from '../../../../shared/types/notify';
import { NotifyQueue } from '../notify/notifyQueue';
import { bundledAgentFarm } from './bundledAgentFarm';
import { GalleryCards, galleryCard } from './galleryCards';
import { ProfileGallery } from './profileGallery';
import type { GalleryInstalled, GalleryPower } from '../../../../shared/types/profileGallery';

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

/** Agent Farm with these answers; records every command. */
function gallery(installed: GalleryInstalled[] = [], url = 'http://127.0.0.1:9') {
  const ran: string[] = [];
  const service = new ProfileGallery({
    paneDir: paneDir(url),
    bundle: BUNDLE,
    run: async ({ args }) => {
      const line = args.slice(args.findIndex(arg => ['installed', 'subscribe', 'install', 'update', 'pin', 'unpin', 'remove'].includes(arg))).join(' ').replace(/ --config-root \S+/, '');
      ran.push(line);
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

  it('writes out what a stranger hid in a title, and says when the registry is away', async () => {
    const server = createServer((_request, response) => response.end(JSON.stringify({ profiles: [{ profile: ID, title: 'P\u0430ne\u202E tool', description: '', version: '1.0.0', featured: false, verified: false }] })));
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!(address instanceof Object)) throw new Error('Expected a port');
    const { service } = gallery([], `http://127.0.0.1:${address.port}`);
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
      answer: async (choice: string) => {
        vi.useFakeTimers();
        queue.run({ type: 'answer', id: queue.snapshot().items.find(item => item.state === 'waiting')!.id, answer: { choice } });
        await vi.advanceTimersByTimeAsync(10_000);
        vi.useRealTimers();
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

  it('offers no Accept when it can\'t show every new power', () => {
    const card = galleryCard({ ...POWERS, waiting: { ...POWERS.waiting!, fresh: Array.from({ length: 7 }, () => HOOK) } });
    expect(card.choices?.map(choice => choice.label)).toEqual(['Not now', 'Pin 1.0.0']);
    expect(card.profileUpdate).toEqual({});
  });
});

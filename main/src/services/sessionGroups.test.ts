import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { mergeSessionGroups } from '../../../shared/types/sessionGroups';
import { SessionGroupStore } from './sessionGroups';

describe('SessionGroupStore', () => {
  const folders: string[] = [];
  afterEach(() => { for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true }); });

  function store(now: () => number = Date.now): { groups: SessionGroupStore; file: string } {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-groups-'));
    folders.push(folder);
    const file = path.join(folder, 'session-groups.json');
    return { groups: new SessionGroupStore(file, now), file };
  }

  it('makes groups with a letter icon and a colour, in tile order, and keeps the order across a restart', () => {
    const { groups, file } = store();
    const storefront = groups.create({ name: 'Storefront' });
    const platform = groups.create({ name: 'Platform', icon: { kind: 'emoji', emoji: '🏡' } });
    expect(storefront.icon).toEqual({ kind: 'letter', letter: 'S' });
    expect(storefront.color).toMatch(/^#[0-9a-f]{6}$/);
    groups.reorder([platform.id, storefront.id]);
    expect(new SessionGroupStore(file).list().map(group => group.name)).toEqual(['Platform', 'Storefront']);
  });

  it('finds a group by id or name and refuses a taken name', () => {
    const { groups } = store();
    const created = groups.create({ name: 'Support' });
    expect(groups.get('support').id).toBe(created.id);
    expect(groups.get(created.id).name).toBe('Support');
    expect(() => groups.create({ name: 'SUPPORT' })).toThrow(/already exists/);
    expect(() => groups.get('Nope')).toThrow(/Groups: Support/);
  });

  it('keeps a deleted group as a marker that sync carries, and the newest change wins', () => {
    let now = 1_000;
    const here = store(() => now).groups;
    const there = store(() => now).groups;
    const group = here.create({ name: 'Company', instructions: 'Be brief.' });
    there.apply(here.all());
    expect(there.list().map(item => item.name)).toEqual(['Company']);
    now = 2_000;
    there.update(group.id, { description: 'The whole company' });
    now = 3_000;
    here.delete(group.id);
    const merged = mergeSessionGroups(here.all(), there.all());
    expect(merged).toEqual([expect.objectContaining({ id: group.id, deleted: true })]);
    there.apply(merged);
    expect(there.list()).toEqual([]);
    expect(here.apply(merged)).toBe(false);
  });
});

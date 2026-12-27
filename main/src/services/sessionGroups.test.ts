import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { mergeSessionGroups, sessionGroupGlyph, type SessionGroup } from '../../../shared/types/sessionGroups';
import { SessionGroupStore } from './sessionGroups';

describe('SessionGroupStore', () => {
  const folders: string[] = [];
  afterEach(() => { for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true }); });

  function store(now: () => number = Date.now) {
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

  describe('with a picked icon', () => {
    // What a Pane from before picked icons keeps of a group: its decoder drops the field it doesn't know.
    const asOlderPane = (groups: SessionGroup[]) => groups.map(({ glyph: _dropped, ...rest }) => rest);

    it('stores it beside the letter an older Pane shows, and both follow a rename', () => {
      const { groups, file } = store();
      const group = groups.create({ name: 'Storefront', icon: { kind: 'glyph', glyph: 'store' } });
      expect(group.icon).toEqual({ kind: 'letter', letter: 'S' });
      expect(sessionGroupGlyph(group)).toBe('store');
      const renamed = groups.update(group.id, { name: 'Web shop' });
      expect(renamed.icon).toEqual({ kind: 'letter', letter: 'W' });
      expect(sessionGroupGlyph(new SessionGroupStore(file).get(group.id))).toBe('store');
      expect(sessionGroupGlyph(groups.update(group.id, { icon: { kind: 'letter', letter: 'W' } }))).toBeNull();
    });

    it('keeps it when a group is edited on an older Pane, and drops it when that Pane picks another icon', () => {
      let now = 1_000;
      const here = store(() => now).groups;
      const group = here.create({ name: 'Storefront', icon: { kind: 'glyph', glyph: 'store' } });
      const [older] = asOlderPane(here.all());
      now = 2_000;
      here.apply([{ ...older, description: 'The shop', updatedAt: now }]);
      expect(here.get(group.id)).toMatchObject({ description: 'The shop', glyph: { name: 'store' } });
      here.apply([{ ...older, icon: { kind: 'emoji', emoji: '🛒' }, updatedAt: 3_000 }]);
      expect(sessionGroupGlyph(here.get(group.id))).toBeNull();
      expect(here.get(group.id).icon).toEqual({ kind: 'emoji', emoji: '🛒' });
    });

    it('merges to one answer whichever computers meet first, an older Pane among them', () => {
      let now = 1_000;
      const first = store(() => now).groups;
      const group = first.create({ name: 'Storefront', icon: { kind: 'glyph', glyph: 'store' } });
      const before = first.all();
      now = 2_000;
      first.update(group.id, { icon: { kind: 'glyph', glyph: 'rocket' } });
      const relayed = asOlderPane(first.all());
      const orders = [[before, relayed, first.all()], [first.all(), before, relayed], [relayed, first.all(), before]];
      for (const order of orders) expect(sessionGroupGlyph(mergeSessionGroups(...order)[0])).toBe('rocket');
    });
  });

  it('keeps a group\'s permissions through an older Pane\'s edit, and the newest change of them wins', () => {
    let now = 1_000;
    const here = store(() => now).groups;
    const there = store(() => now).groups;
    const shop = { key: 'github.com/acme/shop', name: 'shop' };
    const { id } = here.create({ name: 'Client' });
    now = 1_500;
    here.update(id, { accounts: { claude: 'claude/work' }, projects: [shop] });
    // A Pane from before permissions drops the field, then its own edit is the newer one.
    there.apply(here.all().map(({ permissions: _dropped, ...rest }) => rest));
    now = 2_000;
    there.update(id, { description: 'Edited there' });
    for (const merged of [mergeSessionGroups(here.all(), there.all()), mergeSessionGroups(there.all(), here.all())]) {
      expect(merged).toEqual([expect.objectContaining({ description: 'Edited there', permissions: { accounts: { chosen: { claude: 'claude/work' }, at: 1_500 }, projects: { chosen: [shop], at: 1_500 } } })]);
    }
    there.apply(here.all());
    now = 3_000;
    // Each choice is kept when the other changes; null lets the group open Panes anywhere again.
    there.update(id, { projects: null });
    here.apply(there.all());
    expect(here.get(id).permissions).toEqual({ accounts: { chosen: { claude: 'claude/work' }, at: 1_500 }, projects: { chosen: null, at: 3_000 } });
  });

  it('keeps accounts chosen on one computer and projects chosen on another before they sync, also through an older Pane\'s edit', () => {
    let now = 1_000;
    const here = store(() => now).groups;
    const there = store(() => now).groups;
    const older = store(() => now).groups;
    const shop = { key: 'github.com/acme/shop', name: 'shop' };
    const { id } = here.create({ name: 'Client' });
    there.apply(here.all());
    now = 2_000;
    here.update(id, { accounts: { claude: 'claude/work' } });
    now = 3_000;
    there.update(id, { projects: [shop] });
    older.apply(mergeSessionGroups(here.all(), there.all()).map(({ permissions: _dropped, ...rest }) => rest));
    now = 4_000;
    older.update(id, { description: 'Edited there' });
    const lists = [here.all(), there.all(), older.all()];
    for (const store of [here, there]) for (const list of lists) store.apply(list);
    for (const store of [here, there]) expect(store.get(id)).toMatchObject({ description: 'Edited there', permissions: { accounts: { chosen: { claude: 'claude/work' }, at: 2_000 }, projects: { chosen: [shop], at: 3_000 } } });
  });

  it('keeps instructions exactly as written', () => {
    const { groups, file } = store();
    const instructions = '\n# Rules\n\n- one  \n<!-- keep -->\n\n';
    const group = groups.create({ name: 'Support', instructions });
    groups.update(group.id, { description: 'Customers' });
    expect(new SessionGroupStore(file).get(group.id).instructions).toBe(instructions);
  });
});

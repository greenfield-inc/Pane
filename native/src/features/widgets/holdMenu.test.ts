import { describe, expect, it } from 'vitest';

import { androidLabel, buildHoldMenu, type HoldMenuInput } from './holdMenu';
import type { WidgetPaneRow, WidgetQuestion } from './widgetSnapshot';

const clock = (at: number) => `${Math.floor(at / 60)}:${String(at % 60).padStart(2, '0')}`;

const pane = (name: string, status: WidgetPaneRow['status'] = 'idle'): WidgetPaneRow => ({
  id: `box:pane:${name}`, name, status, paused: false, faded: false, at: 0, detail: null,
  machineName: 'build-box', machineColor: { light: '#000', dark: '#fff' }, link: `pane://pane/${name}?host=box`,
});

const approval = (question: string, at: number): WidgetQuestion => ({ id: `box:question:${at}`, kind: 'approval', from: 'rate-limit-retries', question, title: question, at, choices: [], link: `pane://approval/${at}?host=box`, quick: [], options: [], reply: false, headline: question, subhead: null, words: [], open: null, revision: 1, answerable: false });

const menu = (over: Partial<HoldMenuInput>) => buildHoldMenu({
  state: 'ready', counts: { all: 12, needs: 2, working: 4, ready: 1, pinned: 3 }, lost: null, waiting: [], lastOpened: null,
  pinned: [], opened: [], newOn: { key: 'box', name: 'build-box' }, clock, ...over,
});
const titles = (over: Partial<HoldMenuInput>) => menu(over).map(item => item.title);

describe('buildHoldMenu', () => {
  it('shows the counts, the most urgent approval, the Pane last opened and the top pin, in that order', () => {
    expect(menu({
      waiting: [approval('Retry the rate limit?', 581), approval('Ship it?', 590)],
      lastOpened: { row: pane('fix-checkout-race', 'working'), at: 590 },
      pinned: [pane('relay-reconnect', 'needs'), pane('docs')],
    }).map(({ icon, title, subtitle, label }) => ({ icon, title, subtitle, label }))).toEqual([
      { icon: 'counts', title: '2 need you', subtitle: '4 working · 3 pinned · 12 all', label: '2 need you · 4 working' },
      { icon: 'approval', title: 'Retry the rate limit?', subtitle: 'rate-limit-retries · 9:41', label: 'Retry the rate limit?' },
      { icon: 'pane', title: 'fix-checkout-race', subtitle: 'Last opened 9:50', label: 'fix-checkout-race' },
      { icon: 'pin', title: 'relay-reconnect', subtitle: 'Pinned · build-box', label: 'relay-reconnect' },
    ]);
  });

  it('lists no Pane twice: the pin slot takes the next pin, and an opened Pane already listed is skipped', () => {
    const top = pane('fix-checkout-race');
    const items = menu({ lastOpened: { row: top, at: 590 }, pinned: [top, pane('docs')], opened: [{ row: top, at: 590 }, { row: pane('docs'), at: 500 }] });
    expect(items.map(item => item.title)).toEqual(['2 need you', 'fix-checkout-race', 'docs', 'New Session']);
    expect(new Set(items.map(item => item.link)).size).toBe(items.length);
  });

  it('gives the slot to a Pane waiting in its terminal when no approval waits, and lists that Pane once', () => {
    const stuck = pane('codex-run', 'needs');
    const waiting: WidgetQuestion = { id: stuck.id, kind: 'terminal', from: 'codex-run', question: 'Waiting in its terminal', title: 'Waiting in its terminal', at: 600, choices: [], link: stuck.link, quick: [], options: [], reply: false, headline: 'Waiting in its terminal', subhead: null, words: [], open: null, revision: 1, answerable: false };
    expect(titles({ waiting: [waiting], lastOpened: { row: stuck, at: 601 }, pinned: [stuck] })).toEqual(['2 need you', 'codex-run', 'New Session']);
    expect(menu({ waiting: [waiting] })[1]).toMatchObject({ icon: 'terminal', subtitle: 'Waiting in its terminal · 10:00' });
  });

  it('with nothing waiting and nothing pinned shows counts, then Panes opened lately, then New Session', () => {
    const counts = { all: 3, needs: 0, working: 0, ready: 0, pinned: 0 };
    expect(menu({ counts, opened: [{ row: pane('a'), at: 2 }] }).map(item => [item.title, item.subtitle])).toEqual([
      ['Nothing needs you', '0 working · 0 pinned · 3 all'],
      ['a', 'Last opened 0:02'],
      ['New Session', 'On build-box'],
    ]);
  });

  it("names the computer in New Session's Android label, as Android has no second line", () => {
    expect(menu({ counts: { all: 0, needs: 0, working: 0, ready: 0, pinned: 0 } }).at(-1)).toMatchObject({ title: 'New Session', label: 'New Session on build-box' });
  });

  it('fills free slots with more pins, then Panes opened lately, and keeps New Session out when the menu is full', () => {
    const pins = ['p1', 'p2', 'p3'].map(name => pane(name));
    expect(titles({ pinned: pins, opened: [{ row: pane('o1'), at: 1 }] })).toEqual(['2 need you', 'p1', 'p2', 'p3']);
    expect(titles({ pinned: pins.slice(0, 1), opened: [{ row: pane('o1'), at: 1 }] })).toEqual(['2 need you', 'p1', 'o1', 'New Session']);
  });

  it('says one computer is offline in place of counts it cannot vouch for', () => {
    const counts = { all: null, needs: null, working: null, ready: null, pinned: null };
    expect(menu({ counts, lost: { name: 'studio-mac', since: '9:30' } })[0]).toMatchObject({ icon: 'offline', title: 'studio-mac is offline', subtitle: 'Last heard 9:30', label: 'studio-mac is offline' });
  });

  it('is never empty: Pair a computer when unpaired, New Session before the first read', () => {
    expect(titles({ state: 'unpaired', newOn: null })).toEqual(['Pair a computer']);
    expect(titles({ state: 'loading' })).toEqual(['New Session']);
    expect(titles({ state: 'loading', newOn: null })).toEqual(['Needs you']);
    expect(titles({ newOn: null })).toEqual(['2 need you']);
  });

  it('says one thing needs you in the singular', () => {
    expect(titles({ counts: { all: 1, needs: 1, working: 0, ready: 0, pinned: 0 } })[0]).toBe('1 needs you');
  });
});

describe('androidLabel', () => {
  it('keeps a short label whole and cuts a long one at a word', () => {
    expect(androidLabel('Ship it?')).toBe('Ship it?');
    expect(androidLabel('Merge #1812 now that CI result is green?')).toBe('Merge #1812 now that CI…');
  });

  it('cuts a single long word where it must', () => {
    expect(androidLabel('worktree-disk-savings-and-more-things')).toBe('worktree-disk-savings-an…');
  });
});

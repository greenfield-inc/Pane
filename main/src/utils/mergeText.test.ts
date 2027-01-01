import { describe, expect, it } from 'vitest';
import { mergeText, textEdits } from '../../../shared/utils/mergeText';

const lines = (...values: string[]) => values.map(value => `${value}\n`).join('');
const apply = (from: string, to: string) => textEdits(from, to)
  .reduceRight((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), from);

describe('mergeText', () => {
  it('keeps changes to different lines from both sides', () => {
    expect(mergeText(lines('a', 'b', 'c', 'd'), lines('A', 'b', 'c', 'd'), lines('a', 'b', 'c', 'D', 'e')))
      .toEqual({ text: lines('A', 'b', 'c', 'D', 'e'), conflicts: 0 });
  });

  it('keeps changes to neighbouring lines from both sides', () => {
    expect(mergeText(lines('a', 'b', 'c'), lines('a', 'B', 'c'), lines('a', 'b', 'C'))).toEqual({ text: lines('a', 'B', 'C'), conflicts: 0 });
  });

  it('keeps changes to far apart words of one long line', () => {
    const base = 'The draft is saved on the phone every two seconds, and it is sent when the network is back.';
    expect(mergeText(base, base.replace('draft', 'note'), base.replace('network', 'connection')))
      .toEqual({ text: base.replace('draft', 'note').replace('network', 'connection'), conflicts: 0 });
  });

  it.each([['mine', 'Lost drafts were our top complaint this spring.\n'], ['theirs', 'Lost drafts were 31% of complaints.\n']] as const)(
    'resolves the same words changed on both sides to %s, whole, and says so', (prefer, text) => {
      expect(mergeText('Lost drafts were a common complaint.\n', 'Lost drafts were our top complaint this spring.\n', 'Lost drafts were 31% of complaints.\n', { prefer }))
        .toEqual({ text, conflicts: 1 });
    });

  it('keeps both when each side adds lines in one place, and nothing twice', () => {
    expect(mergeText(lines('a'), lines('a', 'mine'), lines('a', 'theirs'))).toEqual({ text: lines('a', 'mine', 'theirs'), conflicts: 0 });
    expect(mergeText(lines('a'), lines('a', 'one', 'two'), lines('a', 'one'))).toEqual({ text: lines('a', 'one', 'two'), conflicts: 0 });
    // A line still being typed at the end of the file stays last, so it never runs into an added line.
    expect(mergeText(lines('a'), `${lines('a')}typing`, lines('a', 'theirs'))).toEqual({ text: `${lines('a', 'theirs')}typing`, conflicts: 0 });
    expect(mergeText(lines('a'), lines('a', 'mine'), lines('a', 'theirs'), { union: false }).conflicts).toBe(1);
  });

  it('counts the same change on both sides once', () => {
    expect(mergeText(lines('a', 'b'), lines('a', 'B'), lines('a', 'B'))).toEqual({ text: lines('a', 'B'), conflicts: 0 });
  });

  it('reports a line one side deleted and the other changed', () => {
    expect(mergeText(lines('a', 'b', 'c'), lines('a', 'b changed', 'c'), lines('a', 'c'))).toEqual({ text: lines('a', 'b changed', 'c'), conflicts: 1 });
  });

  it('stays quick and keeps every line when two large files differ everywhere', () => {
    const base = lines(...Array.from({ length: 20_000 }, (_, index) => `line ${index}`));
    const theirs = lines(...Array.from({ length: 20_000 }, (_, index) => `other ${index}`));
    const started = performance.now();
    expect(mergeText(base, `${base}typed\n`, theirs, { prefer: 'theirs' }).text).toBe(`${theirs}typed\n`);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('loses no added line over many random edits on both sides', () => {
    let seed = 7;
    const random = (limit: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % limit; };
    for (let round = 0; round < 300; round += 1) {
      const base = Array.from({ length: random(12) }, (_, index) => `base ${index}`);
      const edit = (side: string) => {
        const next = [...base];
        for (let count = 0; count <= random(4); count += 1) next.splice(random(next.length + 1), 0, `${side} ${round} ${count}`);
        return next;
      };
      const [mine, theirs] = [edit('mine'), edit('theirs')];
      const merged = mergeText(lines(...base), lines(...mine), lines(...theirs));
      expect(merged.conflicts).toBe(0);
      expect(merged.text.split('\n').sort()).toEqual([...lines(...mine).split('\n'), ...theirs.filter(line => line.startsWith('theirs'))].sort());
    }
  });
});

describe('textEdits', () => {
  it('turns one text into another by touching only what differs', () => {
    const from = lines('one', 'two', 'three');
    expect(textEdits(from, lines('one', 'two!', 'three', 'four'))).toEqual([{ start: 7, end: 7, text: '!' }, { start: 14, end: 14, text: 'four\n' }]);
    expect(textEdits(from, from)).toEqual([]);
  });

  it('never splits an emoji', () => {
    for (const [from, to] of [['a😀b', 'a😁b'], ['😀', ''], ['x', 'x😀']]) {
      expect(apply(from, to)).toBe(to);
      for (const edit of textEdits(from, to)) expect(edit.text).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
    }
  });
});

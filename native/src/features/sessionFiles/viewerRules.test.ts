import { expect, it } from 'vitest';

import type { SessionFile } from '@shared/types/sessionFiles';

import { fileKey } from './sessionFiles';
import { dotWindow, filesWithOpen, flowLayout, openOnLabel } from './viewerRules';

const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((name): SessionFile => ({ label: name, kind: 'page', path: `/${name}.html`, machine: 'studio' }));

it('keeps a file that left the list where it was while it is open', () => {
  const open = { key: fileKey(b), index: 1, file: b };
  expect(filesWithOpen([a, b, c], open)).toEqual([a, b, c]);
  expect(filesWithOpen([a, c], open)).toEqual([a, b, c]);
  expect(filesWithOpen([], open)).toEqual([b]);
  // A newer file above it moves it along, and it is still the open one.
  expect(filesWithOpen([d, a, b], open).indexOf(b)).toBe(2);
  // Never listed at all: nothing to show.
  expect(filesWithOpen([a], { key: fileKey(b), index: 0 })).toEqual([a]);
});

it('lays cards out as designed on a phone, capped on an iPad, inside a short room', () => {
  expect(flowLayout({ width: 390, height: 640 }, false)).toMatchObject({ width: 300, height: 560, spacing: 300 });
  expect(flowLayout({ width: 1000, height: 900 }, false).width).toBe(560);
  expect(flowLayout({ width: 390, height: 300 }, false).height).toBe(272);
  expect(flowLayout({ width: 390, height: 700 }, true)).toMatchObject({ width: 390, height: 700, spacing: 400, scale: 1 });
});

it('shows a dot per file, and a window of them for many', () => {
  expect(dotWindow(1, 0)).toEqual([0]);
  expect(dotWindow(8, 7)).toHaveLength(8);
  for (const at of [0, 50, 99]) {
    expect(dotWindow(100, at)).toHaveLength(9);
    expect(dotWindow(100, at)).toContain(at);
  }
});

it('names the Mac only when it is one', () => {
  expect([openOnLabel('macOS'), openOnLabel('windows'), openOnLabel(null)]).toEqual(['Open on Mac', 'Open on computer', 'Open on computer']);
});

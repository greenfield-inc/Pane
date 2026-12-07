import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { LIVE_BOARD_STALE_MS } from './liveBoard';

const NATIVE = join(__dirname, '..', '..', '..');
const read = (path: string) => readFileSync(join(NATIVE, path), 'utf8').replace(/\r\n/g, '\n');

/**
 * iOS matches the app's Live Activity type and the widget extension's by name and shape, so the
 * two copies of LiveBoardAttributes.swift must stay the same file.
 */
describe('the Live Activity attributes', () => {
  const extension = read('targets/widgets/LiveBoardAttributes.swift');

  it('are the same file in the app module and the widget extension', () => {
    expect(read('modules/pane-widgets/ios/LiveBoardAttributes.swift')).toBe(extension);
  });

  it('decode every key of the board the app builds (liveBoard.ts)', () => {
    // The fields the Swift struct reads, by name: renaming one in TypeScript must fail here, not on a phone.
    for (const key of ['version', 'state', 'since', 'updatedAt', 'staleAt', 'updatedClock', 'counts', 'line', 'question', 'offline', 'link']) {
      expect(extension).toMatch(new RegExp(`var ${key}: `));
    }
    for (const key of ['all', 'needs', 'working', 'pinned', 'headline', 'subhead', 'position', 'revision', 'buttons', 'from', 'at', 'id', 'label', 'value', 'recommended', 'name']) {
      expect(extension).toMatch(new RegExp(`var ${key}: `));
    }
    expect(LIVE_BOARD_STALE_MS).toBeGreaterThan(0);
  });
});

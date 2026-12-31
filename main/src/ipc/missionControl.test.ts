import type { IpcMain } from 'electron';
import { beforeEach, expect, it, vi } from 'vitest';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import type { TerminalPanelState, ToolPanel } from '../../../shared/types/panels';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import type { PanelBuffers } from '../database/panelBuffers';
import { panelManager } from '../services/panelManager';
import { terminalPanelManager, type TerminalPanelSnapshot } from '../services/terminalPanelManager';
import * as terminalScreenText from '../services/panels/terminalScreenText';
import { registerMissionControlHandlers } from './missionControl';
import type { AppServices } from './types';

const answerSchema = boundary.object({
  success: boundary.literal(true),
  data: boundary.object({
    snapshots: boundary.array(boundary.object({
      panelId: boundary.string,
      text: boundary.string,
      lastActivityAt: boundary.nullable(boundary.string),
      cols: boundary.nullable(boundary.number),
      rows: boundary.nullable(boundary.number),
    })),
  }),
});

const panels = new Map<string, TerminalPanelState>();
const live = new Map<string, Partial<TerminalPanelSnapshot>>();
const histories = new Map<string, Partial<PanelBuffers>>();
const getPanelBuffers = vi.fn((panelId: string) => {
  const stored = histories.get(panelId);
  return stored ? { scrollback: null, serialized: null, alternate: null, ...stored } : null;
});
const formatted = vi.spyOn(terminalScreenText, 'boundSanitizedLines');
let registry: PaneCommandRegistry;

beforeEach(() => {
  panels.clear();
  live.clear();
  histories.clear();
  vi.clearAllMocks();
  vi.spyOn(terminalPanelManager, 'waitForTerminalState').mockResolvedValue(undefined);
  // SAFETY: Mission Control reads only the snapshot fields each test sets.
  vi.spyOn(terminalPanelManager, 'getTerminalSnapshot').mockImplementation(id => (live.get(id) ?? null) as TerminalPanelSnapshot | null);
  vi.spyOn(panelManager, 'getPanel').mockImplementation(id => {
    const customState = panels.get(id);
    // SAFETY: Mission Control reads only the panel's terminal state.
    return customState && { id, state: { customState } } as ToolPanel;
  });
  registry = new PaneCommandRegistry();
  const handle: IpcMain['handle'] = () => {};
  // SAFETY: Registration uses only IpcMain.handle, and snapshots read only getPanelBuffers.
  registerMissionControlHandlers({ handle } as IpcMain, { databaseService: { getPanelBuffers } } as AppServices, registry);
});

async function poll(panelIds: string[], maxLines?: number) {
  const answer = await registry.invoke('mission-control:snapshots', [maxLines === undefined ? { panelIds } : { panelIds, maxLines }]);
  return decodeBoundary(answer, answerSchema).data.snapshots;
}

const texts = async (panelIds: string[], maxLines?: number) => (await poll(panelIds, maxLines)).map(tile => tile.text);

it('reads the stored history only for a tile with no live terminal and no saved screen', async () => {
  for (const id of ['live', 'live-empty', 'saved', 'saved-empty', 'never-saved', 'alternate']) {
    histories.set(id, { scrollback: 'history', alternate: 'full-screen history' });
  }
  panels.set('live', { screenText: 'older screen' });
  live.set('live', { screenText: 'live screen' });
  panels.set('live-empty', {});
  live.set('live-empty', { screenText: '' });
  panels.set('saved', { screenText: 'saved screen' });
  panels.set('saved-empty', { screenText: '' });
  panels.set('never-saved', {});
  panels.set('alternate', { isAlternateScreen: true });
  panels.set('nothing', {});

  expect(await texts(['live', 'live-empty', 'saved', 'saved-empty', 'never-saved', 'alternate', 'nothing']))
    .toEqual(['live screen', '', 'saved screen', 'history', 'history', 'full-screen history', '']);
  expect(getPanelBuffers.mock.calls.flat()).toEqual(['saved-empty', 'never-saved', 'alternate', 'nothing']);
});

it('shows the lines the tile size asks for when the text has not changed', async () => {
  panels.set('agent', { screenText: 'one\ntwo\nthree' });

  expect(await texts(['agent'], 1)).toEqual(['three']);
  expect(await texts(['agent'], 2)).toEqual(['two\nthree']);
  expect(await texts(['agent'], 1)).toEqual(['three']);
});

it('shows new text, size and activity on the next poll', async () => {
  panels.set('agent', { screenText: 'working', lastActivityTime: '2026-12-30T10:00:00.000Z', dimensions: { cols: 80, rows: 24 } });
  expect(await poll(['agent'])).toEqual([{ panelId: 'agent', text: 'working', lastActivityAt: '2026-12-30T10:00:00.000Z', cols: 80, rows: 24 }]);

  live.set('agent', { screenText: 'working', lastActivityTime: '2026-12-30T10:00:05.000Z', cols: 120, rows: 36 });
  expect(await poll(['agent'])).toEqual([{ panelId: 'agent', text: 'working', lastActivityAt: '2026-12-30T10:00:05.000Z', cols: 120, rows: 36 }]);

  live.set('agent', { screenText: 'done!!!', lastActivityTime: '2026-12-30T10:00:06.000Z', cols: 120, rows: 36 });
  expect(await texts(['agent'])).toEqual(['done!!!']);
});

it('keeps the order asked for and drops a deleted tab', async () => {
  for (const id of ['a', 'b', 'c']) panels.set(id, { screenText: `screen ${id}` });
  expect(await texts(['c', 'a', 'b'])).toEqual(['screen c', 'screen a', 'screen b']);

  panels.delete('a');
  expect((await poll(['b', 'a', 'c'])).map(tile => tile.panelId)).toEqual(['b', 'c']);
});

it('formats a tile again only when its text or line count changed', async () => {
  panels.set('still', { screenText: 'still' });
  panels.set('busy', { screenText: 'step 1' });
  await poll(['still', 'busy']);
  panels.set('busy', { screenText: 'step 2' });
  formatted.mockClear();

  expect(await texts(['still', 'busy'])).toEqual(['still', 'step 2']);
  expect(formatted.mock.calls).toEqual([['step 2', 16]]);
});

it('remembers only the tiles of the last poll, and at most 64', async () => {
  const ids = Array.from({ length: 80 }, (_, i) => `tab-${i}`);
  for (const id of ids) panels.set(id, { screenText: `screen of ${id}` });

  expect(await poll(ids)).toHaveLength(64);
  expect(await texts(ids.slice(64))).toEqual(ids.slice(64).map(id => `screen of ${id}`));
  formatted.mockClear();

  expect(await texts(ids.slice(0, 2))).toEqual(['screen of tab-0', 'screen of tab-1']);
  expect(formatted).toHaveBeenCalledTimes(2);
});

it('does not hold on to a history longer than 16,384 characters', async () => {
  panels.set('at-limit', {});
  panels.set('over-limit', {});
  histories.set('at-limit', { scrollback: `${'x'.repeat(16_379)}\nlast` });
  histories.set('over-limit', { scrollback: `${'x'.repeat(16_380)}\nlast` });
  await poll(['at-limit', 'over-limit'], 1);
  formatted.mockClear();

  expect(await texts(['at-limit', 'over-limit'], 1)).toEqual(['last', 'last']);
  expect(formatted.mock.calls.map(([rawText]) => rawText.length)).toEqual([16_385]);
});

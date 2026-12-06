import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { IpcMain } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { REMOTE_READ_CHANNELS } from '../../../shared/remoteClient/readChannels';
import { isDaemonOwnedChannel } from '../../../shared/types/daemon';
import type { NotifyItem, NotifySharedState } from '../../../shared/types/notify';
import { STATUS_HISTORY_SLOT_MS, STATUS_HISTORY_SLOTS, type StatusHistory } from '../../../shared/types/statusHistory';
import { mayInvoke } from '../daemon/accessLevel';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { registerStatusHistoryHandlers } from './statusHistory';

const MINUTE = 60_000;
/** A slot boundary. */
const START = 1_800_000_000_000;

const directories: string[] = [];
const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function item(id: string, fields: Partial<NotifyItem>): NotifyItem {
  // SAFETY: Counting reads only an item's state, reply and readyAgain.
  return { id, state: 'waiting', ...fields } as NotifyItem;
}

function host() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-status-history-ipc-'));
  directories.push(directory);
  const file = path.join(directory, 'status-history.json');
  const clock = { now: START + MINUTE };
  const agents = new EventEmitter();
  const queue = new EventEmitter();
  const waiting: NotifyItem[] = [];
  const approvals = { items: waiting };
  const open = new Set<string>();
  const registry = new PaneCommandRegistry();
  const bound: string[] = [];
  // SAFETY: The registrar only uses IpcMain.handle; no Electron runtime is launched.
  const ipcMain = { handle: (channel: string) => { bound.push(channel); } } as IpcMain;
  const registered = registerStatusHistoryHandlers(ipcMain, registry, {
    file,
    agents,
    // SAFETY: Counting reads only the shared state's items.
    notify: { queue, sharedState: () => ({ items: approvals.items }) as NotifySharedState },
    stillOpen: panelId => open.has(panelId),
    now: () => clock.now,
  });
  stops.push(registered.stop);
  const read = async () => {
    // SAFETY: The channel's handler returns the recorder's StatusHistory.
    const history = await registry.invoke('mobile:status-history') as StatusHistory;
    return history;
  };
  const status = (panelId: string, state: string) => agents.emit('agent-status', { panelId, sessionId: 'pane-1', state, reason: null });
  return { file, clock, queue, approvals, open, registry, bound, registered, read, status };
}

it('serves the last two hours on one daemon-owned channel a read-only device may read', async () => {
  const pane = host();

  expect(pane.registry.listChannels()).toEqual(['mobile:status-history']);
  expect(pane.bound).toEqual(['mobile:status-history']);
  expect(isDaemonOwnedChannel('mobile:status-history')).toBe(true);
  expect(REMOTE_READ_CHANNELS.has('mobile:status-history')).toBe(true);
  expect(mayInvoke('read', 'mobile:status-history')).toBe(true);
  expect(mayInvoke('glasses', 'mobile:status-history')).toBe(false);
  expect(await pane.read()).toEqual({
    slotMs: STATUS_HISTORY_SLOT_MS,
    endsAt: START + STATUS_HISTORY_SLOT_MS,
    slots: 'o'.repeat(STATUS_HISTORY_SLOTS - 1) + 'i',
  });
});

it('records what the agent tabs report', async () => {
  const pane = host();
  pane.status('p1', 'working');
  expect((await pane.read()).slots.at(-1)).toBe('w');

  pane.status('p1', 'blocked');
  expect((await pane.read()).slots.at(-1)).toBe('b');
});

it('counts the approvals waiting on the person, not those with the agent or answered', async () => {
  const pane = host();
  pane.approvals.items = [
    item('answered', { state: 'answered' }),
    // SAFETY: Only the reply's state is read.
    item('with-agent', { reply: { state: 'reading' } as NotifyItem['reply'] }),
  ];
  pane.queue.emit('change');
  expect((await pane.read()).slots.at(-1)).toBe('i');

  pane.approvals.items = [item('asked', {})];
  pane.queue.emit('change');
  expect((await pane.read()).slots.at(-1)).toBe('b');
});

it('counts an approval already waiting when Pane starts', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-status-history-ipc-'));
  directories.push(directory);
  const registry = new PaneCommandRegistry();
  // SAFETY: The registrar only uses IpcMain.handle; no Electron runtime is launched.
  const registered = registerStatusHistoryHandlers({ handle: () => {} } as IpcMain, registry, {
    file: path.join(directory, 'status-history.json'),
    agents: new EventEmitter(),
    // SAFETY: Counting reads only the shared state's items.
    notify: { queue: new EventEmitter(), sharedState: () => ({ items: [item('asked', {})] }) as NotifySharedState },
    stillOpen: () => true,
    now: () => START,
  });
  stops.push(registered.stop);

  // SAFETY: The channel's handler returns the recorder's StatusHistory.
  expect((await registry.invoke('mobile:status-history') as StatusHistory).slots.at(-1)).toBe('b');
});

it('ticks once a minute, stops counting a closed tab, and saves the open slot when Pane quits', async () => {
  vi.useFakeTimers();
  const pane = host();
  pane.open.add('p1');
  pane.status('p1', 'working');
  pane.status('p2', 'working');
  // p2 closed without a last status: the next heartbeat drops it; p1 goes on working.
  for (let minute = 2; minute <= 6; minute += 1) {
    pane.clock.now = START + minute * MINUTE;
    vi.advanceTimersByTime(MINUTE);
  }
  expect((await pane.read()).slots.slice(-2)).toBe('ww');
  pane.open.delete('p1');
  for (let minute = 7; minute <= 11; minute += 1) {
    pane.clock.now = START + minute * MINUTE;
    vi.advanceTimersByTime(MINUTE);
  }
  // The heartbeat kept the record awake (no `o`); p1 closed before its slot ended, so that slot is idle too.
  expect((await pane.read()).slots.slice(-3)).toBe('wii');

  pane.registered.stop();
  stops.length = 0;
  expect(vi.getTimerCount()).toBe(0);
  expect(fs.readFileSync(pane.file, 'utf8')).toContain(`{"slot":${START / STATUS_HISTORY_SLOT_MS + 2},"state":"i"}`);
});

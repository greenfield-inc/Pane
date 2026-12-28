import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFY_SETTINGS } from '../../../shared/types/notify';
import { CodexPromptBridge } from './codexPrompts';
import { NotifyQueue } from './notify/notifyQueue';

const screen = [
  'Field 1/1', 'Allow the files MCP server to run tool "save"?', 'Path: docs', 'Name: notes', 'Mode: create',
  '› 1. Allow   Run the tool and continue', '  2. Cancel  Cancel this tool call', 'enter to submit | esc to cancel',
].join('\n');

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'codex-approval-'));
  vi.stubEnv('CODEX_HOME', home);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function fixture(shown = screen) {
  let thread = 'thread';
  const dir = path.join(home, 'sessions', '2026', '11', '01');
  mkdirSync(dir, { recursive: true });
  const record = (id: string, extra = 'review') => writeFileSync(path.join(dir, 'rollout-1-thread.jsonl'), JSON.stringify({
    type: 'response_item', payload: {
      type: 'function_call', namespace: 'mcp__files', name: 'save', call_id: id,
      arguments: JSON.stringify({ path: 'docs', name: 'notes', mode: 'create', label: extra, passphrase: 'private value', headers: [{ name: 'Authorization', project: 'demo', value: 'Basic private' }] }),
    },
  }) + '\n');
  const queue = new NotifyQueue({ settings: () => DEFAULT_NOTIFY_SETTINGS, showOutsideSupported: true, shortcutRegistered: () => true, instructionFiles: () => [] });
  const write = vi.fn();
  const bridge = new CodexPromptBridge(queue, () => ({
    screen: shown, source: { paneId: 'pane', panelId: 'tab', name: 'Docs', agent: 'Codex' },
    locator: { agent: 'codex', cwd: home, sessionId: thread },
  }), write);
  return { queue, bridge, write, record, switchThread: () => { thread = 'other'; } };
}

it.each(['same', 'new call', 'new thread'])('shows the redacted call and verifies it again before acting: %s', async change => {
  const { queue, bridge, write, record, switchThread } = fixture();
  record('call-1');
  const delivered = bridge.observe('tab', true);
  await bridge.observe('tab', true);
  await vi.waitFor(() => expect(queue.snapshot().queue).toHaveLength(1));
  const [item] = queue.snapshot().items;
  expect(item.title).toBe('Allow the files MCP server to run tool "save"?');
  expect(JSON.parse(item.context ?? '')).toEqual({ path: 'docs', name: 'notes', mode: 'create', label: 'review', passphrase: '[REDACTED]', headers: [{ name: 'Authorization', project: 'demo', value: '[REDACTED]' }] });
  vi.useFakeTimers();
  queue.run({ type: 'answer', id: item.id, answer: { choice: 'Allow once' } });
  if (change === 'new call') record('call-2');
  if (change === 'new thread') switchThread();
  await vi.advanceTimersByTimeAsync(3000);
  vi.useRealTimers();
  await delivered;
  if (change === 'same') {
    expect(write).toHaveBeenCalledWith('tab', '\r');
    expect(queue.snapshot().items[0].answeredBy).toEqual({ by: 'you' });
  } else {
    await vi.waitFor(() => expect(queue.snapshot().queue).toHaveLength(1));
    expect(write).not.toHaveBeenCalled();
  }
  queue.dispose();
});

it('ignores a previous approval above the current menu', async () => {
  const { queue, bridge, record } = fixture(screen + '\nWhich suite?\n\u203a 1. Unit\n  2. All\nenter to submit answer | esc to cancel');
  record('call-1');
  await bridge.observe('tab', true);
  expect(queue.snapshot().items).toEqual([]);
  queue.dispose();
});

it('drops the pending decision if the prompt closes during Undo', async () => {
  const { queue, bridge, record, write } = fixture();
  record('call-1');
  const delivered = bridge.observe('tab', true);
  await vi.waitFor(() => expect(queue.snapshot().queue).toHaveLength(1));
  const [item] = queue.snapshot().items;
  queue.run({ type: 'answer', id: item.id, answer: { choice: 'Allow once' } });
  await bridge.observe('tab', false);
  await delivered;
  expect(queue.snapshot().items[0].state).toBe('expired');
  expect(queue.snapshot().items[0].answeredBy).toBeUndefined();
  expect(write).not.toHaveBeenCalled();
  queue.dispose();
});

it('keeps a custom question in the terminal even when history names a tool', async () => {
  const { queue, bridge, record } = fixture(screen + '\n' + screen.replace(/Allow the files.*\?/u, 'Allow Calendar to create an event'));
  record('call-1');
  void bridge.observe('tab', true);
  await vi.waitFor(() => expect(queue.snapshot().items[0]?.agentPrompt?.inTerminal).toBe(true));
  expect(queue.snapshot().items[0].context).toBeUndefined();
  queue.dispose();
});

it('keeps oversized calls in the terminal and records a direct viewer answer', async () => {
  const { queue, bridge, write, record } = fixture();
  record('call-1', 'x'.repeat(33000));
  void bridge.observe('tab', true);
  await vi.waitFor(() => expect(queue.snapshot().items[0]?.agentPrompt?.inTerminal).toBe(true));
  await bridge.observe('tab', false, Date.now());
  expect(queue.snapshot().items[0]).toMatchObject({ state: 'answered', answeredBy: { by: 'you' } });
  expect(write).not.toHaveBeenCalled();
  queue.dispose();
});

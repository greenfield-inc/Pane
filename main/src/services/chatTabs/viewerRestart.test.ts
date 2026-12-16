import { mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, expect, it } from 'vitest';
import { ChatTabViewer } from '../../../../shared/chatTabViewer';
import type { ChatPanelState, ChatTabClient, ChatTabEvent, ChatTabView } from '../../../../shared/types/chatTab';
import type { ToolPanel } from '../../../../shared/types/panels';
import { ChatTabManager, type ChatTabStore } from './manager';

const AGENT = path.join(__dirname, 'testing', 'scriptedAgent.mjs');
const READ_MS = 20;
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const unused = async (): Promise<never> => { throw new Error('Not used by the viewer'); };

/** An open chat whose computer quits Pane and opens it again: the real host manager before and after, one viewer throughout. */
async function openChat() {
  const directory = mkdtempSync(path.join(tmpdir(), 'pane-chat-viewer-'));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const panel: ToolPanel = { id: 'p1', sessionId: 'pane-1', type: 'chat', title: 'Claude', state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
  let saved: ChatPanelState = { agent: 'claude', launch: { kind: 'agent' }, cwd: directory, status: 'starting' };
  const store: ChatTabStore = { panel: () => panel, state: () => structuredClone(saved), commit: (_panelId, state) => { saved = structuredClone(state); } };
  let onEvent: ((event: ChatTabEvent) => void) | undefined;
  let onState: ((view: ChatTabView) => void) | undefined;
  let onReconnect: (() => void) | undefined;
  let connected = true;
  const launch = () => {
    const manager = new ChatTabManager({
      store,
      launcher: { resolve: async () => ({ command: { executable: process.execPath, args: [AGENT], cwd: directory, env: { ...process.env, SCRIPTED_AGENT_STORE: path.join(directory, 'agent') } } }) },
      send: (channel, payload) => {
        if (!connected) return;
        if (channel === 'chat-tab:view') {
          // SAFETY: the manager sends a ChatTabView on chat-tab:view.
          onState?.(structuredClone(payload as ChatTabView));
        } else if (channel === 'chat-tab:event') {
          // SAFETY: the manager sends a ChatTabEvent on chat-tab:event.
          onEvent?.(structuredClone(payload as ChatTabEvent));
        }
      },
      spoolDirectory: path.join(directory, 'spool'),
    });
    cleanup.push(() => manager.stopAll());
    return manager;
  };
  let manager = launch();
  let reads = 0;
  let readOnly = false;
  const client: ChatTabClient = {
    get: async (panelId, limit) => {
      reads++;
      const view = structuredClone(manager.view(panelId, limit, !readOnly));
      await sleep(READ_MS);
      return view;
    },
    history: async (panelId, before, limit) => manager.history(panelId, before, limit),
    onEvent: callback => { onEvent = callback; return () => { onEvent = undefined; }; },
    onState: callback => { onState = callback; return () => { onState = undefined; }; },
    onReconnect: callback => { onReconnect = callback; return () => { onReconnect = undefined; }; },
    send: unused, receipt: unused, unqueue: unused, sendNow: unused, editQueued: unused, clear: unused, stopTask: unused, configure: unused, cancel: unused, permission: unused, answer: unused, restart: unused, signIn: unused,
    conversations: unused, resume: unused, dismissBanner: unused, agents: unused, files: unused,
  };
  await manager.ensure('p1');
  const viewer = new ChatTabViewer(client, 'p1');
  cleanup.push(viewer.subscribe(() => undefined));
  manager.send('p1', { operationId: 'a', text: 'hello' });
  await expect.poll(() => manager.receipt('p1', 'a')?.state, { timeout: 10_000 }).toBe('completed');
  await expect.poll(() => viewer.snapshot().view?.status).toBe('idle');
  expect(viewer.snapshot().view?.generation).toBeGreaterThan(0);
  // The host saves the newest messages shortly after a turn; they are what a chat that isn't running shows.
  await expect.poll(() => readdirSync(path.join(directory, 'spool'), { recursive: true }).some(file => String(file).endsWith('recent.json')), { timeout: 10_000 }).toBe(true);

  return {
    viewer,
    manager: () => manager,
    reads: () => reads,
    /** Pane quits while the viewer is away and opens again with `change` saved; the viewer then reconnects. */
    async restartPane(change: Partial<ChatPanelState>, asReadOnly = false) {
      connected = false;
      await manager.stopAll();
      saved = { ...saved, ...change };
      readOnly = asReadOnly;
      manager = launch();
      connected = true;
      reads = 0;
      onReconnect?.();
      // Room for about 25 reads, were each answer to ask for the next.
      await sleep(READ_MS * 25);
    },
  };
}

it('shows why a chat stopped after Pane restarts, with one read, and follows it once it is restarted', { timeout: 30_000 }, async () => {
  const chat = await openChat();
  await chat.restartPane({ status: 'stopped', problem: { code: 'signed-out', message: 'Claude is not signed in on this machine.', next: 'Press Sign in.', action: 'sign-in' } });
  expect(chat.viewer.snapshot().view).toMatchObject({ generation: 0, status: 'stopped', problem: { code: 'signed-out' } });
  expect(chat.viewer.snapshot().transcript?.messages.length).toBeGreaterThan(0);
  expect(chat.reads()).toBe(1);

  await chat.manager().restart('p1');
  await expect.poll(() => chat.viewer.snapshot().view?.status, { timeout: 10_000 }).toBe('idle');
  await sleep(READ_MS * 25);
  expect(chat.viewer.snapshot().transcript?.generation).toBe(chat.viewer.snapshot().view?.generation);
  expect(chat.reads()).toBeLessThanOrEqual(3);
});

it('reads a chat once on a read-only device after Pane restarts, without starting its agent', { timeout: 30_000 }, async () => {
  const chat = await openChat();
  await chat.restartPane({}, true);
  expect(chat.viewer.snapshot().view).toMatchObject({ generation: 0 });
  expect(chat.viewer.snapshot().transcript?.messages.length).toBeGreaterThan(0);
  expect(chat.reads()).toBe(1);
});

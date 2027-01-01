import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolPanel } from '../../../shared/types/panels';
import type { ChatPanelState } from '../../../shared/types/chatTab';
import { ChatTabManager, type ChatTabStore } from '../services/chatTabs/manager';
import { chatTabLastMessage, chatTabNoTerminal, chatTabOutput, chatTabScreen, submitChatTab, waitForChatTab } from './runpaneChatTabs';

const AGENT = path.join(__dirname, '..', 'services', 'chatTabs', 'testing', 'scriptedAgent.mjs');
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const step of cleanup.splice(0).reverse()) await step();
});

function setup() {
  const directory = mkdtempSync(path.join(tmpdir(), 'pane-runpane-chat-'));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const panel: ToolPanel = { id: 'chat-1', sessionId: 'pane-1', type: 'chat', title: 'Claude', state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
  const saved = new Map<string, string>();
  const store: ChatTabStore = {
    panel: id => (id === panel.id ? panel : undefined),
    state: id => (saved.has(id) ? JSON.parse(saved.get(id)!) : undefined),
    commit: (id, state) => saved.set(id, JSON.stringify(state)),
  };
  store.commit(panel.id, { agent: 'claude', launch: { kind: 'agent' }, cwd: directory, status: 'starting' } satisfies ChatPanelState);
  const manager = new ChatTabManager({
    store, send: () => undefined, spoolDirectory: path.join(directory, 'spool'),
    launcher: { resolve: async () => ({ command: { executable: process.execPath, args: [AGENT], cwd: directory, env: { ...process.env, SCRIPTED_AGENT_STORE: path.join(directory, 'agent') } } }) },
  });
  cleanup.push(() => manager.stopAll());
  return { manager, panel };
}

describe('runpane on a chat tab', () => {
  it('shows a resting chat to a read-only device without starting its agent', async () => {
    const { manager, panel } = setup();
    const registry = new PaneCommandRegistry();
    registry.register('runpane:panels:screen', () => chatTabScreen(manager, panel, 80));

    await registry.invokeRemote('runpane:panels:screen', [], { readOnly: true });
    await new Promise(resolve => setImmediate(resolve));
    expect(manager.isRunning(panel.id)).toBe(false);
    expect(manager.view(panel.id, 0, false).status).toBe('starting');

    await registry.invokeRemote('runpane:panels:screen', []);
    await vi.waitFor(() => expect(manager.isRunning(panel.id)).toBe(true), { timeout: 10_000 });
  });

  it('submits with an ACP receipt, waits for the turn to end and reads the reply', async () => {
    const { manager, panel } = setup();
    await manager.ensure(panel.id);
    const submitted = await submitChatTab(manager, panel, 'hello', { interrupt: false });
    expect(submitted).toMatchObject({ ok: true, sequenceName: 'acp', enter: 'none', delivery: { state: 'taken', evidence: 'acp-receipt' } });
    await expect(waitForChatTab(manager, panel, { panelId: panel.id, condition: 'exit' })).rejects.toMatchObject({ code: 'ERR_RUNPANE_CHAT_HAS_NO_EXIT' });
    const waited = await waitForChatTab(manager, panel, { panelId: panel.id, condition: 'idle', timeoutMs: 10_000 });
    expect(waited).toMatchObject({ ok: true, matched: true, screen: { source: 'acpTranscript' } });
    expect(waited.screen.text).toContain('assistant: You said: hello');
    expect(chatTabLastMessage(manager, panel, 1000)).toMatchObject({ ok: true, agentType: 'claude', text: 'You said: hello' });
    const screen = chatTabScreen(manager, panel, 80);
    expect(screen).toMatchObject({ source: 'acpTranscript', state: { running: true, agentType: 'claude' } });
    expect(screen.text).toContain('user: hello');
    expect(chatTabOutput(manager, panel, 100).outputs[0]).toMatchObject({ type: 'acp-transcript' });
  });

  it('says the screen has more when the conversation is longer than it reads', async () => {
    const { manager, panel } = setup();
    await manager.ensure(panel.id);
    await submitChatTab(manager, panel, 'x'.repeat(210_000), { interrupt: false });

    const screen = chatTabScreen(manager, panel, 10_000);

    expect(screen.returnedLineCount).toBeLessThan(10_000);
    expect(screen.hasMore).toBe(true);
  });

  it('takes an agent\'s answer to a permission without recording it as the person\'s, and then sends what was queued', async () => {
    const { manager, panel } = setup();
    await manager.ensure(panel.id);
    await submitChatTab(manager, panel, 'permission', { interrupt: false });
    const waited = await waitForChatTab(manager, panel, { panelId: panel.id, condition: 'idle', timeoutMs: 10_000 });
    expect(waited).toMatchObject({ ok: false, matched: false, blocked: { kind: 'agent-prompt' } });
    const queued = await submitChatTab(manager, panel, 'next one', { interrupt: false });
    expect(queued.delivery).toMatchObject({ state: 'queued', evidence: 'acp-receipt' });
    const [permission] = manager.view(panel.id, 0).permissions;
    manager.answerPermission(panel.id, permission.id, 'allow', false);
    await expect.poll(async () => (await waitForChatTab(manager, panel, { panelId: panel.id, condition: 'idle', timeoutMs: 200 })).matched, { timeout: 10_000 }).toBe(true);
    expect(chatTabLastMessage(manager, panel, 1000)).toMatchObject({ text: 'You said: next one' });
    const step = manager.view(panel.id).transcript?.messages.flatMap(message => message.parts).find(part => part.type === 'tool');
    expect(step).toMatchObject({ status: 'completed' });
    expect(step).not.toHaveProperty('approvedBy');
  });

  it('cancels a turn waiting on a permission when the replacement interrupts', async () => {
    const { manager, panel } = setup();
    await manager.ensure(panel.id);
    await submitChatTab(manager, panel, 'permission', { interrupt: false });
    await expect.poll(() => manager.view(panel.id, 0).permissions.length).toBe(1);
    const replaced = await submitChatTab(manager, panel, 'instead', { interrupt: true });
    expect(replaced.delivery.state).toBe('taken');
    expect(manager.view(panel.id, 0).permissions).toEqual([]);
  });

  it('interrupts a running turn before sending the replacement', async () => {
    const { manager, panel } = setup();
    await manager.ensure(panel.id);
    await submitChatTab(manager, panel, 'slow', { interrupt: false });
    await expect.poll(() => manager.view(panel.id, 0).status).toBe('working');
    const replaced = await submitChatTab(manager, panel, 'instead', { interrupt: true });
    expect(replaced.delivery.state).toBe('taken');
    await waitForChatTab(manager, panel, { panelId: panel.id, condition: 'idle', timeoutMs: 10_000 });
    expect(chatTabLastMessage(manager, panel, 1000)).toMatchObject({ text: 'You said: instead' });
  });

  it('waits for text in the reply, not in the prompt that asked for it', async () => {
    const { manager, panel } = setup();
    await manager.ensure(panel.id);
    await submitChatTab(manager, panel, 'hello', { interrupt: false });
    await expect(waitForChatTab(manager, panel, { panelId: panel.id, condition: 'text', contains: 'You said: hello', timeoutMs: 10_000 }))
      .resolves.toMatchObject({ ok: true, matched: true });
    // "slow" streams dots until cancelled, so only the prompt itself contains "slow".
    await submitChatTab(manager, panel, 'slow', { interrupt: false });
    await expect(waitForChatTab(manager, panel, { panelId: panel.id, condition: 'text', contains: 'slow', timeoutMs: 500 }))
      .resolves.toMatchObject({ ok: false, matched: false, timedOut: true });
  });

  it('does not match a queued prompt, and matches the reply that follows it', async () => {
    const { manager, panel } = setup();
    await manager.ensure(panel.id);
    await submitChatTab(manager, panel, 'slow', { interrupt: false });
    await expect.poll(() => manager.view(panel.id, 0).status).toBe('working');
    // "steps" replies "Done.", so only the queued prompt contains QUEUED-ONLY.
    expect((await submitChatTab(manager, panel, 'steps 2 QUEUED-ONLY', { interrupt: false })).delivery.state).toBe('queued');
    const prompt = waitForChatTab(manager, panel, { panelId: panel.id, condition: 'text', contains: 'QUEUED-ONLY', timeoutMs: 10_000 });
    const reply = waitForChatTab(manager, panel, { panelId: panel.id, condition: 'text', contains: 'Done.', timeoutMs: 10_000 });
    await manager.cancel(panel.id);
    await expect(reply).resolves.toMatchObject({ ok: true, matched: true });
    // The prompt is now in the transcript, ahead of the reply. Move the clock past the prompt wait's
    // timeout, so its next poll reads that transcript once more and then times out, instead of
    // polling it for the rest of the 10 s in real time.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 });
    await expect(prompt).resolves.toMatchObject({ matched: false, timedOut: true });
    vi.useRealTimers();
    expect(chatTabScreen(manager, panel, 80).text).toContain('user: steps 2 QUEUED-ONLY');
  });

  it('refuses raw terminal input with a clear next step', () => {
    const { panel } = setup();
    const error = chatTabNoTerminal(panel, 'input');
    expect(error).toMatchObject({ code: 'CHAT_TAB_NO_TERMINAL', next: expect.stringContaining('runpane panels submit --panel chat-1') });
  });
});

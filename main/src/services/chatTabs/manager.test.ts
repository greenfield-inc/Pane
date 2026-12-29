import { createHash } from 'crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolPanel } from '../../../../shared/types/panels';
import { applyChatTabEvent, CHAT_FULL_ACCESS_CONTROL, type ChatPanelState, type ChatTabClient, type ChatTabEvent, type ChatTabView } from '../../../../shared/types/chatTab';
import { decodeChatTabView } from '../../../../shared/types/chatTabDecoders';
import { sessionMentionPrompt } from '../../../../shared/sessionMentions';
import { PaneError } from '../../../../shared/paneError';
import { newSessionFirstMessagePrompt } from '../../../../shared/types/paneChat';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import type { PanelAgentStatusEvent } from '../../../../shared/types/agentStatus';
import { ChatTabManager, type ChatTabLauncher, type ChatTabManagerOptions, type ChatTabStore } from './manager';
import { ChatTabNotifyBridge } from './notifyBridge';
import * as runtimeModule from './runtime';
import { ChatTabRuntime } from './runtime';
import { ChatTabViewer } from '../../../../shared/chatTabViewer';
import { runpaneWaits } from '../agentStatus/midTurn';
import { SessionSnapshotService } from '../sessionSnapshots';
import { hostSnapshotSources } from '../sessionSnapshotSources';
import type { OrchestrationSessionSummary } from '../../../../shared/types/orchestrationSession';

const AGENT = path.join(__dirname, 'testing', 'scriptedAgent.mjs');
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

class MemoryStore implements ChatTabStore {
  readonly saved = new Map<string, string>();
  readonly panels = new Map<string, ToolPanel>();
  add(panelId: string, state: ChatPanelState): void {
    this.panels.set(panelId, { id: panelId, sessionId: 'pane-1', type: 'chat', title: 'Claude', state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } });
    this.commit(panelId, state);
  }
  remove(panelId: string): void { this.panels.delete(panelId); this.saved.delete(panelId); }
  panel(panelId: string) { return this.panels.get(panelId); }
  state(panelId: string): ChatPanelState | undefined { const json = this.saved.get(panelId); return json ? JSON.parse(json) : undefined; }
  commit(panelId: string, state: ChatPanelState): void { this.saved.set(panelId, JSON.stringify(state)); }
}

/** Refuses a write over the panel state row's ceiling, as panelManager.commitChatTab does. */
class CeilingStore extends MemoryStore {
  refuseQueue = false;
  override commit(panelId: string, state: ChatPanelState): void {
    const json = JSON.stringify(state);
    if (Buffer.byteLength(json) > 256 * 1024 || (this.refuseQueue && state.queue?.length)) throw new PaneError('CHAT_STATE_NOT_SAVED', 'The chat tab\'s state could not be saved.', 'Check free disk space, then press Restart in the tab.');
    super.commit(panelId, state);
  }
}

function harness(store = new MemoryStore(), env: NodeJS.ProcessEnv = {}, directory = mkdtempSync(path.join(tmpdir(), 'pane-chat-manager-')), options: Partial<ChatTabManagerOptions> = {}) {
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const sent: Array<{ channel: string; payload: ChatTabEvent | ChatTabView | PanelAgentStatusEvent }> = [];
  const launcher: ChatTabLauncher = {
    resolve: async () => ({ command: { executable: process.execPath, args: [AGENT], cwd: directory, env: { ...process.env, SCRIPTED_AGENT_STORE: path.join(directory, 'agent'), PANE_TEST_TOKEN: 'secret-token-value', ...env } } }),
  };
  const manager = new ChatTabManager({ store, launcher, send: (channel, payload) => sent.push({ channel, payload }), spoolDirectory: path.join(directory, 'spool'), ...options });
  cleanup.push(() => manager.stopAll());
  // SAFETY: the manager sends a ChatTabView on chat-tab:state and a ChatTabEvent on chat-tab:event.
  const states = () => sent.filter(entry => entry.channel === 'chat-tab:view').map(entry => entry.payload as ChatTabView);
  // SAFETY: as above, chat-tab:event payloads are ChatTabEvents.
  const events = () => sent.filter(entry => entry.channel === 'chat-tab:event').map(entry => entry.payload as ChatTabEvent);
  return { manager, store, directory, sent, states, events, launcher };
}

const replyText = (view: ChatTabView) => view.transcript?.messages.flatMap(message => message.role === 'assistant' ? message.parts.flatMap(part => part.type === 'text' ? [part.text] : []) : []).join('|') ?? '';
const userTexts = (view: ChatTabView) => view.transcript?.messages.flatMap(message => message.role === 'user' ? message.parts.flatMap(part => part.type === 'text' ? [part.text] : []) : []) ?? [];
const turnEnds = (view: ChatTabView) => view.transcript?.messages.flatMap(message => message.parts.flatMap(part => part.type === 'content' && JSON.stringify(part.content).includes('pane_turn') ? [JSON.parse(JSON.stringify(part.content)).stopReason] : [])) ?? [];
const newTab = (cwd: string): ChatPanelState => ({ agent: 'claude', launch: { kind: 'agent' }, cwd, status: 'starting' });

describe('chat tab manager', () => {
  it.each(['claude', 'codex'] as const)('sends project access to the %s adapter and names skipped folders', async agent => {
    const { manager, store, directory } = harness(undefined, {}, undefined, {
      projectFolders: async () => ({
        folders: [{ path: '/reference', editable: false }, { path: '/shared lib', editable: true }],
        warnings: ['Skipped /gone'],
      }),
    });
    store.add('p1', { ...newTab(directory), agent });
    await manager.ensure('p1');
    expect(manager.view('p1').notice).toContain('/gone');
    manager.send('p1', { operationId: 'a', text: 'caps' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    const caps = JSON.parse(replyText(manager.view('p1')));
    if (agent === 'claude') {
      expect(caps.meta.claudeCode.options.settings.permissions).toEqual({
        additionalDirectories: ['/reference', '/shared lib'], deny: ['Edit(//reference/**)'],
      });
    } else {
      expect(caps.directories).toEqual(['/shared lib']);
    }
  });

  it.each([
    { support: false, notice: 'only folder paths' },
    { support: true, notice: 'only share paths for read-only folders' },
  ])('warns about a read-only project folder with adapter directory support = $support', async ({ support, notice }) => {
    const { manager, store, directory } = harness(undefined, { SCRIPTED_AGENT_NO_DIRECTORIES: support ? '' : '1' }, undefined, {
      projectFolders: async () => ({ folders: [{ path: '/reference', editable: false }], warnings: [] }),
    });
    store.add('p1', { ...newTab(directory), agent: 'codex' });
    await manager.ensure('p1');
    expect(manager.view('p1').notice).toContain(notice);
  });

  it('offers a prediction only on idle views, never in the transcript or across /clear', async () => {
    const { manager, store, directory, states } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'suggest' });
    await expect.poll(() => states().at(-1)?.promptSuggestion).toBe('Run the tests.');
    expect(states().some(view => view.status !== 'idle' && view.promptSuggestion)).toBe(false);
    const remote = decodeChatTabView(JSON.parse(JSON.stringify(manager.view('p1'))));
    expect(remote.promptSuggestion).toBe('Run the tests.');
    expect(JSON.stringify(remote.transcript)).not.toContain('Run the tests.');
    expect(store.saved.get('p1')).not.toContain('Run the tests.');
    manager.send('p1', { operationId: 'b', text: 'suggest draft' });
    expect(manager.view('p1').promptSuggestion).toBeUndefined();
    await expect.poll(() => manager.view('p1').promptSuggestion).toBe('Check the build');
    expect(JSON.stringify(manager.view('p1').transcript)).not.toContain('Check the build');
    const cleared = manager.clear('p1');
    expect(states().at(-1)?.promptSuggestion).toBeUndefined();
    await cleared;
    expect(manager.view('p1').promptSuggestion).toBeUndefined();
  });

  it('never offers one of the lines Pane types as the person\'s next message', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    const offered = async (operationId: string, text: string) => {
      manager.send('p1', { operationId, text: `suggest say ${text}` });
      await expect.poll(() => manager.receipt('p1', operationId)?.state).toBe('completed');
      return manager.view('p1').promptSuggestion;
    };
    const typed = ['[From Pane] New events: run runpane next', '[From Pane, To-dos] T-1 is yours.', 'answer: Q-4 → Yes (by you)', 'reply: M-12 → "Yes." (from Billing)'];
    for (const [index, text] of typed.entries()) expect(await offered(`pane-${index}`, text), text).toBeUndefined();
    expect(await offered('person', 'answer the open question')).toBe('answer the open question');
  });

  it('hides predictions live and turns off both adapter generators on the next launch', async () => {
    const { manager, store, directory, states } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'suggest' });
    await expect.poll(() => states().at(-1)?.promptSuggestion).toBe('Run the tests.');
    manager.setPromptSuggestionsEnabled(false);
    expect(states().at(-1)?.promptSuggestion).toBeUndefined();
    expect(manager.view('p1').promptSuggestion).toBeUndefined();
    manager.setPromptSuggestionsEnabled(true);
    expect(states().at(-1)?.promptSuggestion).toBe('Run the tests.');
    manager.setPromptSuggestionsEnabled(false);
    await manager.restart('p1');
    manager.send('p1', { operationId: 'b', text: 'env CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION CODEX_ACP_PROMPT_SUGGESTIONS' });
    await expect.poll(() => replyText(manager.view('p1'))).toContain('{"CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION":"false","CODEX_ACP_PROMPT_SUGGESTIONS":"false"}');
  });

  it('counts a turn as mid-turn while it streams or runs a tool, and not once it stalls or ends', { timeout: 30_000 }, async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    expect(manager.isMidTurn('p1')).toBe(false);
    manager.send('p1', { operationId: 'op-hold', text: 'hold 1' });
    await expect.poll(() => manager.view('p1').status, { timeout: 10_000 }).toBe('working');
    // A silent tool call keeps a turn counting however long it runs.
    await expect.poll(() => manager.isMidTurn('p1', Date.now() + 60 * 60_000), { timeout: 10_000 }).toBe(true);
    await expect.poll(() => manager.receipt('p1', 'op-hold')?.state, { timeout: 10_000 }).toBe('completed');
    expect(manager.isMidTurn('p1')).toBe(false);

    manager.send('p1', { operationId: 'op-stall', text: 'stall' });
    await expect.poll(() => replyText(manager.view('p1')).endsWith('Thinking'), { timeout: 10_000 }).toBe(true);
    expect(manager.isMidTurn('p1')).toBe(true);
    // No update and no tool running for 5 minutes: stalled.
    expect(manager.isMidTurn('p1', Date.now() + 5 * 60_000 + 1)).toBe(false);
    await manager.cancel('p1');
  });

  it('reads a chat waiting only while its running tool call is the runpane wait, not while a background wait is open (D-386)', { timeout: 30_000 }, async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    // A watch the agent sent to the background stays open for the tab, while it really works.
    const background = runpaneWaits.begin('p1');
    cleanup.push(background);
    manager.send('p1', { operationId: 'op-work', text: 'hold 30' });
    await expect.poll(() => manager.isMidTurn('p1', Date.now() + 60 * 60_000), { timeout: 10_000 }).toBe(true);
    await manager.cancel('p1');
    await expect.poll(() => manager.view('p1').status, { timeout: 10_000 }).toBe('idle');

    // A runpane wait in the foreground is the turn waiting, not working.
    manager.send('p1', { operationId: 'op-wait', text: 'call runpane watch --session s1 --until-event --json' });
    await expect.poll(() => manager.view('p1').transcript?.messages.some(message => message.parts.some(part => part.type === 'tool' && part.title.startsWith('runpane watch'))), { timeout: 10_000 }).toBe(true);
    expect(manager.view('p1').status).toBe('working');
    expect(manager.isMidTurn('p1')).toBe(false);
    await manager.cancel('p1');
  });

  it('forgets a tool call its turn left open, so a later silent turn of the agent\'s own still stalls', { timeout: 30_000 }, async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-abandon', text: 'abandon' });
    await expect.poll(() => manager.receipt('p1', 'op-abandon')?.state, { timeout: 10_000 }).not.toBe('accepted');
    // The agent works on by itself, silently: the turn's open tool call no longer keeps it counting.
    await expect.poll(() => manager.view('p1').status, { timeout: 10_000 }).toBe('working');
    expect(manager.isMidTurn('p1')).toBe(true);
    expect(manager.isMidTurn('p1', Date.now() + 5 * 60_000 + 1)).toBe(false);
    await manager.cancel('p1');
  });

  it('forgets a tool call the agent\'s own turn left open, so its next silent turn still stalls', { timeout: 30_000 }, async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-own', text: 'abandon-own' });
    await expect.poll(() => manager.receipt('p1', 'op-own')?.state, { timeout: 10_000 }).toBe('completed');
    // The first turn of its own ended with "sleep 30" open; the second runs silently with no prompt or release between.
    await expect.poll(() => turnEnds(manager.view('p1')), { timeout: 10_000 }).toEqual(['end_turn', 'end_turn']);
    await expect.poll(() => manager.view('p1').status, { timeout: 10_000 }).toBe('working');
    expect(manager.isMidTurn('p1')).toBe(true);
    expect(manager.isMidTurn('p1', Date.now() + 5 * 60_000 + 1)).toBe(false);
    await manager.cancel('p1');
  });

  it('keeps a prompt\'s running tool call when a turn of the agent\'s own ends during it', { timeout: 30_000 }, async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-overlap', text: 'overlap' });
    await expect.poll(() => replyText(manager.view('p1')), { timeout: 10_000 }).toContain('Own turn over.');
    // The prompt's "sleep 30" still runs, so the silent turn keeps counting.
    expect(manager.isMidTurn('p1', Date.now() + 60 * 60_000)).toBe(true);
    await manager.cancel('p1');
  });

  it('forgets a tool call the replayed history left open, so a silent turn of the agent\'s own after the load still stalls', { timeout: 30_000 }, async () => {
    const { manager, store, directory } = harness(new MemoryStore(), { SCRIPTED_AGENT_OWN_TURN_AFTER_LOAD: '1' });
    // The conversation's last tool call never reported an end (Pane quit mid-call).
    mkdirSync(path.join(directory, 'agent'), { recursive: true });
    writeFileSync(path.join(directory, 'agent', 'history.json'), JSON.stringify({ cwd: directory, config: { model: 'default', mode: 'default' }, meta: null, updates: [
      { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'hold 30' } },
      { sessionUpdate: 'tool_call', toolCallId: 'tool-open', title: 'sleep 30', kind: 'execute', status: 'in_progress' },
    ] }));
    store.add('p1', { ...newTab(directory), acpSessionId: 'history' });
    await manager.ensure('p1');
    await expect.poll(() => manager.view('p1').status, { timeout: 10_000 }).toBe('working');
    expect(manager.isMidTurn('p1')).toBe(true);
    expect(manager.isMidTurn('p1', Date.now() + 5 * 60_000 + 1)).toBe(false);
    await manager.cancel('p1');
  });

  it('starts a new conversation when the one it would reopen never had a message, so the agent never saved it', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', { ...newTab(directory), acpSessionId: 'never-saved' });
    await manager.ensure('p1');
    await expect.poll(() => manager.view('p1').status, { timeout: 10_000 }).toBe('idle');
    expect(manager.view('p1').problem).toBeUndefined();
    expect(store.state('p1')?.acpSessionId).not.toBe('never-saved');
    manager.send('p1', { operationId: 'op-1', text: 'hello' });
    await expect.poll(() => manager.receipt('p1', 'op-1')?.state, { timeout: 10_000 }).toBe('completed');
  });

  it('keeps saying the conversation is missing when it had turns, rather than starting another', async () => {
    const { manager, store, directory } = harness();
    const turn = { after: 'op-0', stopReason: 'end_turn', startedAt: '2026-11-25T00:00:00.000Z', endedAt: '2026-11-25T00:00:01.000Z' };
    store.add('p1', { ...newTab(directory), acpSessionId: 'deleted', turnTimes: { sessionId: 'deleted', turns: [turn] } });
    await expect(manager.ensure('p1')).rejects.toThrow(/Resource not found/);
    expect(manager.view('p1')).toMatchObject({ status: 'stopped', problem: { action: 'restart' } });
    expect(store.state('p1')?.acpSessionId).toBe('deleted');
  });

  it('forgets the tool calls of an agent that exited mid-call in a turn of its own, so the next agent\'s silent turn of its own still stalls', { timeout: 30_000 }, async () => {
    const { manager, store, directory } = harness(new MemoryStore(), { SCRIPTED_AGENT_OWN_TURN_AFTER_LOAD: '1' });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-call', text: 'own-call' });
    await expect.poll(() => manager.receipt('p1', 'op-call')?.state, { timeout: 10_000 }).toBe('completed');
    // The agent dies while a turn of its own runs a tool call: neither ever reports an end.
    await expect.poll(() => manager.isMidTurn('p1', Date.now() + 60 * 60_000), { timeout: 10_000 }).toBe(true);
    const [pid] = manager.getSessionPids().get('pane-1') ?? [];
    process.kill(pid, 'SIGKILL');
    await expect.poll(() => manager.view('p1').status, { timeout: 10_000 }).toBe('stopped');
    // Started again without a Restart's release; the reloaded agent works on by itself, silently.
    await manager.ensure('p1');
    await expect.poll(() => manager.view('p1').status, { timeout: 10_000 }).toBe('working');
    expect(manager.isMidTurn('p1')).toBe(true);
    expect(manager.isMidTurn('p1', Date.now() + 5 * 60_000 + 1)).toBe(false);
    await manager.cancel('p1');
  });

  it('starts on first view, sends a message and ends idle, with viewers able to follow by events alone', async () => {
    const { manager, store, directory, events } = harness();
    store.add('p1', newTab(directory));
    const first = manager.view('p1');
    expect(first.status).toBe('starting');
    await manager.ensure('p1');
    const viewer = manager.view('p1').transcript!;
    const receipt = manager.send('p1', { operationId: 'op-1', text: 'hello' });
    expect(receipt.state).toBe('accepted');
    await expect.poll(() => manager.receipt('p1', 'op-1')?.state).toBe('completed');
    const view = manager.view('p1');
    expect(view.status).toBe('idle');
    expect(replyText(view)).toBe('You said: hello');
    const followed = events().filter(event => event.generation === viewer.generation).reduce((current, event) => applyChatTabEvent(current, event).transcript, viewer);
    expect(followed.messages).toEqual(view.transcript!.messages);
  });

  it('says, as the turn ends, whether it ended with text the person can read, whatever started it (T-117 D-1)', { timeout: 30_000 }, async () => {
    const statuses: Array<PanelAgentStatusEvent & { turnText?: string }> = [];
    const send = vi.fn();
    const { manager, store, directory } = harness(new MemoryStore(), {}, undefined, { onStatus: event => statuses.push(event), send });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    const endOf = async (operationId: string, text: string) => {
      const before = statuses.length;
      manager.send('p1', { operationId, text });
      await expect.poll(() => manager.receipt('p1', operationId)?.state).toBe('completed');
      await expect.poll(() => statuses.slice(before).some(event => event.state === 'idle')).toBe(true);
      return statuses.slice(before).find(event => event.state === 'idle');
    };

    // A Pane line starts the turn; the agent answers in words.
    expect((await endOf('op-1', '[From Pane, Workers] T-12 reported ready'))?.turnEndedWithText).toBe(true);
    // A watcher wake answered with tool calls only.
    const quiet = await endOf('op-2', 'quiet');
    expect(quiet?.turnEndedWithText).toBe(false);
    expect(quiet?.turnText).toBeUndefined();
    // Progress text before a tool call is not how the turn ended.
    expect((await endOf('op-3', 'progress'))?.turnEndedWithText).toBe(false);
    // The next reply in words counts again, though the turn marker rows sit between them.
    const worded = await endOf('op-4', 'hello');
    expect(worded?.turnEndedWithText).toBe(true);
    // The host gets the text; the status every client gets does not carry it.
    expect(worded?.turnText).toBe('You said: hello');
    const sent = send.mock.calls.filter(([channel]) => channel === 'panel:agentStatus').map(([, event]) => event);
    expect(sent.length).toBeGreaterThan(0);
    for (const event of sent) expect(event).not.toHaveProperty('turnText');
  });

  it('marks a reply that Stop or a crash cut off, and not the next whole one', { timeout: 30_000 }, async () => {
    const statuses: Array<PanelAgentStatusEvent & { turnText?: string; turnCutOff?: boolean }> = [];
    const { manager, store, directory } = harness(new MemoryStore(), {}, undefined, { onStatus: event => statuses.push(event) });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    // Starting the agent reads as working, then idle, and is no finished turn (#1028).
    expect(statuses.map(event => [event.state, event.workedVisibly])).toEqual([['working', undefined], ['idle', false]]);
    statuses.length = 0;
    const ended = () => statuses.filter(event => event.turnEndedWithText !== undefined);
    manager.send('p1', { operationId: 'op-1', text: 'slow' });
    await expect.poll(() => replyText(manager.view('p1'))).toContain('.');
    await manager.cancel('p1');
    await expect.poll(() => ended().length).toBe(1);
    expect(ended()[0]).toMatchObject({ turnEndedWithText: true, turnCutOff: true });
    manager.send('p1', { operationId: 'op-2', text: 'hello' });
    await expect.poll(() => ended().length).toBe(2);
    expect(ended()[1]).toMatchObject({ turnEndedWithText: true, turnCutOff: false, turnText: 'You said: hello', workedVisibly: true });
    manager.send('p1', { operationId: 'op-3', text: 'crash' });
    await expect.poll(() => manager.receipt('p1', 'op-3')?.state).toBe('failed');
    expect(ended().slice(2).filter(event => event.turnEndedWithText && !event.turnCutOff)).toEqual([]);
    // Started again, the agent goes idle without finishing the turn it died in.
    statuses.length = 0;
    await manager.ensure('p1');
    await expect.poll(() => statuses.at(-1)?.state).toBe('idle');
    expect(statuses.filter(event => event.workedVisibly)).toEqual([]);
  });

  it('passes a picked Session reference to the agent alongside the visible message', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    const typed = 'Summarize @Omni Chat + MMS';
    manager.send('p1', { operationId: 'plain-mention', text: typed });
    await expect.poll(() => manager.receipt('p1', 'plain-mention')?.state).toBe('completed');
    const before = replyText(manager.view('p1'));
    expect(before).toBe(`You said: ${typed}`);

    const text = sessionMentionPrompt(typed, [{
      id: 'omni', name: 'Omni Chat + MMS', machine: { id: 'local', name: 'This computer' },
      orchestrator: { agent: 'claude', panelId: 'omni-chat' },
    }], 'local');
    manager.send('p1', { operationId: 'mention', text });
    await expect.poll(() => manager.receipt('p1', 'mention')?.state).toBe('completed');
    const received = replyText(manager.view('p1')).slice(before.length + 1);
    expect(received).toBe(`You said: ${typed}\n\nPane Session references:\n[{"id":"omni","name":"Omni Chat + MMS","machine":{"id":"local","name":"This computer"},"orchestrator":{"agent":"claude","panelId":"omni-chat"},"read":"runpane sessions get --session 'omni' --json","message":"runpane agents send --session 'omni' --text '<message>' --yes"}]`);
    if (process.env.PANE_VERIFY_DIR) {
      writeFileSync(path.join(process.env.PANE_VERIFY_DIR, 'scripted-agent-receipt.json'), JSON.stringify({ before, after: received }));
    }
  });

  it('tells viewers when it has finished starting, so they fetch the replayed history', async () => {
    const { manager, store, directory, states } = harness();
    store.add('p1', newTab(directory));
    expect(manager.view('p1').transcript).toBeUndefined();
    await manager.ensure('p1');
    expect(states().at(-1)?.status).toBe('idle');
  });

  it('queues a message sent while the agent works and sends it next', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'permission' });
    await expect.poll(() => manager.view('p1').permissions.length).toBe(1);
    manager.send('p1', { operationId: 'op-2', text: 'second' });
    expect(manager.view('p1').queue.map(item => item.text)).toEqual(['second']);
    expect(manager.view('p1').status).toBe('blocked');
    const [permission] = manager.view('p1').permissions;
    manager.answerPermission('p1', permission.id, 'allow');
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state).toBe('completed');
    expect(replyText(manager.view('p1'))).toBe('Permission: allow|You said: second');
    expect(manager.view('p1').queue).toEqual([]);
  });

  it('keeps a message sent during the agent\'s own turn below everything that turn did (D-193)', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'background' });
    await expect.poll(() => manager.receipt('p1', 'op-1')?.state).toBe('completed');
    // The prompt has ended, but the agent is still at work on its own.
    await expect.poll(() => manager.view('p1').transcript?.messages.some(message => message.parts.some(part => part.type === 'tool' && part.title === 'Own step 1'))).toBe(true);
    expect(manager.view('p1').status).toBe('working');
    manager.send('p1', { operationId: 'op-2', text: 'second' });
    expect(manager.view('p1').queue.map(item => item.text)).toEqual(['second']);
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state, { timeout: 5000 }).toBe('completed');
    const order = manager.view('p1').transcript!.messages.flatMap(message => message.parts.flatMap(part => part.type === 'tool' ? [part.title] : message.role === 'user' && part.type === 'text' ? [part.text] : []));
    expect(order).toEqual(['background', 'Own step 1', 'Own step 2', 'Own step 3', 'second', 'Read README.md']);
    // The rows are not unknown updates, and the agent's turn is timed like any other.
    const contents = manager.view('p1').transcript!.messages.flatMap(message => message.parts.flatMap(part => part.type === 'content' ? [part.content] : []));
    expect(contents.filter(content => JSON.stringify(content).includes('async_task'))).toEqual([]);
    expect(contents.filter(content => JSON.stringify(content).includes('pane_turn'))).toHaveLength(3);
  });

  it('Stop ends the agent\'s own turn and then sends what waited for it', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'background' });
    await expect.poll(() => manager.view('p1').transcript?.messages.some(message => message.parts.some(part => part.type === 'tool' && part.title === 'Own step 1'))).toBe(true);
    await expect.poll(() => manager.receipt('p1', 'op-1')?.state).toBe('completed');
    manager.send('p1', { operationId: 'op-2', text: 'second' });
    await manager.cancel('p1');
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state, { timeout: 5000 }).toBe('completed');
    expect(replyText(manager.view('p1'))).toContain('You said: second');
    const turnEnds = manager.view('p1').transcript!.messages.flatMap(message => message.parts.flatMap(part => part.type === 'content' && JSON.stringify(part.content).includes('pane_turn') ? [JSON.parse(JSON.stringify(part.content)).stopReason] : []));
    expect(turnEnds).toEqual(['end_turn', 'cancelled', 'end_turn']);
  });

  it('comes back after Pane quits with its history, marks the interrupted turn and continues the same conversation', async () => {
    const store = new MemoryStore();
    const directory = mkdtempSync(path.join(tmpdir(), 'pane-chat-manager-'));
    const before = harness(store, {}, directory);
    store.add('idle', newTab(directory));
    store.add('busy', newTab(directory));
    await before.manager.ensure('idle');
    await before.manager.ensure('busy');
    before.manager.send('idle', { operationId: 'a', text: 'first' });
    await expect.poll(() => before.manager.receipt('idle', 'a')?.state).toBe('completed');
    before.manager.send('busy', { operationId: 'b', text: 'slow' });
    await expect.poll(() => before.manager.view('busy').status).toBe('working');
    const busySession = store.state('busy')?.acpSessionId;
    expect(busySession).toBeTruthy();
    await before.manager.stopAll();

    const after = harness(store, {}, directory);
    expect(after.manager.view('idle').status).not.toBe('stopped');
    await after.manager.ensure('idle');
    await after.manager.ensure('busy');
    expect(replyText(after.manager.view('idle'))).toBe('You said: first');
    const busy = after.manager.view('busy');
    expect(busy.status).toBe('idle');
    expect(busy.problem).toBeUndefined();
    const busyEnds = busy.transcript!.messages.flatMap(message => message.parts.flatMap(part => part.type === 'content' && JSON.stringify(part.content).includes('pane_turn') ? [JSON.parse(JSON.stringify(part.content)).stopReason] : []));
    expect(busyEnds.at(-1)).toBe('interrupted');
    expect(busy.notice).toBeUndefined();
    expect(after.manager.receipt('busy', 'b')?.state).toBe('failed');
    after.manager.send('busy', { operationId: 'c', text: 'next' });
    await expect.poll(() => after.manager.receipt('busy', 'c')?.state).toBe('completed');
    expect(store.state('busy')?.acpSessionId).toBe(busySession);
    expect(replyText(after.manager.view('busy'))).toContain('You said: next');
  });

  it('fails an interrupted delivery and drains the next message before the old prompt settles', async () => {
    let finish!: () => void;
    const exits = vi.spyOn(ChatTabRuntime.prototype, 'exitsWithin').mockImplementation(() =>
      new Promise(resolve => { finish = () => resolve(true); }));
    cleanup.push(() => { exits.mockRestore(); });
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'crash' });
    manager.send('p1', { operationId: 'b', text: 'next' });
    await expect.poll(() => manager.view('p1').status).toBe('stopped');
    expect(manager.receipt('p1', 'a')?.state).toBe('failed');
    await manager.restart('p1');
    await expect.poll(() => manager.receipt('p1', 'b')?.state).toBe('completed');
    finish();
    await new Promise(resolve => setImmediate(resolve));
    expect(manager.view('p1').status).toBe('idle');
    expect(replyText(manager.view('p1'))).toContain('You said: next');
  });

  it('ignores updates from a closed tab even when they would spill to disk', async () => {
    const Runtime = ChatTabRuntime;
    let update!: runtimeModule.ChatTabRuntimeOptions['onUpdate'];
    const create = vi.spyOn(runtimeModule, 'ChatTabRuntime').mockImplementation(options => {
      update = options.onUpdate;
      return new Runtime(options);
    });
    cleanup.push(() => { create.mockRestore(); });
    const { manager, store, directory } = harness(undefined, {}, undefined, { windowMessages: 1 });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    const append = (messageId: string) => update({ sessionUpdate: 'user_message_chunk', messageId, content: { type: 'text', text: messageId } });
    append('one');
    append('two');
    const files = () => readdirSync(path.join(directory, 'spool'), { recursive: true }).filter(file => String(file).endsWith('transcript.jsonl'));
    expect(files()).toHaveLength(1);
    await manager.close('p1', async () => store.remove('p1'));
    append('late');
    expect(files()).toEqual([]);
  });

  it('shows a stopped state with Restart when the agent dies, and Restart resumes the conversation', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    const sessionId = store.state('p1')?.acpSessionId;
    manager.send('p1', { operationId: 'b', text: 'crash' });
    await expect.poll(() => manager.view('p1').status).toBe('stopped');
    expect(manager.view('p1').problem).toMatchObject({ code: 'exited', action: 'restart' });
    // A stopped tab never restarts itself, however often it is viewed.
    manager.view('p1'); manager.view('p1');
    expect(manager.isRunning('p1')).toBe(false);
    expect(() => manager.send('p1', { operationId: 'c', text: 'hi' })).toThrow(expect.objectContaining({ code: 'CHAT_STOPPED' }));
    await manager.restart('p1');
    expect(manager.view('p1').status).toBe('idle');
    expect(store.state('p1')?.acpSessionId).toBe(sessionId);
    expect(replyText(manager.view('p1'))).toContain('You said: hello');
  });

  it('gives an agent with no full-access mode a Full access setting that answers approvals with allow once (D-16)', async () => {
    const { manager, store, directory } = harness();
    // OpenCode's config names no full-access switch, so Pane answers for it.
    store.add('p1', { agent: 'opencode', launch: { kind: 'agent' }, cwd: directory, status: 'starting' });
    await manager.ensure('p1');
    expect(manager.view('p1').controls.find(control => control.id === CHAT_FULL_ACCESS_CONTROL)).toMatchObject({ name: 'Full access', currentValue: 'off' });
    await manager.configure('p1', CHAT_FULL_ACCESS_CONTROL, 'on');
    expect(store.state('p1')?.launch).toEqual({ kind: 'agent', fullAccess: true });
    manager.send('p1', { operationId: 'op-1', text: 'permission' });
    await expect.poll(() => manager.receipt('p1', 'op-1')?.state).toBe('completed');
    const view = manager.view('p1');
    // The scripted agent's allow-once option is "allow"; its allow-always option is "always".
    expect(replyText(view)).toBe('Permission: allow');
    const step = view.transcript?.messages.flatMap(message => message.parts).find(part => part.type === 'tool');
    expect(step).toMatchObject({ status: 'completed', approvedBy: 'pane' });
    await manager.configure('p1', CHAT_FULL_ACCESS_CONTROL, 'off');
    manager.send('p1', { operationId: 'op-2', text: 'permission' });
    await expect.poll(() => manager.view('p1').permissions.length).toBe(1);
    manager.answerPermission('p1', manager.view('p1').permissions[0].id, 'allow');
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state).toBe('completed');
    const tools = manager.view('p1').transcript?.messages.flatMap(message => message.parts).filter(part => part.type === 'tool');
    expect(tools?.at(-1)).toMatchObject({ status: 'completed', approvedBy: 'you' });
  });

  it('offers no Full access setting for an agent whose full access is its own permission mode', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    expect(manager.view('p1').controls.map(control => control.id)).not.toContain(CHAT_FULL_ACCESS_CONTROL);
    await expect(manager.configure('p1', CHAT_FULL_ACCESS_CONTROL, 'on')).rejects.toMatchObject({ code: 'CHAT_CONFIG_UNSUPPORTED' });
  });

  it('starts a tab created with full access with it on before the opening message is sent (#1828)', async () => {
    const { manager, store, directory, launcher } = harness();
    const resolve = launcher.resolve;
    // What the real launcher resolves for an agent launch with fullAccess and no switch of its own (launchResolve.test).
    launcher.resolve = async (...args) => ({ ...await resolve(...args), approveOnce: true });
    store.add('p1', { agent: 'opencode', launch: { kind: 'agent', fullAccess: true }, cwd: directory, status: 'starting', initialInput: 'permission' });
    await manager.ensure('p1');
    await expect.poll(() => manager.receipt('p1', 'initial:p1')?.state).toBe('completed');
    // The opening message's own approval was answered by Pane: full access was on when it went out.
    expect(replyText(manager.view('p1'))).toBe('Permission: allow');
    expect(manager.view('p1').permissions).toEqual([]);
    expect(manager.composerSettings('p1')).toMatchObject({ fullAccess: true, mode: 'default', model: 'default' });
  });

  it('starts without full access where the agent\'s settings forbid it, says so, and still sends the opening message (#1658)', async () => {
    const { manager, store, directory, launcher } = harness(undefined, { SCRIPTED_AGENT_NO_BYPASS: '1' });
    const resolve = launcher.resolve;
    // A tab saved before full access was its own field.
    launcher.resolve = async (...args) => ({ ...await resolve(...args), mode: 'bypassPermissions' });
    store.add('p1', { ...newTab(directory), launch: { kind: 'agent', mode: 'bypassPermissions' } });
    await manager.ensure('p1');
    expect(manager.view('p1')).toMatchObject({ status: 'idle', notice: expect.stringMatching(/doesn't allow full access on this computer, so this chat started in its "[^"]+" mode\.$/) });
    expect(manager.composerSettings('p1')).toMatchObject({ fullAccess: false, mode: 'default' });

    store.add('p2', { ...newTab(directory), launch: { kind: 'agent', fullAccess: true }, initialInput: 'permission' });
    await manager.ensure('p2');
    // The agent asks the person, as it does without full access.
    await expect.poll(() => manager.view('p2').permissions.length).toBe(1);

    // Nobody typed the opening message, so the end of its turn leaves the notice up; the next one ends it.
    store.add('p3', { ...newTab(directory), launch: { kind: 'agent', fullAccess: true }, initialInput: 'hello' });
    await manager.ensure('p3');
    await expect.poll(() => store.state('p3')?.receipts?.[0]?.state).toBe('completed');
    expect(manager.view('p3').notice).toContain('doesn\'t allow full access');
    manager.send('p3', { operationId: 'typed', text: 'thanks' });
    await expect.poll(() => store.state('p3')?.receipts?.at(-1)).toMatchObject({ operationId: 'typed', state: 'completed' });
    expect(manager.view('p3').notice).toBeUndefined();
  });

  it('stays stopped when the agent refuses any other mode, which may be the stricter one (#1658)', async () => {
    const { manager, store, directory, launcher } = harness(undefined, { SCRIPTED_AGENT_REFUSE_MODES: '1' });
    const resolve = launcher.resolve;
    launcher.resolve = async (...args) => ({ ...await resolve(...args), mode: 'plan' });
    store.add('p1', { ...newTab(directory), launch: { kind: 'agent', mode: 'plan' }, initialInput: 'hello' });
    await expect(manager.ensure('p1')).rejects.toMatchObject({ code: 'CHAT_MODE_UNAVAILABLE' });
    expect(manager.view('p1', 0, false).status).toBe('stopped');
    expect(store.state('p1')?.initialInputSentAt).toBeUndefined();
  });

  it('changes a full-access Codex session to human review before the opening tool call', async () => {
    const { manager, store, directory } = harness(undefined, { SCRIPTED_AGENT_INITIAL_MODE: 'agent-full-access' });
    store.add('p1', { ...newTab(directory), agent: 'codex', initialInput: 'permission', initialChoices: { mode: 'workspace-write' } });
    await manager.ensure('p1');
    await expect.poll(() => manager.view('p1').permissions.length).toBe(1);
    expect(manager.composerSettings('p1')).toMatchObject({ fullAccess: false, mode: 'workspace-write' });
  });

  it('sets the settings a tab was created with before its opening message, by value or shown name (#1828)', async () => {
    const { manager, store, directory, sent } = harness();
    store.add('p1', { ...newTab(directory), initialInput: 'hello', initialChoices: { model: 'Fast', mode: 'plan' } });
    await manager.ensure('p1');
    // Saved like a composer change, so a restart keeps them; asked for once.
    expect(store.state('p1')).toMatchObject({ settings: { model: 'fast', mode: 'plan' }, initialInputSentAt: expect.any(String) });
    expect(store.state('p1')?.initialChoices).toBeUndefined();
    expect(manager.composerSettings('p1')).toEqual({ fullAccess: false, mode: 'plan', model: 'fast' });
    // The first view that showed the tab started already had them: the message went out after.
    const started = sent.flatMap(entry => entry.channel === 'chat-tab:view' && 'status' in entry.payload && entry.payload.status !== 'starting' && 'controls' in entry.payload ? [entry.payload] : [])[0];
    expect(started?.controls.find(control => control.id === 'model')?.currentValue).toBe('fast');
    await expect.poll(() => manager.receipt('p1', 'initial:p1')?.state).toBe('completed');
  });

  it('lists the model and effort each agent offers from its newest tab, and nothing for an agent with none', async () => {
    const { manager, store, directory } = harness();
    expect(manager.agentChoices()).toEqual({});
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    await manager.configure('p1', 'model', 'fast');
    // The scripted agent offers Default and Fast, and no effort.
    expect(manager.agentChoices()).toEqual({ claude: { model: expect.objectContaining({ id: 'model', options: [{ value: 'default', name: 'Default' }, { value: 'fast', name: 'Fast' }] }) } });
    expect(manager.agentChoices()).not.toHaveProperty('codex');
  });

  it('still lists them after Pane restarts, before any chat is opened', { timeout: 30_000 }, async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => readdirSync(path.join(directory, 'spool'), { recursive: true }).some(file => String(file).endsWith('recent.json')), { timeout: 10_000 }).toBe(true);
    await manager.stopAll();
    const restarted = harness(store, {}, directory, { savedTabs: () => ['gone', 'p1'] }).manager;
    expect(restarted.agentChoices().claude?.model?.options.map(option => option.value)).toEqual(['default', 'fast']);
    expect(restarted.isRunning('p1')).toBe(false);
  });

  it('stops a tab created with a setting its agent does not offer, with the opening message unsent (#1828)', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', { ...newTab(directory), initialInput: 'hello', initialChoices: { model: 'opus-9' } });
    await expect(manager.ensure('p1')).rejects.toMatchObject({ code: 'CHAT_SETTING_UNAVAILABLE', next: expect.stringContaining('default, fast') });
    expect(manager.view('p1', 0, false)).toMatchObject({ status: 'stopped', problem: { message: expect.stringContaining('offers no model "opus-9"') } });
    expect(store.state('p1')?.initialInputSentAt).toBeUndefined();
    expect(manager.receipt('p1', 'initial:p1')).toBeUndefined();
    // An effort the agent has no setting for is refused the same way.
    store.add('p2', { ...newTab(directory), initialInput: 'hello', initialChoices: { effort: 'high' } });
    await expect(manager.ensure('p2')).rejects.toMatchObject({ code: 'CHAT_SETTING_UNAVAILABLE', next: expect.stringContaining('without --effort') });
    expect(store.state('p2')?.initialInputSentAt).toBeUndefined();
  });

  it('reports full access from the mode the agent is in, and from the saved launch while the tab is stopped (#1828)', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    expect(manager.composerSettings('p1').fullAccess).toBe(false);
    await manager.configure('p1', 'mode', 'bypassPermissions');
    expect(manager.composerSettings('p1')).toMatchObject({ fullAccess: true, mode: 'bypassPermissions' });
    store.add('p2', { agent: 'opencode', launch: { kind: 'agent', fullAccess: true }, cwd: directory, status: 'stopped' });
    // `panels list` reads this for every chat tab: one not opened this run is not loaded (its saved view is not looked up).
    const stateReads = vi.spyOn(store, 'state');
    expect(manager.composerSettings('p2')).toEqual({ fullAccess: true });
    expect(stateReads).toHaveBeenCalledTimes(1);
  });

  it('sends older clients the views of only the agents their decoder accepts (review F-1)', async () => {
    const { manager, store, directory, sent } = harness();
    store.add('claude-tab', newTab(directory));
    store.add('opencode-tab', { agent: 'opencode', launch: { kind: 'agent' }, cwd: directory, status: 'starting' });
    await manager.ensure('claude-tab');
    await manager.ensure('opencode-tab');
    // SAFETY: chat-tab:view and chat-tab:state carry ChatTabViews.
    const panels = (channel: string) => new Set(sent.filter(entry => entry.channel === channel).map(entry => (entry.payload as ChatTabView).panelId));
    expect(panels('chat-tab:view')).toEqual(new Set(['claude-tab', 'opencode-tab']));
    expect(panels('chat-tab:state')).toEqual(new Set(['claude-tab']));
  });

  it('explains a signed-out agent and does not retry by itself', async () => {
    const { manager, store, directory, sent } = harness(new MemoryStore(), { SCRIPTED_AGENT_SIGNED_OUT: '1' });
    store.add('p1', newTab(directory));
    await expect(manager.ensure('p1')).rejects.toBeDefined();
    const view = manager.view('p1');
    // The sidebar tells this from a question by the reason, live and in the snapshot a new window reads.
    expect(sent.filter(entry => entry.channel === 'panel:agentStatus').at(-1)?.payload).toMatchObject({ state: 'blocked', couldNotStart: view.problem?.message });
    expect(manager.startProblem('p1')).toBe(view.problem?.message);
    expect(view.status).toBe('stopped');
    expect(view.problem).toMatchObject({ code: 'signed-out', action: 'sign-in' });
    expect(view.problem?.next).toMatch(/claude auth login/);
    expect(manager.isRunning('p1')).toBe(false);
  });

  it('offers no sign-in tab for an added account, whether it is refused before the start or by the agent', async () => {
    const agent = harness(new MemoryStore(), { SCRIPTED_AGENT_SIGNED_OUT: '1' });
    const resolve = agent.launcher.resolve;
    agent.launcher.resolve = async (...input) => ({ ...await resolve(...input), addedAccount: true });
    const refused = harness();
    refused.launcher.resolve = async () => { throw new PaneError('ACCOUNT_SIGNED_OUT', 'The account isn\'t signed in.', 'Sign in.'); };
    for (const { manager, store, directory } of [agent, refused]) {
      store.add('p1', newTab(directory));
      await expect(manager.ensure('p1')).rejects.toBeDefined();
      const problem = manager.view('p1').problem;
      expect(problem).toMatchObject({ code: 'signed-out', next: expect.stringContaining('Settings > Accounts') });
      expect(problem?.action).toBeUndefined();
    }
  });

  it('turns a missing agent into the not-installed state', async () => {
    const store = new MemoryStore();
    const directory = mkdtempSync(path.join(tmpdir(), 'pane-chat-manager-'));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const manager = new ChatTabManager({
      store, send: () => undefined, spoolDirectory: directory,
      launcher: { resolve: async () => { throw new PaneError('CHAT_AGENT_NOT_INSTALLED', 'Claude Code is not installed on this machine.', 'Install Claude Code, then press Restart.'); } },
    });
    store.add('p1', newTab(directory));
    await expect(manager.ensure('p1')).rejects.toBeDefined();
    expect(manager.view('p1').problem).toMatchObject({ code: 'not-installed', action: 'install' });
  });

  // #1236 checks the installed CLI against the bundled adapter instead of downloading one.
  it.each([
    ['CHAT_AGENT_OUTDATED', 'Claude Code 2.0.1 at /usr/local/bin/claude is older than 2.1.316, the oldest version chat supports.', { code: 'not-installed', action: 'install' }],
    ['CHAT_ADAPTER_MISSING', 'This Pane build is missing its bundled Claude Code chat adapter.', { code: 'adapter-setup' }],
  ])('turns %s into a stopped state with its next step', async (code, message, problem) => {
    const store = new MemoryStore();
    const directory = mkdtempSync(path.join(tmpdir(), 'pane-chat-manager-'));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const manager = new ChatTabManager({
      store, send: () => undefined, spoolDirectory: directory,
      launcher: { resolve: async () => { throw new PaneError(code, message, 'The next step.'); } },
    });
    store.add('p1', newTab(directory));
    await expect(manager.ensure('p1')).rejects.toBeDefined();
    expect(manager.view('p1').problem).toMatchObject({ ...problem, message, next: 'The next step.' });
  });

  // T-110 (D-3): a Session's lead offers Reload profile when Agent Farm refuses its snapshot; another tab can't reload.
  it.each(['CHAT_PROFILE_SNAPSHOT_UNREADABLE', 'CHAT_PROFILE_SNAPSHOT_FAILED'])('offers Reload profile on a Session\'s own tab for %s, and points another tab to its lead', async code => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pane-chat-manager-'));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const refused = new PaneError(code, 'Agent Farm can\'t start greenfield/orchestrator from its snapshot: Snapshot /s/.agent-farm/snapshots/d1 is missing.', 'Press Reload profile to take a new snapshot.');
    const run = async (state: Partial<ChatPanelState>) => {
      const store = new MemoryStore();
      const manager = new ChatTabManager({ store, send: () => undefined, spoolDirectory: directory, launcher: { resolve: async () => { throw refused; } } });
      store.add('p1', { ...newTab(directory), ...state });
      await expect(manager.ensure('p1')).rejects.toBeDefined();
      return manager.view('p1').problem;
    };
    expect(await run({ orchestrationSessionId: 's1' })).toMatchObject({ code: 'failed', action: 'reload-profile', message: refused.message, next: expect.stringContaining('Reload profile and restart takes a new snapshot') });
    const worker = await run({});
    expect(worker).toMatchObject({ code: 'failed', message: refused.message, next: expect.stringContaining('from its lead') });
    expect(worker?.action).toBeUndefined();
  });

  it('saves no environment or secret in the tab\'s state', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', { ...newTab(directory), initialInput: 'env PANE_TEST_TOKEN' });
    await manager.ensure('p1');
    await expect.poll(() => manager.receipt('p1', 'initial:p1')?.state).toBe('completed');
    expect(replyText(manager.view('p1'))).toContain('secret-token-value');
    expect(store.saved.get('p1')).not.toContain('secret-token-value');
    expect(Object.keys(store.state('p1')!)).not.toContain('env');
  });

  it('keeps a signed-out state visible to viewers when sign-in expires mid-conversation', async () => {
    const { manager, store, directory, states } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    const generation = manager.view('p1').generation;
    manager.send('p1', { operationId: 'op-1', text: 'signout' });
    await expect.poll(() => states().at(-1)?.problem?.code).toBe('signed-out');
    // A viewer drops any state older than the newest it saw; the stopped state must not look older.
    expect(states().at(-1)).toMatchObject({ status: 'stopped', generation });
    expect(manager.view('p1').generation).toBe(generation);
    await manager.restart('p1');
    expect(manager.view('p1').generation).toBeGreaterThan(generation);
  });

  it('sends a large opening message and only then marks it sent', async () => {
    const { manager, store, directory } = harness(new CeilingStore());
    const opening = `hello ${'x'.repeat(150 * 1024)}`;
    store.add('p1', { ...newTab(directory), initialInput: opening });
    await manager.ensure('p1');
    expect(manager.receipt('p1', 'initial:p1')?.state).toBeDefined();
    expect(store.state('p1')?.initialInputSentAt).toBeDefined();
    // Delivered from the saved copy: the agent got the whole message, not the queue's preview.
    await expect.poll(() => manager.view('p1').transcript?.messages.find(message => message.role === 'user')?.parts[0]).toEqual({ type: 'text', text: opening });
    await manager.cancel('p1').catch(() => undefined);
  });

  it('shows the opening message while waiting for a frozen launch, ahead of any follow-up', async () => {
    let finish!: (folder: string) => void;
    const copy = new Promise<string>(resolve => { finish = resolve; });
    const { manager, store, directory, launcher } = harness(undefined, {}, undefined, { initialSnapshot: () => copy });
    const resolve = vi.spyOn(launcher, 'resolve');
    store.add('p1', { ...newTab(directory), launch: { kind: 'profile', profile: 'pane/claude' },
      pendingSnapshotSessionId: 's1', initialInput: newSessionFirstMessagePrompt('First') });
    const starting = manager.ensure('p1');
    expect(manager.view('p1')).toMatchObject({ status: 'starting', openingMessage: 'First' });
    manager.send('p1', { operationId: 'follow-up', text: 'Second' });
    expect(resolve).not.toHaveBeenCalled();
    finish('/frozen');
    await starting;
    expect(resolve).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      agentFarmSnapshot: '/frozen', launch: { kind: 'profile', profile: 'pane/claude', snapshot: '/frozen' },
    }));
    await expect.poll(() => userTexts(manager.view('p1'))).toEqual(['First', 'Second']);
    expect(manager.view('p1').openingMessage).toBeUndefined();
  });

  it('ignores a snapshot failure after the Session closed', async () => {
    let fail!: (reason: Error) => void;
    const copy = new Promise<string>((_, reject) => { fail = reject; });
    const { manager, store, directory, launcher } = harness(undefined, {}, undefined, { initialSnapshot: () => copy, stopTimeoutMs: 1 });
    const resolve = vi.spyOn(launcher, 'resolve');
    store.add('p1', { ...newTab(directory), pendingSnapshotSessionId: 's1' });
    const starting = manager.ensure('p1');
    await manager.stopSession('pane-1', async () => store.remove('p1'));
    fail(new Error('Session folder removed'));
    await starting;
    expect(resolve).not.toHaveBeenCalled();
    expect(store.state('p1')).toBeUndefined();
  });

  it('sends a New Session first message as only what the person typed, so their bubble shows just that (T-118)', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', { ...newTab(directory), initialInput: newSessionFirstMessagePrompt('How are you doing?') });
    await manager.ensure('p1');
    await expect.poll(() => manager.view('p1').transcript?.messages.find(message => message.role === 'user')?.parts[0]).toEqual({ type: 'text', text: 'How are you doing?' });
    // The saved prompt keeps Pane's marker, so a relaunch still never sends it twice.
    expect(store.state('p1')?.initialInput).toBe(newSessionFirstMessagePrompt('How are you doing?'));
    expect(store.state('p1')?.initialInputSentAt).toBeDefined();
    await manager.cancel('p1').catch(() => undefined);
  });

  it('shows an opening message that could not be queued and sends it on Restart', async () => {
    const store = new CeilingStore();
    const { manager, directory } = harness(store);
    store.add('p1', { ...newTab(directory), initialInput: 'hello there' });
    store.refuseQueue = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await manager.ensure('p1');
    warn.mockRestore();
    expect(store.state('p1')?.initialInputSentAt).toBeUndefined();
    expect(manager.view('p1').notice).toMatch(/opening message was not sent/);
    store.refuseQueue = false;
    await manager.restart('p1');
    await expect.poll(() => manager.receipt('p1', 'initial:p1')?.state).toBe('completed');
  });

  it('queues an image larger than a panel state row holds', async () => {
    const { manager, store, directory } = harness(new CeilingStore());
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'permission' });
    await expect.poll(() => manager.view('p1').permissions.length).toBe(1);
    const data = Buffer.alloc(1024 * 1024, 7).toString('base64');
    expect(manager.send('p1', { operationId: 'op-2', text: 'look', images: [{ mimeType: 'image/png', data }] }).state).toBe('accepted');
    expect(manager.view('p1').queue).toEqual([expect.objectContaining({ operationId: 'op-2', text: 'look', imageCount: 1, stored: true })]);
    const [permission] = manager.view('p1').permissions;
    manager.answerPermission('p1', permission.id, permission.options[0].optionId);
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state).toBe('completed');
  });

  // A read-only queue folder makes deleting a sent prompt's file fail with EACCES.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('delivers queued prompts even when their saved copies cannot be deleted', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'permission' });
    await expect.poll(() => manager.view('p1').permissions.length).toBe(1);
    manager.send('p1', { operationId: 'op-2', text: 'second' });
    manager.send('p1', { operationId: 'op-3', text: 'third' });
    const queue = path.join(directory, 'spool', createHash('sha256').update('p1').digest('hex').slice(0, 32), 'queue');
    chmodSync(queue, 0o500);
    cleanup.push(() => chmodSync(queue, 0o700));
    const [permission] = manager.view('p1').permissions;
    manager.answerPermission('p1', permission.id, 'allow');
    await expect.poll(() => manager.receipt('p1', 'op-3')?.state).toBe('completed');
    expect(manager.receipt('p1', 'op-2')?.state).toBe('completed');
    expect(replyText(manager.view('p1'))).toBe('Permission: allow|You said: second|You said: third');
    expect(manager.view('p1').queue).toEqual([]);
  });

  it('shows a saved notice once, when the tab finishes starting', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', { ...newTab(directory), notice: 'Switched from a terminal tab.' });
    await manager.ensure('p1');
    expect(manager.view('p1').notice).toBe('Switched from a terminal tab.');
    expect(store.state('p1')?.notice).toBeUndefined();
    await manager.restart('p1');
    expect(manager.view('p1').notice).toBeUndefined();
  });

  it("reports its running agents' process IDs by Pane, so servers they start are listed under that Pane", async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    const pids = manager.getSessionPids();
    expect([...pids.keys()]).toEqual(['pane-1']);
    const [pid] = pids.get('pane-1')!;
    expect(() => process.kill(pid, 0)).not.toThrow();
    await manager.close('p1', async () => { store.remove('p1'); });
    expect(manager.getSessionPids().size).toBe(0);
  });

  it('closes a tab whose agent never answers the load, without waiting for it (review F-10)', async () => {
    const { manager, store, directory } = harness(new MemoryStore(), { SCRIPTED_AGENT_HANG_LOAD: '1' });
    store.add('p1', { ...newTab(directory), acpSessionId: 'never-answers' });
    const starting = manager.ensure('p1').catch(error => error);
    await expect.poll(() => manager.processId('p1')).toBeTruthy();
    const pid = manager.processId('p1')!;
    const started = Date.now();
    await manager.close('p1', async () => { store.remove('p1'); });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(manager.isRunning('p1')).toBe(false);
    await expect.poll(() => { try { process.kill(pid, 0); return true; } catch { return false; } }).toBe(false);
    await starting;
    expect(manager.isRunning('p1')).toBe(false);
  });

  it('quits without waiting for a tab whose agent never answers the load (review F-28)', async () => {
    const { manager, store, directory } = harness(new MemoryStore(), { SCRIPTED_AGENT_HANG_LOAD: '1' });
    store.add('p1', { ...newTab(directory), acpSessionId: 'never-answers' });
    const starting = manager.ensure('p1').catch(error => error);
    await expect.poll(() => manager.processId('p1')).toBeTruthy();
    const pid = manager.processId('p1')!;
    const started = Date.now();
    await manager.stopAll();
    expect(Date.now() - started).toBeLessThan(5000);
    await expect.poll(() => { try { process.kill(pid, 0); return true; } catch { return false; } }).toBe(false);
    await starting;
    expect(manager.isRunning('p1')).toBe(false);
  });

  describe('while a tab closes', () => {
    const CLOSING = { code: 'CHAT_TAB_CLOSING', message: expect.stringContaining('This chat tab is closing'), next: expect.any(String) };
    /** Runs `during` at a fixed point of the close: its agent has ended, and its panel is still there. */
    async function closeWith(kind: 'tab' | 'Pane', during: (tools: ReturnType<typeof harness>) => Promise<void>) {
      const tools = harness();
      tools.store.add('p1', newTab(tools.directory));
      await tools.manager.ensure('p1');
      const remove = () => during(tools);
      const closing = kind === 'tab' ? tools.manager.close('p1', remove) : tools.manager.stopSession('pane-1', remove);
      return { ...tools, closing };
    }

    it.each(['tab', 'Pane'] as const)('a closing %s refuses each send and each start, and says why', async kind => {
      const refusals: unknown[] = [];
      const { manager, store, closing } = await closeWith(kind, async ({ manager, store }) => {
        const before = store.saved.get('p1');
        expect(manager.agentState('p1')).toBe('unknown');
        for (const act of [
          async () => { manager.send('p1', { operationId: 'late', text: 'hello' }); },
          () => manager.ensure('p1'), () => manager.restart('p1'), () => manager.clear('p1'),
        ]) refusals.push(await act().then(() => 'accepted', error => error));
        // A screen that still shows the tab reads it without starting it.
        manager.view('p1');
        expect(manager.isRunning('p1')).toBe(false);
        expect(store.saved.get('p1')).toBe(before);
        store.remove('p1');
      });
      // Refused from the first moment, while the agent is still ending.
      expect(() => manager.send('p1', { operationId: 'early', text: 'hello' })).toThrow(expect.objectContaining(CLOSING));
      await closing;
      expect(refusals).toEqual([CLOSING, CLOSING, CLOSING, CLOSING].map(error => expect.objectContaining(error)));
      expect(store.state('p1')).toBeUndefined();
    });

    it.each(['tab', 'Pane'] as const)('a %s whose removal fails takes messages again, and keeps what was queued', async kind => {
      const idle: string[] = [];
      const { manager, store, directory } = harness(new MemoryStore(), {}, undefined, { onStatus: event => idle.push(event.state) });
      store.add('p1', newTab(directory));
      await manager.ensure('p1');
      manager.send('p1', { operationId: 'op-1', text: 'hold 30' });
      manager.send('p1', { operationId: 'op-2', text: 'queued' });
      const fail = async () => { throw new Error('disk full'); };
      await expect(kind === 'tab' ? manager.close('p1', fail) : manager.stopSession('pane-1', fail)).rejects.toThrow('disk full');
      expect(manager.agentState('p1')).toBe('idle');
      expect(idle.at(-1)).toBe('idle');
      manager.send('p1', { operationId: 'op-3', text: 'again' });
      await expect.poll(() => manager.receipt('p1', 'op-3')?.state).toBe('completed');
      expect(manager.receipt('p1', 'op-2')?.state).toBe('completed');
    });

    it('a close that cuts off a start and then fails does not leave the tab starting', async () => {
      const { manager, store, directory } = harness();
      store.add('p1', newTab(directory));
      const starting = manager.ensure('p1').catch(() => undefined);
      await expect(manager.close('p1', async () => { throw new Error('disk full'); })).rejects.toThrow('disk full');
      await starting;
      expect(manager.agentState('p1')).toBe('idle');
      manager.send('p1', { operationId: 'op-1', text: 'again' });
      await expect.poll(() => manager.receipt('p1', 'op-1')?.state).toBe('completed');
    });

    it('an agent that fails to stop fails the close, and the tab takes messages again', async () => {
      const { manager, store, directory } = harness();
      store.add('p1', newTab(directory));
      await manager.ensure('p1');
      // The process really ends, so it doesn't outlive the test (Windows can't delete its folder while it runs).
      const end = ChatTabRuntime.prototype.stop;
      const stop = vi.spyOn(ChatTabRuntime.prototype, 'stop').mockImplementationOnce(async function (this: ChatTabRuntime) { await end.call(this); throw new Error('will not stop'); });
      const remove = vi.fn(async () => undefined);
      await expect(manager.close('p1', remove)).rejects.toThrow('will not stop');
      stop.mockRestore();
      expect(remove).not.toHaveBeenCalled();
      manager.send('p1', { operationId: 'op-1', text: 'again' });
      await expect.poll(() => manager.receipt('p1', 'op-1')?.state).toBe('completed');
    });

    it('two closes at once: the tab stays closing until both are done', async () => {
      const { manager, store, directory } = harness();
      store.add('p1', newTab(directory));
      await manager.ensure('p1');
      let finish: () => void = () => undefined;
      const removed = new Promise<void>(resolve => { finish = resolve; });
      const second = manager.close('p1', () => removed);
      await expect(manager.close('p1', async () => { throw new Error('disk full'); })).rejects.toThrow('disk full');
      expect(() => manager.send('p1', { operationId: 'op-1', text: 'hello' })).toThrow(expect.objectContaining(CLOSING));
      store.remove('p1');
      finish();
      await second;
    });

    it.each(['restart', 'clear'] as const)('a %s is no close: a message sent while the old agent ends still arrives', async how => {
      const { manager, store, directory } = harness(new MemoryStore(), { SCRIPTED_AGENT_SLOW_CLOSE_MS: '1000' });
      store.add('p1', newTab(directory));
      await manager.ensure('p1');
      const restarted = manager[how]('p1');
      await expect.poll(() => manager.isRunning('p1'), { interval: 5 }).toBe(false);
      manager.send('p1', { operationId: 'op-1', text: 'meanwhile' });
      await restarted;
      await expect.poll(() => manager.receipt('p1', 'op-1')?.state).toBe('completed');
    });

    it('an archived Pane\'s tab refuses each send and each start but can be read, and takes messages again once restored', async () => {
      let archived = false;
      const { manager, store, directory } = harness(new MemoryStore(), {}, undefined, { paneArchived: paneId => archived && paneId === 'pane-1' });
      store.add('p1', newTab(directory));
      await manager.ensure('p1');
      manager.send('p1', { operationId: 'op-1', text: 'hello' });
      await expect.poll(() => manager.receipt('p1', 'op-1')?.state).toBe('completed');
      const ARCHIVED = expect.objectContaining({ code: 'ERR_RUNPANE_PANE_ARCHIVED', next: expect.any(String) });
      const tryAll = async () => {
        const refusals: unknown[] = [];
        for (const act of [
          async () => { manager.send('p1', { operationId: 'op-2', text: 'again' }); },
          () => manager.ensure('p1'), () => manager.restart('p1'), () => manager.clear('p1'),
        ]) refusals.push(await act().then(() => 'accepted', error => error));
        return refusals;
      };
      // Saved as archived while its agent still runs, then with its agent ended.
      archived = true;
      expect(await tryAll()).toEqual([ARCHIVED, ARCHIVED, ARCHIVED, ARCHIVED]);
      expect(userTexts(manager.view('p1'))).toEqual(['hello']);
      await manager.stopSession('pane-1', async () => undefined);
      expect(await tryAll()).toEqual([ARCHIVED, ARCHIVED, ARCHIVED, ARCHIVED]);
      // A screen that opens it still gets the tab, and starts nothing.
      expect(manager.view('p1')).toMatchObject({ panelId: 'p1', status: 'idle' });
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(manager.isRunning('p1')).toBe(false);
      archived = false;
      manager.send('p1', { operationId: 'op-3', text: 'back' });
      await expect.poll(() => manager.receipt('p1', 'op-3')?.state).toBe('completed');
      expect(userTexts(manager.view('p1'))).toEqual(['hello', 'back']);
    });

    it('a restored Pane\'s tab takes messages again after its archive', async () => {
      const { manager, closing } = await closeWith('Pane', async () => undefined);
      await closing;
      // Archiving keeps the tab's record, so Restore brings it back as it was.
      manager.send('p1', { operationId: 'op-1', text: 'hello' });
      await expect.poll(() => manager.receipt('p1', 'op-1')?.state).toBe('completed');
    });
  });

  it('closes a tab whose launch never resolves, after a capped wait', async () => {
    const store = new MemoryStore();
    const directory = mkdtempSync(path.join(tmpdir(), 'pane-chat-manager-'));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const manager = new ChatTabManager({ store, send: () => undefined, spoolDirectory: directory, stopTimeoutMs: 100, launcher: { resolve: () => new Promise(() => undefined) } });
    store.add('p1', newTab(directory));
    void manager.ensure('p1');
    const started = Date.now();
    await manager.close('p1', async () => { store.remove('p1'); });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('closes the tab\'s approval in Notify when the tab is closed (review F-29)', async () => {
    const settled: Array<[string, string]> = [];
    const bridge = new ChatTabNotifyBridge({
      queue: { ask: () => new Promise(() => undefined), withdraw: () => undefined, settle: (id, summary) => settled.push([id, summary]) },
      enabled: () => true, source: () => ({ name: 'pane', agent: 'Claude' }), sendMessage: () => undefined, answerPermission: () => undefined, answerQuestion: () => undefined,
    });
    const { manager, store, directory } = harness(new MemoryStore(), {}, undefined, { onView: view => bridge.observe(view), onClosed: panelId => bridge.forget(panelId) });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'permission' });
    await expect.poll(() => manager.view('p1').permissions.length).toBe(1);
    const [permission] = manager.view('p1').permissions;
    await manager.close('p1', async () => { store.remove('p1'); });
    expect(settled).toEqual([[`chat:p1:${permission.id}`, 'The chat tab closed']]);
  });

  it('stops with Restart when its chat-tabs folder cannot be created (review F-33)', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pane-chat-manager-'));
    // A file where the folder should be: creating anything under it fails.
    writeFileSync(path.join(directory, 'spool'), '');
    const { manager, store } = harness(new MemoryStore(), {}, directory);
    store.add('p1', newTab(directory));
    await expect(manager.ensure('p1')).rejects.toBeDefined();
    expect(manager.view('p1')).toMatchObject({ status: 'stopped', problem: { action: 'restart' } });
  });

  it('closes a tab whose transcript spool cannot be deleted (review F-33)', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    // A folder in the spool file's place cannot be removed as a file, as a file another process holds open on Windows cannot.
    mkdirSync(path.join(directory, 'spool', createHash('sha256').update('p1').digest('hex').slice(0, 32), 'transcript.jsonl'), { recursive: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(manager.close('p1', async () => { store.remove('p1'); })).resolves.toBeUndefined();
    warn.mockRestore();
    expect(manager.isRunning('p1')).toBe(false);
  });

  it('Send now delivers into the running turn of an agent that takes steering, and the turn goes on', { timeout: 30_000 }, async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'turn 3' });
    await expect.poll(() => manager.view('p1').status).toBe('working');
    expect(manager.view('p1').sendNowSteers).toBe(true);
    manager.send('p1', { operationId: 'op-2', text: 'second' });
    manager.send('p1', { operationId: 'op-3', text: 'urgent', now: true });
    // The receipt waits on the agent's answer to the steer, a round trip to its process.
    await expect.poll(() => manager.receipt('p1', 'op-3')?.state, { timeout: 8000 }).toBe('completed');
    expect(manager.view('p1').status).toBe('working');
    expect(manager.view('p1').queue.map(item => item.operationId)).toEqual(['op-2']);
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state, { timeout: 8000 }).toBe('completed');
    expect(userTexts(manager.view('p1'))).toEqual(['turn 3', 'urgent', 'second']);
    expect(JSON.stringify(manager.view('p1').transcript)).toContain('Heard: urgent');
    expect(manager.view('p1').transcript!.messages.filter(message => message.role === 'user').map(message => message.id)).toEqual(['user:op-1', 'steer:op-3', 'user:op-2']);
    expect(turnEnds(manager.view('p1'))).toEqual(['end_turn', 'end_turn']);
  });

  it('sends a skill as its own part, and shows the message as typed, also after a restart', { timeout: 60_000 }, async () => {
    const { manager, store, directory } = harness(new MemoryStore(), { SCRIPTED_AGENT_SKILLS: '1' });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    await expect.poll(() => manager.view('p1').commands).toContainEqual({ name: 'simplify', description: 'The simplify skill', skill: true });
    expect(manager.view('p1').mentions).toEqual({ files: true, skills: true });
    const texts = ['/simplify two', 'First this, then $simplify two', 'Then that: $simplify\ntwo'];
    for (const [index, text] of texts.entries()) {
      manager.send('p1', { operationId: `op-${index}`, text });
      await expect.poll(() => manager.receipt('p1', `op-${index}`)?.state, { timeout: 10_000 }).toBe('completed');
    }
    expect(replyText(manager.view('p1'))).toBe([
      'Parts: ["/simplify two"]', 'Parts: ["First this, then /simplify two","/simplify two"]', 'Parts: ["Then that: /simplify\\ntwo","/simplify two"]',
    ].join('|'));
    expect(userTexts(manager.view('p1'))).toEqual(texts);
    await manager.restart('p1');
    expect(userTexts(manager.view('p1'))).toEqual(texts);
    // Another tab that opens the same conversation shows it as typed too.
    const sessionId = store.state('p1')!.acpSessionId!;
    await manager.close('p1', async () => { store.remove('p1'); });
    store.add('p2', { ...newTab(directory), acpSessionId: sessionId });
    await manager.ensure('p2');
    expect(userTexts(manager.view('p2'))).toEqual(texts);
  });

  it('Send now pressed twice delivers the message once', { timeout: 30_000 }, async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'turn 3' });
    await expect.poll(() => manager.view('p1').status).toBe('working');
    manager.send('p1', { operationId: 'op-2', text: 'urgent' });
    manager.sendNow('p1', 'op-2');
    manager.sendNow('p1', 'op-2');
    await expect.poll(() => manager.receipt('p1', 'op-1')?.state, { timeout: 8000 }).toBe('completed');
    expect(replyText(manager.view('p1')).match(/Heard: urgent/g)).toHaveLength(1);
  });

  it('a message Send now is delivering can be neither taken back nor changed', { timeout: 30_000 }, async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'turn 3' });
    await expect.poll(() => manager.view('p1').status).toBe('working');
    // It stays in the queue until the agent answers, which already has it by then.
    manager.send('p1', { operationId: 'op-2', text: 'urgent', now: true });
    expect(manager.view('p1').queue.map(item => item.operationId)).toEqual(['op-2']);
    expect(() => manager.unqueue('p1', 'op-2')).toThrow('it is being sent to the agent now');
    expect(() => manager.editQueued('p1', 'op-2', 'changed')).toThrow('it is being sent to the agent now');
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state, { timeout: 8000 }).toBe('completed');
    expect(userTexts(manager.view('p1'))).toEqual(['turn 3', 'urgent']);
  });

  it('Send now sends the message as its own turn when the running one had just ended in the agent', { timeout: 30_000 }, async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    const steer = vi.spyOn(ChatTabRuntime.prototype, 'steer').mockResolvedValueOnce('promptRequired');
    cleanup.push(() => steer.mockRestore());
    manager.send('p1', { operationId: 'op-1', text: 'turn 1' });
    await expect.poll(() => manager.view('p1').status).toBe('working');
    manager.send('p1', { operationId: 'op-2', text: 'urgent', now: true });
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state, { timeout: 8000 }).toBe('completed');
    expect(replyText(manager.view('p1'))).toContain('You said: urgent');
  });

  it('Send now keeps the message queued, with a notice, when the agent refuses the steer', { timeout: 30_000 }, async () => {
    const { manager, store, directory } = harness(new MemoryStore(), { SCRIPTED_AGENT_STEER_FAILS: '1' });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'permission' });
    // The turn runs until its approval is answered, so it can't end before the notice is read.
    await expect.poll(() => manager.view('p1').permissions.length, { timeout: 8000 }).toBe(1);
    manager.send('p1', { operationId: 'op-2', text: 'urgent', now: true });
    // The notice waits on the agent's answer to the steer, a round trip to its process.
    await expect.poll(() => manager.view('p1').notice, { timeout: 8000 }).toContain('could not reach the agent');
    expect(manager.view('p1').queue.map(item => item.operationId)).toEqual(['op-2']);
    const [permission] = manager.view('p1').permissions;
    manager.answerPermission('p1', permission.id, 'allow');
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state, { timeout: 8000 }).toBe('completed');
    expect(turnEnds(manager.view('p1'))).toEqual(['end_turn', 'end_turn']);
  });

  it('Send now, for an agent without steering, interrupts the running turn and delivers that message before older queued ones', async () => {
    const { manager, store, directory } = harness(new MemoryStore(), { SCRIPTED_AGENT_NO_STEERING: '1' });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'slow' });
    await expect.poll(() => manager.view('p1').status).toBe('working');
    manager.send('p1', { operationId: 'op-2', text: 'second' });
    expect(manager.view('p1').sendNowSteers).toBeUndefined();
    manager.send('p1', { operationId: 'op-3', text: 'urgent', now: true });
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state, { timeout: 5000 }).toBe('completed');
    expect(manager.receipt('p1', 'op-3')?.state).toBe('completed');
    expect(userTexts(manager.view('p1'))).toEqual(['slow', 'urgent', 'second']);
    expect(turnEnds(manager.view('p1'))).toEqual(['cancelled', 'end_turn', 'end_turn']);
  });

  it('Send now, for an agent without steering, ends a turn blocked on an approval, withdrawing it', async () => {
    const { manager, store, directory } = harness(new MemoryStore(), { SCRIPTED_AGENT_NO_STEERING: '1' });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'permission' });
    await expect.poll(() => manager.view('p1').permissions.length).toBe(1);
    manager.send('p1', { operationId: 'op-2', text: 'urgent', now: true });
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state, { timeout: 5000 }).toBe('completed');
    expect(manager.view('p1').permissions).toEqual([]);
    expect(replyText(manager.view('p1'))).toBe('You said: urgent');
  });

  it('Send now on an idle tab sends at once, and its flag is not part of the message', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    const first = manager.send('p1', { operationId: 'op-1', text: 'hello', now: true });
    expect(manager.send('p1', { operationId: 'op-1', text: 'hello' })).toEqual(first);
    await expect.poll(() => manager.receipt('p1', 'op-1')?.state).toBe('completed');
  });

  it('sendNow moves a queued message to the front and interrupts the turn of an agent without steering', async () => {
    const { manager, store, directory } = harness(new MemoryStore(), { SCRIPTED_AGENT_NO_STEERING: '1' });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'slow' });
    await expect.poll(() => manager.view('p1').status).toBe('working');
    manager.send('p1', { operationId: 'op-2', text: 'second' });
    manager.send('p1', { operationId: 'op-3', text: 'third' });
    manager.sendNow('p1', 'op-3');
    expect(manager.view('p1').queue.map(item => item.operationId)).toEqual(['op-3', 'op-2']);
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state, { timeout: 5000 }).toBe('completed');
    expect(userTexts(manager.view('p1'))).toEqual(['slow', 'third', 'second']);
    expect(() => manager.sendNow('p1', 'op-3')).toThrow(expect.objectContaining({ code: 'CHAT_NOT_QUEUED' }));
  });

  it('editQueued changes what is delivered and keeps the message\'s images', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'permission' });
    await expect.poll(() => manager.view('p1').permissions.length).toBe(1);
    const data = Buffer.from('png').toString('base64');
    manager.send('p1', { operationId: 'op-2', text: 'before', images: [{ mimeType: 'image/png', data }] });
    manager.editQueued('p1', 'op-2', 'after');
    expect(manager.view('p1').queue).toEqual([expect.objectContaining({ operationId: 'op-2', text: 'after', imageCount: 1 })]);
    expect(() => manager.editQueued('p1', 'op-2', '  ')).not.toThrow();
    manager.editQueued('p1', 'op-2', 'after');
    // The original send, retried, still finds its receipt.
    expect(manager.send('p1', { operationId: 'op-2', text: 'before', images: [{ mimeType: 'image/png', data }] }).state).toBe('accepted');
    const [permission] = manager.view('p1').permissions;
    manager.answerPermission('p1', permission.id, 'allow');
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state).toBe('completed');
    const delivered = manager.view('p1').transcript!.messages.filter(message => message.role === 'user').at(-1)!;
    expect(delivered.parts[0]).toEqual({ type: 'text', text: 'after' });
    expect(JSON.stringify(delivered.parts[1])).toContain(data);
    expect(replyText(manager.view('p1'))).toContain('You said: after');
    expect(() => manager.editQueued('p1', 'op-2', 'late')).toThrow(expect.objectContaining({ code: 'CHAT_NOT_QUEUED' }));
  });

  it('editQueued keeps the original message when the queue state cannot be saved (review F-1)', async () => {
    const store = new CeilingStore();
    const { manager, directory } = harness(store);
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'permission' });
    await expect.poll(() => manager.view('p1').permissions.length).toBe(1);
    // Long enough to be stored as a body file, as a real queued message with images or a long text is.
    const original = `Run only the unit tests ${'.'.repeat(600)}`;
    manager.send('p1', { operationId: 'op-2', text: original });
    store.refuseQueue = true;
    expect(() => manager.editQueued('p1', 'op-2', 'Run the integration suite too')).toThrow(expect.objectContaining({ code: 'CHAT_STATE_NOT_SAVED' }));
    store.refuseQueue = false;
    expect(manager.view('p1').queue.map(item => item.text.slice(0, 23))).toEqual(['Run only the unit tests']);
    const [permission] = manager.view('p1').permissions;
    manager.answerPermission('p1', permission.id, 'allow');
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state).toBe('completed');
    expect(userTexts(manager.view('p1')).at(-1)).toBe(original);
  });

  it('editQueued refuses to empty a text-only message', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'permission' });
    await expect.poll(() => manager.view('p1').permissions.length).toBe(1);
    manager.send('p1', { operationId: 'op-2', text: 'second' });
    expect(() => manager.editQueued('p1', 'op-2', ' ')).toThrow(expect.objectContaining({ code: 'CHAT_PROMPT_EMPTY' }));
    expect(manager.view('p1').queue.map(item => item.text)).toEqual(['second']);
    await manager.cancel('p1');
  });

  it('clear starts a fresh conversation with the same settings, fails the cut-off turn and keeps the queue', async () => {
    const { manager, store, directory, states } = harness();
    store.add('p1', { ...newTab(directory), initialInput: 'opening' });
    await manager.ensure('p1');
    await expect.poll(() => manager.receipt('p1', 'initial:p1')?.state).toBe('completed');
    await manager.configure('p1', 'model', 'fast');
    const before = store.state('p1')!.acpSessionId;
    manager.send('p1', { operationId: 'op-1', text: 'slow' });
    await expect.poll(() => manager.view('p1').status).toBe('working');
    manager.send('p1', { operationId: 'op-2', text: 'waiting' });
    await manager.clear('p1');
    const after = store.state('p1')!;
    expect(after.acpSessionId).toBeTruthy();
    expect(after.acpSessionId).not.toBe(before);
    expect(after.clearedAt).toBeTruthy();
    expect(manager.receipt('p1', 'op-1')).toMatchObject({ state: 'failed', error: 'Cleared before the turn finished.' });
    await expect.poll(() => manager.receipt('p1', 'op-2')?.state).toBe('completed');
    const view = manager.view('p1');
    expect(view.clearedAt).toBe(after.clearedAt);
    expect(states().at(-1)?.clearedAt).toBe(after.clearedAt);
    // Nothing of the old conversation is shown or sent again.
    expect(userTexts(view)).toEqual(['waiting']);
    expect(replyText(view)).toBe('You said: waiting');
    expect(view.controls.find(control => control.id === 'model')?.currentValue).toBe('fast');
    // The new session was created, not loaded: the agent never saw the old messages in it.
    const saved = readFileSync(path.join(directory, 'agent', `${after.acpSessionId}.updates.jsonl`), 'utf8');
    expect(saved).toContain('waiting');
    expect(saved).not.toContain('opening');
  });

  it('never starts the agent of an Autopilot chat tab left from before Autopilot was removed (D-770)', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', { ...newTab(directory), autopilotRunId: 'run-1' });
    await expect(manager.ensure('p1')).rejects.toMatchObject({ code: 'AUTOPILOT_REMOVED' });
    expect(manager.isRunning('p1')).toBe(false);
  });

  it('refuses to clear a stopped tab', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    await manager.stop('p1', { message: 'Its owner stopped it.', next: 'Start it again.' });
    await expect(manager.clear('p1')).rejects.toMatchObject({ code: 'CHAT_STOPPED' });
    expect(manager.isRunning('p1')).toBe(false);
  });

  it('shows the context usage the agent reports, and none after clear', async () => {
    const { manager, store, directory, states } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    expect(manager.view('p1').context).toBeUndefined();
    manager.send('p1', { operationId: 'op-1', text: 'usage' });
    await expect.poll(() => manager.receipt('p1', 'op-1')?.state).toBe('completed');
    expect(manager.view('p1').context).toEqual({ used: 1234, size: 200000 });
    expect(states().at(-1)?.context).toEqual({ used: 1234, size: 200000 });
    await manager.clear('p1');
    expect(manager.view('p1').context).toBeUndefined();
  });

  it('lists background tasks until they end, and stops one on request', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'op-1', text: 'task' });
    await expect.poll(() => manager.view('p1').tasks?.length).toBe(1);
    const [task] = manager.view('p1').tasks!;
    expect(task).toMatchObject({ kind: 'bash', title: 'npm run watch' });
    expect(task.canStop).toBeUndefined();
    await expect.poll(() => manager.receipt('p1', 'op-1')?.state).toBe('completed');
    // A background task is not a turn: the tab is free for the next message.
    expect(manager.view('p1').status).toBe('idle');
    await manager.stopTask('p1', task.id);
    await expect.poll(() => manager.view('p1').tasks).toBeUndefined();
    await expect(manager.stopTask('p1', task.id)).rejects.toMatchObject({ code: 'CHAT_TASK_NOT_RUNNING' });
    manager.send('p1', { operationId: 'op-2', text: 'task quick' });
    await expect.poll(() => manager.view('p1').tasks?.length).toBe(1);
    await expect.poll(() => manager.view('p1').tasks).toBeUndefined();
  });

  it('pauses an idle tab and resumes it on the next message, with its time rows and controls', async () => {
    const { manager, store, directory, states } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    const sessionId = store.state('p1')?.acpSessionId;
    const controls = manager.view('p1').controls.map(control => control.id);
    expect(controls.length).toBeGreaterThan(0);

    const outcome = await manager.pause(['p1'], { at: '2026-11-13T00:00:00.000Z', by: 'auto' });
    expect(outcome).toEqual({ paused: ['p1'], failed: [] });
    expect(manager.isRunning('p1')).toBe(false);
    expect(store.state('p1')?.paused).toEqual({ at: '2026-11-13T00:00:00.000Z', by: 'auto' });
    // Paused looks like idle: same conversation on screen, same composer controls.
    const paused = manager.view('p1', 200, false);
    expect(paused.status).toBe('idle');
    expect(replyText(paused)).toBe('You said: hello');
    expect(paused.controls.map(control => control.id)).toEqual(controls);

    const sentBefore = states().length;
    manager.send('p1', { operationId: 'b', text: 'again' });
    // While it restarts, every view keeps the composer's controls.
    await expect.poll(() => manager.receipt('p1', 'b')?.state).toBe('completed');
    expect(states().slice(sentBefore).filter(view => view.panelId === 'p1').every(view => view.controls.length > 0)).toBe(true);
    expect(store.state('p1')?.paused).toBeUndefined();
    // When it woke: its Session reads as awake though the shells beside it stay paused.
    expect(Date.parse(store.state('p1')?.resumedAt ?? '')).toBeGreaterThan(Date.parse('2026-11-13T00:00:00.000Z'));
    expect(store.state('p1')?.acpSessionId).toBe(sessionId);
    const resumed = manager.view('p1');
    expect(replyText(resumed)).toBe('You said: hello|You said: again');
    expect(turnEnds(resumed)).toEqual(['end_turn', 'end_turn']);
  });

  it('keeps the newest messages beside the tab, so a read that starts nothing shows them after a relaunch (F-lite, T-87)', { timeout: 30_000 }, async () => {
    const first = harness();
    const { store, directory } = first;
    store.add('p1', newTab(directory));
    await first.manager.ensure('p1');
    first.manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => first.manager.receipt('p1', 'a')?.state).toBe('completed');
    const recentFiles = () => readdirSync(path.join(directory, 'spool')).map(folder => path.join(directory, 'spool', folder, 'recent.json')).filter(file => existsSync(file));
    await expect.poll(() => recentFiles().length, { timeout: 10_000 }).toBe(1);
    const [recent] = recentFiles();
    await first.manager.stopAll();

    // Pane relaunched: nothing runs yet, and a read that may not start shows the saved window.
    const second = harness(store, {}, directory);
    const peeked = second.manager.view('p1', 200, false);
    expect(replyText(peeked)).toBe('You said: hello');
    expect(second.manager.isRunning('p1')).toBe(false);
    // Only that view shows it: history and export readers answer as if no one had looked.
    expect([...second.manager.messages('p1')]).toEqual([]);
    expect(second.manager.history('p1', 10, 10)).toEqual([]);
    expect(second.manager.lastMessage('p1')).toBeUndefined();

    // Saved for another conversation (Switch, /clear): not shown.
    const third = harness(store, {}, directory);
    store.commit('p1', { ...store.state('p1')!, acpSessionId: 'another-conversation' });
    expect(third.manager.view('p1', 200, false).transcript).toBeUndefined();

    // Closing the tab removes it.
    await second.manager.close('p1', async () => { store.remove('p1'); });
    expect(existsSync(recent)).toBe(false);
  });

  it('gives a host snapshot the saved messages after a relaunch, without starting the agent (T-116 D-15)', { timeout: 30_000 }, async () => {
    const first = harness();
    const { store, directory } = first;
    store.add('p1', newTab(directory));
    await first.manager.ensure('p1');
    first.manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => first.manager.receipt('p1', 'a')?.state).toBe('completed');
    const spool = path.join(directory, 'spool');
    await expect.poll(() => readdirSync(spool).some(folder => existsSync(path.join(spool, folder, 'recent.json'))), { timeout: 10_000 }).toBe(true);
    await first.manager.stopAll();

    // Pane relaunched: the owner's other machine reads this chat Session's snapshot.
    const second = harness(store, {}, directory);
    const chatTab: ToolPanel = { id: 'p1', sessionId: 'pane-1', type: 'chat', title: 'Claude', state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
    // SAFETY: the snapshot reads only the fields set here.
    const record = { id: 's1', name: 'One', internalSessionId: 'pane-1', agent: 'claude', panelIds: { claude: 'p1' }, updatedAt: '2026-11-26T00:00:00.000Z' } as OrchestrationSessionSummary;
    const service = new SessionSnapshotService(hostSnapshotSources({
      sessions: { list: async () => ({ sessions: [record] }) },
      panels: { getPanelsForSession: () => [chatTab], getPanel: () => chatTab },
      chats: () => second.manager,
      storedLayout: () => null,
      events: () => ({ send: () => undefined }),
    }));
    const { snapshots: [snapshot] } = await service.snapshots({});
    service.dispose();

    expect(snapshot.transcriptUnknown).toBeUndefined();
    expect(replyText(snapshot.chat)).toBe('You said: hello');
    expect(snapshot.chat.messageCount).toBeGreaterThan(0);
    expect(second.manager.isRunning('p1')).toBe(false);
  });

  it("says earlier messages aren't available until the chat runs, rather than that there are none (T-116 D-19, QA F-2)", { timeout: 30_000 }, async () => {
    const first = harness();
    const { store, directory } = first;
    store.add('p1', newTab(directory));
    await first.manager.ensure('p1');
    first.manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => first.manager.receipt('p1', 'a')?.state).toBe('completed');
    const spool = path.join(directory, 'spool');
    await expect.poll(() => readdirSync(spool).some(folder => existsSync(path.join(spool, folder, 'recent.json'))), { timeout: 10_000 }).toBe(true);
    await first.manager.stopAll();

    // Relaunched: only the saved window is held, so what came before it can't be read without starting the agent.
    const second = harness(store, {}, directory);
    expect(second.manager.view('p1', 200, false).transcript?.messages.length).toBeGreaterThan(1);
    expect(second.manager.historyRead('p1', 1, 50)).toEqual({ messages: [], unavailable: true });
    expect(second.manager.isRunning('p1')).toBe(false);

    // Once the chat runs, its history reads as before; the start of the conversation is just "no more".
    await second.manager.ensure('p1');
    await expect.poll(() => second.manager.historyRead('p1', 1, 50).messages.length, { timeout: 10_000 }).toBe(1);
    expect(second.manager.historyRead('p1', 1, 50).unavailable).toBeUndefined();
    expect(second.manager.historyRead('p1', 0, 50)).toEqual({ messages: [] });
  });

  it('never says earlier messages are unavailable while the chat is starting and replaying them (review of da3ce7c, D-19)', { timeout: 30_000 }, async () => {
    const first = harness();
    const { store, directory } = first;
    store.add('p1', newTab(directory));
    await first.manager.ensure('p1');
    first.manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => first.manager.receipt('p1', 'a')?.state).toBe('completed');
    const spool = path.join(directory, 'spool');
    await expect.poll(() => readdirSync(spool).some(folder => existsSync(path.join(spool, folder, 'recent.json'))), { timeout: 10_000 }).toBe(true);
    await first.manager.stopAll();
    // The saved window is the newest of a longer chat: it starts at message 5.
    const folder = readdirSync(spool).find(name => existsSync(path.join(spool, name, 'recent.json')));
    if (!folder) throw new Error('No saved window');
    const file = path.join(spool, folder, 'recent.json');
    const saved = decodeBoundary(JSON.parse(readFileSync(file, 'utf8')), boundary.jsonObject);
    const held = decodeBoundary(saved.held, boundary.jsonObject);
    writeFileSync(file, JSON.stringify({ ...saved, held: { ...held, start: 5 } }));

    const second = harness(store, {}, directory);
    expect(second.manager.view('p1', 200, false).transcript?.start).toBe(5);
    const starting = second.manager.ensure('p1');
    // Asked while the chat starts there: nothing yet, but not "unavailable", which a desktop would keep for the run.
    expect(second.manager.historyRead('p1', 1, 50).unavailable).toBeUndefined();
    await starting;
    await expect.poll(() => second.manager.historyRead('p1', 1, 50).messages.length, { timeout: 10_000 }).toBe(1);
  });

  it('says a paused tab is paused, and a read that may not start leaves it paused (T-87)', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    expect(manager.isPaused('p1')).toBe(false);
    await manager.pause(['p1'], { at: '2026-11-25T00:00:00.000Z', by: 'auto' });
    expect(manager.isPaused('p1')).toBe(true);
    expect(replyText(manager.view('p1', 200, false))).toBe('You said: hello');
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(manager.isRunning('p1')).toBe(false);
    expect(manager.isPaused('p1')).toBe(true);
  });

  const MARK = { at: '2026-11-13T00:00:00.000Z', by: 'auto' as const };

  it('a chat paused for being idle keeps the earlier messages the person loaded when they send one', { timeout: 30_000 }, async () => {
    const onEvents = new Set<(event: ChatTabEvent) => void>();
    const onStates = new Set<(view: ChatTabView) => void>();
    const { manager, store, directory } = harness(new MemoryStore(), {}, undefined, {
      send: (channel, payload) => {
        if (channel === 'chat-tab:event') {
          // SAFETY: the manager sends a ChatTabEvent on chat-tab:event.
          const event = payload as ChatTabEvent;
          onEvents.forEach(callback => callback(event));
        } else if (channel === 'chat-tab:view') {
          // SAFETY: the manager sends a ChatTabView on chat-tab:view.
          const view = payload as ChatTabView;
          onStates.forEach(callback => callback(view));
        }
      },
    });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    for (const text of ['one', 'same', 'same', 'four']) {
      manager.send('p1', { operationId: `${text}-${manager.view('p1').messageCount}`, text });
      await expect.poll(() => manager.view('p1').status === 'idle' && turnEnds(manager.view('p1')).length > 0 && userTexts(manager.view('p1')).at(-1) === text, { timeout: 10_000 }).toBe(true);
    }
    // Clients ask over IPC or the network, so the host never answers inside the event that made them ask.
    const asked = () => new Promise(resolve => setImmediate(resolve));
    const unused = async (): Promise<never> => { throw new Error('Not used by the viewer'); };
    const client: ChatTabClient = {
      // A window of 4 messages stands in for the newest 200.
      get: async panelId => { await asked(); return manager.view(panelId, 4); },
      history: async (panelId, before, limit) => { await asked(); return manager.history(panelId, before, limit); },
      onEvent: callback => { onEvents.add(callback); return () => onEvents.delete(callback); },
      onState: callback => { onStates.add(callback); return () => onStates.delete(callback); },
      send: unused, receipt: unused, unqueue: unused, sendNow: unused, editQueued: unused, clear: unused, stopTask: unused, configure: unused, cancel: unused, permission: unused, answer: unused, restart: unused, signIn: unused,
      conversations: unused, resume: unused, dismissBanner: unused, agents: unused, files: unused,
    };
    const viewer = new ChatTabViewer(client, 'p1');
    cleanup.push(viewer.subscribe(() => undefined));
    await expect.poll(() => viewer.snapshot().transcript?.messages.length).toBe(4);
    await viewer.loadEarlier();
    const shown = () => ({ ...manager.view('p1'), transcript: viewer.snapshot().transcript });
    expect(viewer.snapshot().transcript?.start).toBe(0);
    expect(userTexts(shown())).toEqual(['one', 'same', 'same', 'four']);
    const generation = viewer.snapshot().transcript!.generation;

    expect((await manager.pause(['p1'], MARK)).paused).toEqual(['p1']);
    manager.send('p1', { operationId: 'after', text: 'five' });
    await expect.poll(() => manager.receipt('p1', 'after')?.state, { timeout: 10_000 }).toBe('completed');
    await expect.poll(() => replyText(shown())).toContain('You said: five');

    expect(viewer.snapshot().transcript!.generation).toBeGreaterThan(generation);
    expect(viewer.snapshot().transcript?.start).toBe(0);
    expect(userTexts(shown())).toEqual(['one', 'same', 'same', 'four', 'five']);
    expect(viewer.snapshot().transcript?.messages).toEqual(manager.view('p1').transcript?.messages);
  });

  it('says when a tab pauses and when it resumes, so its Session can read as paused (T-134 QA F-1)', async () => {
    const changes: Array<[string, boolean]> = [];
    const { manager, store, directory } = harness(new MemoryStore(), {}, undefined, { onPausedChange: (panelId, paused) => changes.push([panelId, paused]) });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    expect(changes).toEqual([]);
    await manager.pause(['p1'], MARK);
    expect(changes).toEqual([['p1', true]]);
    await manager.ensure('p1');
    expect(changes).toEqual([['p1', true], ['p1', false]]);
  });

  it.each([
    ['a turn running', 'slow', false, (view: ChatTabView) => view.status === 'working'],
    ['an approval waiting', 'permission', false, (view: ChatTabView) => view.permissions.length === 1],
    ['a question waiting', 'question', false, (view: ChatTabView) => view.questions.length === 1],
    ['a background task running', 'task', true, (view: ChatTabView) => view.tasks?.length === 1 && view.status === 'idle'],
    ['the agent working on its own', 'background', true, (view: ChatTabView) => view.status === 'working'],
  ])('never pauses a tab with %s', async (_name, prompt, afterPrompt, reached) => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: prompt });
    // The prompt's own turn has ended, so only the condition named keeps the tab busy.
    if (afterPrompt) await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    await expect.poll(() => reached(manager.view('p1'))).toBe(true);
    const outcome = await manager.pause(['p1'], MARK);
    expect(outcome.paused).toEqual([]);
    expect(outcome.failed.map(item => item.panelId)).toEqual(['p1']);
    expect(manager.isRunning('p1')).toBe(true);
    expect(store.state('p1')?.paused).toBeUndefined();
  });

  it('never pauses a tab whose agent cannot reopen a saved conversation', async () => {
    const { manager, store, directory } = harness(new MemoryStore(), { SCRIPTED_AGENT_NO_LOAD: '1' });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    expect(await manager.pause(['p1'], MARK)).toEqual({ paused: [], failed: [] });
    expect(manager.isRunning('p1')).toBe(true);
    expect(store.state('p1')?.paused).toBeUndefined();
  });

  it('never pauses a tab with a message waiting in its queue', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    // A message saved in the queue, which the agent has not taken yet.
    store.commit('p1', { ...store.state('p1')!, queue: [{ operationId: 'q', text: 'later', queuedAt: '2026-11-13T00:00:00.000Z' }] });
    const outcome = await manager.pause(['p1'], MARK);
    expect(outcome.paused).toEqual([]);
    expect(manager.isRunning('p1')).toBe(true);
  });

  it('delivers a message sent while a pause stops the agent, in the same conversation', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    const sessionId = store.state('p1')?.acpSessionId;
    const pausing = manager.pause(['p1'], MARK);
    manager.send('p1', { operationId: 'b', text: 'are you there' });
    manager.view('p1');
    expect(await pausing).toEqual({ paused: ['p1'], failed: [] });
    await expect.poll(() => manager.receipt('p1', 'b')?.state).toBe('completed');
    expect(manager.view('p1').status).toBe('idle');
    expect(store.state('p1')?.paused).toBeUndefined();
    expect(store.state('p1')?.acpSessionId).toBe(sessionId);
    expect(replyText(manager.view('p1'))).toBe('You said: hello|You said: are you there');
  });

  it('serves a paused tab\'s conversation to readers without starting it', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    await manager.pause(['p1'], MARK);
    expect([...manager.messages('p1')].map(message => message.role)).toEqual(['user', 'assistant', 'assistant', 'assistant']);
    expect(manager.history('p1', 4, 100)).toHaveLength(4);
    const lastReply = () => manager.lastMessage('p1', 'assistant', message => message.parts.some(part => part.type === 'text'))?.parts;
    expect(lastReply()).toEqual([{ type: 'text', text: 'You said: hello' }]);
    expect(manager.isRunning('p1')).toBe(false);
    // Opening it resumes it; while the agent replays its history, readers still get the conversation.
    manager.view('p1');
    expect(lastReply()).toEqual([{ type: 'text', text: 'You said: hello' }]);
    expect([...manager.messages('p1')]).toHaveLength(4);
    expect(manager.history('p1', 4, 100)).toHaveLength(4);
    await manager.ensure('p1');
    expect(lastReply()).toEqual([{ type: 'text', text: 'You said: hello' }]);
  });

  it('opens a tab paused before Pane restarted with its conversation and controls, reading idle while it resumes', async () => {
    const store = new MemoryStore();
    const directory = mkdtempSync(path.join(tmpdir(), 'pane-chat-manager-'));
    const before = harness(store, {}, directory);
    store.add('p1', newTab(directory));
    await before.manager.ensure('p1');
    before.manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => before.manager.receipt('p1', 'a')?.state).toBe('completed');
    const controls = before.manager.view('p1').controls.map(control => control.id);
    await before.manager.pause(['p1'], MARK);
    await before.manager.stopAll();

    const after = harness(store, {}, directory);
    const reopened = after.manager.view('p1');
    expect(reopened.status).toBe('starting');
    expect(replyText(reopened)).toBe('You said: hello');
    expect(reopened.controls.map(control => control.id)).toEqual(controls);
    expect(after.manager.agentState('p1')).toBe('idle');
    await expect.poll(() => after.manager.view('p1').status).toBe('idle');
    expect(turnEnds(after.manager.view('p1'))).toEqual(['end_turn']);
    expect(store.state('p1')?.paused).toBeUndefined();
  });

  it('reads as working, not idle, while it restarts after a crash', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    manager.send('p1', { operationId: 'b', text: 'crash' });
    await expect.poll(() => manager.view('p1').status).toBe('stopped');
    const restarting = manager.restart('p1');
    await expect.poll(() => manager.view('p1', 0, false).status).toBe('starting');
    expect(manager.agentState('p1')).toBe('working');
    await restarting;
  });

  it('shows nothing of the old conversation while /clear starts a fresh one', async () => {
    const onConversationChanged = vi.fn();
    const { manager, store, directory } = harness(new MemoryStore(), {}, undefined, { onConversationChanged });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    expect(onConversationChanged).not.toHaveBeenCalled();
    const clearing = manager.clear('p1');
    await expect.poll(() => onConversationChanged.mock.calls).toEqual([['p1']]);
    await expect.poll(() => manager.view('p1', 0, false).status).toBe('starting');
    expect(manager.view('p1', 200, false).transcript).toBeUndefined();
    await clearing;
    expect(replyText(manager.view('p1'))).toBe('');
  });

  it('keeps time rows across a restart (history replay drops them otherwise)', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'one' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    manager.send('p1', { operationId: 'b', text: 'two' });
    await expect.poll(() => manager.receipt('p1', 'b')?.state).toBe('completed');
    const before = manager.view('p1').transcript!.messages.map(message => message.role === 'user' ? 'user' : message.parts[0]?.type === 'content' ? 'time' : message.parts[0]?.type);
    expect(before).toEqual(['user', 'tool', 'text', 'time', 'user', 'tool', 'text', 'time']);
    await manager.restart('p1');
    const after = manager.view('p1').transcript!.messages.map(message => message.role === 'user' ? 'user' : message.parts[0]?.type === 'content' ? 'time' : message.parts[0]?.type);
    expect(after).toEqual(before);
  });

  it('changes a paused tab\'s model and lists its conversations, resuming its agent first', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    const sessionId = store.state('p1')?.acpSessionId;
    await manager.pause(['p1'], MARK);

    await manager.configure('p1', 'model', 'fast');
    expect(manager.view('p1', 0, false).controls.find(control => control.id === 'model')?.currentValue).toBe('fast');
    expect(store.state('p1')?.paused).toBeUndefined();
    expect(store.state('p1')?.acpSessionId).toBe(sessionId);

    await manager.pause(['p1'], MARK);
    expect((await manager.conversations('p1')).find(entry => entry.current)?.sessionId).toBe(sessionId);
  });

  it('leaves a paused tab its owner then stopped stopped when its controls are used', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    await manager.pause(['p1'], MARK);
    await manager.stop('p1', { message: 'Its owner stopped it.', next: 'Start it again.' });

    await expect(manager.configure('p1', 'model', 'fast')).rejects.toThrow();
    await expect(manager.conversations('p1')).rejects.toThrow();
    expect(store.state('p1')?.status).toBe('stopped');
    expect(manager.isRunning('p1')).toBe(false);
  });

  it('keeps chosen settings across a restart', async () => {
    const { manager, store, directory } = harness();
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    await manager.configure('p1', 'model', 'fast');
    await manager.restart('p1');
    expect(manager.view('p1').controls.find(control => control.id === 'model')?.currentValue).toBe('fast');
  });
});

describe('editing a sent message', () => {
  it('forks at the selected live message, keeps later turns reachable and can edit a replay', async () => {
    const { manager, store, directory } = harness(undefined, { SCRIPTED_AGENT_FORK: '1' });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    const original = store.state('p1')!.acpSessionId!;
    const view = () => decodeChatTabView(manager.view('p1'));
    for (const text of ['first', 'second', 'third']) {
      manager.send('p1', { operationId: text, text });
      await expect.poll(() => view().status).toBe('idle');
    }
    const { generation, transcript } = view();
    expect(transcript!.messages.filter(message => message.editable).map(message => message.id)).toEqual(['user:second', 'user:third']);
    await manager.editMessage('p1', generation, 'user:second', 'revised');
    await expect.poll(() => replyText(view())).toBe('You said: first|You said: revised');
    expect(userTexts(view())).toEqual(['first', 'revised']);
    await expect(manager.editMessage('p1', generation, 'user:third', 'stale')).rejects.toMatchObject({ code: 'CHAT_EDIT_STALE' });
    expect((await manager.conversations('p1'))[0]).toMatchObject({ sessionId: original, title: 'Original before edit: first' });
    await manager.resume('p1', original);
    expect(userTexts(view())).toEqual(['first', 'second', 'third']);
    const replay = view().transcript!.messages.filter(message => message.editable);
    await manager.editMessage('p1', view().generation, replay[1].id, 'new second');
    await expect.poll(() => replyText(view())).toBe('You said: first|You said: new second');
  }, 30_000);

  it('returns to the source instead of sending into an empty chat if the fork cannot load', async () => {
    const { manager, store, directory } = harness(undefined, { SCRIPTED_AGENT_FORK: 'missing' });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    const source = store.state('p1')!.acpSessionId;
    for (const text of ['first', 'second']) {
      manager.send('p1', { operationId: text, text });
      await expect.poll(() => manager.view('p1').status).toBe('idle');
    }
    await expect(manager.editMessage('p1', manager.view('p1').generation, 'user:second', 'replacement')).rejects.toMatchObject({ code: 'CHAT_CONVERSATION_NOT_FOUND' });
    expect(store.state('p1')!.acpSessionId).toBe(source);
    expect(userTexts(manager.view('p1'))).toEqual(['first', 'second']);
    expect(manager.view('p1').queue).toEqual([]);
  }, 20_000);

  it('copies only earlier skill messages as typed and keeps the original reachable without a list', async () => {
    const { manager, store, directory } = harness(undefined, { SCRIPTED_AGENT_FORK: '1', SCRIPTED_AGENT_SKILLS: '1', SCRIPTED_AGENT_LIST_FAILS: '1' });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    const source = store.state('p1')!.acpSessionId;
    for (const [operationId, text] of [['a', 'First this, then $simplify two'], ['b', 'Replace me'], ['c', 'Later, $simplify two']]) {
      manager.send('p1', { operationId, text });
      await expect.poll(() => manager.view('p1').status).toBe('idle');
    }
    await manager.editMessage('p1', manager.view('p1').generation, 'user:b', 'New plan');
    await expect.poll(() => manager.view('p1').status).toBe('idle');
    expect(userTexts(manager.view('p1'))).toEqual(['First this, then $simplify two', 'New plan']);
    expect(await manager.conversations('p1')).toEqual([{ sessionId: source, title: 'Original before edit' }]);
  }, 20_000);

  it('keeps the source usable after a rejected fork and refuses edits during a turn', async () => {
    const { manager, store, directory } = harness(undefined, { SCRIPTED_AGENT_FORK: 'reject' });
    store.add('p1', newTab(directory));
    await manager.ensure('p1');
    const view = () => manager.view('p1');
    const edit = () => manager.editMessage('p1', view().generation, 'user:b', 'replacement');
    for (const text of ['a', 'b']) {
      manager.send('p1', { operationId: text, text });
      await expect.poll(() => view().status).toBe('idle');
    }
    const before = view().transcript;
    await expect(edit()).rejects.toMatchObject({ code: 'CHAT_FORK_FAILED' });
    expect(view().transcript).toEqual(before);
    manager.send('p1', { operationId: 'slow', text: 'slow' });
    await expect(edit()).rejects.toMatchObject({ code: 'CHAT_EDIT_BUSY' });
    await manager.cancel('p1');
    await expect.poll(() => view().status).toBe('idle');
    expect(userTexts(view())).toEqual(['a', 'b', 'slow']);
  }, 15_000);
});

describe('past conversations: most recent, the picker and /resume (D-282)', () => {
  /** Starts a tab, has one exchange in it, and closes it; returns its conversation. */
  async function converse(manager: ChatTabManager, store: MemoryStore, directory: string, panelId: string, text: string): Promise<string> {
    store.add(panelId, newTab(directory));
    await manager.ensure(panelId);
    manager.send(panelId, { operationId: `op-${panelId}`, text });
    await expect.poll(() => manager.receipt(panelId, `op-${panelId}`)?.state).toBe('completed');
    const conversation = store.state(panelId)!.acpSessionId!;
    await manager.close(panelId, async () => { store.remove(panelId); });
    // Distinct modification times, newest last.
    await new Promise(resolve => setTimeout(resolve, 20));
    return conversation;
  }

  function setup(env: NodeJS.ProcessEnv = {}) {
    const open = new Map<string, { panelId: string; title: string }>();
    const h = harness(new MemoryStore(), env, undefined, { openConversations: () => open });
    return { ...h, open };
  }

  it('opens the newest conversation in the folder that no other tab has open, with the banner (J4, J5)', async () => {
    const { manager, store, directory, open } = setup();
    const older = await converse(manager, store, directory, 'a', 'mine');
    const newer = await converse(manager, store, directory, 'b', 'other tab');
    open.set(newer, { panelId: 'b', title: 'Other' });
    store.add('chat', { ...newTab(directory), open: 'most-recent' });
    await manager.ensure('chat');
    expect(store.state('chat')).toMatchObject({ acpSessionId: older, banner: { kind: 'most-recent' } });
    expect(store.state('chat')?.open).toBeUndefined();
    const view = manager.view('chat');
    expect(view.banner).toEqual({ kind: 'most-recent' });
    expect(replyText(view)).toBe('You said: mine');
  });

  it('starts new with the "nothing to open" note when every conversation is open elsewhere (J5)', async () => {
    const { manager, store, directory, open } = setup();
    open.set(await converse(manager, store, directory, 'a', 'one'), { panelId: 'a', title: 'A' });
    store.add('chat', { ...newTab(directory), open: 'most-recent' });
    await manager.ensure('chat');
    const state = store.state('chat')!;
    expect(state.banner).toEqual({ kind: 'none' });
    expect(state.acpSessionId).toMatch(/^scripted-/);
    expect(open.has(state.acpSessionId!)).toBe(false);
  });

  it('starts new with the "couldn\'t list" note, and its reason, when listing fails (J7)', async () => {
    const { manager, store, directory } = setup({ SCRIPTED_AGENT_LIST_FAILS: '1' });
    store.add('chat', { ...newTab(directory), open: 'most-recent' });
    await manager.ensure('chat');
    expect(store.state('chat')?.banner).toMatchObject({ kind: 'list-failed', reason: expect.stringContaining('not signed in') });
    expect(store.state('chat')?.acpSessionId).toMatch(/^scripted-/);
  });

  it('lists the folder newest first across pages, marking this tab\'s and other tabs\' conversations (J6)', async () => {
    const { manager, store, directory, open } = setup();
    const first = await converse(manager, store, directory, 'a', 'first');
    const second = await converse(manager, store, directory, 'b', 'second');
    const third = await converse(manager, store, directory, 'c', 'third');
    open.set(second, { panelId: 'b', title: 'Reviewer' });
    store.add('chat', { ...newTab(directory), acpSessionId: first });
    await manager.ensure('chat');
    const list = await manager.conversations('chat');
    expect(list.map(entry => entry.sessionId)).toEqual([third, second, first]);
    expect(list[0]).toMatchObject({ title: 'third' });
    expect(list[0].updatedAt).toBeTruthy();
    expect(list[1]).toMatchObject({ openIn: { panelId: 'b', title: 'Reviewer' } });
    expect(list[2]).toMatchObject({ current: true });
  });

  it('reloads the tab on a picked conversation with its history, clearing the banner (J6)', async () => {
    const { manager, store, directory } = setup();
    const first = await converse(manager, store, directory, 'a', 'first');
    const second = await converse(manager, store, directory, 'b', 'second');
    store.add('chat', { ...newTab(directory), acpSessionId: first, banner: { kind: 'most-recent' } });
    await manager.ensure('chat');
    await manager.resume('chat', second);
    expect(store.state('chat')).toMatchObject({ acpSessionId: second });
    expect(store.state('chat')?.banner).toBeUndefined();
    expect(replyText(manager.view('chat'))).toBe('You said: second');
  });

  it('refuses a conversation open in another tab, and any pick mid-turn, changing nothing (J6)', async () => {
    const { manager, store, directory, open } = setup();
    const first = await converse(manager, store, directory, 'a', 'first');
    const second = await converse(manager, store, directory, 'b', 'second');
    open.set(second, { panelId: 'b', title: 'Reviewer' });
    store.add('chat', { ...newTab(directory), acpSessionId: first });
    await manager.ensure('chat');
    await expect(manager.resume('chat', second)).rejects.toMatchObject({ code: 'CHAT_RESUME_OPEN_ELSEWHERE', message: expect.stringContaining('Reviewer') });
    open.clear();
    manager.send('chat', { operationId: 'slow-1', text: 'slow' });
    await expect.poll(() => manager.view('chat', 0).status).toBe('working');
    await expect(manager.resume('chat', second)).rejects.toMatchObject({ code: 'CHAT_RESUME_BUSY' });
    expect(store.state('chat')?.acpSessionId).toBe(first);
    await manager.cancel('chat');
  });

  /** Occupancy read from the store at the moment it is asked, as Pane reads its panels. */
  function liveSetup() {
    const store = new MemoryStore();
    const h = harness(store, {}, undefined, {
      openConversations: panelId => new Map([...store.panels.keys()].flatMap(other => {
        const id = other === panelId ? undefined : store.state(other)?.acpSessionId;
        return id ? [[id, { panelId: other, title: other }] as const] : [];
      })),
    });
    return h;
  }

  it('never gives two switches listing at the same time the same conversation (review F-2)', async () => {
    const { manager, store, directory } = liveSetup();
    const seed = await converse(manager, store, directory, 'seed', 'saved conversation');
    store.panels.delete('seed');
    // Both lists are in flight together and resolve together.
    const original = ChatTabRuntime.prototype.list;
    let calls = 0;
    let unlock!: () => void;
    const barrier = new Promise<void>(resolve => { unlock = resolve; });
    vi.spyOn(ChatTabRuntime.prototype, 'list').mockImplementation(async function (this: ChatTabRuntime, cwd, limit) {
      const result = await original.call(this, cwd, limit);
      if (++calls === 2) unlock();
      await barrier;
      return result;
    });
    cleanup.push(() => vi.restoreAllMocks());
    store.add('switch-a', { ...newTab(directory), open: 'most-recent' });
    store.add('switch-b', { ...newTab(directory), open: 'most-recent' });
    await Promise.all([manager.ensure('switch-a'), manager.ensure('switch-b')]);
    const a = store.state('switch-a')!;
    const b = store.state('switch-b')!;
    expect(a.acpSessionId).not.toBe(b.acpSessionId);
    expect([a.acpSessionId, b.acpSessionId]).toContain(seed);
    expect([a.banner?.kind, b.banner?.kind].sort()).toEqual(['most-recent', 'none']);
  });

  it('keeps queued prompts with their conversation: /resume is refused while any wait (review F-3)', async () => {
    const { manager, store, directory } = setup();
    const next = await converse(manager, store, directory, 'next', 'other conversation');
    store.add('old', newTab(directory));
    await manager.ensure('old');
    const old = store.state('old')!.acpSessionId!;
    // The turn fails on sign-in with a second prompt queued behind it.
    manager.send('old', { operationId: 'signout-op', text: 'signout' });
    manager.send('old', { operationId: 'queued-old', text: 'work intended for old conversation' });
    await expect.poll(() => manager.view('old', 0, false).status).toBe('stopped');
    expect(store.state('old')?.queue?.map(item => item.operationId)).toEqual(['queued-old']);
    await expect(manager.resume('old', next)).rejects.toMatchObject({ code: 'CHAT_RESUME_QUEUED', message: expect.stringContaining('A message is waiting') });
    expect(store.state('old')?.acpSessionId).toBe(old);
    expect(manager.receipt('old', 'queued-old')?.state).toBe('accepted');
    // Once it is removed, the pick goes ahead.
    manager.unqueue('old', 'queued-old');
    await manager.resume('old', next);
    expect(store.state('old')?.acpSessionId).toBe(next);
    expect(JSON.stringify(manager.view('old').transcript?.messages)).not.toContain('work intended for old conversation');
  });

  it('follows the list to its end to find an older free conversation (review F-4)', async () => {
    const { manager, store, directory } = liveSetup();
    // 101 saved conversations, listed two to a page; the newest 100 are open in other tabs.
    const agentStore = path.join(directory, 'agent');
    mkdirSync(agentStore, { recursive: true });
    for (let index = 0; index <= 100; index++) {
      const file = path.join(agentStore, `seed-${index}.json`);
      writeFileSync(file, JSON.stringify({ cwd: directory, updates: [], config: { model: 'default', mode: 'default' }, meta: null }));
      const at = new Date(1_700_000_000_000 + index * 1000);
      utimesSync(file, at, at);
      if (index > 0) store.add(`occupied-${index}`, { ...newTab(directory), acpSessionId: `seed-${index}`, status: 'stopped' });
    }
    store.add('switch', { ...newTab(directory), open: 'most-recent' });
    await manager.ensure('switch');
    expect(store.state('switch')).toMatchObject({ acpSessionId: 'seed-0', banner: { kind: 'most-recent' } });
  });

  it('does not claim the folder has none when the list was cut short (review F-4)', async () => {
    const { manager, store, directory, open } = setup();
    open.set(await converse(manager, store, directory, 'a', 'one'), { panelId: 'a', title: 'A' });
    const original = ChatTabRuntime.prototype.list;
    vi.spyOn(ChatTabRuntime.prototype, 'list').mockImplementation(async function (this: ChatTabRuntime, cwd, limit) {
      return { ...(await original.call(this, cwd, limit)), complete: false };
    });
    cleanup.push(() => vi.restoreAllMocks());
    store.add('chat', { ...newTab(directory), open: 'most-recent' });
    await manager.ensure('chat');
    expect(store.state('chat')?.banner).toEqual({ kind: 'list-failed', reason: 'Pane lists only the newest 2,000, and every one of those is open in another tab' });
  });

  it('closes the banner when the person dismisses it', async () => {
    const { manager, store, directory } = setup();
    store.add('chat', { ...newTab(directory), banner: { kind: 'known-empty' } });
    await manager.ensure('chat');
    expect(manager.view('chat', 0).banner).toEqual({ kind: 'known-empty' });
    manager.dismissBanner('chat');
    expect(manager.view('chat', 0).banner).toBeUndefined();
    expect(store.state('chat')?.banner).toBeUndefined();
  });
});

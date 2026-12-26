import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { AgentProcess } from './agentProcess';
import { ChatTabRuntime, isAuthRequired, type ChatTabRuntimeOptions } from './runtime';

const AGENT = path.join(__dirname, 'testing', 'scriptedAgent.mjs');
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

function scratch(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'pane-chat-runtime-'));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

async function start(store: string, env: NodeJS.ProcessEnv = {}, onState = () => {}, options: Partial<ChatTabRuntimeOptions> = {}) {
  const updates: SessionUpdate[] = [];
  const exits: string[] = [];
  const runtime = new ChatTabRuntime({
    ...options,
    command: { executable: process.execPath, args: [AGENT], cwd: store, env: { ...process.env, SCRIPTED_AGENT_STORE: store, ...env } },
    generation: 1,
    onUpdate: update => { updates.push(update); },
    onState,
    onExit: exit => { if (!exit.expected) exits.push(exit.message); },
  });
  cleanup.push(() => runtime.stop());
  await runtime.start();
  return { runtime, updates, exits };
}

const text = (updates: SessionUpdate[]) => updates.flatMap(update => update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' ? [update.content.text] : []).join('');

describe('chat tab runtime against a scripted ACP agent', () => {
  it('keeps the first predicted text, ignores duplicate and malformed metadata, and honors an empty list', async () => {
    const store = scratch();
    const changes: Array<string | undefined> = [];
    const { runtime } = await start(store, {}, () => { changes.push(runtime.promptSuggestion()); });
    await runtime.create({ cwd: store, mcpServers: [] });
    await expect.poll(() => runtime.commands().length).toBe(2);
    changes.length = 0;
    await runtime.prompt([{ type: 'text', text: 'suggest' }]);
    // Prompt start, one distinct prediction, prompt end.
    expect(changes).toEqual([undefined, 'Run the tests.', 'Run the tests.']);
    changes.length = 0;
    const next = runtime.prompt([{ type: 'text', text: 'suggest clear' }]);
    expect(runtime.promptSuggestion()).toBeUndefined();
    await next;
    expect(changes).toEqual([undefined, 'Run the tests.', undefined, undefined]);
  });

  it('never offers a partial draft ACP prompt and forgets a prediction on steering, a new session or stop', async () => {
    const store = scratch();
    const { runtime } = await start(store);
    const { sessionId } = await runtime.create({ cwd: store, mcpServers: [] });
    const prompt = (text: string) => runtime.prompt([{ type: 'text', text }]);
    const waiting = prompt('suggest wait');
    await expect.poll(() => runtime.promptSuggestion()).toBe('Run the tests.');
    expect(await runtime.steer([{ type: 'text', text: 'I already ran them.' }])).toBe('injected');
    expect(runtime.promptSuggestion()).toBeUndefined();
    await waiting;
    await prompt('suggest draft');
    expect(runtime.promptSuggestion()).toBe('Check the build');
    await runtime.create({ cwd: store, mcpServers: [] });
    expect(runtime.promptSuggestion()).toBeUndefined();
    await runtime.load({ sessionId, cwd: store, mcpServers: [] });
    expect(runtime.promptSuggestion()).toBeUndefined();
    await prompt('suggest');
    await runtime.stop();
    expect(runtime.promptSuggestion()).toBeUndefined();
  });

  it('discards delayed predictions superseded by turn 2, preserves post-response predictions, and clears on cancel or failure (F-2)', async () => {
    const store = scratch();
    const ownOutcomes: string[] = [];
    const runtime = new ChatTabRuntime({
      command: { executable: process.execPath, args: [AGENT], cwd: store, env: { ...process.env, SCRIPTED_AGENT_STORE: store } },
      generation: 1,
      onUpdate: () => {},
      onState: () => {},
      onOwnTurn: outcome => { ownOutcomes.push(outcome); },
      onExit: () => {},
    });
    cleanup.push(() => runtime.stop());
    await runtime.start();
    await runtime.create({ cwd: store, mcpServers: [] });
    const prompt = (value: string) => runtime.prompt([{ type: 'text', text: value }]);

    // Delayed turn-1 prediction arrives after turn 2 starts, before turn 2's reply chunks.
    await prompt('suggest delayed');
    await prompt('second turn');
    expect(runtime.promptSuggestion()).toBeUndefined();

    // Valid prediction arriving right after a successful prompt response is preserved.
    await prompt('suggest after');
    await expect.poll(() => runtime.promptSuggestion()).toBe('After response.');

    // Cancelled turn clears held and late predictions.
    const cancelling = prompt('suggest cancel');
    await expect.poll(() => runtime.promptSuggestion()).toBe('Cancelled suggestion');
    await runtime.cancel();
    expect((await cancelling).stopReason).toBe('cancelled');
    expect(runtime.promptSuggestion()).toBeUndefined();
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(runtime.promptSuggestion()).toBeUndefined();

    // Failed turn clears any held prediction.
    await expect(prompt('suggest fail')).rejects.toBeDefined();
    expect(runtime.promptSuggestion()).toBeUndefined();

    // Cancelled agent-initiated own turn clears any held prediction.
    await prompt('suggest own-cancel');
    await expect.poll(() => runtime.isWorkingAlone()).toBe(true);
    await expect.poll(() => runtime.promptSuggestion()).toBe('Own turn suggestion');
    await runtime.cancel();
    await expect.poll(() => ownOutcomes).toEqual(['started', 'cancelled']);
    expect(runtime.promptSuggestion()).toBeUndefined();
  });

  it('keeps the ACP stream readable across malformed and deeply nested draft suggestion metadata (F-3)', async () => {
    const store = scratch();
    const { runtime, updates, exits } = await start(store);
    await runtime.create({ cwd: store, mcpServers: [] });
    const result = await runtime.prompt([{ type: 'text', text: 'suggest malformed' }]);
    expect(result.stopReason).toBe('end_turn');
    expect(text(updates)).toBe('Still readable.');
    expect(runtime.promptSuggestion()).toBe('Valid after deep metadata');
    expect(exits).toEqual([]);
  });

  it('streams a reply and reports how the turn ended', async () => {
    const store = scratch();
    const { runtime, updates } = await start(store);
    await runtime.create({ cwd: store, mcpServers: [] });
    const result = await runtime.prompt([{ type: 'text', text: 'hello there' }]);
    expect(result.stopReason).toBe('end_turn');
    expect(text(updates)).toBe('You said: hello there');
    await expect.poll(() => runtime.commands().map(command => command.name)).toEqual(['compact', 'review']);
    expect(runtime.controls().map(control => [control.id, control.category])).toEqual([['model', 'model'], ['mode', 'mode']]);
  });

  it('holds an approval until it is answered with one of the offered choices', async () => {
    const store = scratch();
    const { runtime, updates } = await start(store);
    await runtime.create({ cwd: store, mcpServers: [] });
    const turn = runtime.prompt([{ type: 'text', text: 'permission' }]);
    await expect.poll(() => runtime.permissions().length).toBe(1);
    const [permission] = runtime.permissions();
    expect(permission.request.options.map(option => option.name)).toEqual(['Yes', "Yes, and don't ask again for echo commands", 'No']);
    expect(() => runtime.answerPermission(permission.id, 'maybe')).toThrow(expect.objectContaining({ code: 'CHAT_PERMISSION_OPTION_INVALID' }));
    runtime.answerPermission(permission.id, 'allow');
    expect((await turn).stopReason).toBe('end_turn');
    expect(text(updates)).toBe('Permission: allow');
    expect(() => runtime.answerPermission(permission.id, 'allow')).toThrow(expect.objectContaining({ code: 'CHAT_PERMISSION_ALREADY_ANSWERED' }));
  });

  it('declares form questions and returns the answer to the agent', async () => {
    const store = scratch();
    const { runtime, updates } = await start(store);
    await runtime.create({ cwd: store, mcpServers: [] });
    const turn = runtime.prompt([{ type: 'text', text: 'question' }]);
    await expect.poll(() => runtime.questions().length).toBe(1);
    const [question] = runtime.questions();
    expect(question.request.message).toBe('Which colour?');
    runtime.answerQuestion(question.id, { action: 'accept', content: { question_0: 'Blue' } });
    await turn;
    expect(text(updates)).toBe('Answer: {"action":"accept","content":{"question_0":"Blue"}}');
  });

  it('cancels a running turn and withdraws its open approvals', async () => {
    const store = scratch();
    const { runtime } = await start(store);
    await runtime.create({ cwd: store, mcpServers: [] });
    const turn = runtime.prompt([{ type: 'text', text: 'slow' }]);
    await expect.poll(() => runtime.isRunning()).toBe(true);
    await runtime.cancel();
    expect((await turn).stopReason).toBe('cancelled');
    expect(runtime.isRunning()).toBe(false);
  });

  it('keeps the latest context usage and the background tasks the agent reports', async () => {
    const store = scratch();
    const { runtime } = await start(store);
    await runtime.create({ cwd: store, mcpServers: [] });
    expect(runtime.usage()).toBeUndefined();
    await runtime.prompt([{ type: 'text', text: 'usage' }]);
    expect(runtime.usage()).toEqual({ used: 1234, size: 200000 });
    await runtime.prompt([{ type: 'text', text: 'task' }]);
    expect(runtime.tasks()).toEqual([expect.objectContaining({ kind: 'bash', title: 'npm run watch' })]);
    await runtime.stopTask(runtime.tasks()[0].id);
    await expect.poll(() => runtime.tasks()).toEqual([]);
    await expect(runtime.stopTask('nope')).rejects.toMatchObject({ code: 'CHAT_TASK_NOT_RUNNING' });
  });

  it('reports an unexpected exit once, with the turn ended', async () => {
    const store = scratch();
    const { runtime, exits } = await start(store);
    await runtime.create({ cwd: store, mcpServers: [] });
    await expect(runtime.prompt([{ type: 'text', text: 'crash' }])).rejects.toBeDefined();
    await expect.poll(() => exits).toEqual(['The agent exited with code 3.']);
    expect(runtime.isRunning()).toBe(false);
    expect(runtime.isAlive()).toBe(false);
  });

  it('recognises a signed-out agent', async () => {
    const store = scratch();
    const { runtime } = await start(store, { SCRIPTED_AGENT_SIGNED_OUT: '1' });
    const failure = await runtime.create({ cwd: store, mcpServers: [] }).catch(error => error);
    expect(isAuthRequired(failure)).toBe(true);
  });

  it('reloads a saved conversation in a new process by replaying its history', async () => {
    const store = scratch();
    const first = await start(store);
    const { sessionId } = await first.runtime.create({ cwd: store, mcpServers: [] });
    await first.runtime.prompt([{ type: 'text', text: 'remember me' }]);
    await first.runtime.stop();
    expect(first.exits).toEqual([]);
    const second = await start(store);
    await second.runtime.load({ sessionId, cwd: store, mcpServers: [] });
    expect(text(second.updates)).toBe('You said: remember me');
    expect(second.updates.some(update => update.sessionUpdate === 'user_message_chunk')).toBe(true);
    await second.runtime.prompt([{ type: 'text', text: 'again' }]);
    expect(text(second.updates)).toBe('You said: remember meYou said: again');
  });

  it('filters session/list results to the requested folder when an ACP server ignores cwd', async () => {
    const store = scratch();
    const other = scratch();
    const session = await start(store, { SCRIPTED_AGENT_LIST_IGNORES_CWD: '1' });
    const { sessionId: localId } = await session.runtime.create({ cwd: store, mcpServers: [] });
    await session.runtime.create({ cwd: other, mcpServers: [] });
    const listed = await session.runtime.list(store);
    expect(listed.sessions.map(entry => entry.sessionId)).toEqual([localId]);
  });

  describe('agent child liveness (#1948)', () => {
    it('does not let an empty first snapshot hide a later child', async () => {
      const store = scratch();
      const children = vi.spyOn(AgentProcess.prototype, 'children')
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([4242])
        .mockResolvedValueOnce([]);
      cleanup.push(() => children.mockRestore());
      const { runtime } = await start(store, {}, () => {}, { agentAsChild: true });
      await runtime.create({ cwd: store, mcpServers: [] });
      await expect.poll(() => children.mock.calls.length).toBeGreaterThanOrEqual(1);

      // The empty baseline is not final: a later read sees the child, and the one after its death is orphaned.
      expect(await runtime.agentGone()).toBe(false);
      expect(await runtime.agentGone()).toBe(true);
    });

    it('never treats an adapter that never starts a child as orphaned', async () => {
      const store = scratch();
      const children = vi.spyOn(AgentProcess.prototype, 'children').mockResolvedValue([]);
      cleanup.push(() => children.mockRestore());
      const { runtime } = await start(store, {}, () => {}, { agentAsChild: true });
      await runtime.create({ cwd: store, mcpServers: [] });
      await expect.poll(() => children.mock.calls.length).toBeGreaterThanOrEqual(1);

      expect(await runtime.agentGone()).toBe(false);
      expect(await runtime.agentGone()).toBe(false);
    });
  });
});

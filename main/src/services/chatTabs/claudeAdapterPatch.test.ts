import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { adapterEntry } from '../agentChat/adapterSetup';
import { ChatTabRuntime, type RuntimeExit } from './runtime';

/** The real claude-agent-acp, with Pane's patch (patches/README.md), running a stub `claude`. */
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

async function chat() {
  const directory = mkdtempSync(path.join(tmpdir(), 'pane-claude-adapter-'));
  // Windows can hold the folder for a moment after the adapter exits.
  cleanup.push(() => rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const entry = adapterEntry('@agentclientprotocol/claude-agent-acp');
  if (!entry) throw new Error('The adapter is not installed.');
  const ownTurns: string[] = [];
  const exits: RuntimeExit[] = [];
  const runtime = new ChatTabRuntime({
    command: { executable: process.execPath, args: [entry], cwd: directory, env: { PATH: process.env.PATH, HOME: directory, USERPROFILE: directory, ANTHROPIC_API_KEY: 'stub', CLAUDE_CODE_EXECUTABLE: path.join(__dirname, 'testing', 'stubClaude.mjs') } },
    generation: 1, onUpdate: () => undefined, onState: () => undefined, onOwnTurn: outcome => ownTurns.push(outcome), onExit: exit => exits.push(exit),
  });
  cleanup.push(() => runtime.stop());
  await runtime.start();
  await runtime.create({ cwd: directory, mcpServers: [] });
  await expect.poll(() => ownTurns, { timeout: 10_000 }).toEqual(['started', 'end_turn']);
  return { runtime, exits };
}

describe('claude-agent-acp with Pane\'s patch', () => {
  it('ends the turn Claude starts for an unfinished background command, so the next message is sent', { timeout: 30_000 }, async () => {
    const { runtime, exits } = await chat();
    expect(runtime.isWorkingAlone()).toBe(false);
    await expect(runtime.prompt([{ type: 'text', text: 'hello' }])).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(exits).toEqual([]);
  });

  it.each(['die', 'quit'])('exits with Claude when it stops mid-turn (%s), and never calls the message answered', { timeout: 30_000 }, async word => {
    const { runtime, exits } = await chat();
    await expect(runtime.prompt([{ type: 'text', text: word }])).rejects.toMatchObject({ code: 'CHAT_TURN_FAILED' });
    await expect.poll(() => exits).toMatchObject([{ expected: false, stderr: expect.stringContaining('Claude Code stopped unexpectedly') }]);
    expect(runtime.isAlive()).toBe(false);
  });
});

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolPanel } from '../../../../shared/types/panels';
import type { AccountId } from '../../../../shared/types/agentAccounts';
import type { ChatPanelState, ChatTabView } from '../../../../shared/types/chatTab';
import { ChatTabManager, type ChatTabLauncher, type ChatTabStore } from './manager';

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
  panel(panelId: string) { return this.panels.get(panelId); }
  state(panelId: string): ChatPanelState | undefined { const json = this.saved.get(panelId); return json ? JSON.parse(json) : undefined; }
  commit(panelId: string, state: ChatPanelState): void { this.saved.set(panelId, JSON.stringify(state)); }
}

interface HarnessOptions {
  /** Extra environment for the scripted agent, such as a slow shutdown. */
  env?: Record<string, string>;
  profilesOn?: () => boolean;
  stopTimeoutMs?: number;
  /** The account the Session uses when an agent starts, whether it is signed out, and how it fails another account's conversation: `1` refuses it, else the `errorKind`. */
  account?: () => { id: AccountId; signedOut?: boolean; refusesResumed?: string };
}

/**
 * The scripted agent keeps conversations in a store folder; a launch of the profile `lab/elsewhere` or on
 * the account `claude/elsewhere` uses another folder, so it can't load the conversation (as when a
 * profile's home differs).
 */
function harness(options: HarnessOptions = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'pane-chat-relaunch-'));
  cleanup.push(() => {
    try { rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
    catch (error) {
      // Windows can keep the folder locked after a stop that timed out on a slow-stopping agent
      // (SCRIPTED_AGENT_SLOW_CLOSE_MS); the temporary folder is left for the OS to clean.
      if (process.platform !== 'win32' || !(error instanceof Error && 'code' in error && error.code === 'EBUSY')) throw error;
      console.warn(`[relaunch.test] ${directory} is still locked on Windows, so it was left behind.`);
    }
  });
  const store = new MemoryStore();
  const launched: string[] = [];
  const launcher: ChatTabLauncher = {
    resolve: async (_panel, state) => {
      const profile = state.launch.kind === 'profile' ? state.launch.profile : 'agent';
      const account = options.account?.();
      launched.push(account?.id ?? profile);
      const agentStore = path.join(directory, profile === 'lab/elsewhere' || account?.id === 'claude/elsewhere' ? 'agent-elsewhere' : 'agent');
      return { account: account?.id, command: { executable: process.execPath, args: [AGENT], cwd: directory, env: { ...process.env, ...options.env, SCRIPTED_AGENT_STORE: agentStore, ...(account?.signedOut && { SCRIPTED_AGENT_SIGNED_OUT: '1' }), ...(account?.refusesResumed && { SCRIPTED_AGENT_REFUSES_RESUMED: account.refusesResumed }) } } };
    },
  };
  const spool = path.join(directory, 'spool');
  const conversationChanged = vi.fn();
  const limitChanged = vi.fn();
  const create = () => {
    const manager = new ChatTabManager({ store, onConversationChanged: conversationChanged, onLimitChange: limitChanged, launcher, send: () => undefined, spoolDirectory: spool, profilesOn: options.profilesOn ?? (() => true), stopTimeoutMs: options.stopTimeoutMs });
    cleanup.push(() => manager.stopAll());
    return manager;
  };
  const manager = create();
  const folder = path.join(directory, 'session');
  mkdirSync(folder);
  store.add('p1', { agent: 'claude', launch: { kind: 'profile', profile: 'lab/one' }, cwd: directory, status: 'starting', orchestrationSessionId: 's1', sessionFolder: folder });
  return { manager, store, directory, folder, launched, spool, create, conversationChanged, limitChanged };
}

/** The tab's rows in order: `you: …`, `agent: …`, and `--- divider ---`. */
function rows(view: ChatTabView): string[] {
  return (view.transcript?.messages ?? []).flatMap(message => message.parts.flatMap(part => {
    if (part.type === 'text') return [`${message.role === 'user' ? 'you' : 'agent'}: ${part.text}`];
    if (part.type === 'content' && JSON.stringify(part.content).includes('pane_divider')) return [`--- ${JSON.parse(JSON.stringify(part.content)).text} ---`];
    return [];
  }));
}

/** The divider rows' content, as the renderer reads it. */
function dividerContents(view: ChatTabView): unknown[] {
  return (view.transcript?.messages ?? []).flatMap(message => message.parts.flatMap(part =>
    part.type === 'content' && JSON.stringify(part.content).includes('pane_divider') ? [JSON.parse(JSON.stringify(part.content))] : []));
}

async function idle(manager: ChatTabManager) {
  await expect.poll(() => manager.relaunchPending('p1') || manager.view('p1').status !== 'idle', { timeout: 15_000 }).toBe(false);
}

/** Markdown files left in Pane's private chat-tabs folder (the fallback transcript among them). */
function privateFiles(spool: string): string[] {
  return existsSync(spool) ? readdirSync(spool, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.md')) : [];
}

const transcriptSent = (store: MemoryStore) => store.state('p1')?.receipts?.some(receipt => receipt.operationId.startsWith('transcript:') && receipt.state === 'completed');

describe('chat tab relaunch (T-63 Reload and Switch profile)', () => {
  it('restarts on the new profile after the reply ends, keeps the conversation, and puts the divider back after every replay', { timeout: 40_000 }, async () => {
    const { manager, store, launched, folder, spool, conversationChanged } = harness();
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    const conversation = store.state('p1')?.acpSessionId;
    manager.send('p1', { operationId: 'b', text: 'turn 1' });
    await expect.poll(() => manager.view('p1').status).toBe('working');

    manager.relaunch('p1', { launch: { kind: 'profile', profile: 'lab/two' }, divider: 'Switched to Lab two · conversation kept' });
    // The reply in progress finishes first.
    expect(manager.relaunchPending('p1')).toBe(true);
    await expect.poll(() => manager.receipt('p1', 'b')?.state, { timeout: 15_000 }).toBe('completed');
    await idle(manager);
    expect(conversationChanged).not.toHaveBeenCalled();

    expect(launched).toEqual(['lab/one', 'lab/two']);
    expect(store.state('p1')).toMatchObject({ launch: { kind: 'profile', profile: 'lab/two' }, acpSessionId: conversation });
    expect(store.state('p1')?.relaunch).toBeUndefined();
    expect(store.state('p1')?.loadFallback).toBeUndefined();
    // Review F-7: the unused fallback was private, and is gone; nothing was written to the Session folder.
    expect(existsSync(path.join(folder, 'transcripts'))).toBe(false);
    expect(privateFiles(spool)).toEqual([]);
    const expected = ['you: hello', 'agent: You said: hello', 'you: turn 1', 'agent: .', 'agent: Done.', '--- Switched to Lab two · conversation kept ---'];
    expect(rows(manager.view('p1'))).toEqual(expected);
    // The divider names the profile it switched to and the one before, so each reply keeps its author's photo (T-63 round 5).
    expect(dividerContents(manager.view('p1'))).toEqual([{ type: 'pane_divider', text: 'Switched to Lab two · conversation kept', at: expect.any(String), profile: 'lab/two', previous: 'lab/one' }]);

    // A message after it lands below the divider, and a later restart replays it in the same place.
    manager.send('p1', { operationId: 'c', text: 'after' });
    await expect.poll(() => manager.receipt('p1', 'c')?.state).toBe('completed');
    await manager.restart('p1');
    expect(rows(manager.view('p1'))).toEqual([...expected, 'you: after', 'agent: You said: after']);
    expect(dividerContents(manager.view('p1'))).toMatchObject([{ profile: 'lab/two', previous: 'lab/one' }]);
  });

  it('a message sent while the old agent ends for a switch arrives on the new profile', { timeout: 30_000 }, async () => {
    const { manager, launched } = harness({ env: { SCRIPTED_AGENT_SLOW_CLOSE_MS: '1000' } });
    await manager.ensure('p1');
    manager.relaunch('p1', { launch: { kind: 'profile', profile: 'lab/two' }, divider: 'Switched to Lab two' });
    await expect.poll(() => manager.isRunning('p1'), { interval: 5 }).toBe(false);
    manager.send('p1', { operationId: 'a', text: 'meanwhile' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state, { timeout: 15_000 }).toBe('completed');
    expect(launched).toEqual(['lab/one', 'lab/two']);
  });

  it('a switch asked for while the tab closes starts nothing, and applies once the close has failed', { timeout: 30_000 }, async () => {
    const { manager, launched } = harness();
    await manager.ensure('p1');
    await expect(manager.close('p1', async () => {
      manager.relaunch('p1', { launch: { kind: 'profile', profile: 'lab/two' }, divider: 'Switched to Lab two' });
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(launched).toEqual(['lab/one']);
      throw new Error('disk full');
    })).rejects.toThrow('disk full');
    manager.send('p1', { operationId: 'a', text: 'again' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state, { timeout: 15_000 }).toBe('completed');
    await idle(manager);
    expect(launched.at(-1)).toBe('lab/two');
  });

  it('starts a new conversation given the outgoing transcript when the switch can\'t keep it', { timeout: 30_000 }, async () => {
    const { manager, store, folder, conversationChanged } = harness();
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'remember PERSIMMON' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    const old = store.state('p1')?.acpSessionId;

    const { transcript } = manager.exportConversation('p1');
    const file = path.join(folder, 'transcripts', `${old}.md`);
    expect(transcript).toBe(file);
    manager.relaunch('p1', { launch: { kind: 'profile', profile: 'lab/two' }, divider: 'Switched to Lab two · new Codex conversation, given the transcript', newConversation: { transcript, reason: 'Codex keeps each profile\'s conversations apart.' } });
    await expect.poll(() => transcriptSent(store), { timeout: 15_000 }).toBe(true);
    expect(conversationChanged.mock.calls).toEqual([['p1']]);

    const state = store.state('p1');
    expect(state?.acpSessionId).toBeTruthy();
    expect(state?.acpSessionId).not.toBe(old);
    expect(readFileSync(file, 'utf8')).toContain('remember PERSIMMON');
    const shown = rows(manager.view('p1'));
    expect(shown[0]).toBe('--- Switched to Lab two · new Codex conversation, given the transcript ---');
    // A leading divider has no replies above it, so it names only who writes from here on (QA #1789 finding 3).
    expect(dividerContents(manager.view('p1'))).toEqual([{ type: 'pane_divider', text: expect.any(String), at: expect.any(String), profile: 'lab/two' }]);
    expect(shown[1]).toBe(`you: Codex keeps each profile's conversations apart. The earlier conversation in this Session is saved in ${file}. Read it first, then carry on from where it left off.`);
    // The divider stays at the start of the new conversation after a restart.
    await manager.restart('p1');
    expect(rows(manager.view('p1'))[0]).toBe(shown[0]);
  });

  // Review F-3: the destination never reads its own earlier conversation in place of the outgoing one.
  it('starts an empty outgoing conversation\'s replacement with no transcript, never the tab\'s own earlier one', { timeout: 30_000 }, async () => {
    const { manager, store, folder } = harness();
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'an old Claude conversation' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    const old = store.state('p1')?.acpSessionId;

    manager.relaunch('p1', { launch: { kind: 'profile', profile: 'lab/two' }, divider: 'Switched to Claude · new Claude conversation', newConversation: { reason: 'Claude can\'t continue a Codex conversation.' } });
    await idle(manager);
    expect(store.state('p1')?.acpSessionId).not.toBe(old);
    expect(store.state('p1')?.receipts?.some(receipt => receipt.operationId.startsWith('transcript:'))).toBe(false);
    expect(existsSync(path.join(folder, 'transcripts'))).toBe(false);
    expect(rows(manager.view('p1'))).toEqual(['--- Switched to Claude · new Claude conversation ---']);
  });

  it('refuses to export a conversation that hasn\'t been loaded since Pane started, and exports nothing for an empty one', { timeout: 20_000 }, async () => {
    const { manager, store, create } = harness();
    expect(manager.exportConversation('p1')).toEqual({});
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    await manager.stop('p1', { message: 'Stopped for the test.', next: 'Nothing.' });
    // Stopped in this run: its conversation is still at hand.
    expect(manager.exportConversation('p1').transcript).toBeTruthy();
    // After Pane restarts, the stopped tab's conversation was never replayed.
    await manager.stopAll();
    const restarted = create();
    expect(store.state('p1')?.acpSessionId).toBeTruthy();
    expect(() => restarted.exportConversation('p1')).toThrow(expect.objectContaining({ code: 'CHAT_TRANSCRIPT_UNAVAILABLE' }));
  });

  // Review F-4: the new launch and its handoff are saved before the old agent finishes stopping.
  it('saves the handoff with the new launch before a slow shutdown ends, and delivers it before a message sent meanwhile', { timeout: 30_000 }, async () => {
    const { manager, store, folder } = harness({ env: { SCRIPTED_AGENT_SLOW_CLOSE_MS: '1500' } });
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'remember FIG' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    const { transcript } = manager.exportConversation('p1');

    manager.relaunch('p1', { launch: { kind: 'profile', profile: 'lab/two' }, divider: 'Switched · new conversation, given the transcript', newConversation: { transcript, reason: 'A new conversation.' } });
    // What a quit now would leave: the new launch, and the handoff first in its queue.
    const saved = store.state('p1');
    expect(manager.relaunchPending('p1')).toBe(true);
    expect(saved).toMatchObject({ launch: { kind: 'profile', profile: 'lab/two' }, status: 'starting' });
    expect(saved?.acpSessionId).toBeUndefined();
    expect(saved?.queue?.[0]?.operationId).toMatch(/^transcript:/);
    // A message sent while the old agent stops reaches the new one, after the handoff.
    manager.send('p1', { operationId: 'during', text: 'sent during the stop' });
    await expect.poll(() => manager.receipt('p1', 'during')?.state, { timeout: 20_000 }).toBe('completed');
    const shown = rows(manager.view('p1'));
    expect(shown[1]).toContain(`saved in ${path.join(folder, 'transcripts')}`);
    expect(shown.indexOf('you: sent during the stop')).toBeGreaterThan(1);
    expect(shown).not.toContain('you: remember FIG');
  });

  it('falls back to a new conversation given the transcript when the agent can\'t load it on its new profile', { timeout: 30_000 }, async () => {
    const { manager, store, folder, spool, conversationChanged } = harness();
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'remember KUMQUAT' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    const old = store.state('p1')?.acpSessionId;

    manager.relaunch('p1', { launch: { kind: 'profile', profile: 'lab/elsewhere' }, divider: 'Switched to Lab elsewhere · conversation kept' });
    await expect.poll(() => transcriptSent(store), { timeout: 15_000 }).toBe(true);

    expect(conversationChanged.mock.calls).toEqual([['p1']]);
    const state = store.state('p1');
    expect(state?.status).toBe('idle');
    expect(state?.acpSessionId).not.toBe(old);
    expect(state?.loadFallback).toBeUndefined();
    // Published to the Session folder only now that it hands over (review F-7), and the private copy is gone.
    const file = path.join(folder, 'transcripts', `${old}.md`);
    expect(readFileSync(file, 'utf8')).toContain('remember KUMQUAT');
    expect(privateFiles(spool)).toEqual([]);
    const shown = rows(manager.view('p1'));
    expect(shown[0]).toBe('--- Couldn\'t continue the conversation · new conversation, given the transcript ---');
    expect(shown[1]).toContain(`saved in ${file}`);
  });

  // #1789 review F-1: Profiles turned off while the kept conversation waited on the old agent's stop.
  it('falls back without naming a profile when Profiles turned off before the load failed', { timeout: 30_000 }, async () => {
    let on = true;
    const { manager, store } = harness({ env: { SCRIPTED_AGENT_SLOW_CLOSE_MS: '1500' }, profilesOn: () => on });
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'remember KUMQUAT' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');

    manager.relaunch('p1', { launch: { kind: 'profile', profile: 'lab/elsewhere' }, divider: 'Switched to Lab elsewhere · conversation kept' });
    await expect.poll(() => store.state('p1')?.loadFallback).toBeDefined();
    on = false;
    await expect.poll(() => transcriptSent(store), { timeout: 15_000 }).toBe(true);

    const fallback = 'Couldn\'t continue the conversation · new conversation, given the transcript';
    expect(rows(manager.view('p1'))[0]).toBe(`--- ${fallback} ---`);
    expect(dividerContents(manager.view('p1'))).toEqual([{ type: 'pane_divider', text: fallback, at: expect.any(String) }]);
    const saved = store.state('p1')?.dividers?.find(divider => divider.text === fallback);
    expect(saved).toBeDefined();
    expect(saved?.profile).toBeUndefined();
  });

  it('a stopped tab takes the new launch at once', { timeout: 20_000 }, async () => {
    const { manager, store, launched } = harness();
    await manager.ensure('p1');
    await manager.stop('p1', { message: 'Stopped for the test.', next: 'Nothing.' });
    manager.relaunch('p1', { launch: { kind: 'profile', profile: 'lab/two' }, divider: 'Reloaded Lab two · conversation kept' });
    await idle(manager);
    expect(store.state('p1')?.status).toBe('idle');
    expect(launched.at(-1)).toBe('lab/two');
  });

  // Review F-6: a Switch back while the tab is still stopping from the Switch away.
  it('starts a Switch back only after the stop it follows, which then leaves the new agent running', { timeout: 30_000 }, async () => {
    const { manager, store, launched } = harness({ env: { SCRIPTED_AGENT_SLOW_CLOSE_MS: '1500' }, stopTimeoutMs: 300 });
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'hello' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('completed');
    // The Switch away stops the tab; the stop times out before the slow agent has ended.
    const stopping = manager.stop('p1', { message: 'The Session now runs Codex, in its Codex tab.', next: 'Switch back to use this tab.' });
    // The switch back comes while the old agent is still shutting down.
    await new Promise(resolve => setTimeout(resolve, 100));
    manager.relaunch('p1', { launch: { kind: 'profile', profile: 'lab/two' }, divider: 'Switched to Lab two · conversation kept' });
    await stopping;
    await idle(manager);
    expect(launched).toEqual(['lab/one', 'lab/two']);
    // Long after the timed-out stop would have finished, the new agent still runs and answers.
    await new Promise(resolve => setTimeout(resolve, 2000));
    expect(store.state('p1')).toMatchObject({ status: 'idle', launch: { profile: 'lab/two' } });
    expect(store.state('p1')?.problem).toBeUndefined();
    manager.send('p1', { operationId: 'b', text: 'still here' });
    await expect.poll(() => manager.receipt('p1', 'b')?.state, { timeout: 10_000 }).toBe('completed');
    // The same agent answered: the late stop didn't end it, so nothing started it again.
    expect(launched).toEqual(['lab/one', 'lab/two']);
  });

  // Review F-5: Profiles turned off while a Reload or Switch waited for the reply.
  it('drops a waiting relaunch once Profiles is off, keeping the tab on its launch', { timeout: 30_000 }, async () => {
    let on = true;
    const { manager, store, launched } = harness({ profilesOn: () => on });
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'b', text: 'turn 1' });
    await expect.poll(() => manager.view('p1').status).toBe('working');
    manager.relaunch('p1', { launch: { kind: 'profile', profile: 'lab/two', fromSession: true }, divider: 'Switched to Lab two · conversation kept' });
    on = false;
    await expect.poll(() => manager.receipt('p1', 'b')?.state, { timeout: 15_000 }).toBe('completed');
    await idle(manager);
    expect(launched).toEqual(['lab/one']);
    expect(store.state('p1')?.relaunch).toBeUndefined();
    expect(store.state('p1')?.launch).toEqual({ kind: 'profile', profile: 'lab/one' });
  });
});

describe('a chat that stops at its account\'s usage limit', () => {
  const GO_ON = 'you: Your last turn stopped at a usage limit before it was finished. Go on from where it stopped.';
  const onAccount = (id: AccountId) => { const state = { id, signedOut: false }; return { state, account: () => state }; };
  /** The tab after a reply and a turn that stopped at the limit. */
  async function stopped(options: HarnessOptions) {
    const tab = harness(options);
    await tab.manager.ensure('p1');
    tab.manager.send('p1', { operationId: 'a', text: 'remember QUINCE' });
    await expect.poll(() => tab.manager.receipt('p1', 'a')?.state).toBe('completed');
    tab.manager.send('p1', { operationId: 'b', text: 'limit' });
    await expect.poll(() => tab.manager.receipt('p1', 'b')?.state).toBe('failed');
    return tab;
  }

  it('says so with the reset time and the account, also after Pane restarts, until another turn starts', { timeout: 30_000 }, async () => {
    const { manager, store, create, limitChanged } = await stopped(onAccount('claude/main'));
    const limit = manager.usageLimit('p1');
    expect(limit).toMatchObject({ words: 'You\'ve hit your session limit \u00b7 resets 3pm', account: 'claude/main' });
    expect(Date.parse(limit?.resetsAt ?? '')).toBeGreaterThan(Date.now());
    expect(manager.view('p1').status).toBe('idle');
    expect(limitChanged).toHaveBeenCalledTimes(1);
    expect(create().usageLimit('p1')).toEqual(limit);

    manager.send('p1', { operationId: 'c', text: 'hello again' });
    await expect.poll(() => manager.receipt('p1', 'c')?.state).toBe('completed');
    expect(store.state('p1')?.limit).toBeUndefined();
    expect(limitChanged).toHaveBeenCalledTimes(2);

    // A message from Pane, an agent or a loop leaves out whose it was; one typed in the chat says so.
    expect(limit).not.toHaveProperty('person');
    manager.send('p1', { operationId: 'd', text: 'limit' }, true);
    await expect.poll(() => manager.usageLimit('p1')?.person).toBe(true);
  });

  it('knows the vendor\'s words alone, and takes no other failure for a limit', { timeout: 30_000 }, async () => {
    const { manager } = harness(onAccount('claude/main'));
    await manager.ensure('p1');
    manager.send('p1', { operationId: 'a', text: 'limit words' });
    await expect.poll(() => manager.receipt('p1', 'a')?.state).toBe('failed');
    expect(manager.usageLimit('p1')).toEqual({ at: expect.any(String), words: 'You\'ve hit your weekly limit \u00b7 resets 3pm', account: 'claude/main' });
    // One model's limit leaves the account's other models, so the account isn't used up.
    for (const [operationId, text] of [['b', 'suggest fail'], ['c', 'limit model']]) {
      manager.send('p1', { operationId, text });
      await expect.poll(() => manager.receipt('p1', operationId)?.state).toBe('failed');
      expect(manager.usageLimit('p1')).toBeUndefined();
    }
  });

  it('goes on in the same conversation on the other account, with Profiles off too', { timeout: 30_000 }, async () => {
    const { state, account } = onAccount('claude/main');
    const { manager, store, launched, spool, conversationChanged } = await stopped({ account, profilesOn: () => false });
    const conversation = store.state('p1')?.acpSessionId;
    // Nothing moves until the person asks.
    expect(launched).toEqual(['claude/main']);

    state.id = 'claude/work';
    manager.continueOnAccount('p1', 'Moved to another Claude account');
    await expect.poll(() => rows(manager.view('p1')).at(-1), { timeout: 15_000 }).toContain('agent: You said: Your last turn stopped');
    expect(launched).toEqual(['claude/main', 'claude/work']);
    expect(store.state('p1')).toMatchObject({ acpSessionId: conversation, launch: { kind: 'profile', profile: 'lab/one' } });
    expect(manager.usageLimit('p1')).toBeUndefined();
    expect(conversationChanged).not.toHaveBeenCalled();
    expect(privateFiles(spool)).toEqual([]);
    const shown = rows(manager.view('p1'));
    expect(shown).toContain('you: remember QUINCE');
    expect(shown.slice(-3)).toEqual(['--- Moved to another Claude account ---', GO_ON, expect.stringContaining('agent: You said:')]);
  });

  it('starts a new conversation given the transcript when the other account can\'t open this one, and asks once', { timeout: 30_000 }, async () => {
    const { state, account } = onAccount('claude/main');
    const { manager, store } = await stopped({ account });
    state.id = 'claude/elsewhere';
    manager.continueOnAccount('p1', 'Moved to another Claude account');
    await expect.poll(() => transcriptSent(store), { timeout: 15_000 }).toBe(true);
    const shown = rows(manager.view('p1'));
    expect(shown[0]).toBe('--- Couldn\'t continue the conversation \u00b7 new conversation, given the transcript ---');
    expect(shown[1]).toContain('couldn\'t continue this Session\'s conversation on the other account, so Pane started a new one.');
    expect(shown).not.toContain(GO_ON);
  });

  it('starts over the same way when the other account opens the conversation but refuses to go on with it', { timeout: 30_000 }, async () => {
    const { state, account } = onAccount('claude/main');
    const { manager, store, launched } = await stopped({ account, profilesOn: () => false });
    const old = store.state('p1')?.acpSessionId;
    Object.assign(state, { id: 'claude/work', refusesResumed: '1' });
    manager.continueOnAccount('p1', 'Moved to another Claude account');
    await expect.poll(() => transcriptSent(store), { timeout: 20_000 }).toBe(true);
    await idle(manager);
    expect(store.state('p1')?.acpSessionId).not.toBe(old);
    const shown = rows(manager.view('p1'));
    expect(shown[0]).toBe('--- Couldn\'t continue the conversation \u00b7 new conversation, given the transcript ---');
    expect(shown[1]).toContain('couldn\'t continue this Session\'s conversation on the other account, so Pane started a new one.');
    // Once: the new conversation's own turns are the agent's to fail.
    expect(launched).toEqual(['claude/main', 'claude/work', 'claude/work']);
  });

  it('starts over also in a worker\'s chat, which has no Session folder for the transcript', { timeout: 30_000 }, async () => {
    const { state, account } = onAccount('claude/main');
    const { manager, store } = await stopped({ account });
    store.commit('p1', { ...store.state('p1')!, sessionFolder: undefined });
    Object.assign(state, { id: 'claude/work', refusesResumed: '1' });
    manager.continueOnAccount('p1', 'Moved to another Claude account');
    await expect.poll(() => transcriptSent(store), { timeout: 20_000 }).toBe(true);
    const handed = /saved in (\S+\.md)/.exec(rows(manager.view('p1')).join('\n'))?.[1];
    expect(readFileSync(handed ?? '', 'utf8')).toContain('remember QUINCE');

    // The new conversation was told to read that file, so moving on once more leaves it in place.
    await idle(manager);
    manager.send('p1', { operationId: 'c', text: 'limit' });
    await expect.poll(() => manager.receipt('p1', 'c')?.state).toBe('failed');
    Object.assign(state, { id: 'claude/main', refusesResumed: undefined });
    manager.continueOnAccount('p1', 'Moved to another Claude account');
    await expect.poll(() => rows(manager.view('p1')).at(-1), { timeout: 15_000 }).toContain('agent: You said: Your last turn stopped');
    expect(readFileSync(handed ?? '', 'utf8')).toContain('remember QUINCE');
  });

  it('keeps the conversation when the other account\'s first turn fails for a reason that passes', { timeout: 30_000 }, async () => {
    const { state, account } = onAccount('claude/main');
    const { manager, store, launched } = await stopped({ account });
    const conversation = store.state('p1')?.acpSessionId;
    Object.assign(state, { id: 'claude/work', refusesResumed: 'overloaded' });
    manager.continueOnAccount('p1', 'Moved to another Claude account');
    await expect.poll(() => store.state('p1')?.receipts?.at(-1), { timeout: 15_000 }).toMatchObject({ operationId: expect.stringMatching(/^continue:/), state: 'failed' });
    await idle(manager);
    expect(store.state('p1')?.acpSessionId).toBe(conversation);
    expect(launched).toEqual(['claude/main', 'claude/work']);
  });

  it('still starts on the other account, and says so in the chat, when "go on" can\'t be saved', { timeout: 30_000 }, async () => {
    const { state, account } = onAccount('claude/main');
    const { manager, store, launched } = await stopped({ account });
    const commit = store.commit.bind(store);
    vi.spyOn(store, 'commit').mockImplementation((panelId, next) => {
      if (next.queue?.some(item => item.operationId.startsWith('continue:'))) throw new Error('disk full');
      commit(panelId, next);
    });
    state.id = 'claude/work';
    manager.continueOnAccount('p1', 'Moved to another Claude account');
    await expect.poll(() => launched, { timeout: 15_000 }).toEqual(['claude/main', 'claude/work']);
    await idle(manager);
    expect(manager.view('p1').notice).toMatch(/was not asked to go on \(.*disk full.*\)/);
  });

  it('keeps the conversation when the other account turns out signed out, and goes on once it is signed in', { timeout: 30_000 }, async () => {
    const { state, account } = onAccount('claude/main');
    const { manager, store } = await stopped({ account });
    const conversation = store.state('p1')?.acpSessionId;
    Object.assign(state, { id: 'claude/work', signedOut: true });
    manager.continueOnAccount('p1', 'Moved to another Claude account');
    await expect.poll(() => store.state('p1')?.problem?.code, { timeout: 15_000 }).toBe('signed-out');
    expect(store.state('p1')?.acpSessionId).toBe(conversation);

    state.signedOut = false;
    await manager.restart('p1');
    await expect.poll(() => rows(manager.view('p1')).at(-1), { timeout: 15_000 }).toContain('agent: You said: Your last turn stopped');
    expect(store.state('p1')?.acpSessionId).toBe(conversation);
  });
});

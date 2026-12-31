import Database from 'better-sqlite3-multiple-ciphers';
import { classifyChatLine } from '../../../../shared/agentMessagePresentation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentMessageService, type AgentMessageHost, type MessagePanelInfo, type MessageTypeResult } from './agentMessageService';
import { AgentMessageStore } from './agentMessageStore';

/** A fake Pane: tabs by id, what was typed into each, and which are down or busy. */
class FakeHost implements AgentMessageHost {
  panels = new Map<string, MessagePanelInfo>();
  typed: Array<{ panelId: string; text: string }> = [];
  down = new Set<string>();
  busy = new Set<string>();
  orchestrators = new Map<string, string>();
  resumes: string[] = [];
  resumeError: Error | undefined;
  /** When set, a resume returns false: Pane could not start the tab, and nothing threw. */
  resumeRefused = false;
  typeResult: MessageTypeResult = 'delivered';
  /** When set, typing waits for this before it finishes (a slow agent prompt). */
  typingGate: Promise<void> | undefined;

  add(panelId: string, name: string, extra: Partial<MessagePanelInfo> = {}): void {
    this.panels.set(panelId, { panelId, paneId: `pane-${panelId}`, sessionId: null, name, orchestrator: false, agent: true, ...extra });
  }
  panel(panelId: string): MessagePanelInfo | null { return this.panels.get(panelId) ?? null; }
  orchestratorPanel(sessionId: string): string | null { return this.orchestrators.get(sessionId) ?? null; }
  isPanelDown(panelId: string): Promise<boolean> { return Promise.resolve(this.down.has(panelId)); }
  /** Runs as a resume starts (a Session handoff while the tab restarts, say). */
  onResume: (() => void) | undefined;
  resumePanel(panelId: string): Promise<boolean> {
    this.resumes.push(panelId);
    this.onResume?.();
    if (this.resumeError) return Promise.reject(this.resumeError);
    if (this.resumeRefused) return Promise.resolve(false);
    this.down.delete(panelId);
    return Promise.resolve(true);
  }
  isMidTurn(panelId: string): boolean { return this.busy.has(panelId); }
  /** When set, the composer-draft check waits for this (a slow readiness check). */
  draftGate: Promise<void> | undefined;
  async hasUnsentText(): Promise<boolean> {
    if (this.draftGate) await this.draftGate;
    return false;
  }
  /** Every typing attempt, delivered or not. */
  attempts = 0;
  /** Tabs that turn out closed when typed into. */
  goneOnType = new Set<string>();
  /** Tabs where no agent shows its prompt. */
  notReady = new Set<string>();
  async typeIntoTab(panelId: string, text: string): Promise<MessageTypeResult> {
    this.attempts += 1;
    const result = this.goneOnType.has(panelId) ? 'gone' : this.notReady.has(panelId) ? 'not-ready' : this.typeResult;
    if (result === 'delivered') this.typed.push({ panelId, text });
    if (this.typingGate) await this.typingGate;
    return result;
  }
  getsEvents: ((sessionId: string) => boolean) | undefined;
  /** Whether this computer can send to the one a Session moved to. */
  reachable = true;
  nameOf(move: { machine: string }): Promise<string | undefined> { return Promise.resolve(this.reachable ? move.machine : undefined); }
  log(): void { /* quiet */ }
}

describe('AgentMessageService', () => {
  let db: Database.Database;
  let host: FakeHost;
  let service: AgentMessageService;
  let clock = 1_000;
  beforeEach(() => {
    db = new Database(':memory:');
    host = new FakeHost();
    clock = 1_000;
    service = new AgentMessageService(new AgentMessageStore(db), host, () => clock);
    host.add('a', 'the "Omni Chat" Session orchestrator', { sessionId: 's1', orchestrator: true });
    host.add('b', 'the "Billing" Session orchestrator', { sessionId: 's2', orchestrator: true });
  });
  afterEach(() => db.close());

  it("gives an agent's message an id and ends it with the reply line", () => {
    const sent = service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Is the API frozen?' });
    expect(sent?.ref).toBe('M-1');
    expect(sent?.text).toBe('Is the API frozen?\n\nReply with runpane reply M-1 "…": it reaches the "Omni Chat" Session orchestrator, who never sees your own chat.');
    service.finishMessage(1, { ok: true });
    expect(service.show(1).message).toMatchObject({ state: 'delivered', sender: { panelId: 'a' }, receiver: { panelId: 'b' }, text: 'Is the API frozen?' });
  });

  it('guides a worker to point at its report and keeps the hint out of the chat message', () => {
    host.add('worker', 'Build', { sessionId: 's1' });
    const sent = service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'worker', body: 'Run the build.' })!;
    expect(sent.text).toContain('runpane reply M-1');
    expect(sent.text).toContain('runpane report');
    expect(sent.text).toContain('"Done; see my report."');
    expect(classifyChatLine(sent.text)).toMatchObject({ ref: 'M-1', sender: { name: 'Omni Chat' }, body: 'Run the build.' });
    // A message that needs no reply doesn't ask for one.
    expect(service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'worker', body: 'Carry on.', expectReply: false })!.text).not.toContain('see my report');
  });

  it('leaves what the person sends untouched: the app, --source user, a shell tab, and a tab writing to itself', () => {
    host.add('shell', 'Terminal', { agent: false });
    expect(service.beginMessage({ callerPanelId: undefined, receiverPanelId: 'b', body: 'hi' })).toBeUndefined();
    expect(service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'hi', source: 'user' })).toBeUndefined();
    expect(service.beginMessage({ callerPanelId: 'shell', receiverPanelId: 'b', body: 'hi' })).toBeUndefined();
    expect(service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'shell', body: 'pwd' })).toBeUndefined();
    expect(service.beginMessage({ callerPanelId: 'b', receiverPanelId: 'b', body: 'hi' })).toBeUndefined();
    expect(service.list()).toEqual([]);
  });

  it("types the reply into the sender's tab, naming the original, and marks the original answered", async () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Is the API frozen?' });
    service.finishMessage(1, { ok: true });
    const result = await service.reply({ to: 1, body: 'Yes, until Friday.', callerPanelId: 'b' });
    expect(result.delivery).toBe('delivered');
    expect(host.typed).toEqual([{ panelId: 'a', text: 'reply: M-1 → "Yes, until Friday." (from the "Billing" Session orchestrator) [M-2] — if a waiting command already returned this reply, act on it once.' }]);
    const shown = service.show(1);
    expect(shown.message).toMatchObject({ state: 'answered', replies: ['M-2'] });
    expect(shown.replies[0]).toMatchObject({ ref: 'M-2', kind: 'reply', replyTo: 'M-1', state: 'delivered', deliveredVia: 'tab' });
  });

  it('gives a reply the command that answers it only when it asks for an answer, also after a restart', async () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    host.busy.add('a');
    await service.reply({ to: 1, body: 'Which one?', callerPanelId: 'b', expectReply: true });
    host.busy.delete('a');
    const restarted = new AgentMessageService(new AgentMessageStore(db), host, () => clock);
    restarted.start();
    await restarted.flush();
    expect(host.typed.map(entry => entry.text)).toEqual(['reply: M-1 → "Which one?" (from the "Billing" Session orchestrator) [M-2; answer it with runpane reply M-2 "…"] — if a waiting command already returned this reply, act on it once.']);
    // Any reply can still be answered.
    await restarted.reply({ to: 2, body: 'The first.', callerPanelId: 'a' });
    expect(host.typed[1]).toEqual({ panelId: 'b', text: 'reply: M-2 → "The first." (from the "Omni Chat" Session orchestrator) [M-3] — if a waiting command already returned this reply, act on it once.' });
  });

  it("waits while the sender's tab is mid-turn, then types it when it is at its prompt", async () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    host.busy.add('a');
    expect((await service.reply({ to: 1, body: 'A', callerPanelId: 'b' })).delivery).toBe('queued');
    expect(service.queuedFor('a').map(reply => reply.ref)).toEqual(['M-2']);
    host.busy.delete('a');
    await service.flush();
    expect(host.typed).toHaveLength(1);
    expect(service.queuedFor('a')).toEqual([]);
  });

  it("resumes a sender's tab that is down, then delivers", async () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    host.down.add('a');
    await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
    expect(host.resumes).toEqual(['a']);
    await service.flush();
    expect(host.typed.map(entry => entry.panelId)).toEqual(['a']);
  });

  it("follows an orchestrator's Session to its current tab after the tab was replaced", async () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    host.panels.delete('a');
    host.add('a2', 'the "Omni Chat" Session orchestrator', { sessionId: 's1', orchestrator: true });
    host.orchestrators.set('s1', 'a2');
    await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
    expect(host.typed.map(entry => entry.panelId)).toEqual(['a2']);
  });

  it("says a reply is undelivered when the sender's tab is gone for good", async () => {
    host.add('w', 'Worker');
    service.beginMessage({ callerPanelId: 'w', receiverPanelId: 'b', body: 'Q' });
    host.panels.delete('w');
    const result = await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
    expect(result.delivery).toBe('undelivered');
    expect(result.reply.undeliveredReason).toBe('its tab closed');
    // The command said so itself: no note on top.
    expect(service.list()).toHaveLength(2);
  });

  it('tells the agent that sent a queued reply when it turns out later that it cannot be delivered', async () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    host.busy.add('a');
    expect((await service.reply({ to: 1, body: 'A', callerPanelId: 'b' })).delivery).toBe('queued');
    host.busy.delete('a');
    host.typeResult = 'unsupported';
    await service.flush();
    host.typeResult = 'delivered';
    await service.flush();
    expect(host.typed).toEqual([{ panelId: 'b', text: expect.stringMatching(/^reply: M-2 → "Pane didn't type it into the "Omni Chat" Session orchestrator's tab: .*" \(from Pane\) \[M-3\]$/u) }]);
  });

  it('keeps a reply for a tab that is not ready, gives up after 30 seconds without a break, and holds up no other tab', async () => {
    host.add('c', 'Worker');
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    service.beginMessage({ callerPanelId: 'c', receiverPanelId: 'b', body: 'Q2' });
    host.notReady.add('a');
    expect((await service.reply({ to: 1, body: 'A', callerPanelId: 'b' })).delivery).toBe('queued');
    expect((await service.reply({ to: 2, body: 'A2', callerPanelId: 'b' })).delivery).toBe('delivered');
    const later = async (ms: number) => { clock += ms; await service.flush(); return service.show(3).message; };
    expect(await later(29_000)).toMatchObject({ state: 'queued' });
    // The agent is there after all, mid-turn: the wait starts again.
    host.busy.add('a');
    await later(1_000);
    host.busy.delete('a');
    expect(await later(1_000)).toMatchObject({ state: 'queued' });
    expect(await later(29_000)).toMatchObject({ state: 'queued' });
    expect(await later(1_000)).toMatchObject({ state: 'undelivered', undeliveredReason: 'no agent was ready at its prompt there' });
  });

  it('types a reply once when its tab gets ready in time', async () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    host.notReady.add('a');
    await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
    host.notReady.delete('a');
    clock += 20_000;
    await service.flush();
    await service.flush();
    expect(host.typed).toEqual([{ panelId: 'a', text: expect.stringContaining('reply: M-1 → "A"') }]);
  });

  it('names the tab it tried, not the one that asked, after the Session switched orchestrator', async () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    host.add('new', 'the "Omni Chat" Session orchestrator', { sessionId: 's1', orchestrator: true });
    host.orchestrators.set('s1', 'new');
    host.typeResult = 'unsupported';
    const { next } = await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
    expect(next).toContain('runpane panels screen --panel new');
    expect(next).toContain('runpane panels submit --panel new');
    expect(next).not.toContain('--panel a');
  });

  it('adds no note about a note that cannot be delivered either, or for a reply a shell tab sent', async () => {
    host.add('shell', 'Terminal', { agent: false });
    for (const callerPanelId of ['b', 'shell']) {
      const asked = service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      host.busy.add('a');
      await service.reply({ to: asked?.number ?? 0, body: 'A', callerPanelId });
      host.busy.delete('a');
      host.typeResult = 'unsupported';
      for (let tick = 0; tick < 4; tick += 1) await service.flush();
    }
    // Two questions, two replies and one note, all settled.
    expect(service.list().map(message => message.state)).toEqual(['undelivered', 'answered', 'undelivered', 'undelivered', 'answered']);
  });

  it('keeps queued replies across a restart', async () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    host.busy.add('a');
    await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
    const restarted = new AgentMessageService(new AgentMessageStore(db), host, () => clock);
    host.busy.delete('a');
    restarted.start();
    await restarted.flush();
    expect(host.typed.map(entry => entry.text)).toEqual([expect.stringContaining('reply: M-1 → "A"')]);
  });

  it('says a message Pane stopped in the middle of sending may not have arrived, instead of still "sending"', () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Ship it', operationId: 'op-1' });
    const restarted = new AgentMessageService(new AgentMessageStore(db), host, () => clock);
    restarted.start();
    expect(restarted.show(1).message).toMatchObject({ state: 'undelivered', undeliveredReason: 'Pane stopped while sending it, so it may or may not have arrived' });
    // The sender's retry of the same submit still settles it.
    restarted.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Ship it', operationId: 'op-1' });
    restarted.finishMessage(1, { ok: true });
    expect(restarted.show(1).message).toMatchObject({ state: 'delivered', undeliveredReason: null });
  });

  it('types the replies a restart left waiting in the order they were sent, once their tab has been resumed', async () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    host.busy.add('a');
    await service.reply({ to: 1, body: 'First', callerPanelId: 'b' });
    await service.reply({ to: 1, body: 'Second', callerPanelId: 'b' });
    host.busy.delete('a');
    host.down.add('a');
    const restarted = new AgentMessageService(new AgentMessageStore(db), host, () => clock);
    restarted.start();
    for (let tick = 0; tick < 3; tick += 1) await restarted.flush();
    expect(host.resumes).toEqual(['a']);
    expect(host.typed.map(entry => entry.text)).toEqual([expect.stringContaining('"First"'), expect.stringContaining('"Second"')]);
  });

  it('refuses a reply to a message that does not exist, and an empty reply', async () => {
    await expect(service.reply({ to: 9, body: 'A', callerPanelId: 'b' })).rejects.toMatchObject({ code: 'ERR_MESSAGE_NOT_FOUND' });
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    await expect(service.reply({ to: 1, body: '  ', callerPanelId: 'b' })).rejects.toMatchObject({ code: 'ERR_RUNPANE_INVALID_ARGUMENT' });
  });

  it("lists a tab's messages, sent and received, newest first", async () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
    expect(service.list({ panelId: 'a' }).map(message => message.ref)).toEqual(['M-2', 'M-1']);
  });

  it('records a failed submit as undelivered', () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    service.finishMessage(1, { ok: false, reason: 'the composer was not found' });
    expect(service.show(1).message).toMatchObject({ state: 'undelivered', undeliveredReason: 'the composer was not found' });
  });

  // Must-Fix 3: the Session's current orchestrator tab wins, even while the old tab still exists.

  it("sends a reply to the Session's current orchestrator tab while the old one still exists", async () => {
    service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
    host.add('a2', 'the "Omni Chat" Session orchestrator', { sessionId: 's1', orchestrator: true });
    host.orchestrators.set('s1', 'a2');
    await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
    expect(host.typed.map(entry => entry.panelId)).toEqual(['a2']);
  });

  // Must-Fix 4: a resume that throws is a failed resume; after the tries, the reply says why.

  it.each([
    { how: 'throws', resumeError: new Error('the launch command is missing'), reason: 'it would not restart: the launch command is missing' },
    { how: 'does not start the tab', resumeRefused: true, reason: 'it would not restart' },
  ])('counts a resume that $how as failed, and gives up with a saved reason', async ({ resumeError, resumeRefused = false, reason }) => {
    host.add('w', 'Worker');
    service.beginMessage({ callerPanelId: 'w', receiverPanelId: 'b', body: 'Q' });
    host.down.add('w');
    host.resumeError = resumeError;
    host.resumeRefused = resumeRefused;
    await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
    await service.flush();
    await service.flush();
    await service.flush();
    expect(host.resumes).toEqual(['w', 'w', 'w']);
    expect(service.show(1).replies[0]).toMatchObject({ state: 'undelivered', undeliveredReason: reason });
    const restarted = new AgentMessageService(new AgentMessageStore(db), host, () => clock);
    restarted.start();
    await restarted.flush();
    expect(host.resumes).toHaveLength(3);
  });

  // Must-Fix 5: a replayed submit (same operation id) is the same message with the same text.

  it('gives a replayed submit the same message id and text', () => {
    const first = service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q', operationId: 'op-1' });
    service.finishMessage(1, { ok: true });
    const again = service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q', operationId: 'op-1' });
    expect(again).toEqual(first);
    expect(service.list().map(message => message.ref)).toEqual(['M-1']);
    expect(service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q', operationId: 'op-2' })?.ref).toBe('M-2');
  });

  it("pages a tab's messages back with before, newest first", async () => {
    for (let index = 0; index < 5; index++) service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: `Q${index}` });
    expect(service.list({ panelId: 'a', limit: 2 }).map(message => message.ref)).toEqual(['M-5', 'M-4']);
    expect(service.list({ panelId: 'a', limit: 2, before: 4 }).map(message => message.ref)).toEqual(['M-3', 'M-2']);
    expect(service.list({ panelId: 'a', limit: 2, before: 2 }).map(message => message.ref)).toEqual(['M-1']);
    expect(service.list({ panelId: 'a', before: 1 })).toEqual([]);
  });

  // T-109: --await-reply and messages wait only watch. Every reply is typed into the sender's tab once,
  // through the outbox, and the wait returns the first reply record as soon as it exists.
  describe('waiting for a reply (read-only)', () => {
    const typedReplies = () => host.typed.filter(entry => entry.text.startsWith('reply: '));

    it('returns a reply that is already there, and it is still typed into the tab once', async () => {
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
      await expect(service.waitForReply(1, 10)).resolves.toMatchObject({ ref: 'M-2', text: 'A', deliveredVia: 'tab' });
      expect(typedReplies()).toEqual([{ panelId: 'a', text: expect.stringContaining('reply: M-1 → "A"') }]);
    });

    it('returns a reply that arrives while it waits, and it is still typed into the tab once', async () => {
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      const waiting = service.waitForReply(1, 1000, undefined);
      await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
      await expect(waiting).resolves.toMatchObject({ ref: 'M-2', text: 'A' });
      expect(typedReplies()).toHaveLength(1);
    });

    it('returns a reply that arrived between the send and the wait while the tab was busy, and types it once the tab is free', async () => {
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      host.busy.add('a');
      await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
      await expect(service.waitForReply(1, 10)).resolves.toMatchObject({ ref: 'M-2', state: 'queued' });
      expect(host.typed).toEqual([]);
      host.busy.delete('a');
      await service.flush();
      expect(typedReplies()).toHaveLength(1);
      expect(service.show(1).replies[0]).toMatchObject({ state: 'delivered', deliveredVia: 'tab' });
    });

    it('still types a queued reply after the waiter answers it', async () => {
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      host.busy.add('a');
      const waiting = service.waitForReply(1, 1000);
      await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
      await expect(waiting).resolves.toMatchObject({ ref: 'M-2', state: 'queued' });
      await service.reply({ to: 2, body: 'Thanks', callerPanelId: 'a' });
      expect(service.show(2).message).toMatchObject({ state: 'queued', replies: ['M-3'] });
      host.busy.delete('a');
      await service.flush();
      expect(host.typed.filter(entry => entry.panelId === 'a')).toHaveLength(1);
      expect(service.show(2).message).toMatchObject({ state: 'answered', deliveredVia: 'tab', replies: ['M-3'] });
    });

    it('answers as soon as the reply is recorded, before its typing ends', async () => {
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      let open: () => void = () => undefined;
      host.typingGate = new Promise<void>(resolve => { open = resolve; });
      const waiting = service.waitForReply(1, 1000);
      const replying = service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
      await expect(waiting).resolves.toMatchObject({ ref: 'M-2' });
      open();
      await replying;
      expect(typedReplies()).toHaveLength(1);
    });

    it('times out with nothing, and a later reply is typed into the tab once', async () => {
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      await expect(service.waitForReply(1, 5)).resolves.toBeUndefined();
      await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
      expect(typedReplies()).toHaveLength(1);
      expect(service.listenerCount('changed')).toBe(0);
    });

    it('returns nothing when aborted, before or during the wait, and leaves no listener', async () => {
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      const early = new AbortController();
      early.abort();
      await expect(service.waitForReply(1, 1000, early.signal)).resolves.toBeUndefined();
      const later = new AbortController();
      const waiting = service.waitForReply(1, 1000, later.signal);
      later.abort();
      await expect(waiting).resolves.toBeUndefined();
      expect(service.listenerCount('changed')).toBe(0);
      await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
      expect(typedReplies()).toHaveLength(1);
    });

    it('returns the first of two replies, and types each into the tab once, in order', async () => {
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      host.add('c', 'Worker C');
      let open: () => void = () => undefined;
      host.typingGate = new Promise<void>(resolve => { open = resolve; });
      const waiting = service.waitForReply(1, 1000);
      const first = service.reply({ to: 1, body: 'A1', callerPanelId: 'b' });
      const second = service.reply({ to: 1, body: 'A2', callerPanelId: 'c' });
      await expect(waiting).resolves.toMatchObject({ ref: 'M-2', text: 'A1' });
      open();
      host.typingGate = undefined;
      await Promise.all([first, second]);
      await service.flush();
      expect(typedReplies().map(entry => entry.text)).toEqual([expect.stringContaining('"A1"'), expect.stringContaining('"A2"')]);
      await expect(service.waitForReply(1, 10)).resolves.toMatchObject({ text: 'A1' });
    });

    it("types the reply into the Session's new orchestrator once when the Session switches during a wait, and the wait still returns it", async () => {
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      const waiting = service.waitForReply(1, 1000, undefined);
      host.add('a2', 'the "Omni Chat" Session orchestrator', { sessionId: 's1', orchestrator: true });
      host.orchestrators.set('s1', 'a2');
      await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
      await expect(waiting).resolves.toMatchObject({ ref: 'M-2', text: 'A' });
      expect(typedReplies()).toEqual([{ panelId: 'a2', text: expect.stringContaining('reply: M-1 → "A"') }]);
    });

    it('tells the receiver it may already have the reply from a waiting command', async () => {
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
      expect(typedReplies()[0]?.text).toMatch(/if a waiting command already returned this reply, act on it once\.$/u);
    });

    it('refuses to wait on a message that does not exist', async () => {
      await expect(service.waitForReply(99, 10)).rejects.toMatchObject({ code: 'ERR_MESSAGE_NOT_FOUND' });
    });
  });
  // Review 8, Must-Fix 1: the route is read again at the delivery boundary, after every await before typing.
  describe('a Session handoff during delivery', () => {
    const replyLines = () => host.typed.filter(entry => entry.text.startsWith('reply: '));
    const handOff = () => {
      host.add('a2', 'the "Omni Chat" Session orchestrator', { sessionId: 's1', orchestrator: true });
      host.orchestrators.set('s1', 'a2');
    };

    it("types the reply into the new orchestrator when the Session switches during the old tab's readiness check", async () => {
      host.orchestrators.set('s1', 'a');
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      let open: () => void = () => undefined;
      host.draftGate = new Promise<void>(resolve => { open = resolve; });
      const replying = service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
      await Promise.resolve();
      handOff();
      open();
      host.draftGate = undefined;
      await replying;
      await service.flush();
      expect(replyLines()).toEqual([{ panelId: 'a2', text: expect.stringContaining('reply: M-1 → "A"') }]);
      expect(service.show(1).replies[0]).toMatchObject({ state: 'delivered', deliveredVia: 'tab' });
    });

    it('does not settle the reply undelivered when the old tab closes during the check and the Session has a new orchestrator', async () => {
      host.orchestrators.set('s1', 'a');
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      let open: () => void = () => undefined;
      host.draftGate = new Promise<void>(resolve => { open = resolve; });
      const replying = service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
      await Promise.resolve();
      handOff();
      host.panels.delete('a');
      open();
      host.draftGate = undefined;
      await replying;
      await service.flush();
      expect(replyLines().map(entry => entry.panelId)).toEqual(['a2']);
      expect(service.show(1).replies[0]).toMatchObject({ state: 'delivered' });
    });

    it('tries the new orchestrator when the old tab turns out gone while being typed into', async () => {
      host.orchestrators.set('s1', 'a');
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      let open: () => void = () => undefined;
      host.typingGate = new Promise<void>(resolve => { open = resolve; });
      host.goneOnType.add('a');
      const replying = service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
      await vi.waitFor(() => expect(host.attempts).toBe(1));
      handOff();
      host.panels.delete('a');
      host.typingGate = undefined;
      open();
      await replying;
      await service.flush();
      expect(replyLines().map(entry => entry.panelId)).toEqual(['a2']);
      expect(service.show(1).replies[0]).toMatchObject({ state: 'delivered' });
    });
    // Review 9: a reroute restarts the ordered scan, so later replies never jump ahead of the one that moved.
    it('keeps two queued replies in order in the new orchestrator when the Session switches during the first one\'s readiness check', async () => {
      host.orchestrators.set('s1', 'a');
      host.add('c', 'Worker C');
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      host.busy.add('a');
      await service.reply({ to: 1, body: 'A1', callerPanelId: 'b' });
      await service.reply({ to: 1, body: 'A2', callerPanelId: 'c' });
      host.busy.delete('a');
      let open: () => void = () => undefined;
      host.draftGate = new Promise<void>(resolve => { open = resolve; });
      const flushing = service.flush();
      await Promise.resolve();
      handOff();
      host.draftGate = undefined;
      open();
      await flushing;
      await service.flush();
      expect(replyLines().map(entry => [entry.panelId, entry.text.match(/"(A\d)"/u)?.[1]])).toEqual([['a2', 'A1'], ['a2', 'A2']]);
    });

    it("doesn't count a failed resume against a reply whose route moved while the old tab restarted", async () => {
      host.orchestrators.set('s1', 'a');
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      host.down.add('a');
      host.resumeError = new Error('no agent');
      await service.reply({ to: 1, body: 'A', callerPanelId: 'b' });
      await service.flush();
      // Two tries failed for A; the third starts, and the Session moves to a new orchestrator while it runs.
      host.onResume = handOff;
      await service.flush();
      host.onResume = undefined;
      await service.flush();
      expect(service.show(1).replies[0]).toMatchObject({ state: 'delivered', undeliveredReason: null });
      expect(replyLines().map(entry => entry.panelId)).toEqual(['a2']);
    });
  });

  describe('a Session that moved to another computer, whose copy stays here', () => {
    const moveAway = () => {
      host.add('a', 'the "Omni Chat" Session orchestrator', { sessionId: 's1', orchestrator: true, agent: false, moved: { state: 'moved', machine: 'studio-b', moveId: 'm', at: '2026-11-01T00:00:00.000Z' } });
      host.orchestrators.set('s1', 'a');
    };

    it('refuses a reply to an older message at once, with the command that reaches the Session there', async () => {
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      moveAway();
      await expect(service.reply({ to: 1, body: 'A', callerPanelId: 'b' })).rejects.toMatchObject({
        message: 'M-1 came from the "Omni Chat" Session orchestrator, and its Session moved to studio-b, so the reply was not sent.',
        next: 'Send it there: runpane workspace studio-b agents send --session s1 --no-expect-report --yes --text "…"',
      });
      expect(service.show(1).replies).toEqual([]);
      host.reachable = false;
      await expect(service.reply({ to: 1, body: 'A', callerPanelId: 'b' })).rejects.toMatchObject({ next: expect.stringContaining("can't reach studio-b") });
    });

    it("answers a worker's tab there by its tab", async () => {
      host.add('w', 'Worker', { sessionId: 's1' });
      service.beginMessage({ callerPanelId: 'w', receiverPanelId: 'b', body: 'Q' });
      host.add('w', 'Worker', { sessionId: 's1', agent: false, moved: { state: 'moved', machine: 'studio-b', moveId: 'm', at: '2026-11-01T00:00:00.000Z' } });
      await expect(service.reply({ to: 1, body: 'A', callerPanelId: 'b' })).rejects.toMatchObject({ next: expect.stringContaining('agents send --panel w ') });
    });
  });

  describe('a queued reply that ends undelivered', () => {
    /** M-1 from a to b, and b's reply M-2, held because a is busy; then a closes. */
    const lose = async (callerPanelId?: string) => {
      service.beginMessage({ callerPanelId: 'a', receiverPanelId: 'b', body: 'Q' });
      host.busy.add('a');
      expect((await service.reply({ to: 1, body: 'A', callerPanelId })).delivery).toBe('queued');
      host.panels.delete('a');
      await service.flush();
    };

    it('tells its writer once, in its tab, with the id and the reason', async () => {
      await lose('b');
      for (let pass = 0; pass < 3; pass += 1) await service.flush();
      expect(host.typed).toEqual([{ panelId: 'b', text: 'reply: M-2 → "It can\'t reach the "Omni Chat" Session orchestrator: its tab closed. Pass it on another way, such as runpane notify." (from Pane) [M-3]' }]);
    });

    it('leaves it for the events of a Session that gets them', async () => {
      host.getsEvents = sessionId => sessionId === 's2';
      await lose('b');
      await service.flush();
      expect(host.typed).toEqual([]);
      expect(service.show(3).message).toMatchObject({ kind: 'reply', replyTo: 'M-2', state: 'queued', sender: { name: 'Pane', panelId: null }, receiver: { sessionId: 's2', orchestrator: true } });
    });

    it('makes no notice for the person, for a notice that is lost too, or for a reply whose own command said so', async () => {
      await lose();
      expect(service.list()).toHaveLength(2);
      host.add('shell', 'Terminal', { agent: false });
      host.add('a', 'the "Omni Chat" Session orchestrator', { sessionId: 's1', orchestrator: true });
      await service.reply({ to: 1, body: 'A', callerPanelId: 'shell' });
      host.panels.delete('a');
      await service.flush();
      expect(service.list()).toHaveLength(3);
      expect((await service.reply({ to: 1, body: 'A', callerPanelId: 'b' })).delivery).toBe('undelivered');
      expect(service.list()).toHaveLength(4);
    });

    it('stops when the notice cannot be delivered either', async () => {
      await lose('b');
      host.panels.delete('b');
      for (let pass = 0; pass < 3; pass += 1) await service.flush();
      expect(service.list().map(({ ref, state }) => [ref, state])).toEqual([['M-3', 'undelivered'], ['M-2', 'undelivered'], ['M-1', 'answered']]);
    });
  });

  // Review 8, Must-Fix 3: a reply an earlier preview build handed to a waiting call (delivered_via 'call') still reads.
  it("reads a preview build's reply recorded as delivered to a call, as not typed (deliveredVia null)", async () => {
    const legacy = new Database(':memory:');
    try {
      legacy.prepare(`CREATE TABLE agent_messages (
        number INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, reply_to INTEGER,
        sender_panel_id TEXT, sender_pane_id TEXT, sender_session_id TEXT, sender_name TEXT NOT NULL, sender_orchestrator INTEGER NOT NULL DEFAULT 0,
        receiver_panel_id TEXT, receiver_pane_id TEXT, receiver_session_id TEXT, receiver_name TEXT NOT NULL, receiver_orchestrator INTEGER NOT NULL DEFAULT 0,
        body TEXT NOT NULL, state TEXT NOT NULL,
        delivered_via TEXT CHECK (delivered_via IS NULL OR delivered_via IN ('tab', 'call')),
        undelivered_reason TEXT, created_at INTEGER NOT NULL, delivered_at INTEGER, answered_at INTEGER)`).run();
      const insert = legacy.prepare(`INSERT INTO agent_messages (kind, reply_to, sender_panel_id, sender_name, receiver_panel_id, receiver_name, body, state, delivered_via, created_at, delivered_at, answered_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1000, ?, ?)`);
      insert.run('message', null, 'a', 'A', 'b', 'B', 'Q', 'answered', 'tab', 1000, 2000);
      insert.run('reply', 1, 'b', 'B', 'a', 'A', 'Yes', 'delivered', 'call', 2000, null);
      const upgraded = new AgentMessageService(new AgentMessageStore(legacy), host, () => clock);
      expect(upgraded.show(1).replies[0]).toMatchObject({ ref: 'M-2', text: 'Yes', state: 'delivered', deliveredVia: null });
      expect(upgraded.list().map(record => [record.ref, record.deliveredVia])).toEqual([['M-2', null], ['M-1', 'tab']]);
      await expect(upgraded.waitForReply(1, 10)).resolves.toMatchObject({ ref: 'M-2', deliveredVia: null });
    } finally {
      legacy.close();
    }
  });
});

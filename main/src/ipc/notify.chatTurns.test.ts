import { describe, expect, it, vi } from 'vitest';
import { decodeChatPanelState } from '../services/chatTabs/state';
import { panelManager } from '../services/panelManager';
import { createTriggerHost } from '../services/sessionTriggerHost';
import { terminalPanelManager } from '../services/terminalPanelManager';
import type { PanelAgentStatusEvent } from '../../../shared/types/agentStatus';
import type { NotifySource } from '../../../shared/types/notify';
import { canCopyAnswer } from '../../../shared/approvalReceipts';
import { sessionIsUnread } from '../../../shared/sessionUnread';
import { POLL, startPane, turnsOf, withScriptedAgent } from '../test/notifyChatTurns';

describe('Answers that wait for a chat tab as its turn ends', () => {
  withScriptedAgent();

  describe('every turn reaches the Session\'s record, the last one included', () => {
    it.each([
      { name: 'three answers together', first: undefined, ids: ['Q-1', 'Q-2', 'Q-3'], turns: 3 },
      { name: 'two answers inside one turn', first: 'hold 5', ids: ['Q-1', 'Q-2'], turns: 3 },
      { name: 'one answer while the agent works', first: 'hold 5', ids: ['Q-1'], turns: 2 },
    ])('$name', { timeout: 60_000 }, async ({ first, ids, turns }) => {
      const pane = await startPane();
      const before = (await pane.states()).length;
      pane.ask(...ids);
      if (first) {
        pane.say(first);
        await expect.poll(() => pane.chat.view(pane.panelId).status, POLL).toBe('working');
      }
      let lastEnded = 0;
      terminalPanelManager.on('agent-status', (event: PanelAgentStatusEvent) => { if (event.state === 'idle') lastEnded = Date.now(); });
      await pane.answer(...ids);
      await pane.quiet(turns);
      expect(pane.answered()).toEqual(ids);
      expect((await pane.states()).slice(before)).toEqual(turnsOf(turns));
      expect(Date.parse((await pane.record()).agentRepliedAt!)).toBeGreaterThanOrEqual(lastEnded);
    });
  });

  it("a card the Session's chat asks from its shell names the chat's agent", { timeout: 60_000 }, async () => {
    const pane = await startPane();
    pane.shellAsk('Q-1: go on?');
    await expect.poll(() => pane.queue().snapshot().items.map(item => item.source.agent), POLL).toEqual(['Claude']);
  });

  it('a last reply that ends after the person opened the Session makes it unread', { timeout: 60_000 }, async () => {
    vi.stubEnv('SCRIPTED_AGENT_REPLY_MS', '700');
    const pane = await startPane();
    pane.ask('Q-1', 'Q-2');
    await pane.answer('Q-1', 'Q-2');
    // The first reply is in and recorded, and the second turn runs: the person opens the Session now.
    await expect.poll(async () => `${pane.texts('assistant').length} ${pane.answered().length} ${sessionIsUnread(await pane.record())}`, POLL).toBe('1 2 true');
    await pane.sessions.notifyViewed(pane.sessionPaneId);
    expect(sessionIsUnread(await pane.record())).toBe(false);
    expect(pane.chat.view(pane.panelId).status).toBe('working');
    await pane.quiet(2);
    expect(sessionIsUnread(await pane.record())).toBe(true);
  });

  it('a terminal tab already hears its statuses in order: its answer is sent after the idle event, never inside it', { timeout: 60_000 }, async () => {
    const pane = await startPane();
    const getPanel = panelManager.getPanel.bind(panelManager);
    vi.spyOn(panelManager, 'getPanel').mockImplementation(id => id === 'term-1'
      ? { id, sessionId: pane.sessionPaneId, type: 'terminal', title: 'Claude', state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } }
      : getPanel(id));
    let status: 'working' | 'idle' = 'working';
    vi.spyOn(terminalPanelManager, 'getAgentStatus').mockImplementation(() => status);
    vi.spyOn(terminalPanelManager, 'readForegroundAgent').mockResolvedValue(true);
    const heard: string[] = [];
    terminalPanelManager.on('agent-status', (event: PanelAgentStatusEvent) => { if (event.panelId === 'term-1') heard.push(event.state); });
    pane.queue().addWorkerQuestion({ id: 'Q-1', question: 'Q-1: go on?', source: { name: 'worker', agent: 'Claude', paneId: pane.sessionPaneId, panelId: 'term-1' }, at: Date.now() });
    await pane.answer('Q-1');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(heard).toEqual([]);
    status = 'idle';
    terminalPanelManager.emit('agent-status', { panelId: 'term-1', sessionId: pane.sessionPaneId, state: 'idle', reason: null });
    await expect.poll(() => heard, POLL).toEqual(['idle', 'working']);
  });

  describe('an answer is typed once and in order when, between idle and the send,', () => {
    it('the person starts a turn: the answers follow it', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      const before = (await pane.states()).length;
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 5');
      await pane.answer('Q-1', 'Q-2');
      pane.betweenIdleAndSend(() => { pane.say('hello'); });
      await pane.quiet(4);
      expect(pane.typed()).toEqual(['hold 5', 'hello', 'Q-1', 'Q-2']);
      expect((await pane.states()).slice(before)).toEqual(turnsOf(4));
    });

    it('the agent goes on with a turn of its own: the answer waits for it, or goes before it, and is typed once', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('background');
      await expect.poll(() => pane.chat.view(pane.panelId).status, POLL).toBe('working');
      await pane.answer('Q-1', 'Q-2');
      await expect.poll(() => `${pane.answered().join()} ${pane.chat.view(pane.panelId).status}`, POLL).toBe('Q-1,Q-2 idle');
      pane.queue().sweep();
      await new Promise(resolve => setTimeout(resolve, 600));
      expect(pane.answered()).toEqual(['Q-1', 'Q-2']);
      const states = await pane.states();
      // No state is recorded twice in a row, and the record ends as the tab does.
      expect(states.filter((state, index) => state === states[index - 1])).toEqual([]);
      expect(states.at(-1)).toBe('idle');
    });

    it.each([
      { change: 'closed', typed: ['hold 5', 'Q-2'] },
      // The reply was on its way before the new version, so its agent still reads it.
      { change: 'reworded', typed: ['hold 5', 'Q-1', 'Q-2'] },
    ])('a card is $change: what it still owes is typed once', { timeout: 60_000 }, async ({ change, typed }) => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 5');
      await expect.poll(() => pane.chat.view(pane.panelId).status, POLL).toBe('working');
      pane.queue().run({ type: 'answer', id: 'Q-1', answer: { picks: [], text: 'Why now?' } });
      await pane.answer('Q-2');
      const caller = { panelId: pane.panelId, paneId: pane.sessionPaneId };
      pane.betweenIdleAndSend(() => {
        if (change === 'closed') pane.queue().withdrawByAsker(caller, 'Q-1');
        else void pane.queue().update(caller, 'Q-1', { asked: 'Why now?', whatChanged: 'Said why', title: 'Q-1: go on today?' }).catch(() => undefined);
      });
      await pane.quiet(typed.length);
      expect(pane.typed()).toEqual(typed);
    });

    it('Pane restarts: each answer is typed after it', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 30');
      await expect.poll(() => pane.chat.view(pane.panelId).status, POLL).toBe('working');
      await pane.answer('Q-1', 'Q-2');
      await pane.restart();
      await expect.poll(() => `${pane.answered().join()} ${pane.chat.view(pane.panelId).status}`, POLL).toBe('Q-1,Q-2 idle');
      pane.queue().sweep();
      await new Promise(resolve => setTimeout(resolve, 150));
      expect(pane.answered()).toEqual(['Q-1', 'Q-2']);
      expect((await pane.states()).slice(-4)).toEqual(turnsOf(2));
    });
  });
});

describe('a trigger sent to a Session whose agent is a chat', () => {
  withScriptedAgent();

  async function startWithTriggers() {
    const pane = await startPane();
    const { commands, host } = pane.agents();
    const { id } = await pane.record();
    const triggers = createTriggerHost(pane.sessions, host, commands, () => 0, 'mini', () => undefined);
    return { pane, send: (text: string, run: string) => triggers.send(id, text, run) };
  }

  it('reads failed, with the reason, when the agent refuses it', { timeout: 60_000 }, async () => {
    const { send } = await startWithTriggers();
    expect(await send('signout', 'run-1')).toEqual({ state: 'failed', reason: expect.stringMatching(/sign/iu) });
  });

  it('is in the chat once when Pane sends the same run again', { timeout: 60_000 }, async () => {
    const { pane, send } = await startWithTriggers();
    expect(await send('Write the brief.', 'run-1')).toEqual({ state: 'sent' });
    await pane.quiet(1);
    expect(await send('Write the brief.', 'run-1')).toEqual({ state: 'sent' });
    await pane.quiet(1);
    expect(pane.typed()).toEqual(['Write the brief.']);
  });
});

describe('a card Autopilot asked before it was removed (D-770)', () => {
  withScriptedAgent();

  /**
   * Pane asks from the tab, quits, and starts again as the next version; `autopilot` makes the tab an old Autopilot
   * chat tab. With `reply`, the person typed it while the tab's agent was busy, so it is still owed at the upgrade.
   */
  async function upgraded({ autopilot, reply }: { autopilot: boolean; reply?: string }) {
    const pane = await startPane();
    const source: NotifySource = { name: 'Autopilot', agent: 'Claude', paneId: pane.sessionPaneId, panelId: pane.panelId, ...(autopilot && { autopilot: true }) };
    // The agent's call has returned "waiting", so a reply is typed into its tab.
    await pane.queue().ask({ question: { ui: 'ask', title: 'Q-1: which region?' }, source, id: 'Q-1', returnAfterMs: 1 });
    if (reply) {
      await pane.say('hold 20');
      await expect.poll(() => pane.chat.view(pane.panelId).status, POLL).not.toBe('idle');
      void pane.reply('Q-1', reply);
      await expect.poll(() => pane.queue().find('Q-1')?.reply?.text, POLL).toBe(reply);
    }
    await pane.quit();
    const saved = decodeChatPanelState(panelManager.getPanel(pane.panelId)!.state.customState)!;
    if (autopilot) panelManager.commitChatTab(pane.panelId, { ...saved, autopilotRunId: 'run-1' });
    pane.relaunch();
    pane.queue().sweep();
    return pane;
  }

  it('closes a card still waiting, and it stays readable', { timeout: 60_000 }, async () => {
    const pane = await upgraded({ autopilot: true });
    await expect.poll(() => pane.queue().find('Q-1')?.closed, POLL).toMatchObject({ by: 'pane', reason: 'Autopilot was removed' });
    expect(pane.queue().find('Q-1')?.title).toBe('Q-1: which region?');
  });

  it('ends a reply still owed to it as an answer not delivered, not "reading" for good', { timeout: 60_000 }, async () => {
    const pane = await upgraded({ autopilot: true, reply: 'eu-west' });
    const item = pane.queue().find('Q-1')!;
    expect(item.reply?.state).not.toBe('reading');
    expect(item.undelivered?.reason).toBe('Autopilot was removed');
    expect(canCopyAnswer(item)).toBe(true);
  });

  it('leaves a card from any other chat tab waiting', { timeout: 60_000 }, async () => {
    const pane = await upgraded({ autopilot: false });
    pane.queue().sweep();
    expect(pane.queue().find('Q-1')).toMatchObject({ state: 'waiting' });
    expect(pane.queue().find('Q-1')?.closed).toBeUndefined();
  });
});

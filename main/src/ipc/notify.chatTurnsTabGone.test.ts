import Database from 'better-sqlite3-multiple-ciphers';
import { describe, expect, it, vi } from 'vitest';
import { AgentMessageService } from '../services/agentMessages/agentMessageService';
import { AgentMessageStore } from '../services/agentMessages/agentMessageStore';
import { ChatTabRuntime } from '../services/chatTabs/runtime';
import { databaseService } from '../services/database';
import { panelManager } from '../services/panelManager';
import { terminalPanelManager } from '../services/terminalPanelManager';
import { POLL, startPane, withScriptedAgent } from '../test/notifyChatTurns';

describe('Answers that wait for a chat tab as its turn ends', () => {
  withScriptedAgent();

  describe('an answer is typed once and in order when, between idle and the send,', () => {
    it('the tab closes: nothing is typed, and each answer says so', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 30');
      const send = vi.spyOn(pane.chat, 'send');
      await pane.answer('Q-1', 'Q-2');
      await pane.closable();
      expect(await pane.closeTab()).toEqual({ success: true });
      terminalPanelManager.emit('agent-status', { panelId: pane.panelId, sessionId: pane.sessionPaneId, state: 'idle', reason: null });
      await expect.poll(() => pane.queue().snapshot().items.map(item => item.undelivered?.reason), POLL).toEqual(['its tab closed', 'its tab closed']);
      pane.queue().sweep();
      expect(send).not.toHaveBeenCalled();
    });

    const LOST = 'Answered by you · not delivered to the orchestrator: its tab closed [Copy answer]';

    it.each([
      { what: 'the tab closes', when: 'while its agent ends', end: 'closeTab' as const },
      { what: 'the tab closes', when: 'after its agent ended, before the tab is removed', end: 'closeTab' as const },
      { what: 'its Pane is archived', when: 'while its agent ends', end: 'archivePane' as const },
      { what: 'its Pane is archived', when: 'after its agent ended, before the tab is removed', end: 'archivePane' as const },
    ])('$what, and Notify tries its answers $when: each says so, also after a restart', { timeout: 60_000 }, async ({ when, end }) => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 30');
      await pane.answer('Q-1', 'Q-2');
      await pane.closable();
      const started = vi.spyOn(pane.chat, 'ensure');
      // Tried from inside the close itself, so no timer decides whether it lands there.
      let tried = 0;
      const tryNow = async () => { tried += 1; pane.queue().sweep(); await new Promise(resolve => setTimeout(resolve, 20)); };
      if (when === 'while its agent ends') {
        const stop = ChatTabRuntime.prototype.stop;
        vi.spyOn(ChatTabRuntime.prototype, 'stop').mockImplementationOnce(async function (this: ChatTabRuntime) { await tryNow(); await stop.call(this); });
      } else {
        const remove = end === 'closeTab' ? 'deletePanel' as const : 'cleanupSessionPanelsInMemory' as const;
        const removing = panelManager[remove].bind(panelManager);
        vi.spyOn(panelManager, remove).mockImplementationOnce(async id => { await tryNow(); await removing(id); });
      }
      expect(await pane[end]()).toMatchObject({ success: true });
      expect(tried).toBe(1);
      // The app's own sweep after a tab or Pane goes: nothing here asks for one.
      await expect.poll(() => pane.receipts(), POLL).toEqual([LOST, LOST]);
      expect(started).not.toHaveBeenCalled();
      await pane.quit();
      pane.relaunch();
      pane.queue().sweep();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(pane.receipts()).toEqual([LOST, LOST]);
    });

    it('its Pane is archived the usual way: its tab is held from before its agent ends until its panel is released, and each answer says so', { timeout: 60_000 }, async () => {
      const pane = await startPane({ archiveCleanup: true });
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 30');
      await pane.answer('Q-1', 'Q-2');
      const started = vi.spyOn(pane.chat, 'ensure');
      const steps: string[] = [];
      const step = (name: string) => { steps.push(`${name}: ${pane.chat.isClosing(pane.panelId) ? 'held' : 'not held'}, agent ${pane.chat.isRunning(pane.panelId) ? 'running' : 'gone'}`); pane.queue().sweep(); };
      const stop = ChatTabRuntime.prototype.stop;
      vi.spyOn(ChatTabRuntime.prototype, 'stop').mockImplementationOnce(async function (this: ChatTabRuntime) { step('ending the agent'); await stop.call(this); steps.push('agent ended'); });
      const release = panelManager.cleanupSessionPanelsInMemory.bind(panelManager);
      vi.spyOn(panelManager, 'cleanupSessionPanelsInMemory').mockImplementation(async id => { step('releasing the panel'); await release(id); });
      expect(await pane.archivePane()).toEqual({ success: true });
      await pane.archived();
      expect(steps).toEqual(['ending the agent: held, agent gone', 'agent ended', 'releasing the panel: held, agent gone']);
      expect(pane.chat.isClosing(pane.panelId)).toBe(false);
      await expect.poll(() => pane.receipts(), POLL).toEqual([LOST, LOST]);
      expect(started).not.toHaveBeenCalled();
    });

    const MINE = LOST;
    /** All a call gets from a closing tab: no answer and no reply, and nothing that has the agent ask again. */
    const ENDED = { unavailable: expect.stringContaining('This tab is closing'), next: expect.stringContaining("don't ask again") };

    it.each([
      { what: 'an answer', end: 'closeTab' as const, receipt: LOST },
      { what: 'an answer', end: 'archivePane' as const, receipt: LOST },
      { what: 'a typed reply', end: 'closeTab' as const, receipt: MINE },
      { what: 'a typed reply', end: 'archivePane' as const, receipt: MINE },
    ])('$what arrives during $end while the agent\'s notify call is still open: the call does not take it, and the card says so', { timeout: 60_000 }, async ({ what, end, receipt }) => {
      const pane = await startPane();
      await pane.closable();
      const call = pane.call('Q-1');
      let resumed: unknown;
      const stop = ChatTabRuntime.prototype.stop;
      vi.spyOn(ChatTabRuntime.prototype, 'stop').mockImplementationOnce(async function (this: ChatTabRuntime) {
        if (what === 'an answer') await pane.answer('Q-1');
        else pane.reply('Q-1', 'Yes, but only today');
        // The ending agent may call again before it goes.
        resumed = await pane.resume('Q-1');
        await stop.call(this);
      });
      expect(await pane[end]()).toMatchObject({ success: true });
      await expect.poll(() => { pane.queue().sweep(); return pane.receipts(); }, POLL).toEqual([receipt]);
      expect(await call).toEqual(ENDED);
      expect(resumed).toEqual(ENDED);
      if (what === 'a typed reply') expect(pane.queue().snapshot().items[0].answerSummary).toBe('Yes, but only today');
    });

    it.each(['an answer', 'a typed reply'])('%s arrives while the call is open and the tab closes, and the close fails: it is typed into the tab, once, and no call gets it', { timeout: 60_000 }, async (what) => {
      const pane = await startPane();
      await pane.closable();
      const call = pane.call('Q-1');
      let resumed: unknown;
      vi.spyOn(panelManager, 'deletePanel').mockImplementationOnce(async () => {
        if (what === 'an answer') await pane.answer('Q-1');
        else pane.reply('Q-1', 'Yes, but only today');
        resumed = await pane.resume('Q-1');
        throw new Error('disk full');
      });
      expect(await pane.closeTab()).toEqual({ success: false, error: 'disk full' });
      expect(await call).toEqual(ENDED);
      expect(resumed).toEqual(ENDED);
      await pane.quiet(1);
      expect(pane.typed()).toEqual(['Q-1']);
      expect(pane.queue().snapshot().items[0].delivered?.via).toBe('tab');
    });

    it('its Pane was archived before Pane restarted: no agent starts there, and the answer says so', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1');
      pane.say('hold 30');
      await pane.answer('Q-1');
      // Pane quit right after the archive was saved: the answer is still owed at the next start.
      await pane.quit();
      databaseService.archiveSession(pane.sessionPaneId);
      const send = vi.spyOn(pane.chat, 'send');
      pane.relaunch();
      pane.queue().sweep();
      await expect.poll(() => pane.receipts(), POLL).toEqual([LOST]);
      expect(send).not.toHaveBeenCalled();
    });

    it('another agent and Auto-continue write to the tab while it closes: each is refused and told why', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      await pane.closable();
      const { commands, host, waker } = pane.agents();
      const db = new Database(':memory:');
      const store = new AgentMessageStore(db);
      const messages = new AgentMessageService(store, host);
      // The tab asked another agent something, and the reply comes back to it.
      const nobody = { panelId: null, paneId: null, sessionId: null, name: 'another agent', orchestrator: false };
      const asked = store.create({ kind: 'message', sender: { ...nobody, name: 'worker', panelId: pane.panelId, paneId: pane.sessionPaneId }, receiver: nobody, body: 'Ready?', state: 'sending', now: Date.now() });
      const CLOSING = expect.objectContaining({ code: 'CHAT_TAB_CLOSING', next: expect.any(String) });
      const refusals: unknown[] = [];
      let replied: Awaited<ReturnType<AgentMessageService['reply']>> | undefined;
      let typed: string | undefined;
      const removing = panelManager.deletePanel.bind(panelManager);
      vi.spyOn(panelManager, 'deletePanel').mockImplementationOnce(async id => {
        for (const act of [
          () => commands.invoke('runpane:panels:submit', [{ panelId: id, input: 'hello', source: 'agent', expectReport: false }]),
          () => commands.invoke('runpane:panels:resume', [{ panelId: id }]),
          () => waker.resumePanel(id),
        ]) refusals.push(await act().then(() => 'accepted', error => error));
        typed = await waker.typeIntoTab(id, 'Workers have news', () => true);
        replied = await messages.reply({ to: asked.number, body: 'Yes', callerPanelId: undefined });
        await removing(id);
      });
      expect(await pane.closeTab()).toEqual({ success: true });
      expect(refusals).toEqual([CLOSING, CLOSING, CLOSING]);
      expect(typed).toBe('busy');
      expect(replied?.delivery).toBe('queued');
      await messages.flush();
      expect(messages.show(asked.number).replies).toEqual([expect.objectContaining({ state: 'undelivered', undeliveredReason: 'its tab closed' })]);
      db.close();
    });

    it('another agent writes to a chat tab whose Pane is archived, before and after its agent ends: refused and told why', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      const { commands } = pane.agents();
      // Archiving saves the Pane as archived first, and ends its tabs a moment later.
      databaseService.archiveSession(pane.sessionPaneId);
      const write = () => Promise.all([
        commands.invoke('runpane:panels:submit', [{ panelId: pane.panelId, input: 'hello', source: 'agent', expectReport: false }]),
        commands.invoke('runpane:panels:resume', [{ panelId: pane.panelId }]),
      ].map(attempt => attempt.then(() => 'accepted', error => error)));
      const ARCHIVED = expect.objectContaining({ code: 'ERR_RUNPANE_PANE_ARCHIVED', next: expect.any(String) });
      const send = vi.spyOn(pane.chat, 'send');
      // Its agent still runs, so `resume` starts nothing and only says so.
      expect(await write()).toEqual([ARCHIVED, 'accepted']);
      await pane.chat.stopSession(pane.sessionPaneId, async () => undefined);
      expect(await write()).toEqual([ARCHIVED, ARCHIVED]);
      expect(send.mock.results.map(result => result.type)).toEqual(['throw', 'throw']);
      expect(pane.chat.isRunning(pane.panelId)).toBe(false);
    });

    it('closing the tab fails: the answers are typed into it after all', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 30');
      await pane.answer('Q-1', 'Q-2');
      await pane.closable();
      vi.spyOn(panelManager, 'deletePanel').mockImplementationOnce(async () => { pane.queue().sweep(); throw new Error('disk full'); });
      expect(await pane.closeTab()).toEqual({ success: false, error: 'disk full' });
      // No sweep is asked for: the tab says it is idle again.
      await expect.poll(() => `${pane.answered().join()} ${pane.chat.view(pane.panelId).status}`, POLL).toBe('Q-1,Q-2 idle');
    });

    it('the tab\'s close starts inside the idle event: nothing is sent, and each answer says so', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 5');
      await pane.closable();
      const send = vi.spyOn(pane.chat, 'send');
      await pane.answer('Q-1', 'Q-2');
      let closing: Promise<unknown> | undefined;
      pane.betweenIdleAndSend(() => { closing = pane.closeTab(); });
      await expect.poll(() => closing !== undefined, POLL).toBe(true);
      expect(await closing).toEqual({ success: true });
      await expect.poll(() => { pane.queue().sweep(); return pane.receipts(); }, POLL).toEqual([LOST, LOST]);
      expect(send).not.toHaveBeenCalled();
    });

    it('the tab is already gone when Notify hears its idle: nothing is sent, and each answer says so', { timeout: 60_000 }, async () => {
      const pane = await startPane();
      pane.ask('Q-1', 'Q-2');
      pane.say('hold 5');
      const send = vi.spyOn(pane.chat, 'send');
      await pane.answer('Q-1', 'Q-2');
      let gone = false;
      const getPanel = panelManager.getPanel.bind(panelManager);
      vi.spyOn(panelManager, 'getPanel').mockImplementation(id => gone && id === pane.panelId ? undefined : getPanel(id));
      pane.betweenIdleAndSend(() => { gone = true; });
      // The last listener: the chat manager ends the turn in this same tick, after its listeners, and still reads the tab there.
      terminalPanelManager.on('agent-status', () => { if (gone) { gone = false; queueMicrotask(() => { gone = true; }); } });
      await expect.poll(() => pane.queue().snapshot().items.map(item => item.undelivered?.reason), POLL).toEqual(['its tab closed', 'its tab closed']);
      expect(send).not.toHaveBeenCalled();
      gone = false;
      expect((await pane.states()).at(-1)).toBe('idle');
    });
  });
});

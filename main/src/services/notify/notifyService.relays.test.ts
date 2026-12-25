import { EventEmitter } from 'events';
import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigManager } from '../configManager';
import type { AppConfig } from '../../types/config';
import type { NotifySource } from '../../../../shared/types/notify';
import type { TerminalAgentReport } from '../../../../shared/types/panels';
import type { RunpaneWorkspaceEntry } from '../../../../shared/types/runpaneOrchestration';
import { journalAgentReport } from '../agentReport';
import { ApprovalStore } from '../approvals/approvalStore';
import { SessionInbox } from '../sessionInbox';
import { WorkspaceJournal } from '../workspaceJournal';
import { NotifyService, sameWorkerQuestion } from './notifyService';

type Entry = Omit<RunpaneWorkspaceEntry, 'gen' | 'at'>;

const orchestrator: NotifySource = { name: 'Session: Sales', agent: 'Claude', paneId: 'sp', panelId: 'orch', session: { id: 'session-a', name: 'Sales', paneId: 'sp', orchestrator: true } };

/** #1353: a worker re-reporting while its relayed question card is live. */
describe('NotifyService relayed worker questions', () => {
  let db: Database.Database;
  let store: ApprovalStore;
  let journal: WorkspaceJournal;
  let inbox: SessionInbox;
  let typed: Array<[string, string]>;
  /** The worker's tab is mid-turn, so nothing can be typed into it yet. */
  let busy: boolean;
  const services: NotifyService[] = [];

  const start = (on: { inbox: SessionInbox; store: ApprovalStore; machine: string } = { inbox, store, machine: 'mini' }) => {
    const config: AppConfig = { machineId: on.machine };
    class FakeConfigManager extends EventEmitter {
      getConfig(): AppConfig { return config; }
    }
    const service = new NotifyService({
      // SAFETY: NotifyService reads only getConfig() and 'config-updated' from its ConfigManager.
      configManager: new FakeConfigManager() as ConfigManager,
      getMainWindow: () => null,
      findPane: () => undefined,
      rendererArguments: () => [],
      headless: true,
      machine: on.machine,
      publish: () => {},
      sendToMachine: async () => {},
      refreshMachine: async () => {},
      inbox: on.inbox,
      store: on.store,
      typeIntoTab: async (panelId, text) => {
        if (busy) return 'busy';
        typed.push([panelId, text]);
        return 'delivered';
      },
    });
    services.push(service);
    return service;
  };
  const report = (extra: Partial<NonNullable<Entry['report']>> & { state: NonNullable<Entry['report']>['state'] }) => {
    journal.append({ kind: 'agent.report', paneId: 'wp', paneName: 'workos-sso', panelId: 'w1', agentType: 'claude', source: 'agent', report: journalAgentReport({ reportedAt: new Date().toISOString(), ...extra }) });
    const items = inbox.list('session-a');
    return items[items.length - 1];
  };
  const waiting = (service: NotifyService) => service.queue.snapshot().items.filter(item => item.state === 'waiting');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('PANE_DISABLE_OS_INTEGRATION', '1');
    db = new Database(':memory:');
    store = new ApprovalStore(db, 'mini');
    journal = new WorkspaceJournal();
    inbox = new SessionInbox(store, { sessionIdsFor: () => ['session-a'], itemsPerSession: () => 10 });
    inbox.attach(journal);
    typed = [];
    busy = false;
  });

  afterEach(() => {
    for (const service of services.splice(0)) service.dispose();
    inbox.dispose();
    db.close();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('keeps the card, its relaying call and its answer route when the worker asks the same question again', async () => {
    const service = start();
    const first = report({ state: 'blocked', question: 'Q-3: Which invoice field?' });
    const relayed = service.queue.ask({ question: { ui: 'options', title: 'Q-3: Invoice id or number?', choices: [{ label: 'id' }, { label: 'number' }] }, relays: first.id, source: orchestrator });

    const second = report({ state: 'blocked', question: 'Q-3:  which invoice field? ' });
    expect(second.id).not.toBe(first.id);
    const cards = waiting(service);
    expect(cards.map(card => [card.id, card.reportId, card.title])).toEqual([[first.id, second.id, 'Q-3: Invoice id or number?']]);
    expect(cards[0].relayedBy?.panelId).toBe('orch');

    // A third re-ask keeps it too, and the newest inbox id still finds the card.
    const third = report({ state: 'blocked', question: 'Q-3: Which invoice field?' });
    expect(waiting(service).map(card => [card.id, card.reportId])).toEqual([[first.id, third.id]]);
    const again = service.queue.ask({ question: { ui: 'options', title: 'Q-3: Invoice id or number?', choices: [{ label: 'id' }, { label: 'number' }] }, relays: third.id, source: orchestrator });

    service.queue.run({ type: 'answer', id: first.id, answer: { text: 'number' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await again).toMatchObject({ answer: 'number' });
    expect(await Promise.race([relayed, Promise.resolve('still waiting')])).toMatchObject({ unavailable: 'Another notify call is now waiting on this question.' });
    expect(typed).toEqual([['w1', 'answer: Q-3 → number (by you)']]);
    // The orchestrator records the D-n on the newest inbox item, and the card carries it.
    inbox.ack([third.id], 'session-a', 'D-4');
    expect(service.queue.snapshot().items.find(card => card.id === first.id)?.decision).toBe('D-4');
  });

  it('does not card a carried-over report again after a restart', () => {
    const before = start();
    const first = report({ state: 'blocked', question: 'Should I migrate?' });
    const second = report({ state: 'blocked', question: '  should I   migrate? ' });
    expect(waiting(before).map(card => [card.id, card.reportId])).toEqual([[first.id, second.id]]);
    before.dispose();

    const after = start();
    expect(waiting(after).map(card => [card.id, card.reportId])).toEqual([[first.id, second.id]]);
  });

  it('closes the card as before when the worker finishes', async () => {
    const service = start();
    const first = report({ state: 'blocked', question: 'Q-3: Which invoice field?' });
    const relayed = service.queue.ask({ question: { ui: 'ask', title: 'Q-3: Which invoice field?' }, relays: first.id, source: orchestrator });
    report({ state: 'done', summary: 'Went with the number.' });
    expect(await relayed).toEqual({ unavailable: 'Closed: the worker moved on.', next: 'Carry on without it. Ask again only if something has changed.' });
    expect(waiting(service)).toEqual([]);
    expect(service.queue.snapshot().items.find(card => card.id === first.id)?.closed?.reason).toBe('the worker moved on');
  });

  it('replaces the card cleanly when the worker asks a different question', async () => {
    const service = start();
    const first = report({ state: 'blocked', question: 'Q-3: Which invoice field?' });
    const relayed = service.queue.ask({ question: { ui: 'ask', title: 'Q-3: Which invoice field?' }, relays: first.id, source: orchestrator });
    const second = report({ state: 'blocked', question: 'Q-4: Which currency?' });
    expect(await relayed).toEqual({ unavailable: 'Closed: the worker asked a new question.', next: `Relay its new question with \`runpane notify --relays ${second.id}\`.` });
    expect(service.queue.snapshot().items.find(card => card.id === first.id)?.closed?.reason).toBe('the worker asked a new question');
    const cards = waiting(service);
    expect(cards.map(card => [card.id, card.title, card.reportId])).toEqual([[second.id, 'Q-4: Which currency?', undefined]]);
  });

  it('shows the new choices when the worker asks the same question with other ones', async () => {
    const service = start();
    const first = report({ state: 'blocked', question: 'Q-7: Which region?', choices: [{ label: 'us-east' }, { label: 'us-west' }] });
    const relayed = service.queue.ask({ question: { ui: 'options', title: 'Q-7: Which region for the backup?', choices: [{ label: 'us-east' }, { label: 'us-west' }] }, relays: first.id, source: orchestrator });

    // Asked again unchanged: the relayed card stays.
    const second = report({ state: 'blocked', question: 'Q-7: Which region?', choices: [{ label: 'us-east' }, { label: 'us-west' }] });
    expect(waiting(service).map(card => [card.id, card.reportId])).toEqual([[first.id, second.id]]);

    const third = report({ state: 'blocked', question: 'Q-7: Which region?', choices: [{ label: 'us-east' }, { label: 'eu-west' }] });
    expect(waiting(service).map(card => [card.id, card.choices?.map(choice => choice.label)])).toEqual([[third.id, ['us-east', 'eu-west']]]);
    expect(await relayed).toEqual({ unavailable: 'Closed: the worker asked a new question.', next: `Relay its new question with \`runpane notify --relays ${third.id}\`.` });
  });

  it('never lets a Yes to the old words answer the same Q-n asked in new ones', async () => {
    const service = start();
    const choices = [{ label: 'Yes' }, { label: 'No' }];
    const first = report({ state: 'blocked', question: 'Q-7: Delete the staging database?', choices });
    const relayed = service.queue.ask({ question: { ui: 'options', title: 'Q-7: Delete the staging database?', choices }, relays: first.id, source: orchestrator });

    const second = report({ state: 'blocked', question: 'Q-7: Delete the production database?', choices });
    expect(waiting(service).map(card => [card.id, card.title])).toEqual([[second.id, 'Q-7: Delete the production database?']]);
    expect(await relayed).toEqual({ unavailable: 'Closed: the worker asked a new question.', next: `Relay its new question with \`runpane notify --relays ${second.id}\`.` });

    // A Yes pressed on the old card, as from a phone that has not caught up, reaches no one.
    service.queue.run({ type: 'answer', id: first.id, answer: { text: 'Yes' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual([]);
  });

  it('never lets a Yes to the old Explainer page answer the same question asked with a changed one', async () => {
    const service = start();
    const ask = (summaryPath: string, summary: string) => report({ state: 'blocked', question: 'Q-7: May I go ahead?', choices: [{ label: 'Yes' }, { label: 'No' }], summaryPath, summary });
    const first = ask('/work/plan-a.html', '<h1>Plan</h1>');
    const second = ask('/work/plan-b.html', '<h1>Plan</h1>');
    expect(waiting(service).map(card => [card.id, card.summaryPage])).toEqual([[second.id, '/work/plan-b.html']]);

    // The same path, with the page rewritten past what the journal keeps.
    const long = (end: string) => `<style>${'a{}'.repeat(1_000)}</style>${end}`;
    const third = ask('/work/plan-b.html', long('Delete staging'));
    const fourth = ask('/work/plan-b.html', long('Delete production'));
    expect(waiting(service).map(card => card.id)).toEqual([fourth.id]);

    for (const { id } of [first, second, third]) service.queue.run({ type: 'answer', id, answer: { text: 'Yes' } });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(typed).toEqual([]);
  });

  describe('an answer still waiting for the busy tab when the worker asks again', () => {
    const choices = [{ label: 'Yes' }, { label: 'No' }];
    /** The person answers Yes to the worker's Q-7 and the Undo hold ends, but its tab is mid-turn. */
    const answered = async () => {
      const service = start();
      busy = true;
      const first = report({ state: 'blocked', question: 'Q-7: Delete it?', choices });
      service.queue.run({ type: 'answer', id: first.id, answer: { text: 'Yes' } });
      await vi.advanceTimersByTimeAsync(3_000);
      const card = () => service.queue.snapshot().items.find(item => item.id === first.id);
      expect(card()).toMatchObject({ state: 'answered' });
      const idle = async () => {
        busy = false;
        service.queue.flushTabMessages();
        await vi.advanceTimersByTimeAsync(60_000);
      };
      return { service, first, card, idle };
    };

    it('is never typed once the same Q-n asks something else, and the card says so', async () => {
      const { service, card, idle } = await answered();
      const second = report({ state: 'blocked', question: 'Q-7: Delete it?', choices: [{ label: 'Yes, production too' }, { label: 'No' }] });
      expect(waiting(service).map(item => item.id)).toEqual([second.id]);
      await idle();
      expect(typed).toEqual([]);
      expect(card()?.undelivered?.reason).toBe('the worker asked again or asked something else first, so name the old question if you pass it on');
      expect(card()?.delivered).toBeUndefined();
      // Nor after a restart, which types what is still owed.
      service.dispose();
      start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(typed).toEqual([]);
    });

    it('is not typed either when its orchestrator had acked it, or the worker reported progress in between', async () => {
      const { first, card, idle } = await answered();
      inbox.ack([first.id], 'session-a', 'D-4');
      report({ state: 'ready', summary: 'The backups are checked.' });
      report({ state: 'blocked', question: 'Q-7: Delete the production database?', choices });
      await idle();
      expect(typed).toEqual([]);
      expect(card()?.undelivered).toBeDefined();
    });

    it('is typed when the worker asks the same thing again, or asks under another Q-n', async () => {
      const { card, idle } = await answered();
      report({ state: 'blocked', question: 'Q-7: delete  it?', choices });
      report({ state: 'blocked', question: 'Q-8: Which region?' });
      await idle();
      expect(typed).toEqual([['w1', 'answer: Q-7 → Yes (by you)']]);
      expect(card()?.undelivered).toBeUndefined();
    });
  });

  it('moves a carried card with its newer report when its Session moves, once on each machine', async () => {
    const source = start();
    const first = report({ state: 'blocked', question: 'Q-3: Which invoice field?' });
    void source.queue.ask({ question: { ui: 'ask', title: 'Q-3: Invoice id or number?' }, relays: first.id, source: orchestrator });
    expect(source.holdMovingApprovals('move-1', [first.id], ['w1'])).toEqual([first.id]);

    // The worker re-asks while the move holds its card: the held card carries over to the newer report.
    const second = report({ state: 'blocked', question: 'Q-3: Which invoice field?' });
    expect(waiting(source).map(card => [card.id, card.reportId])).toEqual([[first.id, second.id]]);
    expect(source.movingApprovals([first.id]).map(approval => [approval.item.id, approval.report?.id])).toEqual([[first.id, second.id]]);

    const { carried, stayed } = source.takeMovingApprovals('move-1', [first.id], 'studio');
    expect(stayed).toEqual([]);
    expect(carried.map(approval => [approval.item.id, approval.item.reportId, approval.report?.id])).toEqual([[first.id, second.id, second.id]]);
    // Nothing of it is left here to card again: neither the card nor the newer report.
    expect(inbox.all().map(item => item.id)).not.toContain(second.id);
    expect(waiting(source)).toEqual([]);

    const targetDb = new Database(':memory:');
    const targetStore = new ApprovalStore(targetDb, 'studio');
    const targetInbox = new SessionInbox(targetStore, { sessionIdsFor: () => ['session-a'], itemsPerSession: () => 10 });
    const target = start({ inbox: targetInbox, store: targetStore, machine: 'studio' });
    try {
      target.adoptMovedApprovals(carried);
      expect(targetInbox.all().map(item => item.id)).toEqual([second.id]);
      expect(waiting(target).map(card => [card.id, card.reportId, card.title])).toEqual([[first.id, second.id, 'Q-3: Invoice id or number?']]);
      // The orchestrator there acks the newer report's id, and the card carries its D-n.
      target.queue.run({ type: 'answer', id: first.id, answer: { text: 'number' } });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(typed).toEqual([['w1', 'answer: Q-3 → number (by you)']]);
      targetInbox.ack([second.id], 'session-a', 'D-5');
      expect(target.queue.snapshot().items.find(card => card.id === first.id)?.decision).toBe('D-5');
    } finally {
      target.dispose();
      services.splice(services.indexOf(target), 1);
      targetInbox.dispose();
      targetDb.close();
    }
  });
});

describe('sameWorkerQuestion', () => {
  const asks = (question: string, extra: Partial<TerminalAgentReport> = {}): TerminalAgentReport => ({ state: 'blocked', reportedAt: '2026-12-23T10:00:00.000Z', question, ...extra });
  const same = (before: string, after: string) => sameWorkerQuestion(asks(before), asks(after));

  it('matches the same words only, spaces and letter case aside', () => {
    expect(same('Q-3: Which field?', 'Q-3:  which\nfield? ')).toBe(true);
    expect(same('Q-3: Which field?', 'Q-3: Which field, id or number?')).toBe(false);
    expect(same('Q-3: Which field?', 'Q-4: Which field?')).toBe(false);
    expect(same('Q-3: Which field?', 'Which field?')).toBe(false);
    expect(same('Which  field?', 'which field? ')).toBe(true);
    expect(same('Which field?', 'Which currency?')).toBe(false);
  });

  it('compares all the card says, not only the question line', () => {
    const ask = (extra: Partial<TerminalAgentReport>) => asks('Q-7: May I go ahead?', extra);
    const needsYou = (why: string) => ({ summary: JSON.stringify({ needs_you: { questions: [{ q: 'May I go ahead?', why, options: ['Yes', 'No'] }] } }) });
    expect(sameWorkerQuestion(ask(needsYou('It deletes staging.')), ask(needsYou('It  deletes Staging.')))).toBe(true);
    expect(sameWorkerQuestion(ask(needsYou('It deletes staging.')), ask(needsYou('It deletes production.')))).toBe(false);
    expect(sameWorkerQuestion(ask({ summary: 'It deletes staging.' }), ask({ summary: 'It deletes production.' }))).toBe(false);
    expect(sameWorkerQuestion(ask({ compact: { headline: 'Delete staging' } }), ask({ compact: { headline: 'Delete production' } }))).toBe(false);
    expect(sameWorkerQuestion(ask({ summary: 'It deletes C:\\new.' }), ask({ summary: 'It deletes C:\\ ew.' }))).toBe(false);
    expect(sameWorkerQuestion(ask({ summary: 'See the plan.', summaryPath: '/work/plan.html' }), ask({ summary: 'See the plan.', summaryPath: '/work/plan.html' }))).toBe(true);
    expect(sameWorkerQuestion(ask({ summary: 'See the plan.', summaryPath: '/work/a.json' }), ask({ summary: 'See the plan.', summaryPath: '/work/b.json' }))).toBe(false);
    // Nor does a Yes for one to-do, PR or commit count for another.
    expect(sameWorkerQuestion(ask({ todo: 'T-14' }), ask({ todo: 'T-15' }))).toBe(false);
    expect(sameWorkerQuestion(ask({ pr: 1 }), ask({ pr: 2 }))).toBe(false);
    expect(sameWorkerQuestion(ask({ pr: 1, head: 'aaaaaaa' }), ask({ pr: 1, head: 'bbbbbbb' }))).toBe(false);
  });

  it('compares the status file line a card shows when needs_you holds only the question', () => {
    const status = (step: string, why?: string) => asks('Q-7: May I go ahead?', { summary: JSON.stringify({ step, needs_you: { questions: [{ q: 'May I go ahead?', why }] } }) });
    expect(sameWorkerQuestion(status('Delete the staging database'), status('Delete the staging database'))).toBe(true);
    expect(sameWorkerQuestion(status('Delete the staging database'), status('Delete the production database'))).toBe(false);
    // A step the card does not show changes nothing.
    expect(sameWorkerQuestion(status('one', 'It frees 2 GB.'), status('two', 'It frees 2 GB.'))).toBe(true);
  });

  it('never guesses when a page or long text was cut short', () => {
    for (const summary of ['<!doctype html><title>Plan</title>… [summary truncated]', 'A long plan… [summary truncated]']) {
      const cut = asks('Q-7: May I go ahead?', { summary, summaryTruncated: true });
      expect(sameWorkerQuestion(cut, cut)).toBe(false);
    }
  });

  it('takes choices from the status file too, and never guesses when that was cut short before them', () => {
    const status = (options: string[], step: string) => ({ summary: JSON.stringify({ step, needs_you: { questions: [{ q: 'Which region?', options }] } }) });
    expect(sameWorkerQuestion(asks('Q-7: Which region?', status(['us-east', 'us-west'], 'one')), asks('Q-7: Which region?', status(['us-east', 'us-west'], 'two')))).toBe(true);
    expect(sameWorkerQuestion(asks('Q-7: Which region?', status(['us-east', 'us-west'], 'one')), asks('Q-7: Which region?', status(['us-east', 'eu-west'], 'one')))).toBe(false);
    const cut = { summary: '{"step":"one","log":"… [summary truncated]', summaryTruncated: true } as const;
    expect(sameWorkerQuestion(asks('Q-7: Which region?', cut), asks('Q-7: Which region?', cut))).toBe(false);
    const cutAfter = (question: string) => asks('Q-7: Which region?', { summary: `{"needs_you":{"questions":[${question}]},"log":"… [summary truncated]`, summaryTruncated: true });
    const whole = cutAfter('{"q":"Which region?","options":["us-east","us-west"]}');
    expect(sameWorkerQuestion(whole, whole)).toBe(true);
    // Only the question: the card shows a line of the status file, which may be past the cut.
    const bare = cutAfter('{"q":"Which region?"}');
    expect(sameWorkerQuestion(bare, bare)).toBe(false);
  });

  it('compares options the card can only write out, because another question has none', () => {
    const status = (options: string[]) => ({ summary: JSON.stringify({ needs_you: { questions: [{ q: 'Which region?', options }, { q: 'Anything else?' }] } }) });
    expect(sameWorkerQuestion(asks('Q-7: Two things', status(['us-east', 'us-west'])), asks('Q-7: Two things', status(['us-east', 'us-west'])))).toBe(true);
    expect(sameWorkerQuestion(asks('Q-7: Two things', status(['us-east', 'us-west'])), asks('Q-7: Two things', status(['us-east', 'eu-west'])))).toBe(false);
  });
});

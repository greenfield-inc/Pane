import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionTrigger, SessionTriggerSent } from '../../../../shared/types/sessionTrigger';
import type { SessionWebhook } from '../../../../shared/types/sessionWebhook';
import {
  NEW_TRIGGER, NEW_WEBHOOK, WEBHOOKS_ELSEWHERE, forgetTriggerDraft, isProposal, offText, saveWebhook, scheduledTriggers, setTriggerOn, triggerDraft, triggerDraftChanged, triggerLines, triggerWhenText, typedWebhook, waitingText,
} from './triggerView';

const CI: SessionWebhook = { from: 'github', repository: 'acme/shop', result: 'failure' };
const trigger = (fields: Partial<SessionTrigger> = {}): SessionTrigger => ({ id: 't1', name: 'CI broke on main', prompt: 'Fix it.', webhook: CI, enabled: true, countedTo: '2026-12-14T09:00:00Z', runs: [], ...fields });

describe('a webhook trigger', () => {
  const place = { sessionId: 's1' };
  afterEach(() => { vi.unstubAllGlobals(); forgetTriggerDraft(place, NEW_TRIGGER); forgetTriggerDraft(place, 't1'); });

  it('is saved as typed, from a pasted address too, and opens with the same', () => {
    expect(typedWebhook({ ...NEW_WEBHOOK.github, repository: ' https://github.com/acme/shop/actions ' })).toEqual(CI);
    expect(typedWebhook({ from: 'github', repository: 'acme/shop', branch: ' release ', result: 'any' })).toEqual({ from: 'github', repository: 'acme/shop', branch: 'release', result: 'any' });
    expect(typedWebhook({ from: 'signed', fields: 'type, data.status type' })).toEqual({ from: 'signed', fields: ['type', 'data.status'] });
    for (const webhook of [CI, { ...CI, branch: 'release' }, { from: 'signed', fields: ['type', 'data.status'] }] satisfies SessionWebhook[]) {
      const draft = triggerDraft(place, trigger({ webhook }));
      expect(draft).toMatchObject({ name: 'CI broke on main', when: null });
      expect(typedWebhook(draft.webhook!)).toEqual(webhook);
      forgetTriggerDraft(place, 't1');
    }
  });

  it('counts as changed once its box is picked or typed in, and not when it is typed back', () => {
    const fresh = triggerDraft(place, undefined);
    expect(triggerDraftChanged(place, NEW_TRIGGER)).toBe(false);
    fresh.webhook = NEW_WEBHOOK.signed;
    expect(triggerDraftChanged(place, NEW_TRIGGER)).toBe(true);
    fresh.webhook = null;
    expect(triggerDraftChanged(place, NEW_TRIGGER)).toBe(false);

    const saved = triggerDraft(place, trigger());
    const before = saved.webhook!;
    saved.webhook = { ...before, from: 'github', repository: 'acme/shop', branch: 'release', result: 'failure' };
    expect(triggerDraftChanged(place, 't1')).toBe(true);
    saved.webhook = { ...saved.webhook, branch: '' };
    expect(triggerDraftChanged(place, 't1')).toBe(false);
  });

  it('says what it waits for, then when a call’s run goes, and never that it runs once', () => {
    expect(triggerWhenText(trigger())).toBe('When a workflow fails on the default branch of acme/shop');
    expect(triggerWhenText({ cron: '0 9 * * 1-5' })).toBe('Every weekday at 9:00 AM');
    const now = Date.parse('2026-12-14T20:10:00Z');
    const waiting = trigger({ waiting: { at: '2026-12-14T20:09:00Z', after: '2026-12-14T20:14:00Z', calls: [] } });
    expect(waitingText(waiting, now, 'UTC')).toBe('Called, runs at 8:14 PM');
    expect(waitingText(waiting, now + 10 * 60_000, 'UTC')).toBe('Sending now');
    expect(waitingText(trigger(), now)).toBeNull();
  });

  it('is stopped by archiving while it is on, called or not', () => {
    const triggers = [trigger(), trigger({ id: 't2', enabled: false }), trigger({ id: 't3', webhook: undefined, cron: '0 9 * * *', nextRunAt: '2026-12-15T09:00:00Z' }), trigger({ id: 't4', webhook: undefined, at: '2026-12-13T09:00:00Z' })];
    expect(scheduledTriggers({ triggers }).map(({ id }) => id)).toEqual(['t1', 't3']);
  });

  it('is turned on from its form while an agent set it and it is off, also after Run now', () => {
    const setBy = { by: 'agent', at: '2026-12-14T09:00:00Z', agent: 'Claude' } as const;
    expect(isProposal(trigger({ enabled: false, setBy }))).toBe(true);
    expect(isProposal(trigger({ enabled: true, setBy }))).toBe(false);
    expect(isProposal(trigger({ enabled: false, setBy: { ...setBy, by: 'person' } }))).toBe(false);
    const ran = trigger({ enabled: false, setBy, calledRunAt: '2026-12-14T10:00:00Z', runs: [{ at: '2026-12-14T10:00:00Z', status: 'ok', detail: 'Sent' }] });
    expect(isProposal(ran)).toBe(true);
    expect([offText(trigger({ enabled: false, setBy })), offText(ran), offText(trigger({ enabled: false }))]).toEqual(['not on yet', 'paused', 'paused']);
    expect(isProposal(trigger({ enabled: false, setBy, webhook: undefined, cron: '0 9 * * *' }))).toBe(false);
  });

  it('is paused like any trigger, and turned on only through the webhook call, which hands over a new secret', async () => {
    const link = { address: 'https://example-computer.pane.example/hooks/abc123', secret: 'made-up' };
    const save = vi.fn(async () => ({ success: true }));
    const webhook = vi.fn(async () => ({ success: true, data: { triggerId: 't1', link } }));
    vi.stubGlobal('window', { electronAPI: { orchestrationSessions: { saveTrigger: save, saveWebhook: webhook } } });
    const onLink = vi.fn();
    expect(await setTriggerOn(place, trigger(), false, onLink)).toBeNull();
    expect(save).toHaveBeenCalledWith({ sessionId: 's1' }, expect.objectContaining({ id: 't1', webhook: CI, enabled: false }));
    expect(webhook).not.toHaveBeenCalled();
    expect(await setTriggerOn(place, trigger({ enabled: false }), true, onLink)).toBeNull();
    expect(webhook).toHaveBeenCalledWith({ sessionId: 's1' }, expect.objectContaining({ id: 't1', webhook: CI, enabled: true }), undefined);
    expect(save).toHaveBeenCalledTimes(1);
    expect(onLink).toHaveBeenCalledWith(link);

    // Never for a Session on another computer, nor from a browser, where the call is missing.
    expect(await saveWebhook({ sessionId: 's1', machineId: 'build' }, { prompt: 'Fix it.', webhook: CI, compact: false, enabled: true })).toEqual({ error: WEBHOOKS_ELSEWHERE });
    vi.stubGlobal('window', { electronAPI: { orchestrationSessions: { saveTrigger: save } } });
    expect(await setTriggerOn(place, trigger({ enabled: false }), true)).toBe(WEBHOOKS_ELSEWHERE);
    expect(webhook).toHaveBeenCalledTimes(1);
  });
});

describe('the line under a message a trigger sent', () => {
  const note = (at: string, setAt: string, fields: Partial<SessionTriggerSent> = {}): SessionTriggerSent => ({ text: 'Post the summary.', at, setBy: 'person', setAt, ...fields });
  const sent = [
    note('2026-12-14T17:00:00Z', '2026-12-14T09:00:00Z'),
    note('2026-12-16T17:00:00Z', '2026-12-16T15:00:00Z', { setBy: 'agent', agent: 'Claude' }),
    note('2026-12-16T18:00:00Z', '2026-12-16T15:00:00Z', { text: 'Write the notes.', name: 'weekly-notes' }),
  ];
  const line = triggerLines(sent)!;

  it('matches each message to the note sent nearest its turn, so the same text sent twice keeps its own line', () => {
    expect(line('Post the summary.', '2026-12-14T17:00:02Z')).toMatch(/^Trigger, scheduled by you /);
    expect(line('Post the summary.', '2026-12-16T17:03:00Z')).toMatch(/^Trigger, scheduled by Claude /);
    expect(line('Write the notes.', '2026-12-16T18:00:01Z')).toBe('Trigger weekly-notes');
  });

  it('names a webhook trigger, whose message ends in what came from outside', () => {
    const text = 'Fix it.\n\n(Pane trigger "CI broke on main", started by a webhook call.)\n[outside data 1a2b]\n  result: "failure"\n[end of outside data 1a2b]';
    const called = triggerLines([note('2026-12-16T18:00:00Z', '2026-12-16T15:00:00Z', { text, name: 'CI broke on main' })])!;
    expect(called(`${text}\n`, '2026-12-16T18:00:01Z')).toBe('Trigger CI broke on main');
    expect(called('Fix it.', '2026-12-16T18:00:01Z')).toBeUndefined();
  });

  it('leaves the same text typed by hand at another time alone, and says nothing with no notes', () => {
    expect(line('Post the summary.', '2026-12-15T10:00:00Z')).toBeUndefined();
    expect(line('Something else.', '2026-12-16T17:00:00Z')).toBeUndefined();
    expect(triggerLines([])).toBeUndefined();
  });
});

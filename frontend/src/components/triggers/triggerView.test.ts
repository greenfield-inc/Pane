import { describe, expect, it } from 'vitest';
import type { SessionTrigger, SessionTriggerSent } from '../../../../shared/types/sessionTrigger';
import { triggerDraft, triggerLines } from './triggerView';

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

  it('leaves the same text typed by hand at another time alone, and says nothing with no notes', () => {
    expect(line('Post the summary.', '2026-12-15T10:00:00Z')).toBeUndefined();
    expect(line('Something else.', '2026-12-16T17:00:00Z')).toBeUndefined();
    expect(triggerLines([])).toBeUndefined();
  });
});

it('drops an unsaved edit once the trigger has another message, saved elsewhere', () => {
  const place = { sessionId: 's1', machineId: 'studio' };
  const trigger = (prompt: string): SessionTrigger => ({ id: 't1', name: 'summary', prompt, enabled: true, at: '2026-12-17T17:00:00Z', countedTo: '2026-12-16T17:00:00Z', runs: [] });
  triggerDraft(place, trigger('Post the summary.')).prompt = 'Post the summary, short.';
  expect(triggerDraft(place, trigger('Post the summary.')).prompt).toBe('Post the summary, short.');
  expect(triggerDraft(place, trigger('Post the summary and the numbers.')).prompt).toBe('Post the summary and the numbers.');
});

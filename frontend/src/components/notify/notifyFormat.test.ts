import { describe, expect, it } from 'vitest';
import type { NotifyItem } from '../../../../shared/types/notify';
import { approvalAge } from './notifyFormat';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const created = Date.UTC(2026, 11, 6, 16, 0);
const now = created + DAY + 30 * MINUTE;
const revision = (at: number): NonNullable<NotifyItem['revision']> => ({ asked: 'why?', whatChanged: ['v4'], by: 'planner', at });
const reopened = (at: number): NonNullable<NotifyItem['reopened']> => ({ by: 'you', at, closedBy: 'you', closedReason: 'answered' });

describe('approvalAge (T-196)', () => {
  it('keeps the asked time for an approval never changed', () => {
    const age = approvalAge({ createdAt: created }, now);
    expect(age.text).toBe('1d');
    expect(age.title).toMatch(/^Asked /);
    expect(age.title).not.toMatch(/Updated|Reopened/);
  });

  it('counts from the newest notify --update and says it was updated', () => {
    const age = approvalAge({ createdAt: created, revision: revision(now - 5 * MINUTE) }, now);
    expect(age.text).toBe('updated 5m');
    expect(age.title).toMatch(/^Asked .+ · Updated /);
  });

  it('reads "updated just now" in the first minute', () => {
    expect(approvalAge({ createdAt: created, revision: revision(now - 10_000) }, now).text).toBe('updated just now');
  });

  it('counts from the person reopening it when that came last', () => {
    const age = approvalAge({ createdAt: created, revision: revision(created + MINUTE), reopened: reopened(now - 2 * 60 * MINUTE) }, now);
    expect(age.text).toBe('reopened 2h');
    expect(age.title).toMatch(/· Reopened /);
  });

  it('prefers the update when it came after the reopen', () => {
    const age = approvalAge({ createdAt: created, reopened: reopened(created + MINUTE), revision: revision(now - 3 * MINUTE) }, now);
    expect(age.text).toBe('updated 3m');
  });

  it('counts a done approval from when it ended, even after an update, as the list row does', () => {
    const age = approvalAge({ createdAt: created, revision: revision(created + 2 * 60 * MINUTE), resolvedAt: now - 20 * MINUTE }, now);
    expect(age.text).toBe('20m');
    expect(age.title).toMatch(/^Asked .+ · Ended /);
  });

  it("reads a to-do thread's copy of an approval, which carries only the times", () => {
    expect(approvalAge({ createdAt: created, revision: { at: now - 7 * MINUTE } }, now).text).toBe('updated 7m');
  });
});

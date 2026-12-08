import { describe, expect, it } from 'vitest';
import { approvalAge } from './notifyFormat';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const created = Date.UTC(2026, 11, 6, 16, 0);
const now = created + DAY + 30 * MINUTE;

describe('approvalAge (T-196)', () => {
  it('keeps the asked time for an approval never changed', () => {
    const age = approvalAge({ createdAt: created }, now);
    expect(age.text).toBe('1d');
    expect(age.title).toMatch(/^Asked /);
    expect(age.title).not.toMatch(/Updated|Reopened/);
  });

  it('counts from the newest notify --update and says it was updated', () => {
    const updatedAt = now - 5 * MINUTE;
    const age = approvalAge({ createdAt: created, revision: { asked: 'why?', whatChanged: ['v4'], by: 'planner', at: updatedAt } }, now);
    expect(age.text).toBe('updated 5m');
    expect(age.title).toMatch(/^Asked .+ · Updated /);
  });

  it('reads "updated just now" in the first minute', () => {
    const age = approvalAge({ createdAt: created, revision: { asked: 'why?', whatChanged: ['v2'], by: 'planner', at: now - 10_000 } }, now);
    expect(age.text).toBe('updated just now');
  });

  it('counts from the person reopening it when that came last', () => {
    const age = approvalAge({
      createdAt: created,
      revision: { asked: 'why?', whatChanged: ['v2'], by: 'planner', at: created + MINUTE },
      reopened: { by: 'you', at: now - 2 * 60 * MINUTE, closedBy: 'you', closedReason: 'answered' },
    }, now);
    expect(age.text).toBe('reopened 2h');
    expect(age.title).toMatch(/· Reopened /);
  });

  it('prefers the update when it came after the reopen', () => {
    const age = approvalAge({
      createdAt: created,
      reopened: { by: 'you', at: created + MINUTE, closedBy: 'you', closedReason: 'answered' },
      revision: { asked: 'why?', whatChanged: ['v3'], by: 'planner', at: now - 3 * MINUTE },
    }, now);
    expect(age.text).toBe('updated 3m');
  });
});

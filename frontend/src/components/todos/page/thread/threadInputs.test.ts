import { describe, expect, it } from 'vitest';
import type { NotifyItem } from '../../../../../../shared/types/notify';
import { approvalAge } from '../../../notify/notifyFormat';
import { todoThreadApprovals } from './threadInputs';

const created = Date.UTC(2026, 11, 6, 16, 0);
const item: NotifyItem = {
  id: 'q11', ui: 'options', title: 'Q-11: Approve phone invites v4?', state: 'waiting', createdAt: created,
  source: { paneId: 'p', panelId: 'tab', name: 'planner', agent: 'Claude' },
  choices: [{ label: 'Approve', recommended: true }, { label: 'Request changes' }],
  version: 4,
  revision: { asked: 'Fold in one popover', whatChanged: ['v4'], by: 'planner', at: created + 60 * 60_000 },
};

describe('todoThreadApprovals (T-196)', () => {
  it("carries an approval's latest version time, so the thread card reads its age like the other surfaces", () => {
    const [approval] = todoThreadApprovals([item], ['q11']);
    expect(approval.revision).toEqual({ at: created + 60 * 60_000 });
    expect(approvalAge(approval, created + 65 * 60_000).text).toBe('updated 5m');
  });

  it('leaves the times out of an approval never changed', () => {
    const [approval] = todoThreadApprovals([{ ...item, revision: undefined, version: undefined }], ['q11']);
    expect(approval.revision).toBeUndefined();
    expect(approval.reopened).toBeUndefined();
  });
});

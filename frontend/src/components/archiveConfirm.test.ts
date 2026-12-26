import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ARCHIVE_WOULD_LOSE_WORK } from '../../../shared/constants/archiveCheck';
import type { Session } from '../types/session';
import { API } from '../utils/api';
import { confirmPaneArchive, useArchiveConfirmStore } from './archiveConfirm';

describe('confirmPaneArchive', () => {
  beforeEach(() => { useArchiveConfirmStore.setState({ request: null }); });

  it('asks once more with the reason when archiving would delete work for good, and archives only then', async () => {
    const reason = 'Its latest commits are on no branch, so Restore can\'t bring them back. Nothing was archived.';
    const archive = vi.spyOn(API.sessions, 'delete').mockResolvedValueOnce({ success: false, code: ARCHIVE_WOULD_LOSE_WORK, error: reason }).mockResolvedValueOnce({ success: true });
    // SAFETY: the confirm reads only these fields of a Pane.
    confirmPaneArchive({ id: 'pane', name: 'Feature' } as Session);
    await useArchiveConfirmStore.getState().request?.archive();
    expect(useArchiveConfirmStore.getState().request).toMatchObject({ name: 'Feature', message: reason, confirmText: 'Archive anyway' });
    expect(archive).toHaveBeenCalledTimes(1);
    await useArchiveConfirmStore.getState().request?.archive();
    expect(archive).toHaveBeenLastCalledWith('pane', { checked: true });
    expect(archive).toHaveBeenCalledTimes(2);
  });
});
